# Catatan FFmpeg — opsi yang PINDAH SISI antar versi

Dokumen ini mencatat masalah nyata yang pernah membuat siaran **gagal total**
di VPS, padahal berkas videonya sehat dan pengaturan lain sudah benar.

## Gejala

Log siaran berisi:

```
FFmpeg berhenti tak terduga (kode 234) | Error opening input files: Invalid argument
Sambung ulang #1 dalam 5 detik
FFmpeg berhenti tak terduga (kode 234) | Error opening input files: Invalid argument
Sambung ulang #2 dalam 10 detik
...
```

Pesan `Error opening input files` **menyesatkan**: seolah berkas videonya yang
rusak/path-nya salah. Padahal penyebab sebenarnya muncul beberapa baris di
atasnya di stderr FFmpeg:

```
Option thread_queue_size (...) cannot be applied to input url ...
Error parsing options for input file ...
Error opening input files: Invalid argument
```

## Akar masalah

`-thread_queue_size` **berpindah sisi** antar versi FFmpeg:

| Versi FFmpeg | Sisi opsi | Posisi yang benar | Posisi yang salah |
|---|---|---|---|
| Lama (mis. **4.4**, umum di PC Windows) | opsi **INPUT** | sebelum `-i` | sesudah `-i` |
| Baru (mis. **build 2026** di VPS) | opsi **OUTPUT** | sesudah `-i` | **sebelum `-i` → GAGAL TOTAL** |

Tidak ada satu posisi yang benar untuk kedua versi. Karena itu opsi ini
**tidak dipakai sama sekali** di `src/inti/live.js`.

Fungsinya hanya menyenyapkan peringatan kosmetik *"Thread message queue
blocking; consider raising the thread_queue_size option"*. Peringatan itu
sendiri tidak terjadi di sini karena `-re` sudah menahan pembacaan berkas
pada kecepatan aslinya (1x), sehingga antrean tidak pernah penuh.

> **Aturan untuk pengembang:** jangan tambahkan `-thread_queue_size` (atau
> opsi apa pun yang bisa berpindah sisi) sebelum `-i`. Bila ragu, uji dengan
> `alat/uji-live-ffmpeg.js` pada **kedua** versi FFmpeg — lihat di bawah.

## Cara menguji (wajib sebelum rilis)

Uji ini menjalankan **perintah asli hasil `bangunArgumen()`** (bukan salinan),
mengalirkannya ke server RTMP lokal, lalu memeriksa berkas yang diterima:

```bash
# mode copy
node alat/uji-live-ffmpeg.js . "/path/berkas.mp4" copy

# mode encode
node alat/uji-live-ffmpeg.js . "/path/berkas.mp4" encode
```

Yang diperiksa:

1. tidak ada `-thread_queue_size` sebelum `-i`;
2. FFmpeg tidak menolak opsi input (`cannot be applied to input url`);
3. FFmpeg tidak gagal membuka input (`Error opening input`);
4. FFmpeg tidak mati langsung;
5. aliran benar-benar sampai (> 20 KB);
6. hasil punya aliran video — dan aliran audio **hanya bila sumbernya ber-audio**.

Uji ini penting karena kegagalan jenis ini **tidak terlihat dari kode** —
hanya muncul saat FFmpeg dijalankan dengan versi tertentu.

## Perbaikan tambahan: berhenti cepat pada galat yang pasti terulang

Dulu aplikasi menyambung ulang **4 kali** untuk galat yang sudah pasti akan
gagal lagi (opsi salah tempat, berkas sumber hilang, berkas tidak boleh
dibaca, decoder tidak dikenal). Sekarang galat seperti itu dikenali oleh
`galatMematikan()` di `src/inti/live.js` → siaran **langsung dihentikan**
dengan pesan yang menjelaskan penyebabnya, tanpa menyambung ulang.

Galat **sementara** (jaringan/RTMP: `Connection timed out`, `handshake
failed`, `Broken pipe`, `500 Internal Server Error`) **tetap** disambung
ulang seperti sebelumnya — itu memang bisa pulih sendiri.

Uji pengenalan galat:

```bash
node alat/uji-galat-mematikan.js .
```
