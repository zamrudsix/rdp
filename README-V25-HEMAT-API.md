# V25 — Hemat kuota YouTube API (fungsi tetap sama)

Tujuan: satu siklus live (buat → live → stop) memakai kuota jauh lebih sedikit, tanpa mengubah hasil yang
dilihat pengguna (judul, kategori, tag, terjemahan, sampul, mulai/stop tepat waktu, live abadi).

## Hasil ukur (FFmpeg asli + YouTube palsu yang menghitung unit, `uji/simulasi/hitung-api.js`)

| Satu siklus live (dengan sampul + 2 tag) | V24 | V25 |
|---|---|---|
| Panggilan API | 25 | 14 |
| Unit kuota | **≈ 1005** | **≈ 455** |
| `thumbnails.set` (50 unit) | 13x | 3x |
| `liveBroadcasts.transition` | 2 (satu ditolak "redundant") | 1 |

Kuota default 10.000 unit/hari → dari ±9 live/hari menjadi ±21 live/hari per kredensial.

## Perubahan

1. **Sampul (thumbnails.set, 50 unit)** — dulu ±14x per siaran tanpa syarat (6x setelah bind, 4x saat live,
   3x saat stop). Sekarang satu pemasangan yang diterima per fase (dibuat / live / selesai). Percobaan ulang
   hanya untuk yang GAGAL dan berhenti pada keberhasilan pertama. Galat permanen (kanal belum terverifikasi,
   izin, format) tidak diulang. Ada batas 8x per siaran. Konstanta ada di `live.js`
   (`THUMB_PROPAGASI_MS`, `THUMB_SAAT_LIVE_MS`, `THUMB_SETELAH_SELESAI_MS`).
2. **Refresh token di setiap panggilan** — `denganRolling` dulu memanggil `tokenAkses(..., {paksa:true})` sehingga
   SETIAP panggilan YouTube didahului request OAuth ke Google. Sekarang access token yang masih berlaku dan milik
   kredensial yang sama dipakai ulang (token kredensial lain tetap tidak dipakai, jadi kuota tetap masuk proyek
   yang benar). Bila YouTube menjawab 401, token di-refresh sekali lalu permintaan diulang.
3. **Meter kuota akurat** — semua panggilan lewat `fetchYt` dulu dicatat 1 unit. Sekarang biayanya dihitung dari
   method + URL (insert/bind/transition/update = 50, list = 1). Panggilan mentah di `live.js` dan jalur
   `queue.js` ikut dicatat. Permintaan gagal dicatat minimal 1 unit.
4. **Transition ke LIVE** — `pastikanBroadcastLive` kini mengecek status siaran (1 unit) dulu; bila YouTube sudah
   me-live-kan sendiri (auto-start) tidak ada transition 50 unit. Berhenti sendiri bila siaran sudah dihentikan
   atau kuota/rate-limit terkena.
5. **Akhiri siaran tanpa ganda** — `akhiriSiaran` memakai hasil yang sama untuk broadcast yang sama (stop manual,
   durasi habis, FFmpeg putus bisa memanggilnya bersamaan). "redundantTransition" dianggap sukses.
   `pasangMetadataSetelahSelesai` juga hanya jalan sekali per siaran.
6. **Gagal mulai** — jeda coba-ulang jadwal kini bertahap 20 → 45 → 90 → 150 dtk (dulu tetap 20 dtk ≈ 15 percobaan
   dalam toleransi 5 menit). Galat yang pasti terulang (token mati, kuota habis, API belum aktif, kredensial
   kosong) tidak diulang dalam slot yang sama. Rate-limit minimal 60 dtk.
7. **Terjemahan** — maksimal 4x PUT per siaran (dulu 8x = 400 unit). Siaran dengan tag saja kini juga menunggu
   status `complete` (cek 1 unit, maks 3x) sebelum PUT.
8. **Kredensial salah ditandai HABIS** — semua 403 dulu dianggap "kuota habis" sehingga kegagalan sampul di
   channel yang belum terverifikasi menandai seluruh kredensial habis dan memicu rolling sia-sia. 403 khusus
   channel/video (`forbidden`, `insufficientPermissions`, `liveStreamingNotEnabled`, dst.) kini tidak memicu rolling.

## Tidak diubah (sengaja)

- Urutan insert → stream → bind → update metadata, pembacaan ulang tag, dan pemasangan ulang tag/terjemahan setelah
  `complete` (YouTube membuang keduanya selama live).
- Ketepatan waktu start/stop dan live abadi (hasil uji V24 diulang: start +0,2–0,3 dtk, stop 60,1 dtk, abadi 1).

## Menjalankan uji

```
cd uji/simulasi
node hitung-api.js ../../src/inti ./out ./vid.mp4        # hitung panggilan & unit
node skenario.js ../../src/inti timing|putus              # ketepatan waktu + live abadi (Node 22+, FFmpeg)
```
