# Panduan Kredensial Google Cloud (OAuth) — YTmads Studio Web

Dokumen ini menjelaskan **apa saja yang harus dikonfigurasi di Google Cloud
Console**, **scope yang perlu dimasukkan**, **cara memasangnya di aplikasi**,
dan **cara membuat kredensialnya awet (tidak mati tiap 7 hari)**.

Semua isi dokumen ini disesuaikan dengan kode yang benar-benar dipakai
aplikasi (`src/inti/youtube.js`, `src/inti/kredensial.js`,
`src/inti/oauth-headless.js`, `src/rute/index.js`).

---

## 0. Ringkasan: fitur mana butuh kredensial apa

| Fitur | Butuh kredensial Google Cloud? | Jenis |
|---|---|---|
| **Channel** — Login Google, unggah video, siaran langsung 24/7, set thumbnail, analitik | **Ya** | OAuth Client ID + Client Secret (**tipe: Desktop app**) |
| **Aset** — unduh video & thumbnail dari Google Drive | **Tidak** | cukup tautan Drive di-share "Anyone with the link" |
| **Live** — siaran langsung ke YouTube | **Ya** | memakai kredensial yang sama dengan Channel |
| Drive **pribadi** (berkas tidak publik) | Belum didukung | perlu Service Account (opsional, lihat Bagian 5) |

Jadi: **satu kredensial OAuth (Desktop app) cukup untuk seluruh fitur YouTube.**
Menu **Aset/Drive tidak perlu kredensial apa pun.**

---

## 1. Yang dikonfigurasi di Google Cloud Console (langkah demi langkah)

Buka <https://console.cloud.google.com/> dan login dengan akun Google Anda.

### 1.1 Buat project

1. Klik pemilih project di kiri atas → **New Project**
2. Nama bebas, contoh: `YTmads-1` → **Create**
3. Pastikan project itu yang aktif di pemilih project

> **Penting soal kuota:** kuota YouTube Data API dihitung **per project**
> (10.000 unit/hari), bukan per channel. `videos.insert` (unggah) berbiaya
> **1.600 unit** → satu project hanya cukup untuk **± 6 unggahan/hari**.
> Kalau butuh lebih, buat **beberapa project** (`YTmads-1`, `YTmads-2`, …),
> masing-masing dengan kredensialnya sendiri, lalu daftarkan semuanya di
> menu **Setting → Kredensial OAuth**. Aplikasi otomatis memakai kredensial
> yang masih punya sisa kuota.

### 1.2 Aktifkan API

Menu **APIs & Services → Library**, cari dan klik **Enable** untuk:

| API | Wajib? | Untuk apa |
|---|---|---|
| **YouTube Data API v3** | **WAJIB** | login channel, unggah, live, thumbnail |
| **YouTube Analytics API** | untuk menu **Analytic** | tarik data penayangan |
| Google Drive API | tidak | hanya kalau nanti pakai Drive privat |

### 1.3 Konfigurasi OAuth consent screen

Menu **APIs & Services → OAuth consent screen**

1. **User Type**
   - **External** — untuk akun Gmail biasa (paling umum)
   - **Internal** — hanya bila akun Anda di Google Workspace. Keuntungan:
     **refresh token tidak pernah kedaluwarsa** dan **tanpa verifikasi**
2. Isi **App name** (contoh `YTmads Studio`), **User support email**,
   **Developer contact information** (email Anda)
3. Halaman **Scopes** → **Add or remove scopes** → tempel 5 scope di
   **Bagian 3** satu per satu (kolom "Manually add scopes")
4. Halaman **Test users** → **Add users** → masukkan **semua email Google
   channel** Anda (lihat **Bagian 1.3.1** di bawah — wajib diisi!)
5. **Save and continue** sampai selesai

#### 1.3.1 Test users — diisi email apa? (WAJIB saat masih Testing)

**Ya, wajib diisi.** Selama status consent screen masih **Testing**, Google
hanya mengizinkan login dari email yang terdaftar di daftar **Test users**.
Email lain akan gagal dengan `Error 403: access_denied`.

**Yang diisi = email Google pemilik channel YouTube yang mau dikelola** —
persis email yang nanti Anda pakai untuk menekan tombol login Google di menu
**Channel**. Contoh:

| Yang mau dikelola | Email yang dimasukkan ke Test users |
|---|---|
| Channel A (Gmail pribadi) | `namachannela@gmail.com` |
| Channel B (Gmail lain) | `namachannelb@gmail.com` |
| Channel C (Google Workspace) | `admin@perusahaananda.com` |

Aturan & catatan penting:

- **Boleh banyak email** — maksimal **100 test user** per project. Kalau
  punya 5 channel, daftarkan kelima emailnya sekaligus.
- **Harus email Google asli** (Gmail atau Google Workspace) — bukan email
  domain biasa yang belum terhubung Google (mis. email cPanel/ hosting).
- **Harus akun pemilik/anggota channel.** Bila channel dikelola lewat
  "Brand Account" (channel dengan nama berbeda dari akun Google), pakai email
  akun Google yang punya **akses ke channel itu** di YouTube Studio.
- **Tambahkan sebelum login**, bukan sesudah. Kalau sudah muncul
  `access_denied`, tambahkan email di Test users lalu **login ulang** dari
  panel (tidak perlu bikin kredensial baru).
- Email yang sama **tidak perlu** didaftarkan lagi setelah Anda
  **Publish app → In production** (daftar Test users jadi tidak dipakai lagi,
  siapa pun boleh login).
- Perubahan daftar Test users **langsung berlaku** (tidak perlu tunggu).
- Di layar izin akan muncul catatan *"This app is in testing"* — normal.
  Klik **Continue** lalu centang izin → selesai.

> **Ringkasnya:** isi Test users dengan email Google channel Anda
> (boleh beberapa sekaligus, maks 100). Ini yang membuat tombol login Google
> di menu **Channel** berhasil saat app masih Testing.

#### 1.3.2 Bila login gagal saat Testing

| Gejala | Penyebab & solusi |
|---|---|
| `Error 403: access_denied` | Email yang dipakai login **tidak ada** di Test users → tambahkan (Bagian 1.3.1), lalu login ulang |
| Layar *"Google hasn't verified this app"* | Normal untuk app yang belum diverifikasi → **Advanced → Go to YTmads Studio (unsafe)**. Ini aman karena app milik Anda sendiri |
| Login sukses tapi channel tidak muncul | Akun Google itu tidak punya akses ke channel YouTube mana pun → pakai email pemilik channel |
| Channel minta login ulang tiap ± 7 hari | Consent screen masih **Testing** → publish ke *In production* (Bagian 4) |

### 1.4 Buat OAuth Client ID

Menu **APIs & Services → Credentials → + Create credentials → OAuth client ID**

Tipe yang dipilih **tergantung cara Anda memakai YTmads**:

| Cara pakai | Tipe client | Kenapa |
|---|---|---|
| **Panel web** (di VPS/domain, dibuka dari browser PC) | **`Web application`** — disarankan | Google kembali ke `https://<domain-panel>/oauth2callback` → login selesai **otomatis**, tanpa salin-tempel |
| **Aplikasi portabel** (dijalankan di PC yang ada Chrome) | **`Desktop app`** | Menangkap kode di `http://localhost:<port acak>` |

**A. Panel web — tipe `Web application` (disarankan)**

1. **Application type: `Web application`**, nama bebas, mis. `YTmads Studio Web`
2. Bagian **Authorized redirect URIs** → **Add URI** → isi **persis**:
   `https://<domain-panel-anda>/oauth2callback`
   Contoh: `https://studio.domainanda.com/oauth2callback`
3. **Create** → catat **Client ID** + **Client Secret**

> Harus sama persis — termasuk `https://`, tanpa garis miring di akhir,
> tanpa spasi. Kalau beda sedikit → **`Error 400: redirect_uri_mismatch`**.
>
> Belum mau bikin client tipe Web application? Panel web juga bisa memakai
> client tipe `Desktop app` lewat mode **Salin-tempel** (Bagian 2.1).

**B. Aplikasi portabel — tipe `Desktop app`**

1. **Application type: `Desktop app`**, nama bebas, mis. `YTmads Desktop Client`
2. Kolom redirect URI **boleh dikosongkan** (Google otomatis mengizinkan
   `http://localhost:<port apa pun>`)
3. **Create** → catat **Client ID** + **Client Secret**

> **Catatan untuk tipe `Desktop app`** (aplikasi portabel): aplikasi
> menangkap kode otorisasi Google di `http://localhost:<port bebas>` (port
> dipilih otomatis — lihat `findAvailablePort()` di `src/rute/index.js`).
> Google mengizinkan **port bebas pada alamat loopback** untuk tipe ini.
> Kalau console memaksa mengisi daftar redirect URI, isi
> `http://localhost` dan `http://localhost:8099/oauth2callback`.

#### Isian kolom "Authorized redirect URIs"

| Tipe client | Yang diisi di kolom redirect URI |
|---|---|
| **Web application** (panel web — disarankan) | **Wajib, harus sama persis**: `https://<domain-panel-anda>/oauth2callback` |
| **Desktop app** (aplikasi portabel) | **Boleh dikosongkan** — Google otomatis mengizinkan `http://localhost:<port apa pun>` |

> Ringkasnya: **panel web → pakai `Web application` + isi redirect URI
> `https://<domain>/oauth2callback`.** Aplikasi portabel → `Desktop app`,
> kolom redirect URI boleh kosong.

### 1.5 Isian "Branding" / App information (wajib saat mau publish)

Saat menekan **Publish app**, Google meminta kelengkapan *branding*.
Isi seperti ini (ganti `domainanda.com` dengan domain Anda sendiri — boleh
domain berbayar, domain gratis Cloudflare Tunnel, atau alamat lain yang Anda
pakai):

| Kolom di Google Cloud | Isi |
|---|---|
| **App name** | `YTmads Studio` (nama yang tampil di layar izin) |
| **User support email** | email Anda |
| **App logo** | opsional — PNG persegi, disarankan 120×120 px |
| **Application home page** | `https://studio.domainanda.com/beranda.html` |
| **Application privacy policy link** | `https://studio.domainanda.com/privasi.html` |
| **Application terms of service link** | `https://studio.domainanda.com/syarat.html` |
| **Authorized domains** | `domainanda.com` (domain dari link di atas) |
| **Developer contact information** | email Anda |

> **Setiap pemasang memakai domainnya sendiri.** Keempat nilai itu tidak
> ikut di repo — dihitung dari alamat panel masing-masing. Jalankan:
>
> ```bash
> bash alat/info-oauth.sh
> ```
>
> Skrip itu mencetak keempat baris di atas siap-tempel untuk domain Anda,
> sekaligus menguji halamannya benar-benar bisa dibuka tanpa login.

#### 1.5.1 Kalau aplikasi dibagikan ke orang lain

Keempat isian itu **milik proyek Google Cloud masing-masing pemasang**, bukan
milik aplikasi — jadi tidak ada yang ikut terbawa saat repo dibagikan:

| Keadaan pemasang | Yang perlu diisi |
|---|---|
| Masih **Testing** (paling gampang) | Isian branding **tidak diminta sama sekali**. Cukup tipe client `Desktop app` + email Google-nya di **Test users**. |
| Mau **Publish app** | Isi branding dengan **domain sendiri** — jalankan `bash alat/info-oauth.sh` untuk mencetak nilainya. |
| Belum punya domain (mode IP / `nip.io` / tunnel) | **Jangan** publish; tetap di Testing. Alamat IP, `nip.io`, dan `trycloudflare.com` tidak bisa dipakai sebagai *Authorized domains*. |

> **Authorized domains menuntut bukti kepemilikan.** Google hanya menerima
> domain yang sudah diverifikasi (lewat Search Console) oleh akun pemasang.
> Karena itu domain milik orang lain **tidak bisa** ditempel di kolom itu —
> Google menolaknya. Jadi tidak ada risiko "menumpang" situs pemilik produk.
>
> Halaman `/beranda.html`, `/privasi.html`, dan `/syarat.html` **sudah ikut di
> repo**, jadi setiap pemasang otomatis menyajikan halamannya sendiri di
> domainnya sendiri — tidak perlu bikin dari nol dan tidak menunjuk ke situs
> siapa pun.

> ⚠️ **Jangan isi home page dengan `https://domain-anda/` saja** (tanpa
> `/beranda.html`) bila halaman akar itu berupa **layar login**. Google
> membuka link tersebut tanpa login; halaman yang meminta sandi akan
> dianggap tidak dapat diakses dan membuat peninjauan/publish gagal.
> Gunakan `/beranda.html` yang memang publik.

**Halaman beranda, privacy & terms sudah disediakan aplikasi** — tidak perlu
bikin dari nol:

- `https://<domain-anda>/beranda.html` → Beranda publik (isi kolom *home page*)
- `https://<domain-anda>/privasi.html` → Kebijakan Privasi (sudah memuat
  pernyataan penggunaan **YouTube API Services** + tautan Ketentuan Layanan
  YouTube & Kebijakan Privasi Google, seperti yang disyaratkan Google)
- `https://<domain-anda>/syarat.html` → Ketentuan Layanan

> Ganti dulu `studio.domainanda.com` dengan domain panel Anda, lalu **buka
> kedua link itu di browser dan pastikan tampil (HTTP 200)** sebelum
> menempelkannya ke Google Cloud — link yang tidak bisa dibuka akan membuat
> proses publish gagal/tertunda.
>
> Bila Anda belum punya domain panel, selesaikan dulu
> [`pasang-domain.md`](pasang-domain.md) — memang **wajib** pakai domain.
>
> **Domain harus milik Anda &amp; bisa diverifikasi.** Saat proses verifikasi
> (bila diminta), Google meminta bukti kepemilikan domain lewat
> [Google Search Console](https://search.google.com/search-console) → tambahkan
> properti domain → verifikasi (mis. lewat DNS TXT Cloudflare). Selama
> aplikasi masih tahap *Testing* dan hanya dipakai email Anda sendiri,
> verifikasi ini biasanya belum diminta.

#### Ringkasan jawaban "Provide users a link to your home page"

Isi dengan **beranda publik** aplikasi, **bukan** alamat panel yang bersandi:

```
https://studio.domainanda.com/beranda.html    ← pola umum
https://<domain-anda>/beranda.html            ← domain Anda sendiri
```

Alasan: Google membuka link ini **tanpa login**. Alamat akar (`/`) menampilkan
layar sandi panel → dianggap tidak dapat diakses. `/beranda.html` berisi
penjelasan aplikasi + tautan Privacy & Terms, dan bisa dibuka siapa saja.

### 1.6 (Opsional) Unduh berkas JSON

Di daftar **OAuth 2.0 Client IDs** ada tombol **Download JSON**
(`client_secret_xxxx.json`). Isinya `client_id` + `client_secret` yang sama
dengan yang tampil di layar. **Simpan di PC Anda saja — jangan di-commit ke
GitHub** (lihat Bagian 6).

---

## 2. Memasang kredensial di aplikasi

1. Buka panel YTmads → menu **Setting** → bagian **Kredensial OAuth**
2. Klik **Tambah Kredensial** → isi:
   - **Label** — nama bebas (contoh `Proyek A`)
   - **Client ID** — dari langkah 1.4 (`xxxxx.apps.googleusercontent.com`)
   - **Client Secret** — dari langkah 1.4 (`GOCSPX-…`)
   - centang **Aktifkan kredensial ini**
3. **Simpan** → di daftar akan tampil label, Client ID, dan sisa kuota realtime
4. Buka menu **Channel** → **Tambah Channel** → isi nama + email Google →
   **Login Google** → pilih akun → **Izinkan**

**Satu kredensial bisa dipakai banyak channel** (aplikasi memilih otomatis
kredensial aktif yang masih punya sisa kuota). Channel boleh juga punya
kredensial sendiri bila diisi per-channel.

Di mana rahasianya disimpan: **terenkripsi AES** di database lokal
`data/ytmads.sqlite` (tabel `oauth_credentials`) — **tidak** pernah dikirim
ke mana pun dan **tidak** naik ke GitHub (sudah ditutup `.gitignore`).

### 2.1 Alur "Login Google" di panel web (server TIDAK membuka browser)

**Kenapa penting:** aplikasi ini bisa dipasang di **VPS tanpa Chrome**.
Versi lama mencoba membuka halaman izin Google **di komputer server**,
sehingga di VPS selalu gagal dengan log:

```
error oauth  Gagal buka profil <nama-channel>: Chrome/Edge/Brave
             tidak ditemukan di komputer ini — pakai browser sistem
```

Sejak versi **1.1.4** server **tidak membuka browser apa pun**. Yang terjadi:

1. Server hanya **menyiapkan URL izin Google** (tanpa membuka apa pun).
2. Panel menampilkan jendela login → Anda klik **Buka Halaman Izin Google**
   → tab baru terbuka **di browser Anda sendiri**, sehingga **akun Google
   yang sudah login di browser itu langsung terpakai** (tidak login ulang).
3. Kode otorisasi kembali ke server lewat salah satu dari **dua mode**:

| Mode | Cocok untuk tipe client | Yang terjadi setelah Anda klik **Izinkan** |
|---|---|---|
| **Otomatis** (disarankan) | `Web application` | Google kembali ke `https://<domain>/oauth2callback` → jendela di panel **menutup sendiri** dan channel langsung tersambung |
| **Salin-tempel** | `Desktop app` (yang sudah ada) | Tab menampilkan *"This site can't be reached / localhost menolak koneksi"* — **ini normal**. **Salin seluruh alamat di address bar**, tempel di kolom bawah jendela login panel, klik **Selesaikan login** |

> **Bingung harus pilih mana?** Kalau muncul
> **`Error 400: redirect_uri_mismatch`** di tab Google, berarti client Anda
> bertipe `Desktop app` → ganti pilihan **Mode login** di jendela panel ke
> **Salin-tempel**, lalu ulangi. Tidak perlu bikin kredensial baru.

Catatan keamanan rute `/oauth2callback`: halaman ini **publik** (tidak
meminta sandi panel) karena Google tidak bisa mengirim cookie panel. Yang
diterimanya hanya `code` + `state` acak 128-bit, berlaku **15 menit**,
sekali pakai, dan hanya bisa dipakai oleh sesi login yang sedang menunggu.
Jalur `/api/…` tetap **wajib sandi panel** seperti biasa.

---

## 3. Scope yang perlu dimasukkan

Tempel **satu per satu** di halaman *Scopes* pada OAuth consent screen:

| Scope | Dipakai untuk |
|---|---|
| `https://www.googleapis.com/auth/youtube.readonly` | baca info channel, daftar video, statistik |
| `https://www.googleapis.com/auth/youtube` | kelola channel (playlist, metadata video) |
| `https://www.googleapis.com/auth/youtube.force-ssl` | **set thumbnail**, komentar, operasi tulis lanjutan |
| `https://www.googleapis.com/auth/youtube.upload` | **unggah video** |
| `https://www.googleapis.com/auth/yt-analytics.readonly` | menu **Analytic** (data penayangan) |

Daftar ini persis sama dengan yang diminta kode saat login
(`src/inti/youtube.js`, fungsi `getAuthUrl`), dan login memakai
`access_type=offline` + `prompt=consent` supaya **refresh token** selalu
diterbitkan.

**Boleh dikurangi** sesuai kebutuhan (semakin sedikit scope = risiko &
persyaratan verifikasi semakin ringan):

| Kebutuhan | Scope minimal |
|---|---|
| Hanya unggah video | `youtube.upload` + `youtube.readonly` |
| Unggah + thumbnail + live | + `youtube`, `youtube.force-ssl` |
| Semua fitur + Analytic | kelima scope di atas |

> Jangan menambah scope `openid` / `userinfo.email` — aplikasi mengambil
> identitas channel dari YouTube API, bukan dari profil Google.

---

## 4. Supaya kredensial awet (tidak mati tiap 7 hari)

### 4.0 Publish langsung, atau isi Test users dulu?

**Jawaban singkat: boleh langsung publish — Test users tidak wajib** bila
Anda memang akan publish. Tapi urutan paling aman:

| Pilihan | Langkah | Hasil |
|---|---|---|
| **A. Uji dulu, baru publish** ⭐ disarankan | isi **Test users** → login Google di menu Channel → pastikan channel muncul & uji jalan → baru **Publish app** | Terbukti kredensialnya benar sebelum dikunci permanen |
| **B. Langsung publish** | lengkapi **branding** → **Publish app** → login Google | Lebih cepat; Test users dilewati |

**Kenapa A lebih aman:** selama masih *Testing*, semua perubahan (scope,
Test users, kredensial) **langsung berlaku** dan mudah dibongkar. Kalau Anda
publish lebih dulu lalu ternyata ada masalah (scope kurang, akun bukan
pemilik channel, kuota habis), perbaikannya jadi lebih ribet karena status
sudah *In production*.

**Isi Test users itu cuma 2 menit dan tidak ada ruginya** — setelah publish,
daftar itu otomatis tidak dipakai lagi dan tidak mengganggu apa pun.

#### Kalau memilih B (langsung publish)

1. **Branding WAJIB lengkap dulu** (Bagian 1.5: home page, privacy, terms,
   authorized domains) — tanpa itu tombol **Publish app** akan ditolak
2. Klik **Publish app** → **Confirm**
3. Test users otomatis tidak dipakai lagi (siapa pun boleh login)
4. Muncul layar **"Google hasn't verified this app"** → **Advanced → Go to
   YTmads Studio (unsafe)** — normal, aman untuk app milik sendiri
5. Status bisa tertulis **"In production"** tetapi masih **"Needs
   verification"** (karena scope sensitif) — **tetap bisa dipakai** untuk
   pemakaian pribadi, batas **100 akun**
6. **Login Google sekali** di setiap channel supaya dapat refresh token baru
   yang awet

> **Catatan penting:** publishing status dan verifikasi adalah **dua hal
> berbeda**. Anda **tidak perlu** menunggu/menyelesaikan verifikasi Google
> untuk memakai sendiri — cukup pastikan status sudah *In production*.

### Masalahnya

Selama **OAuth consent screen masih berstatus "Testing"**, Google membuat
**refresh token kedaluwarsa setelah 7 hari**. Akibatnya channel harus login
ulang tiap minggu — kalau tidak, unggah & live gagal.

### Cara mengatasi (pilih salah satu)

**Cara A — Publish ke "In production" (paling praktis)**

0. **Lengkapi dulu isian branding** (nama app, home page, privacy policy,
   terms of service, authorized domains) — lihat **Bagian 1.5** di atas.
   Tanpa ini, tombol publish akan menolak/menunda. Aplikasi sudah
   menyediakan halaman `/privasi.html` dan `/syarat.html` untuk dipakai
   sebagai link.
1. **APIs & Services → OAuth consent screen**
2. Klik **Publish app** → **Confirm**
3. Status berubah **Testing → In production**
4. Login ulang Google **sekali** di setiap channel (supaya dapat refresh
   token baru yang awet)

Setelah *In production*, saat login akan muncul layar
**"Google hasn't verified this app"**:

> Klik **Advanced** → **Go to YTmads Studio (unsafe)**

Ini normal dan **aman** karena aplikasi milik Anda sendiri. Setelah itu
refresh token **tidak lagi kedaluwarsa** (kecuali salah satu hal di daftar
bawah terjadi).

**Cara B — User Type "Internal" (kalau pakai Google Workspace)**

Di langkah 1.3 pilih **Internal**. Refresh token **tidak pernah
kedaluwarsa**, **tanpa verifikasi**, tanpa layar peringatan. Hanya bisa
dipakai akun di domain Workspace Anda.

### Perlu verifikasi Google? (untuk pemakaian pribadi: TIDAK)

Scope YouTube yang dipakai tergolong **sensitive**, dan
`yt-analytics.readonly` tergolong **restricted**. Verifikasi resmi untuk
scope restricted memerlukan **security assessment berbayar** — tidak
sebanding untuk alat pribadi. **Biarkan aplikasi tanpa verifikasi**; tetap
*In production* sudah cukup agar token awet. Batasnya: maksimal **100 akun**
per aplikasi (cukup jauh untuk pemakaian pribadi).

### Hal lain yang bisa mematikan refresh token (hindari)

- Login Google dari **lebih dari 50 akun berbeda** memakai satu Client ID →
  token terlama dicabut otomatis
- **Ganti kata sandi** akun Google → token dicabut
- **Cabut akses** aplikasi di <https://myaccount.google.com/permissions>
- **Tidak dipakai ± 6 bulan** → token kedaluwarsa sendiri
- **Mengganti Client ID** (buat kredensial baru) → channel wajib login ulang
- Membuat Client ID baru lalu mengeditnya di menu Kredensial: **aman**
  (Client Secret boleh dikosongkan saat mengubah = tidak diubah)

### Ringkas: pengaturan yang paling awet

| Pengaturan | Pilih |
|---|---|
| Application type | **Desktop app** |
| User type | External (atau **Internal** bila Workspace) |
| Publishing status | **In production** |
| Verifikasi | tidak perlu (lewati layar peringatan) |
| Jumlah kredensial | 1 per project; tambah project untuk menambah kuota |

---

## 5. Google Drive (menu Aset) — kenapa TIDAK butuh kredensial

Menu **Aset** mengunduh video & thumbnail dari Google Drive **tanpa
kredensial apa pun**. Cara kerjanya (lihat `src/inti/gdrive.js`):

- Daftar isi folder dibaca dari halaman publik
  `drive.google.com/embeddedfolderview` — bisa dibaca siapa saja selama
  folder di-share
- Unduhan berkas lewat `drive.usercontent.google.com/download` (termasuk
  berkas > 100 MB beserta token konfirmasi virus-scan)

**Syarat satu-satunya:** folder/berkas Drive di-share
**"Anyone with the link"** (Klik kanan → Share → General access →
*Anyone with the link*).

Kalau nanti ingin mengunduh **berkas Drive pribadi**, pilihannya adalah
**Service Account**:

1. **IAM & Admin → Service Accounts → Create service account**
2. Buat **key JSON** untuk service account itu
3. Di Google Drive, **share folder** ke alamat email service account
   (`xxx@xxx.iam.gserviceaccount.com`) sebagai Viewer
4. Service account memakai scope
   `https://www.googleapis.com/auth/drive.readonly` dan **tidak punya
   refresh token** — jadi **paling awet** (tidak pernah kedaluwarsa)

Fitur ini **belum ada di aplikasi** — saat ini cukup pakai tautan publik.

---

## 6. Keamanan — yang TIDAK boleh naik ke GitHub

Sudah ditutup `.gitignore`, tetapi pastikan tetap begitu:

- `client_secret_*.json` (berkas unduhan Google) → simpan di PC/VPS saja
- `data/ytmads.sqlite` — berisi kredensial terenkripsi + **refresh token**
- `config.json` — kunci sesi panel
- `profiles/` — sesi login Chrome

Kalau Client Secret di VPS, amankan berkasnya:

```bash
chmod 600 /path/ke/client_secret.json
```

Bila Client Secret **terlanjur bocor**, buka **Credentials** di Google Cloud
→ klik Client ID → **Reset secret** → perbarui di menu
**Setting → Kredensial OAuth** (biarkan kolom secret diisi nilai baru).

---

## 7. Troubleshooting

| Gejala | Sebab & solusi |
|---|---|
| `Error 403: access_denied` saat login | email belum terdaftar di **Test users** (konsent screen masih Testing) → tambahkan, atau publish ke *In production* |
| `Error 400: redirect_uri_mismatch` | Panel web: client bertipe **Desktop app** tapi mode **Otomatis** dipilih → ganti **Mode login** ke **Salin-tempel**; atau pakai client tipe `Web application` dengan redirect URI persis `https://<domain>/oauth2callback` (Bagian 1.4). Aplikasi portabel: client harus tipe **Desktop app** |
| Log `Gagal buka profil <nama>: Chrome/Edge/Brave tidak ditemukan…` | versi lama mencoba membuka browser **di server** — VPS tidak punya Chrome. Diperbaiki sejak **1.1.4** (Bagian 2.1): perbarui aplikasi, lalu ulangi login |
| Jendela login menggantung "Menunggu…" | tab Google belum disetujui, atau mode tidak cocok dengan tipe client → cek `redirect_uri_mismatch` (baris di atas) |
| Channel minta login ulang tiap ± 7 hari | consent screen masih **Testing** → **Publish app** (Bagian 4), lalu login ulang sekali |
| `Izin ditolak YouTube (HTTP 403)` saat set thumbnail | login ulang channel agar scope `youtube.force-ssl` ikut diminta |
| `quotaExceeded` saat unggah | kuota project habis (1.600 unit/unggah, 10.000/hari) → tunggu besok, atau tambah kredensial dari **project Google Cloud lain** |
| `Kuota Google Drive untuk berkas ini sedang penuh` | berkas Drive terlalu ramai diakses → buat salinan berkas di Drive Anda, atau pakai berkas lokal |
| `Berkas Google Drive tidak bisa diakses publik` | izin Drive belum "Anyone with the link" |
| Analytic kosong | **YouTube Analytics API** belum diaktifkan, atau scope `yt-analytics.readonly` tidak ikut disetujui saat login |

