# V33 — Thumbnail: jarang diganti, tidak gampang gagal

1. **Jangan sering ganti.** Pemasangan ulang di fase LIVE/SELESAI dilewati bila sampul baru diterima YouTube
   kurang dari 30 menit lalu, atau kuota harian credential sudah ≥ 90%. Pemasangan wajib saat event dibuat tidak diubah.
   Event yang gambarnya sudah benar (V32) tidak dipasang ulang saat mulai, dan itu tidak dihitung sebagai "baru dipasang"
   sehingga pemasangan setelah LIVE untuk event lama tetap jalan 1x.
2. **Tidak gagal karena ukuran.** Batas nyata thumbnails.set = 2 MB (bukan 50 MB). Gambar > 1,9 MB atau bukan JPG/PNG
   dikecilkan otomatis (maks 1280 px, kualitas diturunkan bertahap) dan hasilnya di-cache, jadi retry/hari berikutnya tidak mengulang.
3. **Tidak membakar kuota saat galat.** Galat kuota/rateLimit dianggap permanen untuk siaran itu — tidak diulang-ulang.
   Rolling credential yang sudah ada tetap dipakai sebelum menyerah.

Berkas: `src/inti/thumb.js` (`pastikanFormatYt`), `src/inti/live.js` (`galatThumbPermanen`, `kuotaMepetThumb`, `pasangUlangThumbnail`).
