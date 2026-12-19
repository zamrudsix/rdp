# Membuat YTmads-Studio.msi (Windows)

## Cara 1 — di PC Windows
    .\build-msi.ps1 -Version 1.0.0
Hasil: YTmads-Studio-1.0.0.msi (sudah berisi Node.js + FFmpeg, pelanggan tidak perlu pasang apa pun).

## Cara 2 — otomatis lewat GitHub (seperti alur git tag-mu)
    git add .
    git commit -m "release v1.0.0"
    git push origin main
    git tag v1.0.0
    git push origin v1.0.0
GitHub Actions (.github/workflows/build-msi.yml) membangun .msi, lalu menaruhnya di tab Releases.

## Yang dilakukan MSI
- Pasang ke %LOCALAPPDATA%\Programs\YTmads (per-pengguna, tanpa admin)
- Ikon di Desktop + Start Menu -> membuka jendela aplikasi (Edge --app)
- Server menyala otomatis saat login Windows
- Panel hanya bisa dibuka dari PC itu (127.0.0.1:7620), login ponco / ponco999 (ganti sandi setelah pasang)
- Data/config tersimpan di folder pasang dan TIDAK dihapus saat uninstall/upgrade.
- Saat update, tutup aplikasi dulu (node.exe terkunci).
