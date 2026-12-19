#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════
#  Pasang YTmads Web di VPS baru — dijalankan DI VPS
#
#  Node, pm2, git, ffmpeg sudah terpasang (tahap sebelumnya).
#  Skrip ini: pasang project, dependensi, pm2 autostart, buka port.
# ═══════════════════════════════════════════════════════════════════
set -u
TUJUAN=/root/ytmads-web

# ── Mode akses (dipilih saat pemasangan) ────────────────────────────
#   --tanpa-domain        buka lewat http://IP-VPS (tanpa beli domain)
#   --tunnel              domain GRATIS Cloudflare (*.trycloudflare.com, HTTPS)
#   --domain <host>       domain sendiri + HTTPS (nginx + certbot)
#   --port-http <n>       port HTTP untuk mode --tanpa-domain (bawaan 80)
MODE="domain"
DOMAIN=""
PORT_HTTP=80

while [ $# -gt 0 ]; do
  case "$1" in
    --tanpa-domain|--ip)          MODE="ip" ;;
    --tunnel|--domain-gratis)     MODE="tunnel" ;;
    --domain)                     MODE="domain"; shift; DOMAIN="${1:-}" ;;
    --port-http)                  shift; PORT_HTTP="${1:-80}" ;;
    -h|--bantuan)
      cat <<'BANTUAN'
Pemakaian: bash alat/pasang-vps.sh [pilihan]

  (tanpa pilihan)        pasang, lalu tunjukkan cara pasang domain sendiri
  --tanpa-domain         TANPA DOMAIN: buka lewat http://IP-VPS
  --tunnel               DOMAIN GRATIS: https://xxxx.trycloudflare.com
  --domain <host>        DOMAIN SENDIRI: nginx + HTTPS (certbot)
  --port-http <n>        port HTTP mode tanpa-domain (bawaan 80)
BANTUAN
      exit 0 ;;
    *) echo "argumen tidak dikenal: $1  (coba --bantuan)"; exit 1 ;;
  esac
  shift
done

cat <<'EOF'
=== Pasang YTmads Web di VPS ===
EOF
echo "    mode akses: $MODE${DOMAIN:+ ($DOMAIN)}"

echo "--- 1. Siapkan folder rapi ---"
mkdir -p "$TUJUAN"
cd "$TUJUAN" || exit 1
echo "    folder: $TUJUAN"

echo
echo "--- 2. Buka kiriman ---"
if [ -f /root/ytmads-web-kirim.tar.gz ]; then
  tar -xzf /root/ytmads-web-kirim.tar.gz -C "$TUJUAN"
  echo "    terurai."
  rm -f /root/ytmads-web-kirim.tar.gz
else
  echo "    GAGAL: kiriman tidak ditemukan."
  exit 1
fi
echo "    jumlah berkas: $(find . -type f -not -path './node_modules/*' | wc -l)"

echo
echo "--- 3. Folder kerja yang dibutuhkan ---"
for d in data logs unggahan cache profiles live-assets subtitle; do
  mkdir -p "$d"
done
echo "    dibuat: data logs unggahan cache profiles live-assets subtitle"

echo
echo "--- 4. Pasang dependensi ---"
npm install --omit=dev --no-fund --no-audit 2>&1 | tail -5
echo "    exit=$?"
node -e "require('express'); console.log('    express ok')" 2>&1

echo
echo "--- 5. Periksa sintaks ---"
GAGAL=0
for f in server.js ecosystem.config.js alat/*.js src/inti/*.js src/rute/*.js src/web/js/*.js; do
  node --check "$f" 2>/dev/null || { echo "    GAGAL: $f"; GAGAL=1; }
done
[ "$GAGAL" = "0" ] && echo "    semua berkas JS lolos pemeriksaan."

echo
echo "--- 6. Konfigurasi panel ---"
if [ ! -f config.json ]; then
  node -e "
const p=require('./src/inti/panel');
p.tulisKonfig({port:7620,host:'0.0.0.0',tema:'gelap',folderUnggahan:'unggahan'});
console.log('    config.json dibuat (panel BELUM terkunci).');
" 2>&1
else
  echo "    config.json sudah ada."
fi

echo
echo "--- 7. Buka port di firewall ---"
ufw allow 22/tcp >/dev/null 2>&1
ufw allow 7620/tcp >/dev/null 2>&1
if [ "$MODE" = "ip" ]; then
  ufw allow "${PORT_HTTP}/tcp" >/dev/null 2>&1
  ufw allow 80/tcp >/dev/null 2>&1
fi
ufw --force enable >/dev/null 2>&1
ufw status | head -8

echo
echo "--- 8. Jalankan dengan pm2 ---"
pm2 delete ytmads-web >/dev/null 2>&1
pm2 start ecosystem.config.js 2>&1 | tail -6

echo
echo "--- 9. Simpan & autostart ---"
pm2 save 2>&1 | tail -2
systemctl is-enabled pm2-root 2>/dev/null || echo "    (autostart disiapkan menyusul)"

echo
echo "--- 10. Uji nyata ---"
sleep 5
printf "    halaman    : %s\n" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7620/)"
printf "    CSS        : %s\n" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7620/css/studio.css)"
printf "    JS         : %s\n" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7620/js/studio.js)"
printf "    API mode   : %s\n" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7620/api/web/sesi)"
printf "    ffmpeg     : %s\n" "$(ffmpeg -version 2>/dev/null | head -1 | cut -c1-40)"
echo
case "$MODE" in
  ip)
    echo "    --- 11. Pasang akses TANPA DOMAIN (http://IP) ---"
    bash alat/pasang-akses.sh ip --port-http "$PORT_HTTP"
    ;;
  tunnel)
    echo "    --- 11. Pasang DOMAIN GRATIS (Cloudflare Tunnel) ---"
    bash alat/pasang-akses.sh tunnel
    ;;
  *)
    if [ -n "$DOMAIN" ]; then
      echo "    --- 11. Pasang DOMAIN + HTTPS ($DOMAIN) ---"
      bash alat/pasang-akses.sh domain "$DOMAIN"
    else
      echo "    --- LANJUT: pilih cara membuka panel ---"
      echo "    Panel ini JANGAN dibiarkan terbuka mentah di http://IP:7620."
      echo "    Tiga pilihan (jalankan di VPS):"
      echo "      a) TANPA DOMAIN  : bash alat/pasang-akses.sh ip"
      echo "      b) DOMAIN GRATIS : bash alat/pasang-akses.sh tunnel"
      echo "      c) DOMAIN SENDIRI: bash alat/pasang-akses.sh domain panel.anda.com"
      echo "    Panduan lengkap: dokumentasi/pasang-domain.md dan"
      echo "                     dokumentasi/tanpa-domain.md"
    fi
    ;;
esac
echo
echo "    Setelah akses aktif:"
echo "      1) atur sandi panel : node alat/sandi.js atur <sandi>"
echo "      2) cek mode & URL   : bash alat/pasang-akses.sh status"
echo "      3) uji gerbang      : curl -s -o /dev/null -w '%{http_code}' <URL>/api/studio/license   (harus 401)"
echo
echo "=== SELESAI ==="
