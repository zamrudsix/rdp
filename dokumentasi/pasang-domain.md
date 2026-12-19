# Pemasangan YTmads Studio Web — WAJIB pakai DOMAIN

Mulai sekarang **setiap pemasangan harus memakai domain** (mis.
`https://studio.domainanda.com`), **bukan** `http://IP:7620`.

Alasannya:

| Alasan | Penjelasan |
|---|---|
| **HTTPS** | Kata sandi panel, kunci lisensi, dan sesi login tidak dikirim dalam bentuk terbuka. Tanpa TLS, siapa pun di jalur jaringan bisa menyadapnya. |
| **Cookie aman** | Aplikasi otomatis menandai cookie sesi `Secure` saat diakses lewat HTTPS (lihat `src/inti/panel.js`) — cookie tidak bisa bocor lewat koneksi HTTP. |
| **Aman untuk Live** | Saat siaran langsung / unggah besar berjalan berjam-jam, koneksi ke panel lewat domain + TLS jauh lebih aman dan stabil daripada `IP:port`. |
| **Siap dipakai banyak orang** | Bila nanti panel dipakai beberapa operator, domain yang rapi + HTTPS adalah syarat wajib. |
| **Tidak mengekspos port** | Port aplikasi (7620) tetap tertutup dari internet — hanya 80/443 (atau tunnel) yang dibuka. |

> Uji internal di server itu sendiri tetap boleh memakai
> `http://127.0.0.1:7620` (tidak lewat jaringan luar).

---

## Pilihan A — VPS dengan IP publik

### 1. Arahkan domain ke VPS

Di panel DNS domain Anda (Cloudflare / Niagahoster / dll), buat:

| Tipe | Nama | Isi |
|---|---|---|
| `A` | `studio` (atau `@` untuk domain utama) | IP publik VPS |

- **Cloudflare:** untuk penerbitan sertifikat pertama, setel ikon awan
  **Proxy OFF** (DNS only) → setelah sertifikat jadi, boleh dinyalakan
  kembali dengan mode **Full (strict)**.

Cek sudah mengarah:

```bash
dig +short studio.domainanda.com
```

### 2. Pasang nginx + sertifikat HTTPS

```bash
apt-get update && apt-get install -y nginx certbot python3-certbot-nginx
```

Buat berkas `/etc/nginx/sites-available/ytmads`:

```nginx
server {
    listen 80;
    server_name studio.domainanda.com;

    location / {
        proxy_pass http://127.0.0.1:7620;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;   # penting: panel deteksi HTTPS dari header ini
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_read_timeout 3600s;                     # unggah video & live butuh waktu lama
        client_max_body_size 0;                       # tanpa batas ukuran unggahan
    }
}
```

Aktifkan + minta sertifikat:

```bash
ln -sf /etc/nginx/sites-available/ytmads /etc/nginx/sites-enabled/ytmads
nginx -t && systemctl reload nginx
certbot --nginx -d studio.domainanda.com --redirect
```

`--redirect` otomatis membuat HTTP dipaksa pindah ke HTTPS.

### 3. Tutup port aplikasi dari internet

Aplikasi sebaiknya hanya didengar dari dalam mesin:

```bash
# config.json  →  "host": "127.0.0.1"
# atau jalankan:  node server.js --host 127.0.0.1
```

Pastikan firewall hanya membuka SSH, 80, dan 443 (7620 **jangan** dibuka).

---

## Pilihan B — VPS di belakang NAT (tanpa IP publik)

Kalau VPS tidak punya IP publik (NAT penyedia — IP publik ≠ IP lokal),
pakai **Cloudflare Tunnel**: tidak perlu membuka port dan langsung dapat
HTTPS.

```bash
# di mesin yang menjalankan tunnel (boleh mesin lain di jaringan yang sama)
cloudflared tunnel login
cloudflared tunnel create ytmads
cloudflared tunnel route dns ytmads studio.domainanda.com
```

Isi `/etc/cloudflared/config.yml`:

```yaml
tunnel: ytmads
credentials-file: /root/.cloudflared/<id-tunnel>.json
ingress:
  - hostname: studio.domainanda.com
    service: http://127.0.0.1:7620
  - service: http_status:404
```

```bash
systemctl enable --now cloudflared
```

Pola umum: Cloudflare Tunnel → nginx (boleh di mesin lain) → `127.0.0.1:7620`.

---

## Daftar periksa setelah domain aktif

1. `https://studio.domainanda.com` terbuka dan **gembok HTTPS** muncul
2. `http://` otomatis pindah ke `https://` (redirect)
3. Sandi panel **sudah diatur** (menu Setting → Kata sandi)
4. Uji gerbang tanpa sesi:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://studio.domainanda.com/api/studio/license
   # harus 401 (panel terkunci). Kalau 200 → segera atur sandi panel!
   ```
5. Cookie sesi sudah bertanda `Secure` (cek di DevTools → Application →
   Cookies; nilai `Secure` = ✓)
6. Port `7620` **tertutup** dari internet:

   ```bash
   curl -s -m 5 -o /dev/null -w '%{http_code}\n' http://IP-VPS:7620/   # harus gagal / timeout
   ```
7. Sertifikat otomatis diperbarui: `systemctl status certbot.timer`

---

## Catatan OAuth Google (login channel)

Login Google (menu **Channel**) berjalan **di server**, dengan callback ke
`http://localhost:<port bebas>` — jadi **tidak terpengaruh domain panel**.
Yang perlu diatur tetap seperti di
[`google-cloud-oauth.md`](google-cloud-oauth.md): OAuth Client ID tipe
**Desktop app** + consent screen **In production**.
