#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════
#  pasang-akses.sh — atur CARA MEMBUKA YTmads Web
#
#  TIGA MODE:
#
#   1) ip              → TANPA DOMAIN. Buka lewat http://IP-VPS
#                        Bonus "domain gratis" tanpa daftar:
#                        http://IP-VPS.nip.io  (DNS publik otomatis)
#
#   2) tunnel          → DOMAIN GRATIS dari Cloudflare, TANPA beli domain
#                        dan TANPA akun: https://xxxx.trycloudflare.com
#                        (sudah HTTPS, port tidak perlu dibuka)
#
#   3) domain <host>   → DOMAIN SENDIRI: nginx + sertifikat HTTPS (certbot)
#
#  PEMAKAIAN:
#    bash alat/pasang-akses.sh ip
#    bash alat/pasang-akses.sh ip --port-http 8080
#    bash alat/pasang-akses.sh tunnel
#    bash alat/pasang-akses.sh domain studio.domainanda.com
#    bash alat/pasang-akses.sh status
#
#  OPSI TAMBAHAN:
#    --port-http N   port publik untuk mode ip (bawaan 80)
#    --cetak         JANGAN ubah sistem — hanya tampilkan konfigurasi
#    --paksa         lewati pertanyaan konfirmasi
#
#  Catatan: mode `ip` mengirim kata sandi panel dalam bentuk TERBUKA
#  (tanpa TLS). Pakai untuk uji coba/jaringan pribadi. Untuk HTTPS tanpa
#  beli domain, pakai mode `tunnel`.
# ═══════════════════════════════════════════════════════════════════
set -u

AKAR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$AKAR" || exit 1

SITUS_DIR=/etc/nginx/sites-available
SITUS_AKTIF=/etc/nginx/sites-enabled
NAMA_SITUS=ytmads
UNIT_TUNNEL=/etc/systemd/system/ytmads-tunnel.service
LOG_TUNNEL=/var/log/ytmads-tunnel.log
KOSONG_TUNNEL=/etc/cloudflared/ytmads-kosong.yml
BERKAS_AKSES="$AKAR/akses.json"

MODE="${1:-status}"
shift 2>/dev/null || true

PORT_HTTP=80
CETAK=0
PAKSA=0
DOMAIN=""

while [ $# -gt 0 ]; do
  case "$1" in
    --port-http) PORT_HTTP="${2:-80}"; shift 2 ;;
    --cetak)     CETAK=1; shift ;;
    --paksa)     PAKSA=1; shift ;;
    *)           DOMAIN="$1"; shift ;;
  esac
done

# ── Warna & pesan ──────────────────────────────────────────────────
if [ -t 1 ]; then
  H=$'\e[1;36m'; K=$'\e[1;32m'; M=$'\e[1;33m'; R=$'\e[1;31m'; N=$'\e[0m'
else
  H=''; K=''; M=''; R=''; N=''
fi
judul() { printf '\n%s══ %s ══%s\n' "$H" "$1" "$N"; }
ok()    { printf '  %s✓%s %s\n' "$K" "$N" "$1"; }
warn()  { printf '  %s!%s %s\n' "$M" "$N" "$1"; }
galat() { printf '  %s✗%s %s\n' "$R" "$N" "$1"; }
info()  { printf '    %s\n' "$1"; }

# ── Deteksi dasar ──────────────────────────────────────────────────
port_app() {
  # 1) Kalau panel SEDANG BERJALAN dari folder ini, pakai port yang benar-benar
  #    didengar (bisa beda dari config.json bila config diubah setelah start).
  local pid p
  for pid in $(pgrep -f "node .*server\.js" 2>/dev/null); do
    [ "$(readlink /proc/"$pid"/cwd 2>/dev/null)" = "$AKAR" ] || continue
    p=$(ss -ltnpH 2>/dev/null | grep -F "pid=$pid," | grep -oE ':[0-9]+' | tr -d ':' | head -1)
    [ -n "$p" ] && { echo "$p"; return; }
  done
  # 2) Kalau belum jalan, ambil dari config.json
  node -e "try{console.log(require('$AKAR/src/inti/panel').bacaKonfig().port||7620)}catch(e){console.log(7620)}" 2>/dev/null || echo 7620
}
ip_lokal() { hostname -I 2>/dev/null | awk '{print $1}'; }
ip_publik() {
  curl -s -m 8 https://api.ipify.org 2>/dev/null \
    || curl -s -m 8 https://ifconfig.me/ip 2>/dev/null \
    || echo ""
}
sandi_ada() {
  node -e "try{const k=require('$AKAR/src/inti/panel').bacaKonfig();console.log(k.sandiSidik?'ADA':'KOSONG')}catch(e){console.log('?')}" 2>/dev/null || echo '?'
}
simpan_akses() {
  # $1=mode $2=url
  node -e "
const fs=require('fs');
const p='$BERKAS_AKSES';
let a={}; try{a=JSON.parse(fs.readFileSync(p,'utf8'))}catch(e){}
a.mode='$1'; a.url='$2'; a.diperbarui=new Date().toISOString();
a.portApp=Number('$(port_app)'); a.portHttp=Number('$PORT_HTTP');
fs.writeFileSync(p, JSON.stringify(a,null,2)+'\n');
" 2>/dev/null
}

PORT_APP="$(port_app)"
IP_LOKAL="$(ip_lokal)"
IP_PUBLIK="$(ip_publik)"

# ═══════════════════════════════════════════════════════════════════
#  MODE 1 — TANPA DOMAIN (IP)
# ═══════════════════════════════════════════════════════════════════
konfig_nginx_ip() {
  cat <<EOF
# YTmads Studio — mode TANPA DOMAIN (HTTP)
# Dibuat otomatis oleh alat/pasang-akses.sh — jangan diubah tangan.
server {
    listen ${PORT_HTTP};
    listen [::]:${PORT_HTTP};
    server_name _;

    gzip on;
    gzip_comp_level 5;
    gzip_min_length 1024;
    gzip_vary on;
    gzip_proxied any;
    gzip_types text/plain text/css text/javascript application/javascript application/json application/xml image/svg+xml;

    # Static UI tetap lewat Node agar instalasi tetap portable, tetapi
    # browser diberi cache 1 jam sehingga CSS/JS tidak diminta ulang terus.
    location ~* \.(?:css|js|svg|ico|png|jpg|jpeg|webp|woff2?)$ {
        proxy_pass http://127.0.0.1:${PORT_APP};
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_buffering on;
        proxy_read_timeout 60s;
        expires 1h;
        add_header Cache-Control "public, max-age=3600, stale-while-revalidate=86400" always;
    }

    location / {
        proxy_pass http://127.0.0.1:${PORT_APP};
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection        "";
        proxy_buffering on;
        proxy_buffers 8 16k;
        proxy_buffer_size 16k;
        proxy_busy_buffers_size 32k;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        client_max_body_size 0;
        proxy_request_buffering off;
    }
}
EOF
}

mode_ip() {
  judul "Mode TANPA DOMAIN — buka lewat http://IP"
  info "Port aplikasi : $PORT_APP"
  info "Port publik   : $PORT_HTTP (HTTP)"
  info "IP VPS        : ${IP_PUBLIK:-$IP_LOKAL}"

  # Peringatan jujur soal keamanan
  warn "HTTP = tanpa enkripsi. Kata sandi panel & sesi login terkirim terbuka."
  if [ "$(sandi_ada)" != "ADA" ]; then
    warn "Sandi panel BELUM diatur — panel terbuka bagi siapa pun yang tahu alamatnya!"
    info "Atur dulu: node alat/sandi.js atur <sandi>"
  fi

  if [ "$CETAK" = "1" ]; then
    judul "Konfigurasi nginx (belum diterapkan)"
    konfig_nginx_ip
    info ""
    info "Terapkan dengan: bash alat/pasang-akses.sh ip"
    return 0
  fi

  # 1. Pastikan nginx ada
  if ! command -v nginx >/dev/null 2>&1; then
    info "Memasang nginx…"
    (apt-get update -qq && apt-get install -y -qq nginx) >/dev/null 2>&1
  fi
  if ! command -v nginx >/dev/null 2>&1; then
    galat "nginx tidak bisa dipasang. Pasang manual: apt-get install -y nginx"
    return 1
  fi
  ok "nginx siap ($(nginx -v 2>&1 | cut -d/ -f2))"

  # 2. Tulis konfigurasi
  konfig_nginx_ip > "$SITUS_DIR/$NAMA_SITUS"
  ln -sfn "$SITUS_DIR/$NAMA_SITUS" "$SITUS_AKTIF/$NAMA_SITUS"
  # Matikan situs bawaan supaya tidak ada yang menyerobot port 80
  rm -f "$SITUS_AKTIF/default" 2>/dev/null
  ok "konfigurasi ditulis: $SITUS_DIR/$NAMA_SITUS"

  # 3. Uji & muat ulang
  if nginx -t >/dev/null 2>&1; then
    systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx >/dev/null 2>&1
    ok "nginx dimuat ulang"
  else
    galat "konfigurasi nginx tidak sah:"
    nginx -t 2>&1 | sed 's/^/      /' | head -6
    return 1
  fi

  # 4. Firewall
  if command -v ufw >/dev/null 2>&1; then
    ufw allow 22/tcp   >/dev/null 2>&1
    ufw allow "$PORT_HTTP"/tcp >/dev/null 2>&1
    ufw --force enable >/dev/null 2>&1
    ok "firewall: port $PORT_HTTP dibuka (port $PORT_APP tetap tertutup)"
  else
    warn "ufw tidak ada — pastikan port $PORT_HTTP dibuka di firewall/security group penyedia VPS"
  fi

  # 5. Simpan + uji nyata
  local url_ip url_nip
  url_ip="http://${IP_PUBLIK:-$IP_LOKAL}${PORT_HTTP:+$([ "$PORT_HTTP" = "80" ] && echo "" || echo ":$PORT_HTTP")}/"
  url_nip="http://${IP_PUBLIK:-$IP_LOKAL}${PORT_HTTP:+$([ "$PORT_HTTP" = "80" ] && echo "" || echo ":$PORT_HTTP")}.nip.io/"
  simpan_akses "tanpa-domain" "$url_ip"

  judul "Uji nyata dari dalam server"
  local kode
  kode="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:${PORT_HTTP}/")"
  printf '    halaman lewat nginx   : %s\n' "$kode"
  kode="$(curl -s -o /dev/null -m 10 -w '%{http_code}' -H "Host: ${IP_PUBLIK:-$IP_LOKAL}.nip.io" "http://127.0.0.1:${PORT_HTTP}/api/studio/license")"
  printf '    gerbang lisensi (401) : %s\n' "$kode"

  judul "SELESAI — buka di browser"
  info "Alamat 1 : $url_ip"
  info "Alamat 2 : $url_nip   ← 'domain gratis' tanpa daftar"
  if [ -n "$IP_PUBLIK" ] && [ "$IP_PUBLIK" != "$IP_LOKAL" ]; then
    warn "Terdeteksi di belakang NAT (IP publik $IP_PUBLIK ≠ lokal $IP_LOKAL)."
    info "Kalau alamat di atas tidak bisa dibuka dari luar, pakai:"
    info "  bash alat/pasang-akses.sh tunnel"
  fi
  info ""
  warn "Mode HTTP hanya cocok untuk uji coba / jaringan pribadi."
  info "Mau HTTPS tanpa beli domain? → bash alat/pasang-akses.sh tunnel"
}

# ═══════════════════════════════════════════════════════════════════
#  MODE 2 — DOMAIN GRATIS (Cloudflare Tunnel, tanpa akun & tanpa beli)
# ═══════════════════════════════════════════════════════════════════
pasang_cloudflared() {
  if command -v cloudflared >/dev/null 2>&1; then return 0; fi
  local arch bin
  case "$(uname -m)" in
    x86_64|amd64)   arch=amd64 ;;
    aarch64|arm64)   arch=arm64 ;;
    armv7l)   arch=arm ;;
    *)   arch=amd64 ;;
  esac
  bin="cloudflared-linux-${arch}"
  info "Mengunduh cloudflared ($arch)…"
  curl -fsSL -o /usr/local/bin/cloudflared \
    "https://github.com/cloudflare/cloudflared/releases/latest/download/${bin}" 2>/dev/null
  chmod +x /usr/local/bin/cloudflared 2>/dev/null
  command -v cloudflared >/dev/null 2>&1
}

konfig_unit_tunnel() {
  cat <<EOF
# YTmads Studio — Cloudflare Tunnel (DOMAIN GRATIS, tanpa beli domain)
# Dibuat otomatis oleh alat/pasang-akses.sh — jangan diubah tangan.
[Unit]
Description=YTmads Web — Cloudflare Tunnel (domain gratis trycloudflare)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/cloudflared tunnel --no-autoupdate --config ${KOSONG_TUNNEL} --url http://127.0.0.1:${PORT_APP}
Restart=always
RestartSec=5
StandardOutput=append:${LOG_TUNNEL}
StandardError=append:${LOG_TUNNEL}

[Install]
WantedBy=multi-user.target
EOF
}

mode_tunnel() {
  judul "Mode DOMAIN GRATIS — Cloudflare Tunnel (tanpa beli domain, tanpa akun)"
  info "Port aplikasi : $PORT_APP"
  info "Sifat         : HTTPS otomatis, port tidak perlu dibuka sama sekali"
  warn "Alamatnya ACAR (mis. https://dua-kata-acak.trycloudflare.com) dan BERGANTI tiap restart."
  info "Untuk alamat TETAP, lihat dokumentasi/tanpa-domain.md bagian 'alamat tetap'."
  if [ "$(sandi_ada)" != "ADA" ]; then
    warn "Sandi panel BELUM diatur — siapa pun yang tahu alamat bisa membuka halaman login!"
  fi

  if [ "$CETAK" = "1" ]; then
    judul "Berkas unit systemd (belum diterapkan)"
    konfig_unit_tunnel
    return 0
  fi

  if ! pasang_cloudflared; then
    galat "cloudflared tidak bisa diunduh. Cek koneksi internet server."
    return 1
  fi
  ok "cloudflared siap"

  # PENTING: quick tunnel harus memakai berkas konfigurasi KOSONG.
  # Kalau tidak, cloudflared membaca /root/.cloudflared/config.yml (milik tunnel
  # lain di server ini) sehingga aturan ingress-nya dipakai → alamat acak
  # trycloudflare dijawab 404 oleh cloudflared sendiri.
  mkdir -p "$(dirname "$KOSONG_TUNNEL")"
  printf '# Konfigurasi kosong untuk YTmads (mode tunnel/domain gratis).\n# Sengaja tanpa ingress agar tidak memakai config.yml milik tunnel lain.\n' > "$KOSONG_TUNNEL"
  ok "konfigurasi tunnel terpisah disiapkan: $KOSONG_TUNNEL"

  konfig_unit_tunnel > "$UNIT_TUNNEL"
  : > "$LOG_TUNNEL"
  systemctl daemon-reload >/dev/null 2>&1
  systemctl enable ytmads-tunnel >/dev/null 2>&1
  systemctl restart ytmads-tunnel >/dev/null 2>&1
  ok "layanan ytmads-tunnel dinyalakan"

  # Tunggu alamat muncul (maks ~40 detik)
  local url="" i
  for i in $(seq 1 20); do
    url="$(grep -oE 'https://[a-z0-9][a-z0-9-]*\.trycloudflare\.com' "$LOG_TUNNEL" 2>/dev/null | tail -1)"
    [ -n "$url" ] && break
    sleep 2
  done

  if [ -z "$url" ]; then
    galat "alamat belum muncul. Periksa: journalctl -u ytmads-tunnel -n 30 --no-pager"
    return 1
  fi

  simpan_akses "domain-gratis-tunnel" "$url/"
  judul "Uji nyata dari dalam server"
  # Pakai -4: DNS trycloudflare.com hanya mengembalikan IPv6, dan sebagian VPS
  # tidak punya rute IPv6 → tanpa -4 pemeriksaan ini bisa gagal palsu.
  # Edge Cloudflare butuh beberapa detik untuk menyiapkan rute alamat baru,
  # jadi diulang sampai 8 kali sebelum menyimpulkan gagal.
  local kode="" kode_gate="" coba
  for coba in $(seq 1 8); do
    kode="$(curl -4 -s -o /dev/null -m 20 -w '%{http_code}' "$url/" 2>/dev/null)"
    [ "$kode" = "200" ] && break
    sleep 4
  done
  kode_gate="$(curl -4 -s -o /dev/null -m 20 -w '%{http_code}' "$url/api/studio/license" 2>/dev/null)"
  printf '    HTTPS publik : %s\n' "$kode"
  printf '    gerbang 401  : %s\n' "$kode_gate"
  if [ "$kode" != "200" ]; then
    warn "Alamat belum menjawab 200 (masih $kode). Tunggu ±1 menit lalu coba lagi:"
    info "  curl -4 -I $url/"
  fi

  judul "SELESAI — buka di browser"
  info "Alamat : $url"
  info ""
  info "Perintah berguna:"
  info "  systemctl status ytmads-tunnel"
  info "  journalctl -u ytmads-tunnel -n 30 --no-pager"
  info "  systemctl restart ytmads-tunnel     (alamat akan berganti)"
}

# ═══════════════════════════════════════════════════════════════════
#  MODE 3 — DOMAIN SENDIRI (nginx + HTTPS)
# ═══════════════════════════════════════════════════════════════════
konfig_nginx_domain() {
  cat <<EOF
# YTmads Studio — domain sendiri + HTTPS
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    gzip on;
    gzip_comp_level 5;
    gzip_min_length 1024;
    gzip_vary on;
    gzip_proxied any;
    gzip_types text/plain text/css text/javascript application/javascript application/json application/xml image/svg+xml;

    # Static UI tetap lewat Node agar instalasi tetap portable, tetapi
    # browser diberi cache 1 jam sehingga CSS/JS tidak diminta ulang terus.
    location ~* \.(?:css|js|svg|ico|png|jpg|jpeg|webp|woff2?)$ {
        proxy_pass http://127.0.0.1:${PORT_APP};
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_buffering on;
        proxy_read_timeout 60s;
        expires 1h;
        add_header Cache-Control "public, max-age=3600, stale-while-revalidate=86400" always;
    }

    location / {
        proxy_pass http://127.0.0.1:${PORT_APP};
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Connection        "";
        proxy_buffering on;
        proxy_buffers 8 16k;
        proxy_buffer_size 16k;
        proxy_busy_buffers_size 32k;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        client_max_body_size 0;
        proxy_request_buffering off;
    }
}
EOF
}

mode_domain() {
  if [ -z "$DOMAIN" ]; then
    galat "sebutkan domainnya: bash alat/pasang-akses.sh domain studio.domainanda.com"
    return 1
  fi
  judul "Mode DOMAIN SENDIRI — $DOMAIN"
  if [ "$CETAK" = "1" ]; then
    konfig_nginx_domain
    return 0
  fi

  command -v nginx >/dev/null 2>&1 || (apt-get update -qq && apt-get install -y -qq nginx) >/dev/null 2>&1
  command -v certbot >/dev/null 2>&1 || (apt-get install -y -qq certbot python3-certbot-nginx) >/dev/null 2>&1

  konfig_nginx_domain > "$SITUS_DIR/$NAMA_SITUS"
  ln -sfn "$SITUS_DIR/$NAMA_SITUS" "$SITUS_AKTIF/$NAMA_SITUS"
  if nginx -t >/dev/null 2>&1; then
    systemctl reload nginx >/dev/null 2>&1
    ok "nginx dimuat ulang"
  else
    galat "konfigurasi nginx tidak sah"; nginx -t 2>&1 | head -5; return 1
  fi

  info "Meminta sertifikat HTTPS…"
  certbot --nginx -d "$DOMAIN" --redirect --non-interactive --agree-tos \
    --register-unsafely-without-email >/dev/null 2>&1
  if [ -d "/etc/letsencrypt/live/$DOMAIN" ]; then
    ok "sertifikat HTTPS terpasang"
    simpan_akses "domain-https" "https://$DOMAIN/"
    printf '    HTTPS : %s\n' "$(curl -s -o /dev/null -m 20 -w '%{http_code}' "https://$DOMAIN/")"
  else
    warn "sertifikat belum jadi — pastikan DNS $DOMAIN sudah mengarah ke server ini, lalu ulangi."
    simpan_akses "domain-http" "http://$DOMAIN/"
  fi
  if command -v ufw >/dev/null 2>&1; then
    ufw allow 80/tcp >/dev/null 2>&1; ufw allow 443/tcp >/dev/null 2>&1; ufw --force enable >/dev/null 2>&1
    ok "firewall: 80 & 443 dibuka"
  fi
}

# ═══════════════════════════════════════════════════════════════════
#  STATUS
# ═══════════════════════════════════════════════════════════════════
mode_status() {
  judul "Status akses YTmads Web"
  info "Folder       : $AKAR"
  info "Port aplikasi: $PORT_APP"
  info "Sandi panel  : $(sandi_ada)"
  info "IP publik    : ${IP_PUBLIK:-?}   IP lokal: ${IP_LOKAL:-?}"

  if [ -f "$BERKAS_AKSES" ]; then
    info "Mode tercatat: $(node -e "try{const a=require('$BERKAS_AKSES');console.log(a.mode+'  →  '+a.url)}catch(e){console.log('?')}" 2>/dev/null)"
  else
    info "Mode tercatat: (belum ada — akses.json belum dibuat)"
  fi

  if [ -f "$SITUS_AKTIF/$NAMA_SITUS" ]; then
    ok "nginx: situs aktif ($(grep -m1 'server_name' "$SITUS_DIR/$NAMA_SITUS" 2>/dev/null | tr -s ' '))"
  else
    info "nginx: situs YTmads tidak aktif"
  fi
  if systemctl is-active --quiet ytmads-tunnel 2>/dev/null; then
    ok "tunnel: aktif ($(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_TUNNEL" 2>/dev/null | tail -1))"
  else
    info "tunnel: tidak aktif"
  fi
  printf '    aplikasi langsung : %s\n' "$(curl -s -o /dev/null -m 8 -w '%{http_code}' "http://127.0.0.1:${PORT_APP}/")"
}

case "$MODE" in
  ip|tanpa-domain|tanpa_domain) mode_ip ;;
  tunnel|domain-gratis|gratis)  mode_tunnel ;;
  domain)                       mode_domain ;;
  status|"")                    mode_status ;;
  -h|--help|bantuan)
    sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  *)
    galat "mode tidak dikenal: $MODE"
    info "Pilihan: ip | tunnel | domain <host> | status"
    exit 1
    ;;
esac
