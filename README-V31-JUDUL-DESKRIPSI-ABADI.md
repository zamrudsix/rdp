# V31 — Live abadi: judul & deskripsi sendiri

Di Opsi 4, setelah kotak **Live abadi** dicentang, panel pilihan kini punya:

- **Judul live abadi** (kosong = ikuti judul channel). Spintax `{A|B}` tetap bisa dipakai.
- **Deskripsi live abadi** (kosong = ikuti deskripsi channel). Spintax dan baris baru boleh.

Aturan:
- Hanya berlaku untuk live abadi; jadwal acak tidak berubah. Bagian yang dikosongkan tetap mengikuti setelan channel.
- Disimpan per channel (`abadiJudul`, `abadiDeskripsi`) lewat tombol **Simpan Mode Acak Harian**.
- Kalau judul/deskripsi diganti saat live abadi jalan, live abadi dihentikan dan dibuat ulang dengan teks baru (sama seperti ganti video/thumbnail).
- Terjemahan otomatis (auto subtitle) dibuat dari judul/deskripsi abadi bila diisi; kolom terjemahan channel tidak dipakai untuk bagian yang diganti.

Berkas: `src/inti/jadwal.js` (`pilihanAbadi`, `mulaiLiveAbadi`, `jagaLiveAbadi`), `src/rute/studio.js` (daftar field), `src/web/index.html`, `src/web/js/studio.js`.
