# V19 — Copy setelan ke semua jam

- Copy hanya dalam channel yang sama.
- Slot sumber dipakai sebagai template setelan; jam setiap slot tujuan tidak berubah.
- Tombol Copy tersedia di form dan pada setiap kartu jadwal.
- Video dan gambar diambil hanya dari `aset/<nama_channel>__<channel_id>/`.
- Saat Copy, setiap slot mendapat video unik dan, bila template memakai gambar, gambar unik. Jika aset unik tidak cukup, operasi dibatalkan agar tidak ada duplikasi.
- Slot sumber juga menerima aset acak dari pool agar seluruh jadwal tidak berbagi file yang sama.
- Endpoint `/auto-live/:id/settings` menyimpan perubahan hanya ke slot sumber tanpa mengubah jamnya.
- Tidak ada copy lintas channel.
