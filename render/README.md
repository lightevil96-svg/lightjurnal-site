# Render Animasi — LightJurnal

Situs Render Animasi LightJurnal — halaman utama di
`https://lightjurnal.my.id/` (salinan yang sama juga di `/render/`) yang
mengubah paket ZIP template animasi menjadi video MP4 — **sepenuhnya di
perangkat yang membuka halaman** (HP/laptop), tanpa server dan tanpa
mengunggah file apa pun.

## Cara pakai

1. Buka situsnya, pilih file `.zip` template.
2. Isi slot foto bila template memintanya.
3. Tekan **Preview** untuk memeriksa animasi, lalu **Render jadi MP4**.
4. Unduh hasilnya dari halaman yang sama.

## Format ZIP yang didukung

Format yang sama dengan `.render` Alvareth-Bot:

- `manifest.json`: `id`, `title`, `entry` (mis. `render.html`), `width`,
  `height`, `fps`, `duration` (detik), `photoDescriptions` (daftar deskripsi
  foto), `audioFile` (mis. `narasi.wav`, opsional).
- File HTML utama wajib menyediakan:
  - `window.renderFrameAt(t)` — menggambar frame untuk detik `t` (deterministik,
    murni fungsi dari `t`), dan
  - `window.setRenderPhotos([dataUrl, …])` bila template butuh foto.
- Nama lain untuk fungsi frame juga diterima: `render`, `draw`,
  `renderFrame`, `drawFrame`, `renderAt`, `drawAt`, `animate`. Fungsi boleh
  dideklarasikan dengan `const`/`let` dan boleh didefinisikan belakangan
  (halaman menunggu sampai 8 detik, mis. setelah memuat `words.json`).
  Template yang hanya menggambar sekali saat dimuat tetap di-render sebagai
  video statis selama punya `<canvas>`.
- ZIP tanpa `manifest.json` tetap diterima bila berisi `render.html` /
  `index.html`; dipakai default 1080×1920, 30 fps, dan durasi diisi manual.
- Aset relatif di dalam ZIP (gambar, CSS, JS) ikut dimuat dengan cara diubah
  jadi data URL sebelum masuk iframe.

Tidak ada batasan buatan: durasi, fps, ukuran canvas, dan jumlah foto
mengikuti manifest; yang membatasi hanya kemampuan perangkat dan
encoder-nya.

## Cara kerja (arsitektur)

- Halaman utama (`index.html` di root, salinan di `render/index.html`) +
  `render/render.css` + `render/render.js`: UI dan logika.
  Vanilla HTML/CSS/JS, tanpa build, tanpa panggilan API.
- `render/vendor/jszip.min.js`: JSZip 3.10.1 (MIT/GPL) — membuka ZIP di browser.
- `render/vendor/mp4-muxer.js`: mp4-muxer (MIT) — me-mux chunk H.264 + AAC
  jadi MP4 dengan `fastStart`.
- Template dijalankan di `<iframe sandbox="allow-scripts">` (tanpa
  `allow-same-origin`), jadi kode template tidak bisa membaca localStorage
  atau data situs ini. Komunikasi hanya via `postMessage`:
  halaman utama mengirim `lj-render-frame {t}`, bridge di iframe memanggil
  `renderFrameAt(t)` lalu mengirim balik tiap frame sebagai `ImageBitmap`
  (transferable).
- Mesin utama: WebCodecs `VideoEncoder` (H.264, dicoba berurutan
  `avc1.640033`, `avc1.64002A`, `avc1.4D0033`, `avc1.4D0028`, `avc1.42001F`)
  + `AudioEncoder` (AAC `mp4a.40.2`, audio template di-decode lalu di-mux;
  bila sample rate tidak didukung, di-resample ke 48 kHz). Frame di-step
  secepat perangkat mampu — bukan realtime.
- Cadangan bila WebCodecs tidak tersedia: `MediaRecorder` realtime pada
  canvas (hasil WebM di Chrome/Android, MP4 di Safari). Mode ini berjalan
  selama durasi video.
- Bila perangkat tidak punya encoder AAC (sebagian build Chromium), video
  tetap jadi dan audio template bisa diunduh terpisah sebagai WAV dari
  halaman hasil.
- Pengaturan hasil hanya skala (asli / sisi terpanjang 720 / 480 px) dan
  kualitas (bitrate ±4/8/16 Mbps, disesuaikan jumlah piksel). Durasi, rasio,
  dan fps selalu mengikuti manifest — bukan kontrol kreatif.

## Pengujian

```bash
node --check render/render.js
npm test -- tests/render.spec.js
```

`tests/render.spec.js` memakai fixture ZIP template 160×240, 10 fps, 2 detik,
1 foto yang disematkan sebagai base64 di dalam spec (agar repo tetap berisi
file UTF-8 saja): memuat ZIP, mengisi foto, menjalankan preview sampai selesai,
lalu mencoba render penuh. Render penuh diterima dalam dua hasil — video
berhasil diunduh, atau halaman melaporkan batas engine perangkat dengan jujur —
karena dukungan encoder H.264 berbeda-beda antar build Chromium.
