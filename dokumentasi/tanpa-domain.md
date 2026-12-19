# Memasang YTmads Web **tanpa domain**

Panduan ini menjelaskan tiga cara membuka panel YTmads Web, termasuk
**tanpa membeli domain sama sekali**.

---

## Ringkasan tiga mode

| Mode | Perintah | Alamat yang dibuka | HTTPS | Butuh apa |
|---|---|---|---|---|
| **Tanpa domain** | `bash alat/pasang-akses.sh ip` | `http://IP-VPS/` · `http://IP-VPS.nip.io/` | ❌ | IP publik + port 80 terbuka |
| **Domain gratis** | `bash alat/pasang-akses.sh tunnel` | `https://xxxx.trycloudflare.com/` | ✅ | hanya internet keluar |
| **Domain sendiri** | `bash alat/pasang-akses.sh domain studio.domain.com` | `https://studio.domain.com/` | ✅ | domain + DNS |

Saat pemasangan baru, mode bisa langsung dipilih:

```bash
bash alat/pasang-vps.sh --tanpa-domain    # http://IP
bash alat/pasang-vps.sh --tunnel          # domain gratis Cloudflare (HTTPS)
bash alat/pasang-vps.sh --domain studio.domain.com
```

Ganti mode kapan saja **tanpa memasang ulang** — cukup jalankan
`alat/pasang-akses.sh` dengan mode yang diinginkan. Lihat mode aktif dengan:

```bash
bash alat/pasang-akses.sh status
```

---

## 1) Mode TANPA DOMAIN — `http://IP-VPS`

Yang dilakukan skrip:

1. memasang **nginx** (kalau belum ada) dan membuat situs `ytmads`
   yang meneruskan port 80 → `127.0.0.1:7620`;
2. membuka port 80 di firewall (`ufw`), port aplikasi **tetap tertutup**;
3. menguji sendiri dari dalam server.

Hasilnya panel bisa dibuka lewat:

* `http://IP-VPS/` — alamat IP langsung, atau
* `http://IP-VPS.nip.io/` — "domain gratis" **tanpa mendaftar apa pun**:
  layanan `nip.io` otomatis menerjemahkan `203.0.113.10.nip.io` → `203.0.113.10`.
  Jadi kalau IP VPS berubah, alamatnya ikut berubah sendiri (tidak perlu diatur).

**Syarat**: VPS punya **IP publik** dan port 80 bisa dibuka. Skrip akan
memberi peringatan bila mendeteksi VPS di belakang NAT (IP publik ≠ IP lokal) —
di kasus itu pakai mode `tunnel`.

> ⚠️ **Keamanan**: pada mode ini sandi panel dikirim lewat HTTP **tanpa
> enkripsi**, dan cookie sesi tidak bertanda `Secure`. Pakai hanya untuk uji
> coba, demo, atau jaringan pribadi. Untuk dipakai orang lain, pilih mode
> `tunnel` (gratis, sudah HTTPS).

---

## 2) Mode DOMAIN GRATIS — Cloudflare Tunnel

```bash
bash alat/pasang-akses.sh tunnel
```

Skrip akan mengunduh `cloudflared` (kalau belum ada), memasang layanan
systemd `ytmads-tunnel`, lalu menampilkan alamat HTTPS publik, misalnya:

```
https://dua-kata-acak.trycloudflare.com
```

Keunggulan:

* **gratis**, tanpa akun Cloudflare, tanpa beli domain;
* **HTTPS otomatis**;
* **tidak perlu membuka port apa pun** — cocok untuk VPS di belakang NAT;
* login Google (menu Channel) tetap berjalan.

Keterbatasan:

* alamatnya **acak** dan **berganti setiap layanan di-restart**;
* siapa pun yang tahu alamat itu bisa sampai ke halaman login (karena itu
  **wajib** atur sandi panel: `node alat/sandi.js atur <sandi>`).

Perintah berguna:

```bash
systemctl status ytmads-tunnel
journalctl -u ytmads-tunnel -n 30 --no-pager
systemctl restart ytmads-tunnel      # alamat akan berganti
```

### Kenapa alamat saya dijawab 404?

Bila di server sudah ada tunnel Cloudflare lain (dengan
`/root/.cloudflared/config.yml`), `cloudflared` bisa memakai aturan ingress
milik tunnel itu untuk tunnel baru sehingga alamat acak dijawab **404**.
Skrip ini menghindarinya dengan memberi berkas konfigurasi **kosong**
(`/etc/cloudflared/ytmads-kosong.yml`) khusus untuk layanan `ytmads-tunnel`.

---

## 3) Ingin domain **tetap** tapi tetap gratis?

Alamat `trycloudflare.com` berganti tiap restart. Untuk alamat tetap **gratis**,
satu-satunya jalan adalah punya domain yang **nameserver-nya bisa diarahkan ke
Cloudflare**:

| Cara | Biaya | Alamat tetap? | Catatan |
|---|---|---|---|
| `trycloudflare.com` (mode tunnel) | gratis | ❌ acak | paling cepat, tanpa daftar |
| Domain gratis `eu.org` / `is-a.dev` + Cloudflare | gratis | ✅ | perlu pendaftaran & persetujuan (bisa berhari-hari) |
| Domain murah (mis. `.my.id`, `.xyz`) + Cloudflare | ±Rp15–50 rb/tahun | ✅ | paling praktis & resmi |

> **Penting**: subdomain gratis seperti `namamu.duckdns.org` atau `nip.io`
> **tidak bisa** dimasukkan ke Cloudflare, karena penyedianya tidak mengizinkan
> pengalihan nameserver (NS). Cloudflare hanya menerima domain yang NS-nya
> diarahkan ke Cloudflare.

Setelah domain gratis/murah itu ada di Cloudflare, dua pilihan:

* **Cloudflare Tunnel (named tunnel)** — tidak perlu buka port:

  ```bash
  cloudflared tunnel login
  cloudflared tunnel create ytmads
  cloudflared tunnel route dns ytmads studio.domain.com
  ```

* **DNS A + proxy Cloudflare** — arahkan `A` ke IP VPS, aktifkan proxy
  (awan oranye). Kalau port 80 terbuka, panel langsung dapat HTTPS dari
  Cloudflare; untuk HTTPS penuh sampai ke server pakai
  `bash alat/pasang-akses.sh domain studio.domain.com` (Let's Encrypt).

---

## Uji cepat setelah pemasangan

```bash
# halaman harus 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/

# gerbang lisensi harus 401 (artinya panel terkunci)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/api/studio/license

# dari luar (ganti dengan alamat Anda)
curl -4 -s -o /dev/null -w '%{http_code}\n' https://xxxx.trycloudflare.com/
```

> Untuk alamat `*.trycloudflare.com`, DNS-nya **hanya mengembalikan IPv6**.
> Di server yang tidak punya rute IPv6, tambahkan `-4` pada `curl`, kalau tidak
> hasilnya bisa `000` (gagal palsu) padahal panel sehat.

---

## Pemecahan masalah

| Gejala | Sebab & solusi |
|---|---|
| `http://IP/` tidak bisa dibuka dari luar | port 80 diblokir firewall/security group penyedia, atau VPS di belakang NAT → pakai `tunnel` |
| `http://IP.nip.io/` gagal | sama seperti di atas; cek juga `getent hosts IP.nip.io` |
| Alamat tunnel dijawab **404** | konfigurasi kosong belum dipakai → jalankan ulang `bash alat/pasang-akses.sh tunnel` |
| Uji publik `000` padahal baru dipasang | edge Cloudflare butuh ±10–60 detik; tunggu lalu ulangi dengan `curl -4` |
| Login Google gagal | login Google memakai callback `http://localhost:<port>` **di server**, bukan alamat panel — pastikan OAuth client tipe **Desktop app** dan server punya akses internet |

---

## Catatan: kenapa mode HTTP tetap aman untuk login Google

Callback OAuth menuju `http://localhost:<port bebas>` di **server yang
menjalankan panel**, jadi tidak terpengaruh apakah panel dibuka lewat HTTP,
HTTPS, IP, atau domain. Karena itu mode tanpa domain **tidak** merusak
penyambungan channel YouTube.
