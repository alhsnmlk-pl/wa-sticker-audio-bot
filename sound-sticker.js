import { proto, prepareWAMessageMedia } from '@whiskeysockets/baileys'
import crypto from 'crypto'

/**
 * WhatsApp "sound sticker" (sticker dengan audio) baru dirilis akhir Nov 2026.
 * Baileys 7.0.0-rc14 belum punya field-nya di WAProto, jadi kita patch encoder
 * protobuf-nya. Format wire yang dipakai WhatsApp:
 *
 * proto.Message
 *   └─ field 134 (FutureProofMessage)
 *        └─ field 1 (Message)
 *             └─ field 26 (StickerMessage)
 *                  ├─ field 24 = 0        (version, selalu 0 di sample asli)
 *                  └─ field 26 (AudioMessage)
 *
 * Referensi: github.com/WhiskeySockets/Baileys/issues/2932
 */

const SOUND_STICKER_FIELD = 134
const STICKER_AUDIO_FIELD = 26
const STICKER_AUDIO_VERSION_FIELD = 24

// Harus persis "audio/ogg; codecs=opus". Kalau cuma "audio/ogg",
// sticker tetap tampil tapi suaranya nggak diputar WhatsApp.
export const AUDIO_MIMETYPE = 'audio/ogg; codecs=opus'

export function patchProtoForSoundStickers() {
  const Message = proto.Message
  if (!Message || Message.__soundStickerPatched) return

  const { StickerMessage, AudioMessage, FutureProofMessage } = Message

  const originalStickerEncode = StickerMessage.encode
  StickerMessage.encode = function (sticker, writer) {
    const attachedAudio = sticker?.audioMessage
    if (!attachedAudio) return originalStickerEncode.call(this, sticker, writer)

    delete sticker.audioMessage
    try {
      const w = originalStickerEncode.call(this, sticker, writer)
      // field 24 (varint) = 0
      w.uint32(STICKER_AUDIO_VERSION_FIELD * 8).uint32(0)
      // field 26 (length-delimited) = AudioMessage
      AudioMessage.encode(attachedAudio, w.uint32(STICKER_AUDIO_FIELD * 8 + 2).fork()).ldelim()
      return w
    } finally {
      sticker.audioMessage = attachedAudio
    }
  }

  const originalMessageEncode = Message.encode
  Message.encode = function (message, writer) {
    const wrapper = message?.audioStickerMessage
    if (!wrapper) return originalMessageEncode.call(this, message, writer)

    // stickerMessage sengaja ditaruh di prototype (lihat buildSoundStickerMessage)
    // supaya relayMessage tetap mendeteksi mediatype="sticker", tapi encoder
    // tidak menulis stickerMessage di top-level.
    const hadOwnSticker = Object.prototype.hasOwnProperty.call(message, 'stickerMessage')
    const ownSticker = hadOwnSticker ? message.stickerMessage : undefined
    if (hadOwnSticker) delete message.stickerMessage

    try {
      const w = originalMessageEncode.call(this, message, writer)
      FutureProofMessage.encode(wrapper, w.uint32(SOUND_STICKER_FIELD * 8 + 2).fork()).ldelim()
      return w
    } finally {
      if (hadOwnSticker) message.stickerMessage = ownSticker
    }
  }

  Message.__soundStickerPatched = true
}

export function buildSoundStickerMessage(stickerMedia, audioMessage) {
  if (!stickerMedia?.stickerMessage) throw new Error('Sticker belum diupload')
  if (!audioMessage) throw new Error('Audio belum diupload')

  stickerMedia.stickerMessage.audioMessage = audioMessage

  return {
    // prototype dipakai relayMessage untuk membaca stickerMessage
    __proto__: stickerMedia,
    audioStickerMessage: { message: stickerMedia },
    messageContextInfo: { messageSecret: crypto.randomBytes(32) },
  }
}

export async function sendSoundSticker(sock, jid, { sticker, audio, seconds, animated = true }) {
  patchProtoForSoundStickers()

  const uploadOptions = { upload: sock.waUploadToServer }

  // Upload sticker dan audio bersamaan biar lebih cepat.
  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia(
      { sticker, isAnimated: Boolean(animated) },
      uploadOptions
    ),
    prepareWAMessageMedia(
      { audio, mimetype: AUDIO_MIMETYPE, ptt: false },
      uploadOptions
    ),
  ])
  if (!stickerMedia?.stickerMessage) throw new Error('Gagal upload sticker')

  stickerMedia.stickerMessage.isAnimated = Boolean(animated)

  const audioMessage = audioMedia?.audioMessage
  if (!audioMessage) throw new Error('Gagal upload audio')

  audioMessage.mimetype = AUDIO_MIMETYPE
  if (seconds) audioMessage.seconds = Math.max(1, Math.round(seconds))

  const message = buildSoundStickerMessage(stickerMedia, audioMessage)
  return sock.relayMessage(jid, message, {})
}
