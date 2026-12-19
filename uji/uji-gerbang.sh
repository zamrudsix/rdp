#!/usr/bin/env bash
# Uji gerbang kata sandi panel versi web (nyata, lewat HTTP).
B=http://127.0.0.1:7620
C=/tmp/ytmads-uji-cookie.txt
rm -f "$C"

echo "── 1. Sebelum sandi diatur: panel terbuka ──"
curl -s "$B/api/web/sesi" | head -c 200; echo
printf "  /api/mode  → %s\n" "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/mode")"

echo
echo "── 2. Atur kata sandi uji ──"
curl -s -X POST "$B/api/web/sandi" -H 'Content-Type: application/json' \
  -d '{"baru":"uji-sandi-12345"}' | head -c 200; echo

echo
echo "── 3. Setelah dikunci: /api harus 401 ──"
printf "  /api/mode        → %s (harus 401)\n" "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/mode")"
printf "  /api/studio/info → %s (harus 401)\n" "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/studio/info")"
printf "  /index.html      → %s (harus 200, statis bebas)\n" "$(curl -s -o /dev/null -w '%{http_code}' "$B/")"
curl -s "$B/api/web/sesi" | head -c 200; echo

echo
echo "── 4. Sandi salah harus ditolak ──"
curl -s -X POST "$B/api/web/masuk" -H 'Content-Type: application/json' -d '{"sandi":"salah"}' | head -c 200; echo

echo
echo "── 5. Sandi benar harus diterima ──"
curl -s -c "$C" -X POST "$B/api/web/masuk" -H 'Content-Type: application/json' \
  -d '{"sandi":"uji-sandi-12345"}' | head -c 200; echo
printf "  cookie tersimpan: %s\n" "$(grep -c ytmads_panel "$C")"

echo
echo "── 6. Setelah masuk: /api harus 200 ──"
printf "  /api/mode        → %s (harus 200)\n" "$(curl -s -b "$C" -o /dev/null -w '%{http_code}' "$B/api/mode")"
printf "  /api/studio/info → %s (harus 200)\n" "$(curl -s -b "$C" -o /dev/null -w '%{http_code}' "$B/api/studio/info")"

echo
echo "── 7. Keluar: sesi harus batal ──"
curl -s -b "$C" -c "$C" -X POST "$B/api/web/keluar" | head -c 120; echo
printf "  /api/mode setelah keluar → %s (harus 401)\n" "$(curl -s -b "$C" -o /dev/null -w '%{http_code}' "$B/api/mode")"

echo
echo "── 8. Cabut sandi lewat alat terminal (jalur pemulihan) ──"
cd /root/ytmads-web && node alat/sandi.js buka
printf "  /api/mode        → %s (harus 200 lagi)\n" "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/mode")"
echo
echo "── 9. Atur ulang sandi lewat alat, lalu uji masuk sekali lagi ──"
node alat/sandi.js atur sandi-pemulihan-99
printf "  /api/mode tanpa masuk → %s (harus 401)\n" "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/mode")"
curl -s -c "$C" -X POST "$B/api/web/masuk" -H 'Content-Type: application/json' -d '{"sandi":"sandi-pemulihan-99"}' | head -c 120; echo
printf "  /api/mode setelah masuk → %s (harus 200)\n" "$(curl -s -b "$C" -o /dev/null -w '%{http_code}' "$B/api/mode")"
echo
echo "── 10. Bersihkan: cabut sandi lagi ──"
node alat/sandi.js buka
printf "  /api/mode        → %s (harus 200)\n" "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/mode")"
