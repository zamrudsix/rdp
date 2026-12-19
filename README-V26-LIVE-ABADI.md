# V26 — Perbaikan Live Abadi sering gagal

1. Status "LIVE" palsu: dulu baris "Stream #" (saat berkas dibaca) sudah dianggap live, hitungan putus
   kembali 0, sehingga siaran yang sambungannya mati diulang tanpa akhir dan tidak pernah diganti.
   Sekarang live = frame benar-benar terkirim; hitungan putus dinolkan setelah stabil 60 detik.
2. Mulai acak (-ss) digabung -stream_loop membuat waktu video rusak mulai putaran ke-2.
   Sekarang memakai daftar concat; mulai acak tetap ada (berlaku juga untuk live jadwal).
3. Live abadi dicek ke YouTube tiap 5 menit (1 unit/cek, ±288 unit/hari). Broadcast sudah berakhir → dibuat ulang.
4. Percobaan sambung terakhir tidak lagi membuat live abadi kedua.
5. STOP saat live masih "menyiapkan" tidak lagi tetap menyalakan siaran.
6. FFmpeg keluar dengan kode 0 pada live abadi dianggap putus; maksimal 5x lalu broadcast baru.
