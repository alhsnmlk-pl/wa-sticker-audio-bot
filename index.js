import makeWASocket, {
  useMultiFileAuthState,
  downloadMediaMessage,
  normalizeMessageContent,
  fetchLatestBaileysVersion,
  DisconnectReason,
} from '@whiskeysockets/baileys'
import pino from 'pino'
import readline from 'readline/promises'
import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sendSoundSticker } from './sound-sticker.js'

const COMMAND = '.sa'
const MAX_VIDEO_SECONDS = 30 // video lebih dari ini ditolak
const STICKER_SECONDS = MAX_VIDEO_SECONDS // ambil durasi video penuh (hingga batas video)
const MAX_STICKER_BYTES = 900 * 1024 // batas aman sticker WhatsApp

const logger = pino({ level: 'silent' })

const runFfmpeg = (args) =>
  new Promise((resolve, reject) => {
    execFile('ffmpeg', args, { maxBuffer: 32 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim()))
      resolve(stderr)
    })
  })

// Video -> WebP animasi 512x512. libwebp encoder-nya berat, jadi pakai
// setting cepat (bicubic + compression level rendah) dan cuma encode ulang
// kalau hasil pertama kebesaran.
async function videoToSticker(input, output) {
  const attempts = [
    [512, 40],
    [512, 30],
    [512, 20],
    [448, 20],
    [384, 20],
    [320, 20],
    [256, 20],
  ]

  let lastSize = 0
  for (const [resolution, quality] of attempts) {
    const t = Date.now()
    await runFfmpeg([
      '-y', '-i', input,
      '-t', String(STICKER_SECONDS),
      '-vf',
      `fps=15,scale=${resolution}:${resolution}:force_original_aspect_ratio=decrease:flags=bicubic,` +
        `format=rgba,pad=${resolution}:${resolution}:(ow-iw)/2:(oh-ih)/2:color=#00000000,setsar=1`,
      '-an',
      '-c:v', 'libwebp',
      '-lossless', '0',
      '-compression_level', '4',
      '-q:v', String(quality),
      '-loop', '0',
      '-preset', 'none',
      output,
    ])

    lastSize = fs.statSync(output).size
    console.log(
      `[.sa] encode sticker 15fps ${resolution}px q${quality}: ${Date.now() - t}ms ` +
        `(${Math.round(lastSize / 1024)} KB)`
    )
    if (lastSize <= MAX_STICKER_BYTES) return
  }

  throw new Error(`Sticker terlalu besar (${Math.round(lastSize / 1024)} KB)`)
}

// Ambil audio dari video -> OGG/Opus mono. Wajib Opus + codecs=opus biar
// suara sticker diputar WhatsApp.
async function videoToAudio(input, output) {
  await runFfmpeg([
    '-y', '-i', input,
    '-t', String(STICKER_SECONDS),
    '-vn',
    '-map', '0:a:0',
    '-af', 'aresample=48000:async=1:first_pts=0',
    '-c:a', 'libopus',
    '-b:a', '48k',
    '-vbr', 'on',
    '-compression_level', '10',
    '-ac', '1',
    '-ar', '48000',
    '-application', 'audio',
    '-avoid_negative_ts', 'make_zero',
    '-f', 'ogg',
    output,
  ])

  if (!fs.existsSync(output) || fs.statSync(output).size < 200) {
    throw new Error('Audio kosong')
  }
}

const probeDuration = (file, fallback) =>
  new Promise((resolve) => {
    execFile(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      (err, stdout) => {
        if (err) return resolve(fallback)
        const duration = Number.parseFloat(String(stdout).trim())
        if (!Number.isFinite(duration) || duration <= 0) return resolve(fallback)
        resolve(Math.min(duration, STICKER_SECONDS))
      }
    )
  })

async function handleSA(sock, m, { video, downloadTarget }) {
  const jid = m.key.remoteJid
  const videoSeconds = Number(video.seconds) || 0

  if (videoSeconds > MAX_VIDEO_SECONDS) {
    await sock.sendMessage(
      jid,
      { text: `Video maksimal ${MAX_VIDEO_SECONDS} detik ya.` },
      { quoted: m }
    )
    return
  }

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const tmp = os.tmpdir()
  const inFile = path.join(tmp, `${id}.mp4`)
  const stickerFile = path.join(tmp, `${id}.webp`)
  const audioFile = path.join(tmp, `${id}.ogg`)

  try {
    const t0 = Date.now()
    const buffer = await downloadMediaMessage(downloadTarget, 'buffer', {}, {
      logger,
      reuploadRequest: sock.updateMediaMessage,
    })
    fs.writeFileSync(inFile, buffer)
    console.log(
      `[.sa] download ${Date.now() - t0}ms (${Math.round(buffer.length / 1024)} KB)`
    )

    // Sticker dan audio di-encode bareng biar nggak nunggu bergantian.
    const tEncode = Date.now()
    const [stickerResult, audioResult] = await Promise.allSettled([
      videoToSticker(inFile, stickerFile),
      videoToAudio(inFile, audioFile),
    ])
    if (stickerResult.status === 'rejected') throw stickerResult.reason

    const sticker = fs.readFileSync(stickerFile)
    let audio = null
    if (audioResult.status === 'fulfilled') {
      audio = fs.readFileSync(audioFile)
    } else {
      console.warn(
        '[.sa] video nggak punya audio:',
        String(audioResult.reason?.message || audioResult.reason).split('\n')[0]
      )
    }
    console.log(`[.sa] encode total ${Date.now() - tEncode}ms`)

    // Video tanpa audio: kirim sticker biasa.
    if (!audio) {
      await sock.sendMessage(jid, { sticker }, { quoted: m })
      return
    }

    const seconds = await probeDuration(
      audioFile,
      Math.min(STICKER_SECONDS, videoSeconds || STICKER_SECONDS)
    )

    const tSend = Date.now()
    try {
      await sendSoundSticker(sock, jid, { sticker, audio, seconds, animated: true })
      console.log(
        `[.sa] terkirim ke ${jid} dalam ${Date.now() - t0}ms ` +
          `(upload ${Date.now() - tSend}ms, sticker ${Math.round(sticker.length / 1024)} KB, ` +
          `audio ${Math.round(audio.length / 1024)} KB)`
      )
    } catch (e) {
      // Kalau gagal mengirim sound sticker, kirim sticker biasa saja.
      console.error('[.sa] gagal kirim sound sticker:', e)
      await sock.sendMessage(jid, { sticker }, { quoted: m })
    }
  } catch (e) {
    console.error('[.sa error]', e.message)
  } finally {
    for (const f of [inFile, stickerFile, audioFile]) {
      try { fs.unlinkSync(f) } catch {}
    }
  }
}

function textOf(content) {
  const raw =
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    content?.videoMessage?.caption ||
    content?.imageMessage?.caption ||
    ''
  return String(raw).trim().toLowerCase()
}

async function handleMessage(sock, m) {
  if (!m?.message || m.key.fromMe) return

  const content = normalizeMessageContent(m.message)
  if (!content) return

  if (textOf(content) !== COMMAND) return

  const jid = m.key.remoteJid
  let video = content.videoMessage
  let downloadTarget = m

  // Bisa juga reply video pakai .sa
  if (!video) {
    const ctx = content.extendedTextMessage?.contextInfo
    const quoted = ctx?.quotedMessage ? normalizeMessageContent(ctx.quotedMessage) : null
    if (quoted?.videoMessage) {
      video = quoted.videoMessage
      downloadTarget = {
        key: { remoteJid: jid, id: ctx.stanzaId, participant: ctx.participant },
        message: ctx.quotedMessage,
      }
    }
  }

  if (!video) {
    console.log(`[.sa] ${jid} kirim .sa tapi tanpa video`)
    await sock.sendMessage(
      jid,
      { text: 'Kirim video dengan caption *.sa*, atau reply video pakai *.sa*.' },
      { quoted: m }
    )
    return
  }

  console.log(`[.sa] ${jid} minta sticker (video ${video.seconds || '?'}s)`)
  await handleSA(sock, m, { video, downloadTarget })
}

async function start() {
  // Versi WhatsApp Web bawaan Baileys bisa kedaluwarsa. Kalau dipakai,
  // server WhatsApp menolak koneksi (405 Connection Failure) dan QR nggak
  // pernah muncul. Jadi selalu ambil versi terbaru dulu.
  let version
  try {
    const latest = await fetchLatestBaileysVersion()
    version = latest.version
  } catch (e) {
    console.warn('[version] gagal ambil versi terbaru, pakai bawaan:', e.message)
  }

  const { state, saveCreds } = await useMultiFileAuthState('session')
  const sock = makeWASocket({
    auth: state,
    logger,
    ...(version ? { version } : {}),
  })

  sock.ev.on('creds.update', saveCreds)

  if (!state.creds.registered) {
    let phoneNumber = process.env.WA_PHONE_NUMBER
    if (!phoneNumber) {
      const prompt = readline.createInterface({ input: process.stdin, output: process.stdout })
      phoneNumber = await prompt.question('Masukkan nomor WhatsApp (kode negara + nomor, tanpa +): ')
      prompt.close()
    }
    phoneNumber = phoneNumber.replace(/\D/g, '')
    if (!phoneNumber) throw new Error('Nomor WhatsApp tidak valid.')

    const pairingCode = await sock.requestPairingCode(phoneNumber)
    console.log(`Kode WhatsApp: ${pairingCode}`)
    console.log('Buka WhatsApp → Perangkat tertaut → Tautkan perangkat → Tautkan dengan nomor telepon.')
  }

  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') console.log('Bot connected ✅')
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      const reason = lastDisconnect?.error?.message || 'unknown'
      if (code !== DisconnectReason.loggedOut) {
        console.log(`Koneksi terputus (${code || '?'}: ${reason}), reconnect...`)
        start()
      } else {
        console.log('Logged out. Hapus folder session/ lalu jalankan ulang untuk mendapat kode baru.')
      }
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return
    for (const m of messages) {
      try {
        await handleMessage(sock, m)
      } catch (e) {
        console.error('[messages.upsert error]', e)
      }
    }
  })
}

start()
