#!/usr/bin/env bash
# Daftar variabel CSS yang DIDEFINISIKAN vs yang DIPAKAI (untuk menemukan salah nama).
CSS=/root/ytmads-web/src/web/css/studio.css
LAYAR=/root/ytmads-web/src/web/css/layar.css
echo "=== DIPAKAI tapi TIDAK ADA definisinya (studio.css + layar.css) ==="
{
  grep -ohE 'var\(--[a-z0-9-]+' "$CSS" "$LAYAR" | sed 's/var(//' | sort -u
} > /tmp/dipakai.txt
grep -ohE '^\s*--[a-z0-9-]+\s*:' "$CSS" | sed 's/[[:space:]]*:.*//' | sed 's/^[[:space:]]*//' | sort -u > /tmp/ada.txt
comm -23 /tmp/dipakai.txt /tmp/ada.txt
echo "=== jumlah: dipakai=$(wc -l < /tmp/dipakai.txt) ada=$(wc -l < /tmp/ada.txt) ==="
