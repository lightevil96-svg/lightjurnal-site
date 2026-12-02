# LightJurnal — Render Animasi

LightJurnal adalah situs render animasi client-side: ubah paket ZIP template
animasi (format yang sama dengan `.render` Alvareth-Bot) menjadi video MP4
**sepenuhnya di perangkat yang membuka halaman** — HP atau laptop, tanpa
server dan tanpa mengunggah file apa pun. Dibangun dengan HTML, CSS, dan
JavaScript murni, tanpa proses build; cocok untuk GitHub Pages dan domain
khusus (`lightjurnal.my.id`).

Halaman utama (`/`) dan `/render/` menampilkan tool yang sama.

## Cara pakai

1. Buka situsnya, pilih file `.zip` template animasi.
2. Isi slot foto bila template memintanya.
3. Tekan **Preview** untuk memeriksa animasi, lalu **Render jadi MP4**.
4. Unduh hasilnya dari halaman yang sama.

## Format ZIP yang didukung

- `manifest.json`: `id`, `title`, `entry` (mis. `render.html`), `width`,
  `height`, `fps`, `duration` (detik), `photoDescriptions` (daftar deskripsi
  foto), `audioFile` (mis. `narasi.wav`, opsional).
- File HTML utama wajib menyediakan `window.renderFrameAt(t)` — menggambar
  frame untuk detik `t` — dan `window.setRenderPhotos([dataUrl, …])` bila
  template butuh foto. Nama lain untuk fungsi frame juga diterima (`render`,
  `draw`, `renderFrame`, `drawFrame`, `renderAt`, `drawAt`, `animate`),
  boleh dideklarasikan dengan `const`/`let`, dan boleh didefinisikan
  belakangan (halaman menunggu sampai 8 detik); template yang hanya
  menggambar sekali saat dimuat tetap di-render sebagai video statis
  selama punya `<canvas>`.
- ZIP tanpa `manifest.json` tetap diterima; dipakai default 1080×1920,
  30 fps, durasi diisi manual.
- Tidak ada batasan buatan: durasi, fps, ukuran canvas, dan jumlah foto
  mengikuti manifest; yang membatasi hanya kemampuan perangkat dan
  encoder-nya.

Lihat `render/README.md` untuk arsitektur lengkapnya.

## Cara kerja

- Template dijalankan di `<iframe sandbox="allow-scripts">`, terpisah dari
  data situs; komunikasi hanya via `postMessage`, tiap frame dikirim balik
  sebagai `ImageBitmap`.
- Mesin utama: WebCodecs `VideoEncoder` (H.264) + `AudioEncoder` (AAC) +
  mp4-muxer jadi MP4. Cadangan bila WebCodecs tidak tersedia: `MediaRecorder`
  realtime (WebM di Chrome/Android, MP4 di Safari). Bila perangkat tidak
  punya encoder AAC, audio bisa diunduh terpisah sebagai WAV.
- Pengaturan hasil hanya skala (asli / sisi terpanjang 720 / 480 px) dan
  kualitas bitrate. Durasi, rasio, dan fps selalu mengikuti manifest.

## Pengembangan dan pemeriksaan kualitas

```bash
npm install
npx playwright install chromium
npm test
```

GitHub Actions menjalankan pemeriksaan sintaks JavaScript, kompilasi sintaks
Python bridge, dan pengujian browser pada setiap push ke `main` serta pull
request.

## Catatan

- File CNAME dipertahankan untuk domain lightjurnal.my.id. Pastikan
  konfigurasi GitHub Pages/DNS di akun pemilik tetap sesuai setelah
  perubahan situs.
- Kode jurnal trading lama (jurnal, MT5, Video Studio) masih tersimpan di
  repo ini tetapi sudah tidak ditautkan dari situs mana pun — situs ini
  sekarang khusus render. Riwayat Git tetap menyimpan versi jurnalnya bila
  suatu saat dibutuhkan lagi. Data jurnal yang tersimpan di localStorage
  browser pengguna tidak tersentuh oleh perubahan ini.
