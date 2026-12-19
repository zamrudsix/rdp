# V22 — Impor cadangan: tambah / perbarui / timpa

Saat impor JSON cadangan, muncul pilihan:
- **Tambahkan**: channel & data baru ditambahkan, yang sudah ada dibiarkan (aman, bisa diulang tanpa duplikat).
- **Tambahkan & perbarui**: data baru ditambahkan, data yang sama ditimpa isi cadangan.
- **Timpa semua**: perilaku lama (ganti seluruh database dengan snapshot).

Channel dianggap sama bila `id` atau `youtube_channel_id` sama. Kredensial OAuth sama bila `id` atau `client_id` sama.
Tidak ikut digabung: lisensi, jadwal analytic, log, cache analytics.
Salinan pengaman otomatis: `ytmads.sqlite.sebelum-impor.bak` (di folder data) dibuat sebelum setiap impor.
Catatan: folder profil Chrome di disk tidak ada di JSON, jadi tidak ikut terbawa.
