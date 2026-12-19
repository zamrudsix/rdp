#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
#  info-oauth.sh — cetak nilai siap-tempel untuk OAuth consent screen Google
#
#  Halaman /beranda.html, /privasi.html, /syarat.html SUDAH disajikan aplikasi
#  ini sendiri. Jadi setiap pemasang cukup memakai domainnya sendiri — tidak
#  perlu meminjam domain orang lain, tidak perlu bikin halaman dari nol.
#
#  Pakai:
#    bash alat/info-oauth.sh                    # deteksi otomatis
#    bash alat/info-oauth.sh studio.anda.com    # domain sendiri
#    bash alat/info-oauth.sh http://IP-VPS      # alamat IP
# ═══════════════════════════════════════════════════════════════════════════
set -u

AKAR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AKAR"

HIJAU=$'\033[32m'; KUNING=$'\033[33m'; MERAH=$'\033[31m'; TEBAL=$'\033[1m'; MATI=$'\033[0m'

# ── port aplikasi (dari config.json, kalau ada) ───────────────────────────
PORT="$(node -e "try{process.stdout.write(String(require('$AKAR/config.json').port))}catch(e){process.stdout.write('7620')}" 2>/dev/null || echo 7620)"

# ── tentukan alamat dasar ─────────────────────────────────────────────────
ARG="${1:-}"
catat=()
if [ -n "$ARG" ]; then
  DASAR="$ARG"
  catat+=("dari argumen")
else
  # 1) tunnel quick (trycloudflare) yang sedang jalan
  if systemctl is-active --quiet ytmads-tunnel 2>/dev/null; then
    U="$(journalctl -u ytmads-tunnel -n 200 --no-pager 2>/dev/null \
         | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1)"
    if [ -n "$U" ]; then DASAR="$U"; catat+=("tunnel Cloudflare aktif"); fi
  fi
  # 2) nginx: server_name dari situs ytmads
  if [ -z "${DASAR:-}" ]; then
    for f in /etc/nginx/sites-enabled/*; do
      [ -f "$f" ] || continue
      grep -q "127.0.0.1:$PORT" "$f" 2>/dev/null || continue
      SN="$(grep -oE '^\s*server_name\s+[^;]+' "$f" | head -1 | sed -E 's/^\s*server_name\s+//')"
      SN="${SN%% *}"
      [ -n "$SN" ] && [ "$SN" != "_" ] && { DASAR="https://$SN"; catat+=("nginx server_name"); }
      break
    done
  fi
  # 3) IP publik
  if [ -z "${DASAR:-}" ]; then
    IP="$(curl -4 -s -m 6 https://api.ipify.org 2>/dev/null || true)"
    [ -z "$IP" ] && IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
    DASAR="http://${IP:-IP-VPS}"
    catat+=("deteksi IP")
  fi
fi

# normalisasi: buang garis miring di akhir; tambah https:// kalau domain telanjang
DASAR="${DASAR%/}"
case "$DASAR" in
  http://*|https://*) ;;
  *) DASAR="https://$DASAR" ;;
esac

HOST="$(printf '%s' "$DASAR" | sed -E 's#^https?://##; s#/.*$##; s#:.*$##')"

echo "══ NILAI SIAP-TEMPEL — OAuth consent screen ══"
echo "    Alamat panel : $DASAR   (${catat[*]:-manual})"
echo
printf '    %-34s %s\n' "Application home page"             "$DASAR/beranda.html"
printf '    %-34s %s\n' "Application privacy policy link"  "$DASAR/privasi.html"
printf '    %-34s %s\n' "Application terms of service link" "$DASAR/syarat.html"
printf '    %-34s %s\n' "Authorized domains"               "$HOST"
echo
printf '    %-34s %s\n' "Authorized redirect URI"          "$DASAR/oauth2callback"
echo "    (isi 'Authorized redirect URI' hanya bila tipe client = Web application)"

# ── bisakah dipakai sebagai Authorized domains? ───────────────────────────
echo
echo "══ CATATAN PENTING ══"
case "$HOST" in
  *.trycloudflare.com)
    echo "  ${KUNING}!${MATI} Alamat tunnel BERGANTI tiap restart → JANGAN dipakai sebagai"
    echo "    'Authorized domains' (Google minta domain yang bisa Anda verifikasi)."
    echo "    Selama consent screen masih ${TEBAL}Testing${MATI}, isian branding TIDAK wajib —"
    echo "    cukup tambahkan email Anda di 'Test users'. Pakai tipe client Desktop app."
    ;;
  *.nip.io|*.sslip.io)
    echo "  ${KUNING}!${MATI} Domain nip.io bukan milik Anda → tidak bisa diverifikasi Google."
    echo "    Isian branding tidak wajib selama status masih ${TEBAL}Testing${MATI}."
    ;;
  *[0-9].[0-9]*|*[0-9].[0-9].[0-9]*)
    echo "  ${KUNING}!${MATI} Alamat IP tidak bisa dipakai sebagai 'Authorized domains'."
    echo "    Isian branding tidak wajib selama status masih ${TEBAL}Testing${MATI}."
    ;;
  *)
    echo "  ${HIJAU}✓${MATI} Domain sendiri → bisa dipakai untuk semua kolom, termasuk"
    echo "    'Authorized domains' (verifikasi kepemilikan via Google Search Console)."
    ;;
esac

# ── uji halaman benar-benar bisa dibuka publik (syarat Google) ────────────
echo
echo "══ UJI HALAMAN (Google membuka link TANPA login) ══"
for h in beranda privasi syarat; do
  # catatan: curl yang gagal tetap mencetak 000 lewat -w, jadi JANGAN ditambah
  # '|| echo 000' — hasilnya menempel jadi '000000'.
  KODE="$(curl -4 -s -o /dev/null -m 20 -w '%{http_code}' "$DASAR/$h.html" 2>/dev/null)"
  [ -n "$KODE" ] || KODE=000
  if [ "$KODE" = "200" ]; then
    printf '    %s%-12s %s  %s%s\n' "$HIJAU" "$h.html" "$KODE" "siap dipakai" "$MATI"
  else
    printf '    %s%-12s %s  %s%s\n' "$MERAH" "$h.html" "$KODE" "BELUM bisa dibuka — jangan ditempel dulu" "$MATI"
  fi
done
KODE_AKAR="$(curl -4 -s -o /dev/null -m 20 -w '%{http_code}' "$DASAR/" 2>/dev/null)"
[ -n "$KODE_AKAR" ] || KODE_AKAR=000
echo "    (halaman akar / → $KODE_AKAR; kalau 401 itu benar — layar sandi panel,"
echo "     justru karena itu home page HARUS /beranda.html)"

echo
echo "══ INGAT ══"
echo "  • Halaman beranda/privasi/syarat sudah disajikan aplikasi ini — tidak perlu"
echo "    bikin dari nol, dan tidak memakai milik orang lain."
echo "  • Isian branding hanya diminta Google saat menekan 'Publish app'."
echo "    Selama masih Testing, yang wajib hanya 'Test users' (email Google Anda)."
echo "  • Client ID & Secret dibuat oleh pemasang sendiri di Google Cloud Console,"
echo "    lalu ditempel di menu Setting → Kredensial OAuth. Tidak ada kredensial"
echo "    milik orang lain yang ikut terpasang."
