# V30 — Live abadi: pilih video & thumbnail sendiri

Di Opsi 4, setelah kotak **Live abadi** dicentang, muncul panel pilihan:

- **Video live abadi**: Ikuti setelan channel (default, perilaku lama) / Pilih 1 video dari server / Tautan Google Drive (1 video).
- **Thumbnail live abadi**: Ikuti setelan sampul channel / Tanpa thumbnail / Pilih 1 gambar dari server / Tautan Google Drive (1 gambar). Ada pratinjau gambar.
- Pilihan ini hanya untuk live abadi; jadwal acak tidak berubah. Bagian yang tidak dipilih tetap mengikuti setelan channel.
- Disimpan per channel (`abadiVideo`, `abadiThumb`) lewat tombol **Simpan Mode Acak Harian**.
- Kalau live abadi sedang jalan lalu video/thumbnail diganti, live abadi dihentikan dan dibuat ulang dengan pilihan baru (tanpa jeda/backoff).

Berkas: `src/inti/jadwal.js` (`pilihanAbadi`, `mulaiLiveAbadi`, `jagaLiveAbadi`), `src/rute/studio.js` (daftar field), `src/web/index.html`, `src/web/js/studio.js`.
