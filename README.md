# YTmads Studio — Versi WEB (VPS)

Versi **website** dari YTmads Studio. Mesin dan fiturnya **sama** dengan versi
desktop/browser yang sudah jadi — yang berbeda hanya tampilannya: sekarang
dibuka lewat **browser** (PC maupun HP), bukan aplikasi yang dipasang.

Cocok dijual sebagai **versi VPS**: satu server, dibuka dari perangkat mana pun
lewat alamat IP/host server.

---

### Credential OAuth: satu credential untuk satu channel

Mulai versi fixed terbaru, assignment credential bersifat unik: **satu OAuth Client ID/Secret hanya boleh dimiliki satu channel**. Satu channel boleh memiliki beberapa credential yang berbeda jika memang dikonfigurasi demikian, dan rolling hanya dilakukan di antara credential yang dimiliki channel tersebut. Credential yang sudah dimiliki Channel A tidak dapat ditempel ke Channel B; UI dan database sama-sama memblokir duplikasi. Data lama yang memiliki credential di beberapa channel dibersihkan saat migrasi dengan mempertahankan assignment pertama yang ditemukan.


## Fitur

- **Dasbor** — ringkasan siaran, channel, kesehatan token, kinerja sistem
- **Channel** — kelola profil Google/YouTube
- **Analytic** — pantau statistik
- **Live Streaming 24/7** — kelola siaran
- **Aset** — unduh video & thumbnail dari Google Drive, tersimpan rapi per channel
- **Logs App** — catatan aplikasi
- **Settings** — pengaturan

Tambahan khusus versi web:

- **Mode terang / gelap** — tombol di kanan atas, pilihan disimpan per perangkat
- **Responsif** — nyaman di HP (sidebar jadi menu) dan di PC, termasuk saat jendela dipulihkan kecil
- **Panel terkunci kata sandi** — aman karena terbuka di jaringan
- **Unggah berkas dari HP/PC** — kirim video & gambar sampul lewat browser

### Menu Aset (video & thumbnail)

Menu ini menyimpan aset di server dengan susunan rapi:

```
aset/
└── <nama channel>/
    ├── <nama video kustom>.mp4
    └── <nama thumbnail kustom>.jpg
```

Cara pakai:

1. Buka menu **Aset**
2. Isi **Nama channel** — ini jadi nama folder
3. Isi salah satu (atau keduanya):
   - **Tautan folder Google Drive** → mengunduh semua video & gambar di dalamnya
   - **Tautan video** dan/atau **Tautan thumbnail** → satu berkas saja
4. Isi **Nama video / Nama thumbnail** kalau ingin nama sendiri (boleh dikosongkan)
5. Klik **Mulai Unduh** — ada bilah kemajuan

Di **Pustaka Aset** tiap channel punya tombol:

- **Unduh** — ambil satu berkas
- **ZIP** — ambil seluruh isi folder channel
- **Hapus** (ikon tempat sampah) — hapus satu berkas
- **Hapus channel** — hapus seluruh folder channel

Catatan: folder Drive harus **bisa diakses siapa saja yang punya tautan**
(share → "Anyone with the link"), karena pengunduhan dilakukan oleh server
tanpa login Google. Nama berkas otomatis diberi ekstensi sesuai jenisnya,
dan kalau nama sudah ada akan ditambah `(1)`, `(2)`, …

---

## Login Panel

Versi web ini menggunakan login akun panel dan **tidak memakai serial number atau aktivasi lisensi**.

- Username: `ponco`
- Password awal: `ponco999`
- Password disimpan sebagai hash scrypt di `config.json`, bukan sebagai teks biasa.
- Password dapat diganti dari **Settings → Keamanan Panel** setelah login.

Setelah login, seluruh modul aplikasi tetap tersedia: penjadwalan YouTube Live,
pengelolaan live stream, YouTube API/OAuth, channel, aset, thumbnail, subtitle,
dan Analytics.

## Kredensial Google Cloud (OAuth)

Untuk fitur **Channel** (login Google, unggah video, siaran langsung,
thumbnail, Analytic) aplikasi memerlukan **OAuth Client ID tipe
Desktop app** dari Google Cloud Console.

Panduan lengkap — apa yang dikonfigurasi, scope yang diperlukan, cara
memasang, dan **cara membuat kredensial awet (tidak mati tiap 7 hari)** —
ada di:

➡️ **[`dokumentasi/google-cloud-oauth.md`](dokumentasi/google-cloud-oauth.md)**

Ringkas:

1. Buat **project** di Google Cloud Console
2. Aktifkan **YouTube Data API v3** (+ **YouTube Analytics API** untuk Analytic)
3. Konfigurasi **OAuth consent screen** (External, isi scope & Test users)
   > **Test users wajib diisi** — masukkan **email Google pemilik channel**
   > (boleh beberapa, maks 100). Selama status masih *Testing*, hanya email
   > yang terdaftar di sini yang bisa login. Detail: Bagian 1.3.1 di dokumen.
4. Buat **OAuth client ID**:
   - **panel web** (VPS/domain) → tipe **`Web application`**, isi
     Authorized redirect URI: `https://<domain-anda>/oauth2callback`
     → login selesai otomatis
   - **aplikasi portabel** → tipe **`Desktop app`** (redirect URI boleh kosong)
5. Isi Client ID + Client Secret di menu **Setting → Kredensial OAuth**
6. **Publish app** ke *In production* supaya refresh token awet

> **Server tidak pernah membuka browser.** Di VPS tidak ada Chrome, jadi
> halaman izin Google dibuka **di browser Anda sendiri** (tab baru) — akun
> Google yang sudah login di sana langsung terpakai. Kalau muncul
> `redirect_uri_mismatch`, ganti **Mode login** di jendela panel ke
> **Salin-tempel**. Detail: **Bagian 2.1** di dokumen.

Scope yang diminta aplikasi (lihat `src/inti/youtube.js`):
`youtube.readonly`, `youtube`, `youtube.force-ssl`, `youtube.upload`,
`yt-analytics.readonly`.

> Menu **Aset** (Google Drive) **tidak butuh kredensial** — cukup folder
> di-share *"Anyone with the link"*.

Saat **publish app** (agar token awet), Google meminta isian *branding*.
Halaman yang dibutuhkan sudah disediakan aplikasi (semuanya **publik**,
tanpa login):

| Kolom Google Cloud | Pakai link |
|---|---|
| Application home page | `https://<domain-anda>/beranda.html` |
| Application privacy policy link | `https://<domain-anda>/privasi.html` |
| Application terms of service link | `https://<domain-anda>/syarat.html` |
| Authorized domains | `<domain-anda>` (tanpa `https://`) |

> Keempat nilai itu **tidak ikut di repo** — dihitung dari alamat panel
> masing-masing pemasang. Jalankan `bash alat/info-oauth.sh`: skrip itu
> mendeteksi domain Anda sendiri, mencetak keempat baris siap-tempel, dan
> menguji halamannya benar-benar bisa dibuka publik.

> **Home page jangan diisi alamat akar `/`** — halaman akar adalah layar
> sandi panel, dan Google membuka link branding **tanpa login**. Pakai
> `/beranda.html` (beranda publik berisi penjelasan aplikasi).

---

## Cara menjalankan

```bash
npm install          # sekali saja
node server.js       # atau: pm2 start ecosystem.config.js
```

Lalu buka `http://<ip-server>:7620` dari PC atau HP.

### Mengubah port

```bash
node server.js --port 8080
# atau
YTMADS_PORT=8080 node server.js
# atau ubah "port" di config.json
```

---

## Kata sandi panel

Saat pertama dibuka, panel **belum terkunci** — langsung masuk. Segera atur
kata sandi dari menu **Settings**.

Kalau kata sandi lupa, buka dari terminal server:

```bash
node alat/sandi.js lihat     # lihat status
node alat/sandi.js buka      # hapus kata sandi (panel terbuka lagi)
```

---

## Struktur folder

```
ytmads-web/
├── server.js              # pintu masuk server
├── ecosystem.config.js    # konfigurasi pm2
├── config.json            # pengaturan panel (RAHASIA — tidak ikut repo)
├── alat/
│   ├── pasang-vps.sh      # pemasang di VPS (+ pilihan mode akses)
│   ├── pasang-akses.sh    # atur cara buka panel: ip / tunnel / domain
│   ├── sandi.js           # alat pemulihan kata sandi
│   ├── server-lisensi.js  # atur/uji server lisensi (lihat/atur/uji/hapus)
│   ├── info-oauth.sh      # cetak isian OAuth consent screen siap-tempel
│   ├── uji-galat-mematikan.js
│   └── uji-live-ffmpeg.js
├── dokumentasi/
│   ├── google-cloud-oauth.md  # panduan kredensial Google Cloud (OAuth)
│   ├── tanpa-domain.md        # pemasangan TANPA beli domain
│   ├── pasang-domain.md       # pemasangan domain sendiri + HTTPS
│   └── catatan-ffmpeg.md
├── uji/                   # skrip pengujian
├── src/
│   ├── inti/              # mesin (sama dengan versi desktop)
│   │   ├── panel.js       # keamanan akses panel
│   │   ├── kredensial.js  # kredensial OAuth per channel (terenkripsi)
│   │   ├── aset.js        # pustaka aset (video & thumbnail per channel)
│   │   └── ...
│   ├── rute/              # jalur API
│   │   ├── web.js         # khusus versi web (masuk, unggah, konfigurasi)
│   │   └── ...
│   └── web/               # tampilan
│       ├── index.html
│       ├── favicon.svg
│       ├── css/
│       │   ├── studio.css     # gaya utama (terang + gelap)
│       │   ├── layar.css      # layar masuk & lisensi
│       │   └── sentuh.css     # kenyamanan sentuh di HP
│       └── js/
│           ├── studio.js        # mesin UI (sama dengan versi desktop)
│           └── web-tambahan.js  # tambahan versi web
└── data/                  # basis data (dibuat saat dijalankan, tidak ikut repo)
```

---

## Pengujian

```bash
bash uji/uji-gerbang.sh      # gerbang kata sandi (10 pemeriksaan)
bash uji/cek-kelas.sh        # kelas CSS yang dipakai ada semua
bash uji/cek-variabel.sh     # variabel CSS tidak ada yang salah nama
```

---

## Catatan keamanan

Berkas yang **tidak boleh** naik ke GitHub (sudah dijaga `.gitignore`):

- `config.json` — memuat kunci rahasia sesi
- `data/` — basis data
- `profiles/` — sesi login Google
- `unggahan/`, `live-assets/` — berkas besar

---

## Cara pasang di VPS (server)

> **Repo ini sudah bersih untuk dibagikan.** Yang ikut terunggah hanya **kode**
> (61 berkas, ±0,8 MB): `server.js`, `src/`, `alat/`, `dokumentasi/`, `uji/`.
> **Tidak ada** database, kata sandi, kredensial Google, atau data channel —
> semuanya tersimpan di server pemasang sendiri (lihat
> [Apa yang TIDAK ikut di repo](#apa-yang-tidak-ikut-di-repo)).

### 1. Prasyarat (sekali, di VPS yang masih kosong)

| Perangkat | Versi | Pasang |
|---|---|---|
| **Node.js** | 20 LTS atau lebih baru | tarball resmi dari nodejs.org (di VPS ini `apt` terlalu lambat) |
| **pm2** | terbaru | `npm install -g pm2` |
| **ffmpeg + ffprobe** | 6/7 | binaan statis (mis. `johnvansickle.com/ffmpeg`) — **keduanya** harus ada |
| **git** | terbaru | `apt install -y git` |

### 2. Ambil kode

```bash
# repo privat — minta diundang sebagai collaborator, atau pakai berkas ZIP
git clone <URL-REPO-ANDA> /root/ytmads-web        # URL dari pemilik repo
cd /root/ytmads-web
```

### 3. Pasang

```bash
bash alat/pasang-vps.sh --tunnel      # atau --tanpa-domain / --domain studio.anda.com
```

Skrip itu: `npm install --omit=dev` → buat `config.json` → nyalakan pm2 →
pasang autostart → **buka akses sesuai mode** → uji nyata.

<details>
<summary>Cara manual (kalau tidak memakai skrip)</summary>

```bash
npm install --omit=dev
node -e "require('./src/inti/panel').tulisKonfig({port:7620,host:'0.0.0.0',tema:'gelap',folderUnggahan:'unggahan'})"
node alat/sandi.js atur 'SANDI-PANEL-ANDA'     # WAJIB, lihat langkah 4
pm2 start ecosystem.config.js && pm2 save
pm2 startup systemd -u root --hp /root         # jalankan perintah yang dicetak
```
</details>

### 4. WAJIB: atur kata sandi panel

Pemasangan baru **belum bersandi** — panel terbuka bagi siapa pun yang tahu
alamatnya. Setel segera:

```bash
node alat/sandi.js atur 'SANDI-PANEL-ANDA'
node alat/sandi.js lihat        # cek status
```

Lupa sandi? `node alat/sandi.js buka` menghapusnya (panel terbuka lagi).

### 5. Kredensial Google milik pemasang sendiri

Kredensial Google **tidak** ikut di repo. Setiap pemasang membuat OAuth Client
ID + Secret sendiri di Google Cloud Console, lalu mengisinya di menu
**Setting → Kredensial OAuth**. Panduan: `dokumentasi/google-cloud-oauth.md`.

### 6. Server lisensi — atur bila Anda menerbitkan kunci

Alamat server lisensi **tidak ditanam di kode**. Kalau dibiarkan kosong,
aplikasi menerima kunci apa pun yang berformat benar
(`YTMA-XXXX-XXXX-XXXX-XXXX`) dengan masa 365 hari — jadi gerbang lisensi
**tidak berfungsi**. Aturlah bila Anda menjual/menerbitkan lisensi sendiri:

```bash
node alat/server-lisensi.js lihat                        # status + peringatan
node alat/server-lisensi.js atur https://lisensi.domainanda.com
node alat/server-lisensi.js uji                          # hubungi server sungguhan
node alat/server-lisensi.js hapus
```

Nilai disimpan sebagai `serverLisensi` di `config.json` (di luar repo).
Variabel lingkungan `YTMADS_LICENSE_SERVER` lebih diutamakan bila ada.
Kalau teman memakai aplikasi ini untuk dirinya sendiri, langkah ini boleh
dilewati — lisensi lokal akan otomatis aktif.

### Akses dari internet — tiga mode

Panel bisa dibuka dengan **tiga cara**. Pilih saat pemasangan:

| Mode | Cara pasang | Alamat | HTTPS |
|---|---|---|---|
| **Tanpa domain** | `bash alat/pasang-vps.sh --tanpa-domain` | `http://IP-VPS/` dan `http://IP-VPS.nip.io/` | ❌ |
| **Domain gratis** | `bash alat/pasang-vps.sh --tunnel` | `https://xxxx.trycloudflare.com/` | ✅ |
| **Domain sendiri** | `bash alat/pasang-vps.sh --domain studio.domainanda.com` | `https://studio.domainanda.com/` | ✅ |

Mode juga bisa diganti kapan saja **tanpa memasang ulang**:

```bash
bash alat/pasang-akses.sh ip                     # tanpa domain: http://IP
bash alat/pasang-akses.sh tunnel                 # domain gratis Cloudflare (HTTPS)
bash alat/pasang-akses.sh domain studio.domain.com
bash alat/pasang-akses.sh status                 # lihat mode yang aktif
```

> ⚠️ **Mode tanpa domain mengirim sandi panel lewat HTTP tanpa enkripsi.**
> Pakai hanya untuk uji coba / jaringan pribadi. Kalau panel dipakai orang lain,
> pilih `tunnel` (gratis, sudah HTTPS) atau `domain`.

Login Google (menu **Channel**) tetap berjalan di **semua** mode, karena
callback-nya menuju `http://localhost:<port bebas>` **di server**, bukan ke
alamat panel.

Panduan lengkap: ➡️ **[`dokumentasi/tanpa-domain.md`](dokumentasi/tanpa-domain.md)**
(tanpa domain & domain gratis) dan
**[`dokumentasi/pasang-domain.md`](dokumentasi/pasang-domain.md)**
(domain sendiri + HTTPS).

Cek mode yang sedang aktif:

```bash
bash alat/pasang-akses.sh status
```

**Catatan untuk VPS di belakang NAT** (IP publik ≠ IP lokal — biasanya
hanya port SSH yang diteruskan penyedia): port aplikasi tidak bisa dibuka
langsung dari internet. Untuk kasus itu pakai mode `tunnel` — tidak perlu
membuka port dan otomatis dapat HTTPS.

### Mengatur / memulihkan sandi panel

```bash
node alat/sandi.js lihat          # lihat status sandi
node alat/sandi.js atur <sandi>   # atur sandi baru
node alat/sandi.js hapus          # matikan gerbang (TIDAK disarankan)
```

Sesudah mengubah sandi, **selalu uji**: `/api/studio/license` harus balas **401**
tanpa sesi. Kalau balas 200, panel terbuka untuk umum — segera atur sandi.

---

## Apa yang TIDAK ikut di repo

Repo ini **hanya berisi kode**. Hasil audit berkas yang di-*track* git:

| Hal | Ada di repo? | Disimpan di mana |
|---|---|---|
| Kode program (`server.js`, `src/`, `alat/`, `uji/`, `dokumentasi/`) | ✅ ya — 61 berkas, ±0,8 MB | repo |
| `config.json` (sandi panel, garam, `rahasiaSesi`, port, tema) | ❌ tidak | server pemasang |
| Database `data/ytmads.sqlite` (channel, `oauth_tokens`, `oauth_credentials`, siaran, log, lisensi) | ❌ tidak | server pemasang |
| Kredensial Google (Client ID + Secret channel) | ❌ tidak | DB server pemasang, secret **terenkripsi** (`oauth_credentials`) |
| Profil browser, aset video, unggahan, berkas siaran, cache, log | ❌ tidak | server pemasang |
| `node_modules` | ❌ tidak | dipasang saat `npm install` |
| Alamat server lisensi (`serverLisensi`) | ❌ tidak | `config.json` server pemasang |

`.gitignore` menutup: `config.json`, `data/`, `profiles/`, `cache/`, `logs/`,
`*.sqlite`, `*.db`, `aset/`, `unggahan/`, `live-assets/`, `subtitle/`,
`keluaran/`, `output/`, `hasil/`, `.env`, `*.pem`, `*.key`, `.sandi*`,
`rahasia*`, `node_modules/`, `__pycache__/`.

Pemindaian isi berkas yang ter-*track* (token bot Telegram, kunci `AIza…`,
`GOCSPX-…`, stream key `rtmp://a.rtmp.youtube.com/live2/…`, `SB-Mid-…`,
refresh token `1//…`, token GitHub) → **0 temuan**.

### Checklist sebelum dibagikan ke orang lain

1. `git status` bersih, tidak ada berkas rahasia ter-*track*.
2. Pemindaian rahasia = 0.
3. Penerima **wajib** menjalankan `node alat/sandi.js atur '<sandi>'` sesudah
   memasang (pemasangan baru belum bersandi).
4. Penerima membuat **kredensial Google sendiri** di menu Setting → Kredensial
   OAuth. Kredensial Anda tidak ikut, jadi channel Anda tidak bisa dipakai orang
   lain dari salinan ini.
5. **Tentukan aturan lisensi.** Bila Anda ingin salinan itu tetap butuh kunci
   dari Anda, pastikan penerima mengatur server lisensi
   (`node alat/server-lisensi.js atur <alamat>`). Bila dibiarkan kosong,
   aplikasi menerima kunci apa pun yang berformat benar — penerima bisa
   memakainya tanpa kunci dari Anda.
6. Untuk data channel, salin `data/` **secara terpisah** (bukan lewat git) bila
   memang ingin memindahkan isi instalasi.


## Fixed V10 — credential owner tunggal
Satu credential hanya memiliki satu owner channel; UI memilih satu channel via select, migrasi membersihkan konflik lama, dan cache UI dibump ke v10.
