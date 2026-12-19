#!/usr/bin/env bash
# Uji pencabutan sesi saat keluar (logout) — dari INTERNET.
#
# Pemakaian:
#   SANDI='kata-sandi-panel' bash uji/uji-cabut-sesi.sh
#   WEB='http://localhost:7620' SANDI='...' bash uji/uji-cabut-sesi.sh
#
# Catatan: sandi TIDAK ditanam di berkas ini (diambil dari lingkungan).
set -u
B="${WEB:-http://127.0.0.1:7620}"
SANDI="${SANDI:?SANDI belum diisi — jalankan: SANDI='...' bash uji/uji-cabut-sesi.sh}"
J="$(mktemp)"; rm -f "$J"
L=0; G=0
cek() { if [ "$2" = "$3" ]; then echo "  LULUS  $1 ($3)"; L=$((L+1)); else echo "  GAGAL  $1 (harap=$2 dapat=$3)"; G=$((G+1)); fi; }
kode() { timeout 20 curl -s -o /dev/null -m 15 -w '%{http_code}' "$@"; }

echo "=== 1. Sebelum masuk ==="
cek "tanpa sesi ditolak" 401 "$(kode "$B/api/studio/license")"

echo
echo "=== 2. Masuk ==="
cek "masuk" 200 "$(kode -c "$J" -X POST "$B/api/web/masuk" -H 'Content-Type: application/json' -d "{\"sandi\":\"$SANDI\"}")"
cek "sesi hidup" 200 "$(kode -b "$J" "$B/api/studio/license")"

echo
echo "=== 3. Keluar — sesi HARUS dicabut ==="
cek "keluar" 200 "$(kode -b "$J" -X POST "$B/api/web/keluar")"
cek "cookie lama ditolak" 401 "$(kode -b "$J" "$B/api/studio/license")"
cek "API sesi bilang belum masuk" 1 "$(timeout 20 curl -s -m 15 -b "$J" "$B/api/web/sesi" | grep -c '"sudahMasuk":false')"

echo
echo "=== 4. Masuk lagi harus tetap bisa ==="
rm -f "$J"
cek "masuk ulang" 200 "$(kode -c "$J" -X POST "$B/api/web/masuk" -H 'Content-Type: application/json' -d "{\"sandi\":\"$SANDI\"}")"
cek "sesi baru hidup" 200 "$(kode -b "$J" "$B/api/studio/license")"

rm -f "$J"
echo
echo "  HASIL: LULUS=$L GAGAL=$G"
[ "$G" -eq 0 ] && echo "SEMUA LULUS" || echo "ADA YANG GAGAL"
exit "$G"
