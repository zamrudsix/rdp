# V23 — Live abadi (Opsi 4)

Kotak centang **"Live abadi"** di Opsi 4 (juga muncul di Opsi 5, karena panelnya dipakai bersama).

- Dicentang → ada 1 livestream tambahan yang online terus selama server hidup (video di-loop, tanpa durasi/stop otomatis).
- Jadwal acak tetap berjalan terpisah. Live abadi tidak dihitung ke batas jumlah live per channel.
- Nyala setelah tombol START auto live ditekan; kalau putus/mati otomatis dibuat lagi (jeda 5 dtk, makin lama bila gagal terus, maks 10 menit).
- Mencabut centang lalu simpan, STOP scheduler, atau channel tidak dipilih saat START → live abadi dihentikan.
- Pakai judul, deskripsi, video & thumbnail dari setelan channel yang tersimpan (mode folder → dipilih acak setiap kali dibuat ulang).
- Berkas: `src/inti/jadwal.js` (penjaga), `src/inti/live.js` (flag `abadi`), `src/rute/studio.js`, `src/web/index.html`, `src/web/js/studio.js`.
