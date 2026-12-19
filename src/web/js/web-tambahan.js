// ═══════════════════════════════════════════════════════════════
//  YTmads Studio WEB — lapisan tambahan di atas studio.js
//
//  studio.js adalah mesin UI yang sama dengan versi desktop (6 menu,
//  live streaming, analytic, log). Berkas ini menambahkan hal-hal yang
//  HANYA ada di versi web, tanpa menyentuh logika aslinya:
//
//    1. Gerbang kata sandi panel (layar masuk)
//    2. Mode terang / gelap (tersimpan di perangkat)
//    3. Laci menu untuk layar HP
//    4. Unggah video & sampul dari HP / PC
//    5. Tombol keluar
//
//  Dimuat SETELAH studio.js, jadi semua fungsi aslinya sudah siap.
// ═══════════════════════════════════════════════════════════════
(function () {
  'use strict';

  const el = (id) => document.getElementById(id);
  const API = location.origin + '/api';

  // ── Util kecil ────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function ukuranManusia(n) {
    n = Number(n || 0);
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB';
    if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return n + ' B';
  }
  async function apiWeb(path, opsi) {
    const r = await fetch(API + '/web' + path, {
      headers: { 'Content-Type': 'application/json' },
      ...(opsi || {})
    });
    let d = {};
    try { d = await r.json(); } catch (_) {}
    if (r.status === 401 && d.perluMasuk) { tampilkanMasuk(); throw new Error('Panel terkunci.'); }
    if (!r.ok || d.ok === false) throw new Error(d.error || ('HTTP ' + r.status));
    return d;
  }

  // ═══════════ 1. MODE TERANG / GELAP ═══════════
  function temaSekarang() {
    return document.documentElement.getAttribute('data-tema') || 'gelap';
  }
  function terapkanTema(t, simpanKeServer) {
    document.documentElement.setAttribute('data-tema', t);
    try { localStorage.setItem('ytmads-tema', t); } catch (_) {}
    const ikon = el('temaIkon'), teks = el('temaTeks');
    if (ikon) ikon.textContent = t === 'gelap' ? '☀' : '☾';
    if (teks) teks.textContent = t === 'gelap' ? 'Terang' : 'Gelap';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'gelap' ? '#0c0a0b' : '#f7f4f4');
    if (simpanKeServer) {
      apiWeb('/konfig', { method: 'POST', body: JSON.stringify({ tema: t }) }).catch(() => {});
    }
  }
  function pasangTema() {
    const b = el('temaBtn');
    if (!b) return;
    const t0 = temaSekarang();
    const ikon = el('temaIkon'), teks = el('temaTeks');
    if (ikon) ikon.textContent = t0 === 'gelap' ? '☀' : '☾';
    if (teks) teks.textContent = t0 === 'gelap' ? 'Terang' : 'Gelap';
    b.onclick = () => terapkanTema(temaSekarang() === 'gelap' ? 'terang' : 'gelap', true);
  }

  // ═══════════ 2. LACI MENU (layar HP) ═══════════
  function tutupLaci() {
    el('sidebar')?.classList.remove('terbuka');
    el('navLapis')?.classList.remove('tampak');
  }
  function bukaLaci() {
    el('sidebar')?.classList.add('terbuka');
    el('navLapis')?.classList.add('tampak');
  }
  function pasangLaci() {
    el('navBukaBtn')?.addEventListener('click', bukaLaci);
    el('navLapis')?.addEventListener('click', tutupLaci);
    // Tutup laci setiap kali menu dipilih
    document.querySelectorAll('#navUtama .nav-item').forEach(n => {
      n.addEventListener('click', () => { if (window.innerWidth <= 980) tutupLaci(); });
    });
    // Tombol "buka halaman" di dalam konten
    document.querySelectorAll('[data-buka-hal]').forEach(b => {
      b.addEventListener('click', () => {
        const target = document.querySelector(`#navUtama .nav-item[data-hal="${b.dataset.bukaHal}"]`);
        if (target) target.click();
      });
    });
  }

  // ═══════════ 3. UNGGAH BERKAS (HP / PC) ═══════════
  //  Berkas dikirim MENTAH ke /api/web/unggah?nama=…&jenis=…
  //  Memakai XMLHttpRequest supaya progres unggah bisa ditampilkan —
  //  video bisa berukuran GB, jadi indikator progres itu penting.
  function unggahBerkas(berkas, jenis, onProgres) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const cid = typeof window.ytmadsChannelLiveTerpilih === 'function' ? window.ytmadsChannelLiveTerpilih() : (document.getElementById('liveChannel')?.value || '');
      if (!cid) return reject(new Error('Pilih channel Live Streaming terlebih dahulu.'));
      const url = `${API}/web/unggah?nama=${encodeURIComponent(berkas.name)}&jenis=${jenis}&channelId=${encodeURIComponent(cid)}`;
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgres) onProgres(e.loaded, e.total);
      };
      xhr.onload = () => {
        let d = {};
        try { d = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status === 401 && d.perluMasuk) { tampilkanMasuk(); return reject(new Error('Panel terkunci.')); }
        if (xhr.status >= 200 && xhr.status < 300 && d.ok) return resolve(d);
        reject(new Error(d.error || ('HTTP ' + xhr.status)));
      };
      xhr.onerror = () => reject(new Error('Koneksi terputus saat mengunggah.'));
      xhr.send(berkas);
    });
  }

  // Daftar berkas video yang sudah diunggah (tersimpan di server)
  async function segarkanDaftarUnggahan() {
    const kotak = el('unggahDaftar');
    if (!kotak) return;
    try {
      const cid = typeof window.ytmadsChannelLiveTerpilih === 'function' ? window.ytmadsChannelLiveTerpilih() : (document.getElementById('liveChannel')?.value || '');
      if (!cid) { kotak.innerHTML = '<div class="kosong-kecil">Pilih channel terlebih dahulu.</div>'; return; }
      const d = await apiWeb('/unggahan?channelId=' + encodeURIComponent(cid));
      if (cid !== (window.ytmadsChannelLiveTerpilih?.() ?? cid)) return;
      if (!d.berkas.length) {
        kotak.innerHTML = `<div class="petunjuk">Folder channel: ${esc(d.folder || '')}</div><div class="kosong-kecil">Belum ada berkas untuk channel ini.</div>`;
        return;
      }
      kotak.innerHTML = `<div class="petunjuk">Folder channel: ${esc(d.folder || '')}</div>` + d.berkas.map(f => `
        <div class="unggah-item">
          <span class="unggah-nama" title="${esc(f.path)}">🎬 ${esc(f.nama)}</span>
          <span class="unggah-ukuran">${ukuranManusia(f.ukuran)}</span>
          <button class="btn btn-hantu btn-kecil" data-pakai="${esc(f.path)}">Pakai</button>
          <button class="btn btn-bahaya btn-kecil" data-hapus="${esc(f.nama)}">✕</button>
        </div>`).join('');
      kotak.querySelectorAll('[data-pakai]').forEach(b => {
        b.onclick = () => {
          const p = b.dataset.pakai;
          el('liveBerkas').value = p;
          if (!el('liveJudul').value) {
            el('liveJudul').value = p.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
          }
          // Pindah ke tab "Berkas Server" supaya terlihat berkasnya terpilih
          document.querySelector('#liveSumberTab .tab-mini-btn[data-sumber="server"]')?.click();
          pesan('Berkas dipakai: ' + p.split(/[\\/]/).pop(), 'ok');
        };
      });
      kotak.querySelectorAll('[data-hapus]').forEach(b => {
        b.onclick = async () => {
          try { await apiWeb('/unggahan/' + encodeURIComponent(b.dataset.hapus) + '?channelId=' + encodeURIComponent(cid), { method: 'DELETE' });
            segarkanDaftarUnggahan(); } catch (e) { pesan(e.message, 'galat'); }
        };
      });
    } catch (e) {
      kotak.innerHTML = `<div class="kosong-kecil">${esc(e.message)}</div>`;
    }
  }

  function pesan(teks, jenis) {
    const w = el('toastWadah');
    if (!w) return;
    const d = document.createElement('div');
    d.className = 'toast ' + (jenis || 'info');
    d.textContent = teks;
    w.appendChild(d);
    setTimeout(() => { d.classList.add('hilang'); setTimeout(() => d.remove(), 400); }, 4200);
  }

  function pasangUnggah() {
    const input = el('unggahInput'), tombol = el('unggahPilihBtn'), kotak = el('unggahKotak');
    if (input && tombol) {
      tombol.onclick = () => input.click();
      input.onchange = () => { prosesUnggahan([...input.files]); input.value = ''; };
    }
    // Tarik & lepas
    if (kotak) {
      ['dragenter', 'dragover'].forEach(ev => kotak.addEventListener(ev, e => {
        e.preventDefault(); kotak.classList.add('tarik');
      }));
      ['dragleave', 'drop'].forEach(ev => kotak.addEventListener(ev, e => {
        e.preventDefault(); kotak.classList.remove('tarik');
      }));
      kotak.addEventListener('drop', e => {
        const berkas = [...(e.dataTransfer?.files || [])];
        if (berkas.length) prosesUnggahan(berkas);
      });
    }
    segarkanDaftarUnggahan();
    window.addEventListener('ytmads:live-channel-changed', () => segarkanDaftarUnggahan());
  }

  async function prosesUnggahan(daftar) {
    if (!daftar.length) return;
    const cidStart = typeof window.ytmadsChannelLiveTerpilih === 'function' ? window.ytmadsChannelLiveTerpilih() : (document.getElementById('liveChannel')?.value || '');
    if (!cidStart) { pesan('Pilih channel terlebih dahulu.', 'galat'); return; }
    const prog = el('unggahProgres'), isi = el('unggahProgresIsi'), judul = el('unggahJudul');
    for (let i = 0; i < daftar.length; i++) {
      const b = daftar[i];
      const label = `(${i + 1}/${daftar.length}) ${b.name}`;
      if (prog) prog.classList.remove('sembunyi');
      const tampil = (persen, teks) => {
        if (isi) isi.style.width = persen + '%';
        if (judul) judul.textContent = teks;
      };
      tampil(0, `Mengunggah ${label}…`);
      try {
        const hasil = await unggahBerkas(b, 'video', (dikirim, total) => {
          const p = total ? Math.round(dikirim / total * 100) : 0;
          tampil(p, `Mengunggah ${label} — ${p}% (${ukuranManusia(dikirim)} / ${ukuranManusia(total)})`);
        });
        tampil(100, `Selesai: ${hasil.nama}`);
        // Pakai otomatis hanya bila channel belum berganti selama upload.
        const cidSekarang = typeof window.ytmadsChannelLiveTerpilih === 'function' ? window.ytmadsChannelLiveTerpilih() : (document.getElementById('liveChannel')?.value || '');
        if (cidSekarang === cidStart) {
          el('liveBerkas').value = hasil.path;
          if (!el('liveJudul').value) el('liveJudul').value = hasil.nama.replace(/\.[^.]+$/, '');
        }
        pesan('Berhasil diunggah ke folder channel: ' + hasil.nama, 'ok');
      } catch (e) {
        tampil(0, `Gagal: ${b.name}`);
        pesan('Gagal unggah ' + b.name + ': ' + e.message, 'galat');
      }
    }
    if (prog) setTimeout(() => prog.classList.add('sembunyi'), 2500);
    if (judul) judul.textContent = 'Tarik berkas ke sini, atau';
    segarkanDaftarUnggahan();
  }

  // ── Unggah gambar sampul ──────────────────────────────────────
  function pasangUnggahSampul() {
    const input = el('thumbUnggahInput'), tombol = el('thumbUnggahPilihBtn'),
      kotak = el('thumbUnggahKotak'), daftar = el('thumbUnggahDaftar');
    if (!input || !tombol) return;
    tombol.onclick = () => input.click();
    input.onchange = async () => {
      const berkas = input.files && input.files[0];
      input.value = '';
      if (!berkas) return;
      if (daftar) daftar.innerHTML = `<div class="unggah-item">Mengunggah ${esc(berkas.name)}…</div>`;
      try {
        const cidStart = typeof window.ytmadsChannelLiveTerpilih === 'function' ? window.ytmadsChannelLiveTerpilih() : (document.getElementById('liveChannel')?.value || '');
        if (!cidStart) throw new Error('Pilih channel Live Streaming terlebih dahulu.');
        const h = await unggahBerkas(berkas, 'gambar');
        const cidSekarang = typeof window.ytmadsChannelLiveTerpilih === 'function' ? window.ytmadsChannelLiveTerpilih() : (document.getElementById('liveChannel')?.value || '');
        // Simpan path di input hanya bila channel masih sama.
        // Jangan pindah tab — mode "Unggah Gambar" tetap aktif.
        if (cidSekarang === cidStart && el('thumbBerkas')) el('thumbBerkas').value = h.path;

        // Minta URL pratinjau dari server. Path file server tidak pernah
        // langsung ditempel ke browser; server memberi token sementara.
        let preview = '';
        try {
          const r = await fetch(API + '/studio/thumbnail/uji', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'single', berkas: h.path })
          });
          const d = await r.json();
          if (r.ok && d.ok && d.terpilih?.previewUrl) {
            preview = `<div class="thumb-preview-wrap"><img class="thumb-preview" src="${esc(d.terpilih.previewUrl)}" alt="Pratinjau thumbnail"></div>`;
          }
        } catch (_) {}

        if (daftar) daftar.innerHTML =
          preview +
          `<div class="unggah-item"><span class="unggah-nama">🖼 ${esc(h.nama)}</span>` +
          `<span class="unggah-ukuran">${ukuranManusia(h.ukuran)}</span></div>` +
          `<div class="petunjuk">Thumbnail sudah siap dipasang ke YouTube saat siaran mulai. Setelah LIVE dimulai, sistem akan memasang ulang agar YouTube tidak menggantinya dengan frame otomatis.</div>`;
        pesan('Sampul diunggah: ' + h.nama + ' — akan dipasang ke YouTube saat live', 'ok');
      } catch (e) {
        if (daftar) daftar.innerHTML = `<div class="kosong-kecil">${esc(e.message)}</div>`;
        pesan('Gagal unggah sampul: ' + e.message, 'galat');
      }
    };
    // Tarik & lepas untuk sampul
    if (kotak) {
      ['dragenter', 'dragover'].forEach(ev => kotak.addEventListener(ev, e => {
        e.preventDefault(); kotak.classList.add('tarik');
      }));
      ['dragleave', 'drop'].forEach(ev => kotak.addEventListener(ev, e => {
        e.preventDefault(); kotak.classList.remove('tarik');
      }));
      kotak.addEventListener('drop', e => {
        const f = e.dataTransfer?.files?.[0];
        if (f) { input.files = e.dataTransfer.files; input.onchange(); }
      });
    }
  }

  // ═══════════ 4. LAYAR MASUK ═══════════
  function tampilkanMasuk() {
    el('masukLayar')?.classList.remove('sembunyi');
    el('shell')?.classList.add('sembunyi');
    setTimeout(() => el('masukSandi')?.focus(), 120);
  }
  function sembunyikanMasuk() {
    el('masukLayar')?.classList.add('sembunyi');
    el('shell')?.classList.remove('sembunyi');
  }

  async function cobaMasuk() {
    const username = el('masukUsername')?.value.trim() || '';
    const sandi = el('masukSandi')?.value || '';
    const p = el('masukPesan');
    if (!username || !sandi) { if (p) p.textContent = 'Username dan password wajib diisi.'; return; }
    if (p) p.textContent = 'Checking…';
    try {
      await apiWeb('/masuk', { method: 'POST', body: JSON.stringify({ username, sandi }) });
      if (p) p.textContent = '';
      if (el('masukUsername')) el('masukUsername').value = '';
      if (el('masukSandi')) el('masukSandi').value = '';
      el('masukLayar')?.classList.add('sembunyi');
      document.documentElement.classList.remove('belum-siap');
      mulaiShell();
      // Setelah login, buka aplikasi langsung (tanpa lisensi).
      lanjutSetelahMasuk();
    } catch (e) {
      if (p) p.textContent = e.message;
      el('masukSandi')?.select();
    }
  }

  function pasangMasuk() {
    el('masukBtn')?.addEventListener('click', cobaMasuk);
    el('masukUsername')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') cobaMasuk(); });
    el('masukSandi')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') cobaMasuk(); });
  }

  // ═══════════ 5. PANEL SETELAN TAMBAHAN ═══════════
  //  studio.js menggambar menu Settings sendiri. Bagian ini menambah
  //  kartu "Tampilan" & "Keamanan Panel" — dikerjakan setelah Settings
  //  selesai digambar, jadi tidak menimpa isi aslinya.
  async function isiSetelanTambahan() {
    // ── Tampilan ──
    const tampil = el('setelanTampilan');
    if (tampil) {
      const t = temaSekarang();
      tampil.innerHTML = `
        <div class="setelan-baris">
          <div>
            <div class="setelan-judul">Mode warna</div>
            <div class="petunjuk">Terang cocok untuk siang, gelap untuk malam. Tersimpan di perangkat ini.</div>
          </div>
          <button class="btn btn-hantu btn-kecil" id="setelanTemaBtn">
            ${t === 'gelap' ? '☀ Ganti ke Terang' : '☾ Ganti ke Gelap'}
          </button>
        </div>
        <div class="setelan-baris">
          <div>
            <div class="setelan-judul">Kepadatan tampilan</div>
            <div class="petunjuk">Rapat = lebih banyak data terlihat sekaligus.</div>
          </div>
          <select class="input input-kecil" id="setelanPadat">
            <option value="nyaman">Nyaman</option>
            <option value="rapat">Rapat</option>
          </select>
        </div>`;
      el('setelanTemaBtn').onclick = () => {
        const baru = temaSekarang() === 'gelap' ? 'terang' : 'gelap';
        terapkanTema(baru, true);
        isiSetelanTambahan();
      };
      const padat = el('setelanPadat');
      try { padat.value = localStorage.getItem('ytmads-padat') || 'nyaman'; } catch (_) {}
      document.documentElement.setAttribute('data-padat', padat.value);
      padat.onchange = () => {
        document.documentElement.setAttribute('data-padat', padat.value);
        try { localStorage.setItem('ytmads-padat', padat.value); } catch (_) {}
      };
    }

    // ── Keamanan panel ──
    const aman = el('setelanKeamanan');
    if (aman) {
      let k = { adaSandi: false };
      try { k = await apiWeb('/konfig'); } catch (_) {}
      aman.innerHTML = `
        <div class="setelan-baris">
          <div>
            <div class="setelan-judul">Kata sandi panel</div>
            <div class="petunjuk">${k.adaSandi
              ? 'Panel terkunci. Hanya yang tahu sandi bisa membuka.'
              : 'Panel masih terbuka — siapa pun yang bisa menjangkau alamat ini dapat membukanya.'}</div>
          </div>
          <span class="status-pil"><span class="titik ${k.adaSandi ? 'titik-hijau' : 'titik-kuning'}"></span>
            <span class="status-teks">${k.adaSandi ? 'Aktif' : 'Belum diatur'}</span></span>
        </div>
        <div class="grup">
          <label>${k.adaSandi ? 'Kata sandi lama' : 'Kata sandi baru'}</label>
          <input type="password" class="input" id="sandiLama" placeholder="${k.adaSandi ? 'Kata sandi lama' : '(belum ada)'}"
                 ${k.adaSandi ? '' : 'style="display:none"'}>
          <label class="atas-1">Kata sandi baru</label>
          <input type="password" class="input" id="sandiBaru" placeholder="Minimal 5 karakter">
          <label class="atas-1">Ulangi kata sandi baru</label>
          <input type="password" class="input" id="sandiUlang" placeholder="Ulangi">
          <div class="baris-aksi atas-1">
            <button class="btn btn-utama btn-kecil" id="simpanSandiBtn">Simpan Kata Sandi</button>
            <button class="btn btn-hantu btn-kecil" id="keluarBtn">Keluar dari Panel</button>
          </div>
        </div>`;
      el('simpanSandiBtn').onclick = async () => {
        const lama = el('sandiLama')?.value || '';
        const baru = el('sandiBaru')?.value || '';
        const ulang = el('sandiUlang')?.value || '';
        if (baru.length < 5) return pesan('Kata sandi minimal 5 karakter.', 'galat');
        if (baru !== ulang) return pesan('Ulangan kata sandi tidak sama.', 'galat');
        try {
          await apiWeb('/sandi', { method: 'POST', body: JSON.stringify({ lama, baru }) });
          pesan('Kata sandi disimpan.', 'ok');
          isiSetelanTambahan();
        } catch (e) { pesan(e.message, 'galat'); }
      };
      el('keluarBtn').onclick = async () => {
        try { await apiWeb('/keluar', { method: 'POST', body: JSON.stringify({}) }); } catch (_) {}
        location.reload();
      };
    }

    // ── Informasi sistem + alamat jaringan ──
    const sis = el('setelanSistem');
    if (sis) {
      let d = null;
      try { d = await apiWeb('/info'); } catch (_) {}
      if (d) {
        const alamat = (d.alamat || []).map(a =>
          `<div class="setelan-baris"><div><div class="setelan-judul">${esc(a.url)}</div>
           <div class="petunjuk">lewat antarmuka ${esc(a.antarMuka)}</div></div>
           <button class="btn btn-hantu btn-kecil" data-salin="${esc(a.url)}">Salin</button></div>`).join('')
          || '<div class="kosong-kecil">Tidak ada alamat jaringan terdeteksi.</div>';
        sis.innerHTML = `
          <div class="setelan-baris">
            <div><div class="setelan-judul">Alamat untuk dibuka dari HP</div>
            <div class="petunjuk">Buka salah satu alamat ini di browser HP selama satu jaringan dengan server.</div></div>
          </div>
          ${alamat}
          <div class="setelan-baris">
            <div><div class="setelan-judul">Folder unggahan lama (Live memakai folder per channel)</div>
            <div class="petunjuk">${esc(d.folderUnggahan)}</div></div>
          </div>
          <div class="setelan-baris">
            <div><div class="setelan-judul">Ruang penyimpanan</div>
            <div class="petunjuk">${d.disk.bebas != null
              ? `${ukuranManusia(d.disk.bebas)} bebas dari ${ukuranManusia(d.disk.total)}`
              : 'tidak terbaca'}</div></div>
          </div>
          <div class="setelan-baris">
            <div><div class="setelan-judul">Lingkungan</div>
            <div class="petunjuk">${esc(d.platform)} · Node ${esc(d.node)} · port ${d.port}</div></div>
          </div>`;
        sis.querySelectorAll('[data-salin]').forEach(b => {
          b.onclick = () => {
            navigator.clipboard?.writeText(b.dataset.salin);
            pesan('Alamat disalin.', 'ok');
          };
        });
      }
    }
  }

  // ═══════════ MULAI ═══════════
  let shellMulai = false;

  // Setelah berhasil masuk, buka aplikasi tanpa aktivasi lisensi.
  function lanjutSetelahMasuk() {
    if (window.ytmadsStudio && window.ytmadsStudio.periksaLisensi) {
      window.ytmadsStudio.periksaLisensi();
    } else {
      // Jaring pengaman kalau studio.js belum sempat dimuat
      el('shell')?.classList.remove('sembunyi');
    }
    // Isi lencana jumlah aset di menu (halaman Aset dimuat saat dibuka)
    setTimeout(() => { muatAset(); }, 600);
  }

  function mulaiShell() {
    if (shellMulai) return;
    shellMulai = true;
    // Setelan tambahan (Tampilan & Keamanan Panel) digambar ulang setiap
    // kali menu Settings dibuka, karena studio.js menggambar ulang isinya.
    document.querySelector('#navUtama .nav-item[data-hal="setelan"]')
      ?.addEventListener('click', () => setTimeout(isiSetelanTambahan, 300));
    // Kalau sudah ada di halaman Settings (mis. setelah muat ulang), isi juga
    setTimeout(isiSetelanTambahan, 1200);
  }

  // ═══════════ 8. PUSTAKA ASET (video & thumbnail via Google Drive) ═══════════
  //  Berkas diunduh dari Google Drive ke server, disimpan rapi:
  //      <akar>/aset/<nama channel>/<nama berkas>
  //  Nama berkas BISA DIKUSTOM. Ada tombol unduh & hapus.
  const ASET = { data: null, idProgres: null, pengatur: null };

  function nilai(id) {
    const n = el(id);
    return n ? String(n.value || '').trim() : '';
  }

  function kartuKanalAset(k) {
    const baris = (k.berkas || []).map(b => {
      const ikon = b.jenis === 'video' ? '🎬' : (b.jenis === 'gambar' ? '🖼️' : '📄');
      const tautan = '/api/web/aset/unduh/' + encodeURIComponent(k.nama) + '/' + encodeURIComponent(b.nama);
      return `<div class="aset-baris">
        <span class="aset-ikon">${ikon}</span>
        <span class="aset-nama" title="${esc(b.nama)}">${esc(b.nama)}</span>
        <span class="aset-ukuran">${ukuranManusia(b.ukuran)}</span>
        <a class="btn btn-hantu" href="${tautan}" download>⬇ Unduh</a>
        <button class="btn btn-bahaya btn-hapus" data-hapus-berkas="${esc(b.nama)}" data-kanal="${esc(k.nama)}" title="Hapus berkas">🗑</button>
      </div>`;
    }).join('');
    return `<div class="aset-kanal">
      <div class="aset-kanal-kepala">
        <div class="aset-kanal-nama">📁 ${esc(k.nama)}<span>${k.jumlah} berkas · ${ukuranManusia(k.ukuran)}</span></div>
      <div class="aset-kanal-aksi">
          <button class="btn btn-hantu" data-pakai-kanal="${esc(k.nama)}">Pakai nama ini</button>
          <a class="btn btn-hantu" href="/api/web/aset/kanal/${encodeURIComponent(k.nama)}/zip">⬇ ZIP</a>
          <button class="btn btn-bahaya" data-hapus-kanal="${esc(k.nama)}">🗑 Hapus channel</button>
        </div>
      </div>
      <div class="aset-berkas">${baris || '<div class="petunjuk">Folder kosong.</div>'}</div>
    </div>`;
  }

  function gambarAset(d) {
    ASET.data = d;
    const teksAkar = el('asetAkarTeks');
    if (teksAkar) teksAkar.textContent = d.folder || '';
    const ringkas = el('asetRingkas');
    if (ringkas) ringkas.textContent = `${d.totalBerkas || 0} berkas · ${ukuranManusia(d.totalUkuran || 0)}`;
    const lencana = el('navAsetBadge');
    if (lencana) lencana.textContent = d.totalBerkas ? String(d.totalBerkas) : '';

    const kotak = el('asetDaftar');
    if (!kotak) return;
    const kanal = d.kanal || [];
    if (!kanal.length) {
      kotak.innerHTML = `<div class="kosong">
        <div class="kosong-ikon">🗂️</div>
        <div class="kosong-judul">Belum ada aset</div>
        <div class="kosong-teks">Isi <b>nama channel</b> dan <b>tautan Google Drive</b> di atas, lalu klik <b>Mulai Unduh</b>.
          Berkas akan tersimpan di folder <b>aset/&lt;nama channel&gt;/</b>.</div>
      </div>`;
      return;
    }
    kotak.innerHTML = kanal.map(kartuKanalAset).join('');

    kotak.querySelectorAll('[data-hapus-berkas]').forEach(b => {
      b.addEventListener('click', () => hapusBerkasAset(b));
    });
    kotak.querySelectorAll('[data-hapus-kanal]').forEach(b => {
      b.addEventListener('click', () => hapusKanalAset(b));
    });
    kotak.querySelectorAll('[data-pakai-kanal]').forEach(b => {
      b.addEventListener('click', () => {
        const inp = el('asetKanal');
        if (inp) { inp.value = b.dataset.pakaiKanal; inp.focus(); }
      });
    });
  }

  async function muatAset() {
    const kotak = el('asetDaftar');
    if (!kotak) return;
    if (!ASET.data) kotak.innerHTML = '<div class="petunjuk">Memuat pustaka aset…</div>';
    try {
      gambarAset(await apiWeb('/aset'));
    } catch (e) {
      kotak.innerHTML = `<div class="petunjuk">Gagal memuat: ${esc(e.message)}</div>`;
    }
  }

  function tampilkanProgresAset(tampil) {
    el('asetProgres')?.classList.toggle('sembunyi', !tampil);
    if (!tampil) {
      const isi = el('asetProgresIsi');
      if (isi) isi.style.width = '0%';
    }
  }

  function pantauProgresAset() {
    clearTimeout(ASET.pengatur);
    const lanjut = async () => {
      try {
        const p = await apiWeb('/aset/progres/' + encodeURIComponent(ASET.idProgres));
        const isi = el('asetProgresIsi');
        if (isi) isi.style.width = Math.max(0, Math.min(100, p.persen || 0)) + '%';
        const teks = el('asetProgresTeks');
        if (teks) teks.textContent = `${p.pesan || 'Bekerja…'} — ${p.persen || 0}%`;
        if (p.selesai) {
          const tombol = el('asetMulaiBtn');
          if (tombol) tombol.disabled = false;
          if (p.galat) pesan('Gagal: ' + p.galat, 'galat');
          else pesan(p.pesan || 'Selesai.', 'sukses');
          ASET.idProgres = null;
          await muatAset();
          setTimeout(() => tampilkanProgresAset(false), 5000);
          return;
        }
        ASET.pengatur = setTimeout(lanjut, 1200);
      } catch (e) {
        const tombol = el('asetMulaiBtn');
        if (tombol) tombol.disabled = false;
        pesan('Gagal memantau unduhan: ' + e.message, 'galat');
      }
    };
    lanjut();
  }

  async function mulaiImporAset() {
    const kanal = nilai('asetKanal');
    if (!kanal) {
      pesan('Nama channel belum diisi.', 'galat');
      el('asetKanal')?.focus();
      return;
    }
    const badan = {
      kanal,
      folder: nilai('asetFolder'),
      video: nilai('asetVideo'),
      thumb: nilai('asetThumb'),
      namaVideo: nilai('asetNamaVideo'),
      namaThumb: nilai('asetNamaThumb')
    };
    if (!badan.folder && !badan.video && !badan.thumb) {
      pesan('Isi minimal satu tautan Google Drive (folder, video, atau thumbnail).', 'galat');
      return;
    }
    const tombol = el('asetMulaiBtn');
    if (tombol) { tombol.disabled = true; tombol.textContent = '⏳ Mengunduh…'; }
    tampilkanProgresAset(true);
    const teks = el('asetProgresTeks');
    if (teks) teks.textContent = 'Menyiapkan…';
    try {
      const d = await apiWeb('/aset/impor', { method: 'POST', body: JSON.stringify(badan) });
      ASET.idProgres = d.id;
      pantauProgresAset();
    } catch (e) {
      pesan(e.message, 'galat');
      tampilkanProgresAset(false);
    } finally {
      if (tombol) { tombol.disabled = false; tombol.textContent = '⬇ Mulai Unduh'; }
    }
  }

  async function hapusBerkasAset(tombol) {
    const nama = tombol.dataset.hapusBerkas;
    const kanal = tombol.dataset.kanal;
    if (!confirm(`Hapus berkas:\n\n${nama}\n\ndari channel "${kanal}"?`)) return;
    tombol.disabled = true;
    try {
      await apiWeb(`/aset/berkas/${encodeURIComponent(kanal)}/${encodeURIComponent(nama)}`, { method: 'DELETE' });
      pesan(`"${nama}" dihapus.`, 'sukses');
      await muatAset();
    } catch (e) {
      tombol.disabled = false;
      pesan('Gagal menghapus: ' + e.message, 'galat');
    }
  }

  async function hapusKanalAset(tombol) {
    const kanal = tombol.dataset.hapusKanal;
    if (!confirm(`Hapus SELURUH aset channel "${kanal}"?\n\nSemua berkas di folder itu akan hilang permanen.`)) return;
    tombol.disabled = true;
    try {
      const d = await apiWeb(`/aset/kanal/${encodeURIComponent(kanal)}`, { method: 'DELETE' });
      pesan(`Folder "${kanal}" dihapus (${d.dihapus || 0} berkas).`, 'sukses');
      await muatAset();
    } catch (e) {
      tombol.disabled = false;
      pesan('Gagal menghapus: ' + e.message, 'galat');
    }
  }

  function pasangAset() {
    el('asetMulaiBtn')?.addEventListener('click', mulaiImporAset);
    el('asetSegarkanBtn')?.addEventListener('click', () => muatAset());
    el('asetVideo')?.addEventListener('keydown', e => { if (e.key === 'Enter') mulaiImporAset(); });
    el('asetFolder')?.addEventListener('keydown', e => { if (e.key === 'Enter') mulaiImporAset(); });
    window.YTMADS_ASET = { muat: muatAset };
  }

  // Layar berubah ukuran (tab dipulihkan / diputar) → rapikan tampilan.
  let pengaturUbah = null;
  function pasangUbahUkuran() {
    window.addEventListener('resize', () => {
      clearTimeout(pengaturUbah);
      pengaturUbah = setTimeout(() => {
        if (window.innerWidth > 980) tutupLaci();
        const halaman = el('hal-aset');
        if (halaman && !halaman.classList.contains('sembunyi')) muatAset();
      }, 200);
    });
  }

  async function mulai() {
    pasangTema();
    pasangLaci();
    pasangUnggah();
    pasangUnggahSampul();
    pasangMasuk();
    pasangAset();
    pasangUbahUkuran();

    // Kepadatan tampilan tersimpan
    try {
      const p = localStorage.getItem('ytmads-padat') || 'nyaman';
      document.documentElement.setAttribute('data-padat', p);
    } catch (_) {}

    let sesi = { perluMasuk: false, sudahMasuk: true, tema: 'gelap' };
    try { sesi = await apiWeb('/sesi'); } catch (_) {}

    if (sesi.perluMasuk && !sesi.sudahMasuk) {
      // Panel terkunci → tampilkan layar masuk. Layar lisensi & aplikasi
      // tetap tersembunyi sampai kata sandi benar.
      document.documentElement.classList.remove('belum-siap');
      el('lisensiLayar')?.classList.add('sembunyi');
      el('shell')?.classList.add('sembunyi');
      tampilkanMasuk();
      return;
    }

    // Sudah boleh masuk → tema bawaan server dipakai bila perangkat ini
    // belum pernah memilih sendiri.
    let pilihSendiri = false;
    try { pilihSendiri = !!localStorage.getItem('ytmads-tema'); } catch (_) {}
    if (!pilihSendiri && (sesi.tema === 'terang' || sesi.tema === 'gelap')) {
      terapkanTema(sesi.tema, false);
    }
    mulaiShell();
    document.documentElement.classList.remove('belum-siap');
    // Login berhasil → buka aplikasi langsung tanpa aktivasi lisensi.
    lanjutSetelahMasuk();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mulai);
  else mulai();
})();
