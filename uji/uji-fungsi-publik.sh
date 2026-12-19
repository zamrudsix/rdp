#!/usr/bin/env bash
# Uji fungsi inti YTmads Web di VPS DARI INTERNET.
set -u
B="${WEB:-http://127.0.0.1:7620}"
J=/tmp/cookie-panel.txt
CK=$(cat "$J")

echo "=== 1. Unggah berkas sah (.txt) ==="
printf 'uji unggah dari internet\n' > /tmp/uji-naik.txt
timeout 25 curl -s -m 20 -o /tmp/r1.txt -w "  kode: %{http_code}\n" \
  -X POST "$B/api/web/unggah?nama=uji-naik.txt" \
  -H "Cookie: $CK" -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/uji-naik.txt
head -c 150 /tmp/r1.txt; echo

echo
echo "=== 2. Unggah berkas TERLARANG (.php) — harus DITOLAK ==="
printf '<?php echo 1; ?>\n' > /tmp/uji-jahat.php
timeout 25 curl -s -m 20 -o /tmp/r2.txt -w "  kode: %{http_code}\n" \
  -X POST "$B/api/web/unggah?nama=uji-jahat.php" \
  -H "Cookie: $CK" -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/uji-jahat.php
head -c 150 /tmp/r2.txt; echo

echo
echo "=== 3. Nama berkas menyeberang folder — harus DITOLAK ==="
timeout 25 curl -s -m 20 -o /tmp/r3.txt -w "  kode: %{http_code}\n" \
  -X POST "$B/api/web/unggah?nama=../jahat.txt" \
  -H "Cookie: $CK" -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/uji-naik.txt
head -c 150 /tmp/r3.txt; echo

echo
echo "=== 4. Beberapa API inti (dengan sesi) ==="
for u in /api/studio/status /api/studio/license /api/web/berkas /api/studio/channel; do
  printf "  %-26s " "$u"
  timeout 20 curl -s -m 15 -o /tmp/api.txt -w "%{http_code}" -H "Cookie: $CK" "$B$u"
  echo "  $(head -c 90 /tmp/api.txt | tr -d '\n')"
done

echo
echo "=== 5. Tanpa sesi — semua harus 401 ==="
for u in /api/studio/status /api/web/berkas; do
  printf "  %-26s " "$u"
  timeout 20 curl -s -m 15 -o /dev/null -w "%{http_code}\n" "$B$u"
done