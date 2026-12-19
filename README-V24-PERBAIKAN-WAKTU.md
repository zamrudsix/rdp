# V24 — Perbaikan ketepatan start/stop & live abadi

Dibuktikan dengan simulasi memakai FFmpeg asli (`uji/simulasi/`, Node 22+, FFmpeg wajib; jalankan
`node skenario.js <folder src/inti> timing|putus`).

Hasil uji (jadwal 1 menit, live abadi aktif bersamaan):
- Jadwal START 0,3–0,5 detik setelah jamnya; STOP tepat 60 detik setelah live mulai.
- Live abadi tidak ikut berhenti saat jadwal mulai/selesai; tetap 1 siaran.

Perbaikan:
1. **Live abadi ganda** (`live.js`, `siaranHidup`): saat FFmpeg putus dan menunggu sambung ulang (status
   `terputus`, jeda 5–60 dtk) siaran dianggap mati → penjaga membuat live abadi KEDUA. Sekarang dianggap hidup.
   Ditambah pengaman di `mulaiLive`: 1 channel maksimal 1 live abadi.
2. **Jadwal kehilangan siarannya** (`jadwal.js`): status `terputus` yang masih akan disambung tidak lagi dianggap
   selesai (dulu jadwal ditandai "selesai" padahal live masih tersambung lagi).
3. **Start tidak telat**: pemicu timer yang datang saat putaran lain masih jalan kini diulang segera (dulu menunggu
   heartbeat 5 dtk). Jadwal dimulai paralel — unduhan aset/API satu jadwal tidak menahan jadwal lain.
4. **Gagal mulai tidak menghujani API**: jeda 20 dtk antar percobaan (toleransi telat 5 menit tetap).
5. **Live abadi tidak menunggu batch event** harian dan tidak ditutup oleh pembersih broadcast "upcoming" milik live lain.
6. **Rencana acak harian** tidak diacak ulang saat server restart di siang hari (tanggal terakhir disimpan di DB).
7. Batch event: flag `batchSedangJalan` selalu dilepas (try/finally).
8. Teks tombol STOP menjelaskan bahwa live abadi ikut berhenti.
