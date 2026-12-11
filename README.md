# WA Sticker Audio Bot

Bot WhatsApp simpel pakai **Baileys** (`@whiskeysockets/baileys`) + **ffmpeg**.

## Fitur

Cuma satu: **`.sa`**

Kirim **video** ke nomor bot dengan caption `.sa` (atau reply video pakai `.sa`), nanti bot balas **satu sound sticker**:

- Sticker animasi 512x512 (maksimal 6 detik)
- Audio dari video ikut nempel **di dalam sticker** — bukan pesan audio terpisah
- Tap stickernya di WhatsApp untuk memutar suara

Batas video input: 30 detik (ubah di `MAX_VIDEO_SECONDS` di `index.js`).

## Cara Kerja

WhatsApp baru merilis **sound sticker** akhir November 2026. Baileys `7.0.0-rc14` (versi terbaru saat ini) belum punya field-nya di protobuf, jadi `sound-sticker.js` mem-patch encoder-nya mengikuti format yang dipakai WhatsApp:

```
proto.Message
└─ field 134 (FutureProofMessage)
   └─ field 1 (Message)
      └─ field 26 (StickerMessage)
         ├─ field 24 = 0
         └─ field 26 (AudioMessage, OGG/Opus)
```

Audio **wajib** `audio/ogg; codecs=opus`. Kalau cuma `audio/ogg`, sticker tetap tampil tapi suaranya nggak diputar WhatsApp.

Kalau nanti Baileys sudah mendukung sound sticker secara resmi, patch di `sound-sticker.js` bisa dihapus.

## Syarat

- **Node.js 20 ke atas** (Baileys v7 itu ESM-only)
- **ffmpeg + ffprobe** terinstall dan bisa dipanggil dari terminal
- **WhatsApp mobile versi terbaru** untuk memutar suara sticker
- Satu nomor WhatsApp buat jadi bot (**pakai nomor cadangan**, jangan nomor utama)

> WhatsApp Web/Desktop belum bisa memutar audio sound sticker. Test di HP.

## Instalasi

### Windows

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
winget install Git.Git
```

Tutup dan buka lagi terminalnya, lalu cek:

```powershell
node -v
ffmpeg -version
ffprobe -version
```

### Kali / Termux (proot-distro)

```bash
apt update && apt install -y nodejs npm ffmpeg git
node -v   # harus 20 ke atas
```

### Install dependency (semua OS)

Masuk ke folder project, lalu:

```bash
npm install
```

## Menjalankan

```bash
node index.js
```

1. Masukkan nomor WhatsApp dengan kode negara tanpa tanda `+` (contoh: `6281234567890`).
2. Terminal menampilkan kode pairing.
3. Di WhatsApp HP buka **Perangkat Tertaut** → **Tautkan Perangkat** → **Tautkan dengan nomor telepon**, lalu masukkan kode tersebut.
4. Kalau muncul `Bot connected ✅`, bot udah siap.

Nomor juga bisa disediakan lewat environment variable `WA_PHONE_NUMBER` (angka saja), misalnya `WA_PHONE_NUMBER=6281234567890 node index.js`.

Kirim video dengan caption `.sa` buat ngetes. Bisa juga reply video lama pakai `.sa`.

## Batasan

| Hal | Batas |
|---|---|
| Durasi video input | 30 detik |
| Durasi sticker + audio | 6 detik pertama |
| Ukuran sticker | ± 900 KB (bot otomatis nurunin fps/quality) |
| Ukuran audio | ± 1 MB |
| Format audio | OGG/Opus mono 48 kHz |

Catatan:

- Video tanpa audio → bot kirim sticker biasa + info.
- Kalau pengiriman sound sticker gagal (misal format berubah), bot fallback kirim sticker + audio terpisah.
- Sound sticker masih fitur baru dan formatnya hasil reverse engineering. Bisa berubah kapan saja.

## Struktur File

```
wa-sticker-audio-bot/
├── index.js          # bot, command .sa, ffmpeg
├── sound-sticker.js  # encoder sound sticker (patch protobuf Baileys)
├── package.json      # dependency + "type": "module"
├── .gitignore        # biar session/ dan node_modules/ nggak ikut ke-commit
└── README.md
```

Folder `session/` otomatis dibuat setelah pairing. Isinya kredensial login, **jangan dibagi ke siapa pun dan jangan di-commit ke Git**.

## Troubleshooting

| Masalah | Solusi |
|---|---|
| `require is not defined` / `ERR_REQUIRE_ESM` | Pastikan `package.json` ada `"type": "module"` |
| `ffmpeg is not recognized` / `ENOENT` | ffmpeg belum terinstall atau PATH belum kebaca. Restart terminal |
| `ffprobe is not recognized` | Install ffmpeg full build (biasanya ffprobe ikut). Tanpa ffprobe bot tetap jalan, durasi audio pakai perkiraan |
| Kode pairing tidak muncul | Pastikan nomor memakai kode negara tanpa `+`, misalnya `6281234567890` |
| Bot nggak bales | Pastikan video dikirim **dengan caption `.sa`** atau di-reply `.sa` |
| Sticker kosong / nggak muncul di penerima | WhatsApp penerima masih versi lama. Update WhatsApp mobile-nya |
| Sticker muncul tapi nggak ada suara | Coba tap ikon speaker di sticker. Kalau tetap diam, pastikan buka di WhatsApp HP (bukan Web/Desktop) dan versi WA terbaru |
| `Sticker terlalu besar` | Videonya terlalu ramai/panjang. Potong dulu videonya |
| Logged out / session rusak | Hapus folder `session/`, jalankan ulang, lalu pairing dengan kode baru |
| Error 405 atau gagal decode saat connect | `npm update @whiskeysockets/baileys` |
| Node versi lama | Update ke Node 20+ |

## Jalan Terus di Background (opsional)

```bash
npm i -g pm2
pm2 start index.js --name wa-sa-bot
pm2 logs wa-sa-bot
```

## Catatan Penting

- Baileys itu **unofficial**, ada risiko nomor kena banned. Pakai nomor cadangan.
- Bot cuma hidup selama proses `node` jalan.
- Sound sticker memakai field protobuf yang belum resmi didukung Baileys. Kalau WhatsApp mengubah formatnya, bot perlu di-update.
- Sticker yang dihasilkan belum punya nama pack/author (butuh metadata EXIF).
