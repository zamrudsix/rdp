#!/usr/bin/env bash
# YTmads — akses publik TANPA PORT
# Setelah dijalankan, akses: http://IP-PUBLIK/
set -e
AKAR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AKAR"

if [ "$(id -u)" -ne 0 ]; then
  echo "Jalankan sebagai root: sudo bash alat/pasang-tanpa-port.sh"
  exit 1
fi

# Pastikan aplikasi tetap memakai port internal 7620. Port ini TIDAK perlu
# dibuka ke internet; nginx yang menerima koneksi publik di port 80.
if [ ! -f /etc/nginx/sites-available/ytmads ]; then
  bash alat/pasang-akses.sh ip --port-http 80 --paksa
else
  # Konfigurasi ulang untuk memastikan listen publik = 80.
  bash alat/pasang-akses.sh ip --port-http 80 --paksa
fi

# Pastikan port internal hanya bisa diakses lokal jika UFW tersedia.
if command -v ufw >/dev/null 2>&1; then
  ufw allow 80/tcp >/dev/null 2>&1 || true
  ufw allow 22/tcp >/dev/null 2>&1 || true
  ufw delete allow 7620/tcp >/dev/null 2>&1 || true
  ufw --force enable >/dev/null 2>&1 || true
fi

echo
 echo "=================================================="
echo " YTmads siap TANPA PORT di URL"
echo "=================================================="
echo " Buka: http://34.27.91.239/"
echo ""
echo " Port publik : 80  (HTTP)"
echo " Port internal: 7620 (tidak perlu dibuka)"
echo ""
echo " Jika dari internet masih tidak bisa dibuka, izinkan"
echo " TCP 80 pada Google Cloud VPC Firewall untuk VM ini."
echo "=================================================="
