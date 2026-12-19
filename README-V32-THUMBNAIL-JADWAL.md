# V32 — Thumbnail jadwal ikut setelan saat live + pratinjau di daftar jadwal

1. **Ikut setelan channel terbaru.** Baris jadwal menyimpan salinan thumbnail saat dibuat; kalau setelan channel
   diganti sesudahnya, live tetap memakai salinan lama. Sekarang saat live (jadwal biasa, overlap, dan pembuatan
   event harian) thumbnail dibaca dari setelan channel terbaru. Setelan "tanpa thumbnail" juga dihormati.
2. **Hemat kuota YouTube (thumbnails.set = 50 unit).** Event yang dibuat lebih awal mencatat gambar yang sudah terpasang.
   Saat mulai live, kalau setelan tidak berubah, gambar itu dipakai dan TIDAK dipasang ulang (dulu selalu 1 set tambahan).
   Pemasangan setelah status LIVE tetap 1x (YouTube kadang menimpa), retry hanya bila gagal.
3. **Pratinjau di "▸ Tampilkan jadwal channel ini".** Tiap kartu menampilkan gambar thumbnail yang akan dipakai + keterangan:
   ✅ sesuai setelan / sudah terpasang di event, 🎲 dipilih acak saat live (mode folder), ❌ berkas hilang, ∅ tanpa thumbnail.
   Pratinjau hanya dibaca dari server (0 unit YouTube) dan hanya diminta saat panel dibuka.
4. Nama gambar yang terpasang di event dicatat ke kolom gambar kartu, jadi tampilan = kenyataan.

Berkas: `src/inti/jadwal.js` (`thumbSetelan`, `thumbUntukMulai`, `rencanaThumb`), `src/inti/live.js` (lewati set ulang),
`src/rute/studio.js` (`/auto-live/thumb-rencana`), `src/web/js/studio.js` (kartu).
