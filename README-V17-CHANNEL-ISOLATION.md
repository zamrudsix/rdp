# V17 — Live Streaming per-channel isolation

Perubahan utama:

- Live Streaming sekarang memakai **tab channel 1-per-1**. Tab aktif menentukan satu-satunya channel yang boleh dibaca/ditampilkan form.
- Channel baru / channel tanpa setelan dimulai **kosong**; tidak ada fallback ke channel lain.
- Polling Live Streaming tidak lagi mereset form yang sedang diedit jika channel tidak berubah.
- Panel siaran aktif dan riwayat difilter ke channel aktif.
- Tombol penghentian di Live Streaming hanya menghentikan siaran channel aktif.
- Auto-live tetap disimpan per `channelId`; response mutation juga di-scope ke channel.
- Berkas video dan thumbnail dari upload browser disimpan ke folder aset khusus channel:
  `aset/<nama-channel>__<channel-id>/`
- Folder dibuat saat channel dipakai di Live Streaming. Dua channel dengan nama sama tetap mendapat folder berbeda karena ID channel ikut dipakai.
- Daftar upload browser hanya menampilkan berkas dari folder channel aktif.
- File picker Live Streaming dikunci ke folder channel aktif; tidak bisa naik ke folder channel lain dari picker tersebut.
- Server menolak penyimpanan/start live jika path video/thumbnail lokal berasal dari folder channel lain.
- Thumbnail upload juga channel-scoped.
- Penyalinan auto-live antar-channel dinonaktifkan.
- Channel-specific upload tetap dipisahkan dari folder upload legacy yang masih dipakai halaman Settings lama.
