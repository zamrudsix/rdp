# V35 — Durasi live jadwal patuh setelan

Masalah: jadwal tiap 1 jam + live abadi, tapi bisa 4 live serentak.
Penyebab: bila user hanya mengisi durasi min (atau max), penjadwal diam-diam melonggarkan
max menjadi 180 menit, padahal live.js memperlakukannya sebagai durasi tetap. Live jam 16:21
bisa hidup sampai 19:21 dan menumpuk dengan slot berikutnya.

Perbaikan (src/inti/jadwal.js, durasiPasBerikutnya):
- hanya min diisi → durasi tetap = min
- hanya max diisi → durasi tetap = max
- min & max diisi → acak di rentang itu (tidak berubah)
- tanpa setelan durasi sama sekali → default lama 20–180 menit (tidak berubah)
