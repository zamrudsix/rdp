// ═══════════════════════════════════════════════════════════════
//  YTmads Studio — UI utama (mode browser / profil Chrome)
//  6 menu: Dasbor · Channel · Analytic · Live Streaming · Logs · Settings
// ═══════════════════════════════════════════════════════════════
(function () {
  'use strict';

  // Base URL absolut supaya tetap bekerja di lingkungan tanpa resolusi URL relatif
  const API = location.origin + '/api';
  const MODE_BROWSER = typeof window.ytmads === 'undefined';
  let infoApp = {};
  let jamTimer = null, logTimer = null, liveTimer = null, dasborTimer = null, detakDurasi = null;
  // Acuan waktu mulai tiap siaran (id → ms) supaya durasi berdetak tiap
  // detik di UI tanpa menunggu polling server (dulu tampak macet di "0s").
  const durasiAcuan = new Map();
  let idLogTerakhir = 0, ikutLog = true, halamanAktif = 'dasbor';
  let schedulerChannelIds = [];
  const SCHEDULER_CHANNEL_STORAGE = 'ytmads:auto-live-scheduler-channels';

  // ── Util ──────────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  const el = (id) => document.getElementById(id);
  function isi(id, html) { const n = el(id); if (n) n.innerHTML = html; }

  async function api(path, opsi) {
    const r = await fetch(API + path, {
      headers: { 'Content-Type': 'application/json' },
      ...(opsi || {})
    });
    let d = null;
    try { d = await r.json(); } catch (_) { d = {}; }
    if (!r.ok || d.ok === false) throw new Error(d.error || d.pesan || ('HTTP ' + r.status));
    return d;
  }

  // ── Normalisasi daftar channel ────────────────────────────────
  // Server bisa menjawab { channels: [...] } (bentuk baku) atau array
  // langsung (versi lama). Terima keduanya supaya menu Channel tidak
  // pernah kosong hanya karena beda bentuk respons.
  function daftarChannelDari(d) {
    if (Array.isArray(d)) return d;
    if (d && Array.isArray(d.channels)) return d.channels;
    if (d && Array.isArray(d.data)) return d.data;
    return [];
  }

  function angka(n) {
    const v = Number(n || 0);
    if (!isFinite(v)) return '0';
    if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(1) + ' M';
    if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(1) + ' jt';
    if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + ' rb';
    return String(Math.round(v));
  }
  function jamLengkap(t) {
    if (!t) return '—';
    const d = new Date(t);
    if (isNaN(d)) return '—';
    return d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function durasi(detik) {
    detik = Math.max(0, Math.floor(Number(detik) || 0));
    const j = Math.floor(detik / 3600), m = Math.floor((detik % 3600) / 60), s = detik % 60;
    if (j) return `${j}j ${m}m`;
    if (m) return `${m}m ${s}s`;
    return `${s}s`;
  }
  function ukuran(b) {
    if (!b) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, n = Number(b);
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
  }

  // ── Pratinjau SPINTAX ────────────────────────────────────────────────
  //  Permintaan user: "support spintax untuk judul, deskripsi, tags untuk
  //  di live streaming dan add item". Pratinjau memakai mesin yang SAMA
  //  dengan yang dipakai server (src/main/spintax.js) supaya user tahu
  //  hasil nyatanya, bukan tebakan.
  function pasangPratinjauSpintax(pasangan) {
    pasangan.forEach(([idInput, idKotak]) => {
      const inp = el(idInput), kotak = el(idKotak);
      if (!inp || !kotak) return;
      let tunda = null;
      const hitung = async () => {
        const teks = inp.value || '';
        if (!teks.trim()) { kotak.className = 'spin-info'; kotak.textContent = ''; return; }
        if (!teks.includes('{')) {
          kotak.className = 'spin-info';
          kotak.textContent = '';
          return;
        }
        try {
          const d = await api('/studio/spintax', { method: 'POST', body: JSON.stringify({ teks }) });
          if (!d.ada) { kotak.className = 'spin-info'; kotak.textContent = ''; return; }
          kotak.className = 'spin-info ' + (d.valid ? 'spin-ok' : 'spin-galat');
          kotak.innerHTML = d.valid
            ? `✓ spintax terbaca · ${angka(d.kombinasi)} variasi<br><span class="spin-contoh">contoh: ${d.contoh.map(esc).join('  |  ')}</span>`
            : `✗ ${esc(d.pesan || 'spintax tidak valid')}`;
        } catch (_) {
          // Server lama / offline → jangan ganggu user, cukup senyap
          kotak.className = 'spin-info';
          kotak.textContent = '';
        }
      };
      inp.addEventListener('input', () => { clearTimeout(tunda); tunda = setTimeout(hitung, 320); });
      hitung();
    });
  }

  function toast(pesan, jenis) {
    const w = el('toastWadah'); if (!w) return;
    const t = document.createElement('div');
    t.className = 'toast toast-' + (jenis || 'info');
    t.textContent = pesan;
    w.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 320); }, 4200);
  }

  function kosong(judul, teks, ikon) {
    return `<div class="kosong"><div class="kosong-ikon">${ikon || '◌'}</div>
      <div class="kosong-judul">${esc(judul)}</div><div class="kosong-teks">${esc(teks || '')}</div></div>`;
  }

  // ── Modal ─────────────────────────────────────────────────────
  function modal(judul, isiHtml, kakiHtml) {
    isi('modalJudul', esc(judul));
    isi('modalIsi', isiHtml);
    isi('modalKaki', kakiHtml || '<button class="btn btn-hantu" data-tutup-modal>Batal</button>');
    el('modalLapis').classList.remove('sembunyi');
  }
  function tutupModal() { el('modalLapis').classList.add('sembunyi'); }

  // ═══════════ AKSES APLIKASI (tanpa lisensi) ═══════════
  async function periksaLisensi() {
    // Kompatibilitas API lama: fungsi ini tetap tersedia, tetapi tidak lagi
    // meminta serial number/kunci aktivasi. Akses panel ditentukan oleh login.
    el('lisensiLayar')?.classList.add('sembunyi');
    el('shell')?.classList.remove('sembunyi');
    mulaiApp();
  }

  // ═══════════ NAVIGASI ═══════════
  const JUDUL = {
    dasbor: ['Dasbor', 'Ringkasan sistem & siaran'],
    channel: ['Channel', 'Kelola akun Google & profil Chrome'],
    analytic: ['Analytic', 'Statistik channel dari YouTube Analytics'],
    live: ['Live Streaming', 'Siaran otomatis, mode copy (ringan)'],
    aset: ['Aset', 'Video & thumbnail dari Google Drive'],
    log: ['Logs App', 'Log sejak aplikasi dibuka'],
    setelan: ['Settings', 'Account, OAuth, FFmpeg & preferences']
  };

  function pindahHalaman(hal) {
    halamanAktif = hal;
    document.querySelectorAll('.nav-item').forEach(n => {
      n.classList.toggle('aktif', n.dataset.hal === hal);
    });
    document.querySelectorAll('.hal').forEach(s => s.classList.add('sembunyi'));
    const target = el('hal-' + hal);
    if (target) { target.classList.remove('sembunyi'); }
    const j = JUDUL[hal] || ['', ''];
    el('judulHalaman').textContent = j[0];
    el('subHalaman').textContent = j[1];
    muatHalaman(hal);
  }

  function muatHalaman(hal) {
    aturTimerSistem(hal === 'dasbor');
    if (hal === 'dasbor') { muatDasbor(); muatLogDasbor(); }
    else if (hal === 'channel') muatChannel();
    else if (hal === 'analytic') { muatAnalytic(); }
    else if (hal === 'live') { muatLive(); muatRiwayat(); }
    else if (hal === 'aset') { if (window.YTMADS_ASET) window.YTMADS_ASET.muat(); }
    else if (hal === 'log') muatLog();
    else if (hal === 'setelan') muatSetelan();
  }

  // ═══════════ 1. DASBOR ═══════════
  async function muatDasbor() {
    let stat = {}, tok = [], info = infoApp;
    try {
      const [s, t] = await Promise.all([
        api('/studio/live/stats').catch(() => ({})),
        api('/studio/tokens').catch(() => ({ kesehatan: [] }))
      ]);
      stat = s; tok = t.kesehatan || [];
    } catch (_) {}

    let jmlChannel = 0, jmlProfil = 0;
    try {
      const [ch, pr] = await Promise.all([
        api('/channels').catch(() => ({ channels: [] })),
        api('/studio/profiles').catch(() => ({ total: 0 }))
      ]);
      jmlChannel = daftarChannelDari(ch).length;
      jmlProfil = pr.total || 0;
    } catch (_) {}

    const sehat = tok.filter(t => t.status === 'sehat').length;
    const perlu = tok.filter(t => t.status && t.status !== 'sehat').length;
    const ffAda = !!(stat.ffmpegAda);

    isi('dasborStat', `
      ${statKartu('Siaran Aktif', stat.aktif || 0, `${stat.live || 0} sedang live`, '◉', stat.aktif ? 'hijau' : '')}
      ${statKartu('Channel', jmlChannel, `${jmlProfil} profil Chrome`, '▣', 'biru')}
      ${statKartu('Token Sehat', sehat, perlu ? `${perlu} perlu perhatian` : 'semua aman', '◔', perlu ? 'kuning' : 'hijau')}
      ${statKartu('Mode Siaran', (stat.copy || 0), ffAda ? 'copy aktif (ringan)' : 'FFmpeg belum ada', '⚡', 'ungu')}
    `);

    isi('navChannelBadge', jmlChannel ? String(jmlChannel) : '');
    isi('navLiveBadge', stat.aktif ? String(stat.aktif) : '');

    // Siaran aktif
    let daftar = [];
    try { const d = await api('/studio/live'); daftar = d.siaran || []; } catch (_) {}
    isi('dasborSiaranJumlah', daftar.length ? `${daftar.length} siaran` : '');
    isi('dasborSiaran', daftar.length
      ? daftar.map(ringkasSiaran).join('')
      : kosong('Belum ada siaran', 'Mulai siaran dari menu Live Streaming.', '◉'));

    // Token
    isi('dasborToken', tok.length
      ? tok.map(t => {
          const p = pillToken(t.status);
          return `<div class="siaran-atas" style="margin-bottom:8px">
            <span class="siaran-judul">${esc(t.nama || t.channelId)}</span>${p}
          </div>
          <div class="siaran-meta" style="margin-bottom:12px"><span>${esc(t.pesan || '')}</span></div>`;
        }).join('')
      : kosong('Belum ada channel', 'Tambah channel lalu login Google sekali.', '◔'));

    // Aksi cepat
    isi('dasborCepat', `
      <button class="aksi-cepat-btn" data-buka-hal="live"><span class="aksi-cepat-ikon">▶</span>
        <span class="aksi-cepat-nama">Mulai Siaran</span><span class="aksi-cepat-sub">copy, ringan</span></button>
      <button class="aksi-cepat-btn" data-buka-hal="channel"><span class="aksi-cepat-ikon">＋</span>
        <span class="aksi-cepat-nama">Tambah Channel</span><span class="aksi-cepat-sub">akun Google</span></button>
      <button class="aksi-cepat-btn" data-buka-hal="analytic"><span class="aksi-cepat-ikon">◔</span>
        <span class="aksi-cepat-nama">Tarik Analytic</span><span class="aksi-cepat-sub">semua channel</span></button>
      <button class="aksi-cepat-btn" data-buka-hal="log"><span class="aksi-cepat-ikon">≡</span>
        <span class="aksi-cepat-nama">Lihat Log</span><span class="aksi-cepat-sub">sejak app dibuka</span></button>
    `);

    muatSistem();
  }

  // Beban mesin tidak dipolling. Angka cukup saat halaman dibuka;
  // status channel/token tidak berubah tiap menit, jadi timer dimatikan.
  let timerSistem = null;
  function aturTimerSistem(_aktif) {
    if (timerSistem) { clearInterval(timerSistem); timerSistem = null; }
  }

  function statKartu(label, nilai, bawah, ikon, warna) {
    return `<div class="stat-kartu stat-${warna || ''}">
      <div class="stat-atas"><span class="stat-label">${esc(label)}</span><span class="stat-ikon">${ikon || ''}</span></div>
      <div class="stat-nilai">${typeof nilai === 'number' ? angka(nilai) : esc(nilai)}</div>
      <div class="stat-bawah">${esc(bawah || '')}</div>
    </div>`;
  }

  function pillToken(status) {
    const m = {
      'sehat': ['pill-ok', 'Sehat'],
      'mendekati-batas': ['pill-warn', 'Mendekati batas'],
      'tanpa-refresh': ['pill-galat', 'Tanpa refresh token'],
      'kedaluwarsa': ['pill-galat', 'Kedaluwarsa'],
      'belum-login': ['pill-abu', 'Belum login']
    };
    const x = m[status] || ['pill-abu', status || '—'];
    return `<span class="pill ${x[0]}">${esc(x[1])}</span>`;
  }

  async function muatLogDasbor() {
    try {
      const d = await api('/studio/logs?batas=8');
      const baris = d.baris || [];
      isi('dasborLog', baris.length
        ? baris.slice(-8).reverse().map(barisLog).join('')
        : kosong('Belum ada aktivitas', 'Log muncul begitu aplikasi dibuka.', '≡'));
    } catch (_) { isi('dasborLog', kosong('Log tidak tersedia', '', '≡')); }
  }

  // ═══════════ KINERJA SISTEM (CPU / RAM / DISK) ═══════════
  function warnaBeban(p) {
    if (p >= 85) return 'galat';
    if (p >= 65) return 'warn';
    return 'ok';
  }

  function batangBeban(label, persen, teksBawah, ikon) {
    const p = Math.max(0, Math.min(100, Number(persen) || 0));
    return `<div class="beban">
      <div class="beban-atas">
        <span class="beban-label"><span class="beban-ikon">${ikon || ''}</span>${esc(label)}</span>
        <span class="beban-nilai beban-${warnaBeban(p)}">${p}%</span>
      </div>
      <div class="beban-latar"><div class="beban-isi beban-${warnaBeban(p)}" style="width:${p}%"></div></div>
      <div class="beban-bawah">${esc(teksBawah || '')}</div>
    </div>`;
  }

  function ukuranGB(gb) {
    const n = Number(gb) || 0;
    return n >= 1 ? n.toFixed(1) + ' GB' : Math.round(n * 1024) + ' MB';
  }

  async function muatSistem() {
    let s = null;
    try { s = await api('/studio/sistem'); } catch (_) {
      isi('dasborSistem', kosong('Beban sistem tidak terbaca', 'Server tidak menjawab. Cek menu Logs App.', '◈'));
      return;
    }
    const cpu = s.cpu || {}, ram = s.ram || {}, disk = s.disk || {};
    const cpuKet = `${cpu.inti || '?'} inti · load ${cpu.load1 ?? '—'}`
      + (cpu.perkiraan ? ' (perkiraan awal)' : '');
    const diskKet = disk.totalGB
      ? `${ukuranGB(disk.terpakaiGB)} terpakai dari ${ukuranGB(disk.totalGB)} · sisa ${ukuranGB(disk.bebasGB)}`
      : 'tidak tersedia';

    isi('dasborSistem', `
      <div class="beban-grid">
        ${batangBeban('CPU', cpu.persen, cpuKet, '⚙')}
        ${batangBeban('RAM', ram.persen, `${ukuranGB(ram.terpakaiGB)} terpakai dari ${ukuranGB(ram.totalGB)} · sisa ${ukuranGB(ram.bebasGB)}`, '▤')}
        ${batangBeban('Disk', disk.persen, diskKet, '▣')}
      </div>
      <div class="beban-meta">
        <span>Proses YTmads: ${ukuranGB((s.proses?.memoriMB || 0) / 1024)} RAM</span>
        <span>Server hidup ${s.proses?.uptimeJam ?? 0} jam</span>
        <span>Sistem hidup ${cpu.uptimeJam ?? 0} jam</span>
        ${cpu.model ? `<span>${esc(cpu.model)}</span>` : ''}
      </div>`);

    const jam = new Date();
    isi('dasborSistemWaktu', 'diperbarui ' + jam.toLocaleTimeString('id-ID'));
  }

  function barisLog(b) {
    const lv = (b.level || 'info').toLowerCase();
    const waktu = b.iso ? new Date(b.iso).toLocaleTimeString('id-ID') : '';
    return `<div class="log-baris">
      <span class="log-waktu">${esc(waktu)}</span>
      <span class="log-lv lv-${esc(lv)}">${esc(lv)}</span>
      <span class="log-sumber">${esc(b.sumber || '')}</span>
      <span class="log-pesan">${esc(b.pesan || '')}</span>
    </div>`;
  }

  function renderLiveChannelTabs(channels) {
    const box = el('liveChannelTabs');
    const empty = el('liveChannelKosong');
    const sel = el('liveChannel');
    if (!box || !sel) return;
    const daftar = Array.isArray(channels) ? channels : [];
    if (empty) empty.classList.toggle('sembunyi', daftar.length > 0);
    if (!daftar.length) { box.innerHTML = ''; return; }
    const aktif = String(sel.value || daftar[0].id);
    box.innerHTML = daftar.map(c => {
      const id = String(c.id || '');
      const nama = c.name || c.nama || id;
      return `<button type="button" class="live-channel-tab${id === aktif ? ' aktif' : ''}" data-live-channel-tab="${esc(id)}" role="tab" aria-selected="${id === aktif ? 'true' : 'false'}">${esc(nama)}</button>`;
    }).join('');
    box.querySelectorAll('[data-live-channel-tab]').forEach(btn => {
      btn.onclick = () => {
        const id = String(btn.dataset.liveChannelTab || '');
        if (sel.value === id) return;
        sel.value = id;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      };
    });
  }

  // ═══════════ 2. CHANNEL ═══════════
  async function muatChannel() {
    let ch = [];
    try { const d = await api('/channels'); ch = daftarChannelDari(d); } catch (_) {}
    isi('channelJumlah', ch.length ? `${ch.length} channel` : '');

    isi('daftarChannel', ch.length ? ch.map(kartuChannel).join('')
      : kosong('Belum ada channel', 'Klik "Tambah Channel" lalu login Google sekali.', '▣'));

    // ── POIN 6: kartu "Profil Chrome (rincian)" DIHAPUS ─────────────────
    //  Aplikasi tidak lagi memakai profil Chrome per channel (login Google
    //  memakai Chrome milik PC), jadi daftar profil beserta tombol
    //  Buka/Deteksi/Tutup dan logika User Agent tidak ditampilkan lagi.
    //  Yang tersisa hanya indikator ada/tidaknya Chrome di bilah atas.
    try {
      const c = await api('/studio/profiles/chrome');
      isi('chromeInfo', c.ditemukan
        ? `<span class="pill pill-ok">Chrome ditemukan</span>`
        : `<span class="pill pill-warn">Chrome tidak ditemukan</span>`);
    } catch (_) {}
  }

  function kartuChannel(c) {
    // ── Status sambungan Google ────────────────────────────────────────
    //  Dulu hanya membaca `oauth_connected`/`youtube_channel_id` yang TIDAK
    //  PERNAH dikirim backend (backend kirim camelCase) → status selalu
    //  "Belum login" walau OAuth sudah berhasil. Sekarang menerima semua
    //  bentuk + `hasTokens` sebagai bukti token tersimpan.
    const ytId = c.youtube_channel_id || c.youtubeChannelId || '';
    const ytNama = c.youtube_channel_name || c.youtubeChannelName || '';
    const oauth = !!(c.oauth_connected || c.google_connected || ytId || c.hasTokens);
    // ── POIN 6: identitas profil Chrome + User Agent DIHAPUS ────────────
    //  Satu channel tidak lagi terikat profil Chrome/UA, jadi baris
    //  "profil …" dan pil "UA: …" tidak ditampilkan.
    const email = c.google_email || c.googleEmail || c.email || c.oauth_email || '';
    return `<div class="ch-kartu">
      <div class="ch-avatar">${c.thumbnail ? `<img src="${esc(c.thumbnail)}" alt="">` : esc((c.name || '?')[0].toUpperCase())}</div>
      <div class="ch-info">
        <div class="ch-nama">${esc(c.name || 'Tanpa nama')}
          ${oauth ? '<span class="pill pill-ok">Google tersambung</span>' : '<span class="pill pill-warn">Belum login</span>'}
          ${ytId ? `<span class="pill pill-abu" title="${esc(ytId)}">YT ${esc(ytNama || ytId)}</span>` : ''}
        </div>
        <div class="ch-meta">
          <span class="pill pill-abu">id ${esc(c.id)}</span>
          ${email ? `<span class="pill pill-biru">✉ ${esc(email)}</span>` : '<span class="pill pill-warn">email belum diisi</span>'}
          ${(c.credential_status && c.credential_status.length
            ? c.credential_status
            : (c.credential_ids || []).map((id, i) => ({ id, label: (c.credential_labels || [])[i] || id, tersambung: false }))
          ).map(k => k.tersambung
            ? `<span class="pill pill-ok" title="Sudah login — klik untuk login ulang" data-ch-oauth="${esc(c.id)}" data-kred-id="${esc(k.id)}" style="cursor:pointer">kredensial ${esc(k.label || k.id)} ✓</span>`
            : `<span class="pill pill-warn" title="Belum login — klik untuk sambungkan" data-ch-oauth="${esc(c.id)}" data-kred-id="${esc(k.id)}" style="cursor:pointer">kredensial ${esc(k.label || k.id)} · login</span>`
          ).join('')}
        </div>
      </div>
      <div class="ch-aksi">
        <button class="btn btn-utama btn-kecil" data-ch-oauth="${esc(c.id)}">${oauth ? 'Login ulang Google' : 'Login Google'}</button>
        <button class="btn btn-hantu btn-kecil" data-ch-status="${esc(c.id)}">Cek Status</button>
        <button class="btn btn-hantu btn-kecil" data-ch-edit="${esc(c.id)}">Ubah</button>
        <button class="btn btn-bahaya btn-kecil" data-ch-hapus="${esc(c.id)}">Hapus</button>
      </div>
    </div>`;
  }

  async function tambahChannel() {
    let kredList = [];
    try {
      const k = await api('/studio/kredensial');
      kredList = (k.kredensial || []).filter(x => x.aktif !== false);
    } catch (_) {}

    modal('Tambah Channel', `
      <div class="grup"><label>Nama channel</label>
        <input id="chNama" class="input" placeholder="Contoh: Channel Musik 1"></div>
      <div class="grup"><label>Email Google</label>
        <input id="chEmail" class="input" placeholder="email@gmail.com">
        <div class="petunjuk">Dipakai untuk login Google channel ini. Boleh dikosongkan dan diisi nanti.</div></div>
      ${kredList.length ? `<div class="grup"><label>Kredensial OAuth untuk channel ini (boleh beberapa, tetapi masing-masing credential hanya boleh dimiliki channel ini)</label>
        <div class="petunjuk">Satu channel boleh punya beberapa credential BERBEDA. Credential yang sama tidak boleh dipakai channel lain. Rolling hanya terjadi di antara credential milik channel ini.</div>
        ${kredList.map(x => `<label class="centang" style="display:flex;gap:8px;margin:6px 0">
          <input type="checkbox" class="chKredPilih" value="${esc(x.id)}">
          <span>${esc(x.label || x.clientId)}</span>
        </label>`).join('')}
        </div>` : ''}
      <div class="petunjuk">Channel baru otomatis mendapat <b>1 profil Chrome terpisah</b> — akun Google,
        profil, dan User Agent-nya jadi satu kesatuan, jadi sesi tidak saling mengganggu.
        Login Google cukup sekali per channel.</div>
    `, `<button class="btn btn-hantu" data-tutup-modal>Batal</button>
        <button class="btn btn-utama" id="chSimpanBtn">Simpan</button>`);

    el('chSimpanBtn').onclick = async () => {
      const nama = el('chNama').value.trim();
      if (!nama) { toast('Nama channel wajib diisi', 'galat'); return; }
      el('chSimpanBtn').disabled = true;
      try {
        const body = {
          name: nama,
          email: el('chEmail').value.trim()
        };
        const pilih = Array.from(document.querySelectorAll('.chKredPilih:checked')).map(n => n.value);
        if (pilih.length) body.credentialIds = pilih;
        const d = await api('/channels', { method: 'POST', body: JSON.stringify(body) });
        tutupModal();
        if (d && d.peringatanProfil) {
          // Channel tersimpan, tapi profilnya gagal → beri tahu, jangan senyap
          toast('Channel tersimpan, tapi profil Chrome gagal dibuat: ' + d.peringatanProfil, 'galat');
        } else if (d && d.profil && d.profil.slug) {
          toast(`Channel "${nama}" dibuat`, 'ok');
        } else {
          toast('Channel ditambahkan', 'ok');
        }
        muatChannel();
      } catch (e) { toast(e.message, 'galat'); el('chSimpanBtn').disabled = false; }
    };
  }

  // ── Login Google (versi WEB) ────────────────────────────────────────
  //  Server TIDAK membuka browser apa pun: di VPS tidak ada Chrome, dan
  //  yang sedang memakai panel adalah browser USER. Server hanya
  //  menyiapkan URL izin Google; UI membukanya di tab browser ini juga,
  //  sehingga akun Google yang SUDAH login di sini langsung terpakai.
  //  (Dulu server mencoba membuka profil Chrome channel di mesinnya
  //   sendiri → "Gagal buka profil <nama>: Chrome/Edge/Brave tidak
  //   ditemukan di komputer ini".)
  async function loginGoogle(channelId, credentialId) {
    let sesi = null;
    let mode = 'otomatis';
    let timer = null;

    const status = (html, jenis) => {
      const s = el('oStatus');
      if (!s) return;
      s.className = 'info-kotak' + (jenis ? ' info-' + jenis : '');
      s.innerHTML = html;
    };
    const hentikan = () => { if (timer) { clearInterval(timer); timer = null; } };
    const beres = async (hasil) => {
      hentikan();
      tutupModal();
      const nama = hasil && hasil.youtubeChannel ? hasil.youtubeChannel.name : '';
      if (hasil && hasil.metadataTertunda) {
        toast('Gmail/akun Google berhasil tersambung ke channel. ID/nama channel YouTube disinkronkan terpisah agar login tidak memakai quota.', 'ok');
      } else {
        toast('Tersambung ke Google' + (nama ? ': ' + nama : ''), 'ok');
      }
      await muatChannel();
      // Sinkronkan juga kartu kredensial di Setting agar semua credential
      // yang sudah login langsung berubah hijau tanpa refresh halaman.
      try { await muatKredensial(); } catch (_) {}
    };

    async function pantau() {
      if (!el('oStatus')) { hentikan(); return; }   // jendela sudah ditutup
      if (!sesi) return;
      try {
        const s = await api('/oauth/status?state=' + encodeURIComponent(sesi.state));
        if (s.selesai && s.hasil) return beres(s.hasil);
        if (s.galat) {
          hentikan();
          const isQuota = s.galatKode === 'quotaExceeded' || /quotaExceeded|exceeded your quota/i.test(s.galat);
          status((isQuota ? '<b>Jangan ulangi login berkali-kali.</b><br>' : '')
            + esc(s.galat)
            + (isQuota ? '<br><br>Gunakan OAuth Client ID dari Google Cloud project yang YouTube Data API-nya aktif dan quota-nya masih tersedia.' : ''), 'galat');
        }
      } catch (_) { /* gangguan sesaat — coba lagi di putaran berikutnya */ }
    }

    async function siapkan() {
      hentikan();
      status('Menyiapkan tautan izin Google…');
      try {
        sesi = await api('/channels/' + channelId + '/oauth-web', {
          method: 'POST',
          body: JSON.stringify({ origin: location.origin, mode, credentialId: credentialId || '' })
        });
        const b = el('oBuka');
        if (b) { b.disabled = false; b.onclick = () => window.open(sesi.authUrl, '_blank'); }
        const ident = sesi && (sesi.credentialLabel || sesi.clientId)
          ? '<br><span class="petunjuk">Credential: <b>' + esc(sesi.credentialLabel || sesi.clientId) + '</b>'
            + (sesi.projectFingerprint ? ' · Project fingerprint: <b>' + esc(sesi.projectFingerprint) + '</b>' : '') + '</span>' : '';
        status('Klik <b>Buka Halaman Izin Google</b> di atas, lalu pilih akun &amp; setujui akses. '
          + 'Jendela ini menutup sendiri begitu tersambung.' + ident, '');
        timer = setInterval(pantau, 2500);
        pantau();
      } catch (e) {
        status(esc(e.message), 'galat');
      }
    }

    const petunjuk = () => {
      const p = el('oPetunjuk');
      if (!p) return;
      p.innerHTML = (mode === 'otomatis')
        ? 'Kembali otomatis ke panel. Butuh OAuth client tipe <b>Web application</b> dengan '
          + 'redirect URI <code>' + esc(location.origin) + '/oauth2callback</code> terdaftar. '
          + 'Kalau tab Google menampilkan <b>redirect_uri_mismatch</b>, pilih mode <b>Salin-tempel</b>.'
        : 'Cocok untuk OAuth client tipe <b>Desktop app</b> (yang paling mudah dibuat). Setelah '
          + 'menyetujui, tab akan gagal terbuka — itu <b>normal</b>, karena alamatnya menunjuk ke '
          + 'localhost PC Anda. Salin <b>seluruh alamat</b> di address bar tab itu, tempel di kolom '
          + 'paling bawah, lalu klik <b>Selesaikan login</b>.';
    };

    modal('Login Google', `
      <div class="info-kotak">Halaman izin Google dibuka di <b>browser ini juga</b>. Credential di bawah hanya menentukan <b>aplikasi OAuth</b>; di halaman Google kamu tetap memilih <b>Gmail/channel</b> yang mau disambungkan.</div>

      <div class="grup atas-1"><label>Mode login</label>
        <select class="input" id="oMode">
          <option value="otomatis">Otomatis — kembali sendiri ke panel</option>
          <option value="salin">Salin-tempel kode</option>
        </select>
        <div class="petunjuk" id="oPetunjuk"></div>
      </div>

      <button class="btn btn-utama atas-1" id="oBuka" disabled>Buka Halaman Izin Google</button>

      <div class="info-kotak atas-1" id="oStatus">Menyiapkan…</div>

      <div class="grup atas-1"><label>Kalau tab tadi menampilkan error / halaman kosong</label>
        <input class="input" id="oUrl" placeholder="Tempel seluruh alamat (address bar) di sini">
        <button class="btn btn-hantu atas-1" id="oKirim">Selesaikan login</button>
      </div>
    `, `<button class="btn btn-hantu" data-tutup-modal>Tutup</button>`);

    petunjuk();
    el('oMode').onchange = () => { mode = el('oMode').value; petunjuk(); siapkan(); };
    el('oKirim').onclick = async () => {
      const t = (el('oUrl').value || '').trim();
      if (!t) return toast('Tempel dulu alamat/kode dari tab Google', 'galat');
      status('Menukar kode otorisasi dengan Google…');
      try {
        const h = await api('/oauth/selesaikan', {
          method: 'POST',
          body: JSON.stringify({ state: sesi && sesi.state, url: t })
        });
        beres(h);
      } catch (e) { status(esc(e.message), 'galat'); }
    };
    el('oUrl').onkeydown = (ev) => { if (ev.key === 'Enter') el('oKirim').click(); };
    siapkan();
  }

  async function cekStatusChannel(channelId) {
    try {
      const d = await api('/channels/' + channelId + '/youtube-status');
      modal('Status Channel', `
        <div class="info-kotak ${d.connected ? 'info-ok' : ''}">
          <div class="info-baris"><span>Google</span><b>${d.connected ? 'Tersambung' : 'Belum tersambung'}</b></div>
          ${d.channelName ? `<div class="info-baris"><span>Nama</span><b>${esc(d.channelName)}</b></div>` : ''}
          ${d.channelId ? `<div class="info-baris"><span>ID</span><b>${esc(d.channelId)}</b></div>` : ''}
          ${d.subscriberCount != null ? `<div class="info-baris"><span>Subscriber</span><b>${angka(d.subscriberCount)}</b></div>` : ''}
          ${d.error ? `<div class="info-baris"><span>Catatan</span><b>${esc(d.error)}</b></div>` : ''}
        </div>`, '<button class="btn btn-hantu" data-tutup-modal>Tutup</button>');
    } catch (e) { toast(e.message, 'galat'); }
  }

  async function hapusChannel(channelId, nama) {
    modal('Hapus Channel', `<div class="info-kotak info-galat">Hapus channel <b>${esc(nama)}</b> beserta profil Chrome-nya?
      Tindakan ini tidak bisa dibatalkan.</div>`,
      `<button class="btn btn-hantu" data-tutup-modal>Batal</button>
       <button class="btn btn-bahaya" id="chHapusYa">Hapus</button>`);
    el('chHapusYa').onclick = async () => {
      try { await api('/channels/' + channelId, { method: 'DELETE' }); tutupModal(); toast('Channel dihapus', 'ok'); muatChannel(); }
      catch (e) { toast(e.message, 'galat'); }
    };
  }

  // ═══════════ 3. ANALYTIC ═══════════
  //  Teks baris waktu di atas tabel analytic.
  //  PENTING: `d.jadwal` adalah OBJEK, bukan string. Jangan pernah
  //  menyambungnya langsung ke string ('refresh ' + d.jadwal) — hasilnya
  //  "[object Object]" (bug yang dilaporkan user). Baca per-field, dan
  //  sediakan jalur cadangan kalau server mengirim bentuk lain.
  function teksWaktuAnalytic(d) {
    const bagian = [];
    if (d.tanggal) bagian.push('data ' + d.tanggal);

    const j = d.jadwal;
    if (j && typeof j === 'object') {
      if (j.aktif === false) {
        bagian.push('refresh otomatis nonaktif');
      } else {
        const menit = Number(j.berikutnyaDalamMenit);
        const kapan = (j.berikutnyaDalamJam != null)
          ? `±${j.berikutnyaDalamJam} jam lagi`
          : (Number.isFinite(menit) ? `${menit} menit lagi` : '');
        bagian.push('refresh otomatis ' + (j.jamWib || '00:00') + ' WIB' + (kapan ? ' · ' + kapan : ''));
      }
      if (j.terakhir) bagian.push('terakhir ' + String(j.terakhir).replace('T', ' ').slice(0, 16));
    } else if (typeof j === 'string' && j) {
      // Bentuk lama / cadangan: jangan tampilkan kalau isinya sampah
      if (j !== '[object Object]') bagian.push('refresh ' + j);
    }

    return bagian.join(' · ');
  }

  //  Label di sebelah judul "Status Token OAuth".
  //  Dulu UI selalu menampilkan "batas uji 7 hari" begitu server mengirim
  //  `batasTestingHari` — padahal itu hanya berlaku untuk aplikasi Google
  //  Cloud yang masih berstatus "Testing", dan tetap muncul walau belum ada
  //  token sama sekali. User melihatnya sebagai peringatan yang tidak jelas
  //  asalnya. Sekarang label HANYA muncul kalau memang relevan.
  function teksBatasToken(t) {
    const daftar = t.channel || t.kesehatan || [];
    if (!daftar.length) return '';   // belum ada token → jangan tampilkan apa pun

    const batas = Number(t.batasTestingHari) || 0;
    // Status asli dari token.kesehatan(): 'belum-login' | 'sehat' |
    // 'tanpa-refresh' | 'berisiko' | 'mendekati-batas'
    const perluLogin = daftar.some(x => x.status === 'belum-login');
    const rawan = daftar.some(x =>
      x.status === 'tanpa-refresh' ||
      x.status === 'berisiko' ||
      x.status === 'mendekati-batas' ||
      (x.umurRefreshHari != null && batas && x.umurRefreshHari >= batas - 2)
    );

    if (rawan) {
      return `PERHATIAN: aplikasi OAuth masih "Testing" — refresh token Google dihapus setelah ${batas} hari. ` +
             'Ubah status aplikasi ke "In production" di Google Cloud Console, lalu login ulang sekali.';
    }
    const sehat = daftar.filter(x => x.status === 'sehat').length;
    if (sehat) {
      return `token aman · ${sehat} channel diperbarui otomatis tiap 45 menit`;
    }
    if (perluLogin) return 'Belum ada channel yang Login Google';
    return '';
  }

  async function muatAnalytic() {
    let d = { channel: [], ada: false };
    try { d = await api('/studio/analytic/per-channel'); } catch (_) {
      try { d = await api('/studio/analytic'); } catch (__) {}
    }
    const baris = d.channel || [];

    // Permintaan user: kartu ringkasan (Total Dilihat / Jam Ditonton /
    // Subscriber / Channel Terdata) DIHAPUS — langsung data per channel
    // dengan kolom VIEW 48H · JAM TAYANG · SUBSCRIBE.
    //
    //  BUG YANG DIPERBAIKI (laporan user: "tulisan refreshnya begini
    //  refresh [object Object]"): server mengirim `jadwal` sebagai OBJEK
    //  (hasil jadwalInfo(): {jamWib, aktif, terakhir, berikutnyaDalamMenit}),
    //  tapi UI menyambungnya ke string dengan '+'. Objek apa pun yang
    //  digabung ke string di JavaScript menjadi "[object Object]" — persis
    //  yang dilihat user. Sekarang dibaca per-field.
    isi('analyticWaktu', teksWaktuAnalytic(d));

    isi('analyticTabel', baris.length ? `<div class="tabel-gulir"><table class="tabel">
      <thead><tr><th>Channel</th><th>VIEW 48H</th><th>JAM TAYANG</th><th>SUBSCRIBE</th></tr></thead>
      <tbody>${baris.map(b => `<tr>
        <td>
          <div class="ch-nama" style="font-size:13px">${esc(b.nama || b.channel_id)}</div>
          <div class="ch-meta" style="font-size:11px">
            ${b.profil ? '<span>profil ' + esc(b.profil) + '</span>' : ''}
            ${b.channel_youtube_nama ? '<span>' + esc(b.channel_youtube_nama) + '</span>' : ''}
            ${b.channelDihapus ? '<span class="pill pill-warn">channel sudah dihapus</span>' : ''}
          </div>
        </td>
        <td class="angka">${angka(b.view_48j)}</td>
        <td class="angka">${angka(b.jam_tayang)}</td>
        <td class="angka">${angka(b.subscribe)}${b.subscriber_delta ? ` <span class="pill ${b.subscriber_delta > 0 ? 'pill-ok' : 'pill-warn'}">${b.subscriber_delta > 0 ? '+' : ''}${angka(b.subscriber_delta)}</span>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>`
      : kosong('Belum ada data analytic', 'Klik "Tarik Data" untuk mengambil statistik dari YouTube.', '◔'));

    // Token
    //
    //  BUG YANG DIPERBAIKI (laporan user: "Status Token OAuth ... Belum ada
    //  token ... masih kosong padahal google sudah di login auth"):
    //  rute `GET /studio/tokens` mengirim daftarnya di kunci **`channel`**
    //  (lihat routes/studio.js: `channel: token.kesehatanSemua()`), tetapi
    //  UI membaca **`t.kesehatan`**. Kunci yang tidak ada menghasilkan
    //  `undefined` → `[]` → selalu jatuh ke kartu "Belum ada token",
    //  TANPA galat apa pun. Klasik "satu gejala, akar beda kunci".
    //  Sekarang terima kedua bentuk supaya tidak rapuh kalau server berubah.
    try {
      const t = await api('/studio/tokens');
      const k = t.channel || t.kesehatan || [];
      isi('tokenDaftar', k.length ? k.map(x => `<div class="siaran-kartu">
        <div class="siaran-atas">
          <span class="siaran-judul">${esc(x.nama || x.channelId)}</span>${pillToken(x.status)}
          ${x.umurRefreshHari != null ? `<span class="pill pill-abu">umur ${x.umurRefreshHari} hari</span>` : ''}
        </div>
        <div class="siaran-meta"><span>${esc(x.pesan || '')}</span></div>
        ${x.saran ? `<div class="petunjuk">${esc(x.saran)}</div>` : ''}
      </div>`).join('') : kosong('Belum ada token', 'Login Google di menu Channel.', '◔'));
      isi('tokenBatasInfo', teksBatasToken(t));
    } catch (_) {}
  }

  async function tarikAnalytic() {
    const hari = el('hariAnalytic').value;
    const b = el('tarikAnalyticBtn');
    b.disabled = true; b.textContent = '⟳ Menarik…';
    try {
      const d = await api('/studio/analytic/pull', { method: 'POST', body: JSON.stringify({ hari: Number(hari) }) });
      toast(`Analytic ditarik: ${d.berhasil || 0} berhasil${d.gagal ? ', ' + d.gagal + ' gagal' : ''}`, d.gagal ? 'info' : 'ok');
      muatAnalytic();
    } catch (e) { toast(e.message, 'galat'); }
    finally { b.disabled = false; b.textContent = '⟳ Tarik Data'; }
  }

  // ═══════════ 4. LIVE ═══════════
  async function muatLive() {
    try {
      const st = await api('/studio/live/stats');
      const ff = st.ffmpegAda
        ? `<span class="pill pill-ok">FFmpeg siap</span>`
        : `<span class="pill pill-galat">FFmpeg belum ada</span>`;
      isi('modeCopyInfo', ff + ' <span class="pill pill-biru">mode copy · tanpa encode ulang</span>');

      const d = await api('/studio/live');
      // ── AKAR BUG "siaran yang sudah stop tetap nongkrong di Siaran Aktif"
      //  Dulu kartu ini memakai `d.siaran` (SEMUA siaran, termasuk yang
      //  sudah berhenti) sehingga entri lama hanya berubah tulisan status
      //  jadi "berhenti" tapi tidak pernah hilang. Sekarang khusus `d.aktif`.
      const semuaAktif = d.aktif || (d.siaran || []).filter(s => s.aktif !== false && ['menyiapkan', 'menghubungkan', 'menyambung', 'live'].includes(s.status));
      // Tampilkan SEMUA yang sedang live (keseluruhan), bukan hanya channel yang dipilih
      const daftar = semuaAktif;
      const jumlahLive = daftar.filter(s => String(s.status || '').toLowerCase() === 'live').length;
      const jumlahTotal = daftar.length;
      isi('siaranAktif', daftar.length ? daftar.map(kartuSiaran).join('')
        : kosong('Tidak ada siaran aktif', 'Isi formulir di samping untuk mulai siaran.', '◉'));
      isi('navLiveBadge', jumlahTotal ? String(jumlahTotal) : '');
      // Hitungan di header kanan: total aktif + berapa yang benar-benar live
      const elJumlah = el('siaranAktifJumlah');
      if (elJumlah) {
        elJumlah.textContent = jumlahLive
          ? `${jumlahLive} live · ${jumlahTotal} aktif`
          : `${jumlahTotal} aktif`;
        elJumlah.className = 'pill ' + (jumlahLive ? 'pill-ok' : (jumlahTotal ? 'pill-biru' : 'pill-hantu'));
      }
      // Simpan acuan waktu server supaya durasi bisa berdetak tiap detik
      // tanpa menunggu polling 6 detik (dulu terlihat macet di 0s).
      const sekarang = Date.now();
      daftar.forEach(s => {
        if (s.aktif && s.durasiDetik != null) durasiAcuan.set(s.id, sekarang - s.durasiDetik * 1000);
      });
    } catch (_) {}

    // Dropdown channel
    try {
      const ch = await api('/channels');
      const daftar = daftarChannelDari(ch);
      const opsi = daftar.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
      const sel = el('liveChannel');
      if (sel) {
        const lama = sel.value;
        const sudahDiinisialisasi = sel.dataset.liveInitialized === '1';
        sel.innerHTML = opsi || '<option value="">— belum ada channel —</option>';
        const masihAda = [...sel.options].some(o => String(o.value) === String(lama));
        if (lama && masihAda) sel.value = lama;
        else if (sel.options.length) sel.selectedIndex = 0;
        const berubahChannel = String(sel.value || '') !== String(lama || '') || !sudahDiinisialisasi;
        sel.dataset.liveInitialized = '1';
        renderLiveChannelTabs(daftar);
        // Selector scheduler terpisah dari tab channel live. Pilihan disimpan
        // lokal supaya centang tetap ada saat halaman dibuka kembali.
        const tersimpan = schedulerChannelIds.length ? schedulerChannelIds : bacaPilihanSchedulerLokal();
        schedulerChannelIds = tersimpan.filter(id => daftar.some(c => String(c.id) === String(id)));
        renderPilihanScheduler(daftar, schedulerChannelIds);
        // Polling Live Streaming tidak boleh mereset form yang sedang diedit.
        // Handler hanya dijalankan saat channel benar-benar berubah / pertama kali.
        if (berubahChannel) sel.dispatchEvent(new Event('change'));
      }
    } catch (_) {}

    // Pratinjau spintax pada judul/deskripsi/tags (item 7)
    pasangPratinjauSpintax([
      ['liveJudul', 'spinJudul'], ['liveDeskripsi', 'spinDeskripsi'], ['liveTags', 'spinTags']
    ]);
  }

  function ringkasSiaran(s) {
    return `<div class="siaran-atas">
      <span class="denyut"></span>
      <span class="siaran-judul">${esc(s.judul || s.id)}</span>
      <span class="pill pill-ok">${esc(s.status || 'aktif')}</span>
      ${s.modeDipakai ? `<span class="pill pill-biru">${esc(s.modeDipakai)}</span>` : ''}
    </div>
    <div class="siaran-meta"><span>${esc(s.channelNama || '')}</span><span>${durasi(s.durasiDetik)}</span></div>`;
  }

  function kartuSiaran(s) {
    return `<div class="siaran-kartu" data-siaran="${esc(s.id)}">
      <div class="siaran-atas">
        <span class="denyut"></span>
        <span class="siaran-judul">${esc(s.judul || s.id)}</span>
        <span class="pill pill-ok">${esc(s.status || 'aktif')}</span>
        ${s.modeDipakai ? `<span class="pill pill-biru">${esc(s.modeDipakai)}</span>` : ''}
        ${s.otomatis ? '<span class="pill pill-ungu">YouTube otomatis</span>' : ''}
        ${s.abadi ? '<span class="pill pill-ungu">live abadi</span>' : ''}
        ${s.autoSubtitle ? '<span class="pill pill-biru">terjemahan judul &amp; deskripsi</span>' : ''}
      </div>
      <div class="siaran-meta">
        <span>channel <b>${esc(s.channelNama || s.namaChannel || s.channelId || '—')}</b></span>
        <span>durasi <b data-durasi>${durasi(s.durasiDetik)}</b></span>
        ${s.durasiRencana || s.durasiRencanaTotal ? `<span>rencana <b>${s.durasiAcak && s.durasiRencanaDetik ? (s.durasiRencana + ' mnt ' + s.durasiRencanaDetik + ' dtk') : ((s.durasiRencana || 0) + ' menit')}</b>${s.durasiAcak ? ` <span class="pill pill-ungu">acak ${s.durasiMin}–${s.durasiMax}</span>` : ''}</span>` : ''}
        ${s.kategoriId ? `<span>kategori <b>${esc(namaKategori(s.kategoriId))}</b></span>` : ''}
        ${s.bitrate ? `<span>bitrate <b>${esc(s.bitrate)}</b></span>` : ''}
        ${s.orientasi ? `<span>${esc(s.orientasi)}</span>` : ''}
      </div>
      <div class="siaran-log" data-log-siaran="${esc(s.id)}">memuat log…</div>
      <div class="baris-aksi atas-1">
        <div class="baris-kiri"></div>
        <div class="baris-kanan">
          <button class="btn btn-hantu btn-kecil" data-siaran-log="${esc(s.id)}">Muat Log</button>
          <button class="btn btn-bahaya btn-kecil" data-siaran-stop="${esc(s.id)}">■ Stop</button>
        </div>
      </div>
    </div>`;
  }

  // ── Kumpulkan isi formulir Mulai Siaran (dipakai bersama oleh
  //    "Mulai Siaran" dan "Simpan Auto Live Harian" — satu sumber data,
  //    jadi keduanya tidak mungkin berbeda isi).
  //    Mengembalikan null bila ada yang kurang (pesan sudah ditampilkan).
  function pastikanOpsiOrientasi() {
    const sel = el('liveOrientasi');
    if (!sel) return;
    const butuh = [
      ['original', 'Original video — tidak diubah sama sekali'],
      ['horizontal', 'Horizontal 16:9 — copy (ringan)'],
      ['vertikal', 'Vertikal 9:16 — layar HP']
    ];
    const ada = new Set([...sel.options].map(o => o.value));
    butuh.forEach(([value, label]) => {
      if (!ada.has(value)) {
        const o = document.createElement('option');
        o.value = value;
        o.textContent = label;
        if (value === 'original') sel.insertBefore(o, sel.firstChild);
        else sel.appendChild(o);
      }
    });
    if (!sel.value) sel.value = 'original';
  }

  function setOrientasi(val) {
    const v = val || 'original';
    const sel = el('liveOrientasi');
    if (sel) sel.value = v;
    document.querySelectorAll('#liveOrientasiTab .tab-mini-btn').forEach(b => {
      b.classList.toggle('aktif', b.dataset.orientasi === v);
    });
    perbaruiTampilanOrientasi();
  }

  function perbaruiTampilanOrientasi() {
    pastikanOpsiOrientasi();
    const sel = el('liveOrientasi');
    const gaya = el('liveVerticalGaya');
    const petunjuk = el('liveOrientasiPetunjuk');
    const val = (sel && sel.value) || 'original';
    if (gaya) gaya.hidden = val !== 'vertikal';
    document.querySelectorAll('#liveOrientasiTab .tab-mini-btn').forEach(b => {
      b.classList.toggle('aktif', b.dataset.orientasi === val);
    });
    if (petunjuk) {
      if (val === 'vertikal') {
        petunjuk.innerHTML = 'Kalau video sumber <b>16:9</b> tapi orientasi <b>vertikal</b>, aplikasi memaksa ubah ke <b>1080×1920</b>. Kalau video sudah vertikal, langsung dijalankan sesuai jadwal tanpa diubah.';
      } else if (val === 'horizontal') {
        petunjuk.innerHTML = '<b>Horizontal 16:9</b> memakai mode copy (ringan). Resolusi sumber tidak diubah.';
      } else {
        petunjuk.innerHTML = '<b>Original video</b>: tidak mengubah resolusi, rasio, crop, blur, atau pad. Video dijalankan apa adanya.';
      }
    }
  }

  function kumpulkanFormLive() {
    const channelId = el('liveChannel').value;
    if (!channelId) { toast('Pilih channel dulu', 'galat'); return null; }
    // WAJIB dibatasi ke #liveSumberTab. Kalau tidak, tab SAMPUL yang sedang
    // aktif (data-thumb) ikut terbaca sebagai sumber video → berkas video
    // tertukar dengan data sampul dan siaran gagal.
    const sumber = document.querySelector('#liveSumberTab .tab-mini-btn.aktif')?.dataset.sumber || 'lokal';
    const berkas = sumber === 'gdrive' ? el('liveGdrive').value.trim() : el('liveBerkas').value.trim();
    if (!berkas) { toast(sumber === 'gdrive' ? 'Tempel tautan Google Drive' : 'Pilih berkas video', 'galat'); return null; }

    const body = {
      channelId,
      judul: el('liveJudul').value.trim() || 'Siaran YTmads',
      deskripsi: el('liveDeskripsi').value.trim(),
      tags: (el('liveTags')?.value || '').split(',').map(x => x.trim()).filter(Boolean),
      orientasi: el('liveOrientasi').value || 'original',
      verticalStyle: el('liveVerticalGaya')?.value || 'blur',
      privasi: el('livePrivasi').value,
      kategoriId: el('liveKategori')?.value || '10',
      // POIN 4 — random end live: rentang menit (min s/d maks).
      //  min = maks → durasi tetap; min < maks → dipilih acak oleh server.
      durasiMin: Number(el('liveDurasiMin')?.value) || 0,
      durasiMax: Number(el('liveDurasiMax')?.value) || 0,
      loop: el('liveLoop').checked,
      otomatis: el('liveOtomatis').checked,
      // POIN 5 — auto subtitle dari judul & deskripsi + template negara
      autoSubtitle: !!el('liveAutoSubtitle')?.checked,
      perpanjangPenonton: !!el('livePerpanjangPenonton')?.checked,
      madeWithAI: !!el('liveMadeWithAI')?.checked,
      subtitleJudul: (el('liveSubtitleJudul')?.value || '').trim(),
      subtitleDeskripsi: (el('liveSubtitleDeskripsi')?.value || '').trim()
    };
    // Berkas PC → 'berkas'; tautan Google Drive → 'sumber'
    if (sumber === 'gdrive') body.sumber = berkas; else body.berkas = berkas;

    // ── POIN 2: sampul / thumbnail (opsional) ──────────────────────────
    // Mode kosong = tanpa sampul. Kalau mode terisi tapi sumbernya belum
    // lengkap, siaran TIDAK diblokir — hanya diberi peringatan.
    const th = kumpulkanThumbnail();
    if (th.mode) {
      if ((th.mode === 'single' || thumbMode === 'unggah') && !th.berkas) {
        toast('Unggah / pilih berkas gambar sampul dulu', 'galat'); return null;
      }
      if (th.mode === 'folder' && !th.folder) { toast('Pilih folder gambar sampul dulu', 'galat'); return null; }
      if ((th.mode === 'gdrive-file' || th.mode === 'gdrive-folder') && !th.tautan) {
        toast('Tempel tautan Google Drive untuk sampul dulu', 'galat'); return null;
      }
      body.thumbnail = th;
    }
    return body;
  }

  async function mulaiSiaran() {
    const body = kumpulkanFormLive();
    if (!body) return;

    const b = el('liveMulaiBtn');
    b.disabled = true; b.textContent = '◌ Menyiapkan…';
    try {
      const d = await api('/studio/live/start', { method: 'POST', body: JSON.stringify(body) });
      toast('Siaran dimulai' + (d.siaran?.otomatis ? ' (broadcast YouTube dibuat otomatis)' : ''), 'ok');
      muatLive(); muatRiwayat();
    } catch (e) { toast(e.message, 'galat'); }
    finally { b.disabled = false; b.textContent = '▶ Mulai Siaran'; }
  }

  // ═══════════ POIN 3: DAILY AUTO LIVE ═══════════
  //  Permintaan user: "tambahkan fitur daily auto live di fitur Mulai Siaran".
  //  Isi formulir di atas dipakai ulang apa adanya (termasuk durasi acak),
  //  lalu server menyimpannya sebagai jadwal ULANG HARIAN untuk channel itu.
  // Daftar jam yang akan disimpan (bisa lebih dari satu).
  // State auto-live DIPISAH PER CHANNEL. Tidak boleh satu daftar jam dipakai bersama.
  const autoLiveState = new Map();
  let jamHarian = [];
  // Jadwal yang sedang dijadikan TEMPLATE Copy setelan ke semua jam.
  let autoLiveCopySourceId = '';
  let autoLiveCopySourceChannelId = '';
  let autoLiveCopySourceJam = '';

  function channelLiveTerpilih() { return String(el('liveChannel')?.value || ''); }
  function kumpulkanLiveSettingsPerChannel() {
    const sumberMode = document.querySelector('#liveSumberTab .tab-mini-btn.aktif')?.dataset.sumber || 'unggah';
    const thumb = kumpulkanThumbnail();
    return {
      judul: el('liveJudul')?.value || '', deskripsi: el('liveDeskripsi')?.value || '',
      tags: (el('liveTags')?.value || '').split(',').map(x => x.trim()).filter(Boolean),
      orientasi: el('liveOrientasi')?.value || '', verticalStyle: el('liveVerticalGaya')?.value || '',
      privasi: el('livePrivasi')?.value || '', kategoriId: el('liveKategori')?.value || '',
      durasiMin: Number(el('liveDurasiMin')?.value) || 0, durasiMax: Number(el('liveDurasiMax')?.value) || 0,
      loop: !!el('liveLoop')?.checked, otomatis: !!el('liveOtomatis')?.checked,
      autoSubtitle: !!el('liveAutoSubtitle')?.checked,
      perpanjangPenonton: !!el('livePerpanjangPenonton')?.checked,
      madeWithAI: !!el('liveMadeWithAI')?.checked,
      subtitleJudul: el('liveSubtitleJudul')?.value || '', subtitleDeskripsi: el('liveSubtitleDeskripsi')?.value || '',
      sumberMode, berkas: el('liveBerkas')?.value || '', sumber: el('liveGdrive')?.value || '',
      thumbnail: thumb && thumb.mode ? thumb : null,
      // Opsi 4 — Acak
      acakMinEvent: Number(el('liveAcakMinEvent')?.value) || 0,
      acakMaxEvent: Number(el('liveAcakMaxEvent')?.value) || 0,
      acakMenit: Number(el('liveAcakMenit')?.value) || 0,
      acakGeser: Number(el('liveAcakGeser')?.value) || 5,
      acakJumlahPerJam: Number(el('liveAcakJumlahPerJam')?.value) || 1,
      acakMinVisitor: Number(el('liveAcakMinVisitor')?.value) || 2,
      acakExtendMenit: Number(el('liveAcakExtendMenit')?.value) || 60,
      acakMaxExtend: Number(el('liveAcakMaxExtend')?.value) || 2,
      acakStreamKeys: (el('liveAcakKeys')?.value || '').split(/\r?\n/).map(k => k.trim()).filter(Boolean),
      liveAbadi: !!el('liveAcakAbadi')?.checked,
      abadiVideo: kumpulkanAbadiVideo(),
      abadiThumb: kumpulkanAbadiThumb(),
      abadiJudul: (el('liveAbadiJudul')?.value || '').trim(),
      abadiDeskripsi: (el('liveAbadiDeskripsi')?.value || '').trim()
    };
  }

  // ── Live abadi: video & thumbnail pilihan sendiri ──
  function kumpulkanAbadiVideo() {
    const mode = el('liveAbadiVideoMode')?.value || 'ikut';
    if (mode === 'berkas') return { mode, berkas: (el('liveAbadiVideoBerkas')?.value || '').trim() };
    if (mode === 'gdrive') return { mode, tautan: (el('liveAbadiVideoTautan')?.value || '').trim() };
    return { mode: 'ikut' };
  }
  function kumpulkanAbadiThumb() {
    const mode = el('liveAbadiThumbMode')?.value || 'ikut';
    if (mode === 'single') return { mode, berkas: (el('liveAbadiThumbBerkas')?.value || '').trim() };
    if (mode === 'gdrive-file') return { mode, tautan: (el('liveAbadiThumbTautan')?.value || '').trim() };
    return { mode };
  }
  function terapkanAbadiPilihan(x) {
    const v = (x && x.abadiVideo) || {}, t = (x && x.abadiThumb) || {};
    if (el('liveAbadiJudul')) el('liveAbadiJudul').value = (x && x.abadiJudul) || '';
    if (el('liveAbadiDeskripsi')) el('liveAbadiDeskripsi').value = (x && x.abadiDeskripsi) || '';
    if (el('liveAbadiVideoMode')) el('liveAbadiVideoMode').value = ['berkas', 'gdrive'].includes(v.mode) ? v.mode : 'ikut';
    if (el('liveAbadiVideoBerkas')) el('liveAbadiVideoBerkas').value = v.berkas || '';
    if (el('liveAbadiVideoTautan')) el('liveAbadiVideoTautan').value = v.tautan || '';
    if (el('liveAbadiThumbMode')) el('liveAbadiThumbMode').value = ['tanpa', 'single', 'gdrive-file'].includes(t.mode) ? t.mode : 'ikut';
    if (el('liveAbadiThumbBerkas')) el('liveAbadiThumbBerkas').value = t.berkas || '';
    if (el('liveAbadiThumbTautan')) el('liveAbadiThumbTautan').value = t.tautan || '';
    tampilkanAbadiPilihan();
    pratinjauAbadiThumb();
  }
  function tampilkanAbadiPilihan() {
    const vm = el('liveAbadiVideoMode')?.value || 'ikut', tm = el('liveAbadiThumbMode')?.value || 'ikut';
    el('liveAbadiPilihan')?.classList.toggle('sembunyi', !el('liveAcakAbadi')?.checked);
    el('liveAbadiVideoBerkasGrup')?.classList.toggle('sembunyi', vm !== 'berkas');
    el('liveAbadiVideoTautanGrup')?.classList.toggle('sembunyi', vm !== 'gdrive');
    el('liveAbadiThumbBerkasGrup')?.classList.toggle('sembunyi', tm !== 'single');
    el('liveAbadiThumbTautanGrup')?.classList.toggle('sembunyi', tm !== 'gdrive-file');
  }
  async function pratinjauAbadiThumb() {
    const box = el('liveAbadiThumbPreview');
    if (!box) return;
    const th = kumpulkanAbadiThumb();
    if (!((th.mode === 'single' && th.berkas) || (th.mode === 'gdrive-file' && th.tautan))) { box.innerHTML = ''; return; }
    box.innerHTML = '<span class="petunjuk">◌ Memuat pratinjau…</span>';
    try {
      const d = await api('/studio/thumbnail/uji', { method: 'POST', body: JSON.stringify(th) });
      const t = d.terpilih || {};
      box.innerHTML = (t.previewUrl ? `<div class="thumb-preview-wrap"><img class="thumb-preview" src="${esc(t.previewUrl)}" alt="Pratinjau thumbnail" loading="lazy"></div>` : '') +
        `<span class="petunjuk">✅ ${esc(t.nama || '')}</span>`;
    } catch (e) { box.innerHTML = `<span class="petunjuk">❌ ${esc(e.message)}</span>`; }
  }
  async function pilihAbadiBerkas(mode) {
    if (typeof window.bukaPenjelajahBerkas !== 'function') return null;
    const cid = channelLiveTerpilih();
    if (!cid) { toast('Pilih channel dulu', 'galat'); return null; }
    try {
      const a = await api('/web/live-assets?channelId=' + encodeURIComponent(cid));
      const p = await window.bukaPenjelajahBerkas({ mode, rootDir: a.folder, lockRoot: true });
      return p && p[0] ? p[0] : null;
    } catch (e) { toast(e.message, 'galat'); return null; }
  }

  function terapkanLiveSettingsPerChannel(st) {
    const x = st && typeof st === 'object' ? st : {};
    if (el('liveJudul')) el('liveJudul').value = x.judul || '';
    if (el('liveDeskripsi')) el('liveDeskripsi').value = x.deskripsi || '';
    if (el('liveTags')) el('liveTags').value = Array.isArray(x.tags) ? x.tags.join(', ') : (x.tags || '');
    setOrientasi(x.orientasi || 'original');
    if (el('liveVerticalGaya')) el('liveVerticalGaya').value = x.verticalStyle || 'blur';
    if (el('livePrivasi')) el('livePrivasi').value = x.privasi || '';
    if (el('liveKategori')) el('liveKategori').value = x.kategoriId || '';
    if (el('liveDurasiMin')) el('liveDurasiMin').value = x.durasiMin || '';
    if (el('liveDurasiMax')) el('liveDurasiMax').value = x.durasiMax || '';
    if (el('liveLoop')) el('liveLoop').checked = !!x.loop;
    if (el('liveOtomatis')) el('liveOtomatis').checked = !!x.otomatis;
    if (el('liveAutoSubtitle')) el('liveAutoSubtitle').checked = !!x.autoSubtitle;
    if (el('livePerpanjangPenonton')) el('livePerpanjangPenonton').checked = !!x.perpanjangPenonton;
    if (el('liveMadeWithAI')) el('liveMadeWithAI').checked = x.madeWithAI === true;
    if (el('liveMadeWithAIJadwal')) el('liveMadeWithAIJadwal').checked = x.madeWithAI === true;
    if (el('liveSubtitleJudul')) el('liveSubtitleJudul').value = x.subtitleJudul || '';
    if (el('liveSubtitleDeskripsi')) el('liveSubtitleDeskripsi').value = x.subtitleDeskripsi || '';
    if (el('liveBerkas')) el('liveBerkas').value = x.berkas || '';
    if (el('liveGdrive')) el('liveGdrive').value = x.sumber || '';
    // Opsi 4 — Acak
    if (el('liveAcakMinEvent')) el('liveAcakMinEvent').value = x.acakMinEvent || 8;
    if (el('liveAcakMaxEvent')) el('liveAcakMaxEvent').value = x.acakMaxEvent || 15;
    if (el('liveAcakMenit')) el('liveAcakMenit').value = x.acakMenit || 15;
    if (el('liveAcakGeser')) el('liveAcakGeser').value = x.acakGeser || 5;
    if (el('liveAcakJumlahPerJam')) el('liveAcakJumlahPerJam').value = x.acakJumlahPerJam || 1;
    if (el('liveAcakMinVisitor')) el('liveAcakMinVisitor').value = x.acakMinVisitor || 2;
    if (el('liveAcakExtendMenit')) el('liveAcakExtendMenit').value = x.acakExtendMenit || 60;
    if (el('liveAcakMaxExtend')) el('liveAcakMaxExtend').value = x.acakMaxExtend || 2;
    if (el('liveAcakKeys')) el('liveAcakKeys').value = Array.isArray(x.acakStreamKeys) ? x.acakStreamKeys.join('\n') : '';
    if (el('liveAcakAbadi')) el('liveAcakAbadi').checked = x.liveAbadi === true;
    terapkanAbadiPilihan(x);
    // Restore jam list into massal textarea so user can see previous settings
    if (el('liveAcakJamMassal')) {
      el('liveAcakJamMassal').value = Array.isArray(x.jamList) ? x.jamList.join('\n') : '';
    }
    // Restore source tab only if this channel actually has a saved choice.
    document.querySelectorAll('#liveSumberTab .tab-mini-btn').forEach(b => b.classList.remove('aktif'));
    const tab = document.querySelector(`#liveSumberTab .tab-mini-btn[data-sumber="${String(x.sumberMode || 'unggah').replace(/"/g,'\\"')}"]`) || document.querySelector('#liveSumberTab .tab-mini-btn[data-sumber="unggah"]');
    if (tab) tab.classList.add('aktif');
    const sm = x.sumberMode || 'unggah';
    el('liveGrupUnggah')?.classList.toggle('sembunyi', sm !== 'unggah');
    el('liveGrupLokal')?.classList.toggle('sembunyi', !(sm === 'lokal' || sm === 'server'));
    el('liveGrupGdrive')?.classList.toggle('sembunyi', sm !== 'gdrive');
    // Thumbnail is reset for safety if the channel has no saved thumbnail.
    thumbMode = x.thumbnail?.mode || '';
    document.querySelectorAll('#thumbTab .tab-mini-btn').forEach(b => b.classList.toggle('aktif', (b.dataset.thumb || '') === thumbMode));
    ['thumbBerkas','thumbFolder','thumbTautan'].forEach(id => { if (el(id)) el(id).value = ''; });
    if (x.thumbnail?.berkas && el('thumbBerkas')) el('thumbBerkas').value = x.thumbnail.berkas;
    if (x.thumbnail?.folder && el('thumbFolder')) el('thumbFolder').value = x.thumbnail.folder;
    if (x.thumbnail?.tautan && el('thumbTautan')) el('thumbTautan').value = x.thumbnail.tautan;
    tampilkanGrupThumb();
  }

  let channelBelumDimuat = '';
  async function simpanLiveSettingsPerChannel({ silent=false } = {}) {
    const cid = channelLiveTerpilih();
    if (!cid) { if (!silent) toast('Pilih channel dulu', 'galat'); return false; }
    if (channelBelumDimuat === cid) { toast('Setelan channel ini belum selesai dimuat. Pilih ulang channelnya.', 'galat'); return false; }
    const settings = kumpulkanLiveSettingsPerChannel();
    try {
      await api('/studio/live-settings', { method: 'PUT', body: JSON.stringify({ channelId: cid, settings }) });
      if (!silent) toast('Setelan Live disimpan khusus untuk channel ini', 'ok');
      return true;
    } catch (e) { if (!silent) toast(e.message, 'galat'); return false; }
  }

  async function muatLiveSettingsPerChannel(cid) {
    if (!cid) return {};
    const d = await api('/studio/live-settings?channelId=' + encodeURIComponent(cid));
    return d.settings || {};
  }

  window.ytmadsChannelLiveTerpilih = channelLiveTerpilih;

  function setJamHarianChannel(channelId, daftarJam) {
    const id = String(channelId || '');
    const jam = [...new Set((daftarJam || []).map(normalJam).filter(Boolean))].sort();
    if (id) autoLiveState.set(id, { ...(autoLiveState.get(id) || {}), jam: jam.slice() });
    jamHarian = jam.slice();
    renderJamChip();
  }

  function simpanJamHarianKeState() {
    const id = channelLiveTerpilih();
    if (!id) return;
    autoLiveState.set(id, { ...(autoLiveState.get(id) || {}), jam: jamHarian.slice() });
  }

  function muatStateJamChannel(channelId) {
    const id = String(channelId || '');
    const st = autoLiveState.get(id);
    jamHarian = st ? (st.jam || []).slice() : [];
    renderJamChip();
    if (el('liveAutoJam')) el('liveAutoJam').value = jamHarian[0] || '';
    if (el('liveAutoJamMassal')) el('liveAutoJamMassal').value = '';
  }

  function normalJam(v) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '').trim());
    if (!m) return '';
    return String(Math.min(23, Number(m[1]))).padStart(2, '0') + ':' + m[2];
  }

  function renderJamChip() {
    const box = el('liveAutoJamChip');
    if (!box) return;
    if (!jamHarian.length) {
      box.innerHTML = '<div class="petunjuk">Belum ada jam ditambahkan. Pilih jam lalu klik <b>Tambah jam</b>.</div>';
      return;
    }
    box.innerHTML = '<div class="petunjuk" style="margin-bottom:6px">Jam live yang akan disimpan:</div>' +
      jamHarian.map(j =>
        `<span class="pill pill-ungu" style="margin:0 6px 6px 0">tiap hari ${esc(j)} WIB
          <button type="button" class="btn btn-hantu btn-kecil" data-hapus-jam="${esc(j)}" style="margin-left:4px">×</button>
        </span>`
      ).join('');
  }

  function tambahJamHarian(v) {
    const jam = normalJam(v || el('liveAutoJam')?.value);
    if (!jam) { toast('Isi jam mulai (WIB) dulu', 'galat'); return; }
    if (!jamHarian.includes(jam)) jamHarian.push(jam);
    jamHarian.sort();
    simpanJamHarianKeState();
    renderJamChip();
  }

  function parseJamMassal(teks) {
    const mentah = String(teks || '')
      .split(/[\s,;|/]+/)
      .map(x => x.trim())
      .filter(Boolean);
    const hasil = [];
    const tolak = [];
    mentah.forEach(x => {
      const j = normalJam(x);
      if (!j) { tolak.push(x); return; }
      if (!hasil.includes(j)) hasil.push(j);
    });
    hasil.sort();
    return { hasil, tolak };
  }

  function masukkanJamMassal({ ganti = false } = {}) {
    const { hasil, tolak } = parseJamMassal(el('liveAutoJamMassal')?.value || '');
    if (!hasil.length) {
      toast('Isi jam di kotak besar dulu, contoh:\n07:00\n08:00\n09:00', 'galat');
      return;
    }
    if (ganti) jamHarian = hasil.slice();
    else hasil.forEach(j => { if (!jamHarian.includes(j)) jamHarian.push(j); });
    jamHarian.sort();
    simpanJamHarianKeState();
    renderJamChip();
    toast((ganti ? 'Jam diganti: ' : 'Jam ditambah: ') + hasil.join(', ') +
      (tolak.length ? ' · dilewati: ' + tolak.join(', ') : ''), 'ok');
  }

  function gantiModeJam(mode) {
    document.querySelectorAll('#liveJamModeTab .tab-mini-btn').forEach(b => {
      b.classList.toggle('aktif', b.dataset.jamMode === mode);
    });
    el('liveJamModeSatu')?.classList.toggle('sembunyi', mode !== 'satu');
    el('liveJamModeMassal')?.classList.toggle('sembunyi', mode !== 'massal');
  }

  const NEGARA_SUBTITLE = [
    ['🇺🇸', 'USA'], ['🇬🇧', 'UK'], ['🇨🇦', 'Canada'], ['🇦🇺', 'Australia'],
    ['🇳🇿', 'New Zealand'], ['🇮🇪', 'Ireland'], ['🇮🇳', 'India'],
    ['🇸🇬', 'Singapore'], ['🇵🇭', 'Philippines'], ['🇿🇦', 'South Africa'],
    ['🇷🇺', 'Russia'], ['🇩🇪', 'Germany'], ['🇫🇷', 'France'], ['🇪🇸', 'Spain'],
    ['🇮🇹', 'Italy'], ['🇧🇷', 'Brazil'], ['🇲🇽', 'Mexico'], ['🇯🇵', 'Japan'],
    ['🇰🇷', 'South Korea'], ['🇨🇳', 'China'], ['🇹🇼', 'Taiwan'],
    ['🇮🇩', 'Indonesia'], ['🇲🇾', 'Malaysia'], ['🇻🇳', 'Vietnam'],
    ['🇹🇭', 'Thailand'], ['🇹🇷', 'Turkey'], ['🇺🇦', 'Ukraine'],
    ['🇵🇱', 'Poland'], ['🇳🇱', 'Netherlands'], ['🇸🇪', 'Sweden'],
    ['🇳🇴', 'Norway'], ['🇩🇰', 'Denmark'], ['🇫🇮', 'Finland']
  ];
  const SPIN_SUBTITLE_CONTOH = '{Soap Collection Unpacking Sounds|Unpacking Soap Collection|Soap Collection Unboxing} | {No Talking|No Voice|Silent ASMR} | {ASMR SOAP|Soap ASMR|Relaxing Soap ASMR}';

  function bangunTemplateNegara(inti) {
    const isi = String(inti || SPIN_SUBTITLE_CONTOH).trim() || SPIN_SUBTITLE_CONTOH;
    return NEGARA_SUBTITLE.map(([bendera, nama]) =>
      `${bendera} ${nama}\n\`\`\`\n${isi}\n\`\`\``
    ).join('\n\n');
  }

  function namaChannelLive(id) {
    const s = el('liveChannel');
    if (!s) return id || '—';
    const o = [...s.options].find(x => x.value === id);
    return (o && o.textContent) ? o.textContent : (id || '—');
  }

  function namaGambarJadwal(j) {
    if (j.gambarNama) return j.gambarNama;
    const th = j.thumbnail || {};
    const p = th.berkas || th.file || '';
    if (p) return String(p).split(/[\\/]/).pop();
    if (th.mode === 'folder' && th.folder) return 'acak dari folder';
    if ((th.mode === 'gdrive-folder' || th.mode === 'gdrive-file') && th.tautan) {
      if (/\/folders\//i.test(th.tautan)) return j.gambarNama || 'acak dari folder GDrive';
      return 'GDrive gambar';
    }
    return '—';
  }
  function namaVideoJadwal(j) {
    if (j.videoNama) return j.videoNama;
    const p = j.berkas || '';
    if (p) return String(p).split(/[\\/]/).pop();
    if (j.sumber) {
      if (/\/folders\//i.test(j.sumber)) return j.videoNama || 'acak dari folder GDrive';
      return 'GDrive: ' + j.sumber.slice(-20);
    }
    return '—';
  }

  // Rencana thumbnail per jadwal (dari /auto-live/thumb-rencana) — diisi saat panel dimuat.
  let thumbRencanaPeta = {};
  function kotakThumbJadwal(j) {
    const r = thumbRencanaPeta[j.id];
    if (!r) return '';
    const ikon = { terpasang: '✅', setelan: '✅', acak: '🎲', kosong: '∅', hilang: '❌', galat: '❌' }[r.status] || '';
    return `<div class="atas-1">
      ${r.previewUrl ? `<div class="thumb-preview-wrap" style="width:min(100%,220px);margin:6px 0"><img class="thumb-preview" src="${esc(r.previewUrl)}" alt="Thumbnail jadwal" loading="lazy"></div>` : ''}
      <span class="petunjuk">${ikon} Thumbnail saat live: <b>${esc(r.nama || '—')}</b> · ${esc(r.label || '')}</span>
    </div>`;
  }

  function kartuAutoLive(j) {
    const jam = j.jam || (j.mulai || '').slice(11, 16) || '—';
    const video = namaVideoJadwal(j);
    const gambar = namaGambarJadwal(j);
    return `<div class="jadwal-item${j.aktif ? '' : ' jadwal-mati'}">
      <div class="jadwal-atas">
        <span class="jadwal-judul">${esc(namaChannelLive(j.channelId))}</span>
        <span class="pill pill-ungu">setelan channel ini · ${esc(jam)} WIB</span>
        ${j.autoSubtitle ? '<span class="pill pill-biru">judul &amp; deskripsi negara</span>' : ''}
        ${j.orientasi === 'vertikal' ? '<span class="pill pill-biru">vertikal</span>' : (j.orientasi === 'original' || !j.orientasi ? '<span class="pill">original</span>' : '')}
      </div>
      <div class="jadwal-meta">
        <span>judul <b>${esc(j.judul || '(tanpa judul)')}</b></span>
        <span>${esc(j.privasi || '')}</span>
        <span>channel ID <b>${esc(j.channelId || '—')}</b></span>
      </div>
      <div class="jadwal-meta">
        <span>video <b title="${esc(j.berkas || '')}">${esc(video)}</b></span>
        <span>gambar <b title="${esc((j.thumbnail && j.thumbnail.berkas) || '')}">${esc(gambar)}</b></span>
        <span>stream key <b>${j.streamKey ? esc(j.streamKey.slice(0, 16)) + '...' : '<span style="color:#f66">belum diisi</span>'}</b></span>
      </div>
      ${kotakThumbJadwal(j)}
      <div class="tabel-bungkus atas-1">
        <table class="tabel"><thead><tr><th>Jam</th><th>Video</th><th>Gambar</th><th>Status</th><th>Mulai berikutnya</th><th>Durasi</th><th>Hasil terakhir</th></tr></thead>
        <tbody><tr>
          <td><b>${esc(jam)}</b> WIB</td>
          <td>
            <select class="inline-edit inline-video" data-jadwal-id="${esc(j.id)}" data-current="${esc(video)}" style="max-width:180px;font-size:12px">
              <option value="${esc(j.berkas || video)}">${esc(video)}</option>
            </select>
          </td>
          <td>
            <select class="inline-edit inline-gambar" data-jadwal-id="${esc(j.id)}" data-current="${esc(gambar)}" style="max-width:140px;font-size:12px">
              <option value="${esc((j.thumbnail && j.thumbnail.berkas) || gambar)}">${esc(gambar)}</option>
            </select>
          </td>
          <td>${j.aktif ? '<span class="pill pill-biru">aktif</span>' : '<span class="pill pill-abu">mati</span>'}${j.siaranId ? ' <span class="pill pill-ok">tayang</span>' : ''}</td>
          <td>${esc((j.mulai || '').replace('T', ' ') || '—')} WIB</td>
          <td style="white-space:nowrap">
            <input type="number" class="inline-edit inline-durasi-min" data-jadwal-id="${esc(j.id)}" value="${j.durasiMin || j.durasiMenit || 0}" min="1" max="1440" style="width:48px;font-size:12px"> –
            <input type="number" class="inline-edit inline-durasi-max" data-jadwal-id="${esc(j.id)}" value="${j.durasiMax || j.durasiMenit || 0}" min="1" max="1440" style="width:48px;font-size:12px"> mnt
          </td>
          <td>${esc(j.hasil || '—')}</td>
        </tr></tbody></table>
      </div>
      <div class="jadwal-aksi atas-1">
        <button class="btn btn-utama btn-kecil" data-autolive-muat="${esc(j.id)}">Edit setelan ini</button>
        <button class="btn btn-hantu btn-kecil" data-autolive-salin="${esc(j.id)}" data-sasaran="jam">⧉ Copy setelan ke semua jam</button>
        <button class="btn btn-hantu btn-kecil" data-autolive-toggle="${esc(j.id)}" data-aktif="${j.aktif ? '1' : '0'}">${j.aktif ? 'Matikan' : 'Aktifkan'}</button>
        <button class="btn btn-bahaya btn-kecil" data-autolive-hapus="${esc(j.id)}" title="Hapus jadwal ini">🗑 Hapus</button>
        <label class="centang" style="margin:0 8px;display:inline-flex;align-items:center;gap:4px"><input type="checkbox" data-ai-jadwal="${esc(j.id)}"${j.madeWithAI ? ' checked' : ''}> AI</label>
        <button class="btn btn-utama btn-kecil" data-autolive-simpan="${esc(j.id)}">Save</button>
      </div>
    </div>`;
  }

  // PANEL JADWAL = OPT-IN. Default selalu tersembunyi; hanya tombol user yang boleh membuka.
  // Gunakan atribut hidden sebagai pengaman kedua agar CSS/cache lama tidak pernah membuat panel tampil.
  // Setiap pemuatan auto-live diberi nomor urut. Request lama yang selesai
  // belakangan TIDAK BOLEH menimpa tampilan channel yang baru dipilih.
  // Ini penting karena /studio/auto-live dipanggil async dan user bisa cepat
  // berpindah channel.
  let autoLiveLoadSeq = 0;


  async function populateInlineSelects(channelId) {
    if (!channelId) return;
    try {
      // 1. Ambil berkas lokal milik channel ini
      const d = await api('/web/aset/channel/' + encodeURIComponent(channelId));
      const berkas = Array.isArray(d.berkas) ? d.berkas : [];

      let videos = [];
      let gambar = [];
      for (const b of berkas) {
        if (b.jenis === 'video') videos.push(b.nama);
        else if (b.jenis === 'gambar') gambar.push(b.nama);
      }

      // 2. Ambil juga dari Sumber Video (Google Drive) kalau ada folder
      try {
        const gdriveTautan = (el('liveGdrive')?.value || '').trim();
        if (gdriveTautan && /\/folders\//i.test(gdriveTautan)) {
          const gd = await api('/studio/live/daftar-gdrive', {
            method: 'POST',
            body: JSON.stringify({ tautan: gdriveTautan, jenis: 'video' })
          });
          const gdBerkas = gd.berkas || [];
          for (const b of gdBerkas) {
            const nama = b.nama || ('gdrive-' + String(b.id || '').slice(0, 8));
            if (nama && !videos.includes(nama)) videos.push(nama);
          }
        }
      } catch (_) {}

      // 3. Ambil juga dari Sampul Siaran (Google Drive) kalau ada folder
      try {
        const thumbTautan = (el('thumbTautan')?.value || '').trim();
        if (thumbTautan && /\/folders\//i.test(thumbTautan)) {
          const gd = await api('/studio/live/daftar-gdrive', {
            method: 'POST',
            body: JSON.stringify({ tautan: thumbTautan, jenis: 'gambar' })
          });
          const gdBerkas = gd.berkas || [];
          for (const b of gdBerkas) {
            const nama = b.nama || ('gdrive-' + String(b.id || '').slice(0, 8));
            if (nama && !gambar.includes(nama)) gambar.push(nama);
          }
        }
      } catch (_) {}

      videos.sort((a, b) => a.localeCompare(b, 'id'));
      gambar.sort((a, b) => a.localeCompare(b, 'id'));

      // 2. Tambahkan juga nama yang sedang dipakai di jadwal ini (supaya tidak hilang)
      document.querySelectorAll('select.inline-video').forEach(sel => {
        const cur = sel.dataset.current || '';
        if (cur && !videos.includes(cur)) videos.push(cur);
      });
      document.querySelectorAll('select.inline-gambar').forEach(sel => {
        const cur = sel.dataset.current || '';
        if (cur && !gambar.includes(cur)) gambar.push(cur);
      });

      // 3. Isi dropdown video
      document.querySelectorAll('select.inline-video').forEach(sel => {
        const current = sel.dataset.current || sel.value || '';
        sel.innerHTML = '';
        if (!videos.length) {
          const o = document.createElement('option');
          o.value = current;
          o.textContent = current || '(belum ada video)';
          sel.appendChild(o);
          return;
        }
        videos.forEach(nama => {
          const o = document.createElement('option');
          o.value = nama;
          o.textContent = nama;
          if (nama === current) o.selected = true;
          sel.appendChild(o);
        });
        // pastikan current tetap terpilih kalau ada
        if (current && !videos.includes(current)) {
          const o = document.createElement('option');
          o.value = current;
          o.textContent = current + ' (saat ini)';
          o.selected = true;
          sel.appendChild(o);
        }
      });

      // 4. Isi dropdown gambar
      document.querySelectorAll('select.inline-gambar').forEach(sel => {
        const current = sel.dataset.current || sel.value || '';
        sel.innerHTML = '';
        if (!gambar.length) {
          const o = document.createElement('option');
          o.value = current;
          o.textContent = current || '(belum ada gambar)';
          sel.appendChild(o);
          return;
        }
        gambar.forEach(nama => {
          const o = document.createElement('option');
          o.value = nama;
          o.textContent = nama;
          if (nama === current) o.selected = true;
          sel.appendChild(o);
        });
        if (current && !gambar.includes(current)) {
          const o = document.createElement('option');
          o.value = current;
          o.textContent = current + ' (saat ini)';
          o.selected = true;
          sel.appendChild(o);
        }
      });

      console.log('[inline] channel', channelId, 'videos:', videos.length, 'gambar:', gambar.length, 'folder:', kanal && kanal.nama);
    } catch (e) {
      console.warn('Gagal isi dropdown aset:', e.message);
    }
  }


  async function muatBahanLokal() {
    const cid = channelLiveTerpilih();
    const panel = el('autoLiveBahanLokalPanel');
    if (!panel) return;
    if (!cid) {
      panel.style.display = 'block';
      panel.innerHTML = '<div class="petunjuk" style="padding:8px">Pilih channel dulu.</div>';
      return;
    }
    panel.style.display = 'block';
    panel.innerHTML = '<div class="petunjuk" style="padding:8px">◌ Membaca bahan lokal…</div>';
    try {
      const d = await api('/web/aset/channel/' + encodeURIComponent(cid));
      const berkas = Array.isArray(d.berkas) ? d.berkas : [];
      const folderNama = d.folder || ('channel__' + cid);
      if (!berkas.length) {
        panel.innerHTML = '<div class="petunjuk" style="padding:8px">Belum ada bahan di folder aset channel ini.<br><span style="font-size:12px">Simpan video & gambar di folder:<br><b>aset/' + esc(folderNama) + '/</b></span></div>';
        return;
      }
      const videos = berkas.filter(b => b.jenis === 'video');
      const gambar = berkas.filter(b => b.jenis === 'gambar');
      let html = '<div class="petunjuk" style="padding:4px 8px 6px;font-weight:600;background:var(--ungu-halus,#f3e8ff);border-radius:6px;margin-bottom:6px">📁 Folder channel ini: aset/' + esc(folderNama) + '/<br><span style="font-weight:500">' + videos.length + ' video · ' + gambar.length + ' gambar</span></div>';
      if (videos.length) {
        html += '<div style="font-size:12px;font-weight:600;margin:6px 0 2px">🎬 Video</div>';
        html += videos.map(b => '<div class="unggah-item" style="padding:4px 8px;font-size:13px">🎬 ' + esc(b.nama) + '</div>').join('');
      }
      if (gambar.length) {
        html += '<div style="font-size:12px;font-weight:600;margin:6px 0 2px">🖼 Gambar</div>';
        html += gambar.map(b => '<div class="unggah-item" style="padding:4px 8px;font-size:13px">🖼 ' + esc(b.nama) + '</div>').join('');
      }
      panel.innerHTML = html;
      // Refresh dropdowns juga
      populateInlineSelects(cid);
    } catch (e) {
      panel.innerHTML = '<div class="petunjuk" style="padding:8px;color:var(--merah-galat)">❌ ' + esc(e.message) + '</div>';
    }
  }

  async function muatAutoLive({ bukaPanel = false } = {}) {
    const loadSeq = ++autoLiveLoadSeq;
    const cid = channelLiveTerpilih();
    const panel = el('autoLiveDaftarPanel');
    const daftarEl = el('autoLiveDaftar');

    // Panel adalah opt-in. Hanya klik user yang boleh membukanya.
    // Saat request lama selesai setelah user pindah channel, jangan ubah panel.
    if (loadSeq !== autoLiveLoadSeq || cid !== channelLiveTerpilih()) return;
    if (panel) panel.hidden = !bukaPanel;
    const btnPanel = el('autoLiveDaftarToggleBtn');
    if (btnPanel) {
      btnPanel.textContent = bukaPanel ? '▾ Sembunyikan jadwal channel ini' : '▸ Tampilkan jadwal channel ini';
      btnPanel.setAttribute('aria-expanded', bukaPanel ? 'true' : 'false');
    }

    try {
      const qs = cid ? ('?channelId=' + encodeURIComponent(cid)) : '';
      const d = await api('/studio/auto-live' + qs);
      // Abaikan response lama: user mungkin sudah memilih channel lain.
      if (loadSeq !== autoLiveLoadSeq || cid !== channelLiveTerpilih()) return;
      tampilStatusScheduler(!!(d.scheduler && d.scheduler.aktif));

      // Server is already channel-scoped. Filter once more defensively so a
      // malformed/stale response can NEVER render another channel here.
      const daftar = Array.isArray(d.daftar) ? d.daftar : [];
      const rowsChannel = cid
        ? daftar.filter(x => String(x.channelId || '') === String(cid))
        : [];

      const jamsChannel = [...new Set(rowsChannel
        .map(x => x.jam || (x.mulai || '').slice(11, 16))
        .map(normalJam)
        .filter(Boolean))].sort();
      setJamHarianChannel(cid, jamsChannel);

      if (!cid) {
        if (daftarEl) daftarEl.innerHTML = '<div class="petunjuk">Pilih channel terlebih dahulu.</div>';
        return;
      }
      if (!rowsChannel.length) {
        if (daftarEl) daftarEl.innerHTML = '<div class="petunjuk">Channel ini belum memiliki jadwal auto live harian. Jadwal channel lain tidak ditampilkan dan tidak dipakai.</div>';
        return;
      }
      // Pratinjau thumbnail hanya diminta saat panel terbuka (lokal, tanpa kuota YouTube).
      thumbRencanaPeta = {};
      if (bukaPanel) {
        try {
          const tr = await api('/studio/auto-live/thumb-rencana?channelId=' + encodeURIComponent(cid));
          if (loadSeq !== autoLiveLoadSeq || cid !== channelLiveTerpilih()) return;
          thumbRencanaPeta = tr.rencana || {};
        } catch (_) {}
      }
      if (daftarEl) daftarEl.innerHTML = rowsChannel.map(kartuAutoLive).join('');
      // Isi dropdown video & gambar dari aset channel
      populateInlineSelects(cid);
    } catch (_) {
      if (loadSeq !== autoLiveLoadSeq || cid !== channelLiveTerpilih()) return;
      if (daftarEl) daftarEl.innerHTML = cid
        ? '<div class="petunjuk">Gagal memuat jadwal channel ini.</div>'
        : '<div class="petunjuk">Pilih channel terlebih dahulu.</div>';
    }
  }

  function muatSetinganAutoLive(id) {
    // First locate the row, then reload ONLY that channel from the server.
    // Never fall back to the first row of another channel.
    api('/studio/auto-live?id=' + encodeURIComponent(id)).then(d => {
      const all = d.daftar || [];
      const j = all.find(x => x.id === id);
      if (!j) return;
      const cid = String(j.channelId || '');
      autoLiveCopySourceId = String(id);
      autoLiveCopySourceChannelId = cid;
      return api('/studio/auto-live?channelId=' + encodeURIComponent(cid)).then(scoped => {
        const daftar = (scoped.daftar || []).filter(x => String(x.channelId || '') === cid);
        const current = daftar.find(x => x.id === id) || null;
        if (!current) return;
        const sechannel = daftar;
        const j = current;
        autoLiveCopySourceJam = j.jam || (j.mulai || '').slice(11, 16) || '';
      const jams = [...new Set(sechannel.map(x => x.jam || (x.mulai || '').slice(11, 16)).filter(Boolean))].sort();
      if (el('liveChannel') && j.channelId) el('liveChannel').value = j.channelId;
      setJamHarianChannel(j.channelId, jams);
      if (el('liveJudul') && j.judul) el('liveJudul').value = j.judul;
      if (el('liveDeskripsi') && j.deskripsi != null) el('liveDeskripsi').value = j.deskripsi;
      if (el('livePrivasi') && j.privasi) el('livePrivasi').value = j.privasi;
      setOrientasi(j.orientasi || 'original');
      if (el('liveVerticalGaya')) el('liveVerticalGaya').value = j.verticalStyle || 'blur';
      if (el('liveKategori') && j.kategoriId) el('liveKategori').value = j.kategoriId;
      if (el('liveDurasiMin')) el('liveDurasiMin').value = j.durasiMin || j.durasiMenit || 0;
      if (el('liveDurasiMax')) el('liveDurasiMax').value = j.durasiMax || j.durasiMenit || 0;
      if (el('liveAutoSubtitle')) el('liveAutoSubtitle').checked = !!j.autoSubtitle;
      if (el('livePerpanjangPenonton')) el('livePerpanjangPenonton').checked = !!j.perpanjangPenonton;
      if (el('liveMadeWithAI')) el('liveMadeWithAI').checked = j.madeWithAI === true;
      if (el('liveMadeWithAIJadwal')) el('liveMadeWithAIJadwal').checked = j.madeWithAI === true;
      if (el('liveSubtitleJudul')) el('liveSubtitleJudul').value = j.subtitleJudul || '';
      if (el('liveSubtitleDeskripsi')) el('liveSubtitleDeskripsi').value = j.subtitleDeskripsi || '';
      // Untuk Copy, thumbnail harus berasal dari slot sumber, bukan setting channel lama.
      thumbMode = j.thumbnail?.mode || '';
      ['thumbBerkas','thumbFolder','thumbTautan'].forEach(fid => { if (el(fid)) el(fid).value = ''; });
      if (j.thumbnail?.berkas && el('thumbBerkas')) el('thumbBerkas').value = j.thumbnail.berkas;
      if (j.thumbnail?.folder && el('thumbFolder')) el('thumbFolder').value = j.thumbnail.folder;
      if (j.thumbnail?.tautan && el('thumbTautan')) el('thumbTautan').value = j.thumbnail.tautan;
      tampilkanGrupThumb();
      if (el('liveBerkas')) el('liveBerkas').value = j.berkas || '';
      if (el('liveGdrive')) el('liveGdrive').value = j.sumber || '';
      document.querySelectorAll('#liveSumberTab .tab-mini-btn').forEach(b => b.classList.remove('aktif'));
      const sumberTab = j.sumber
        ? document.querySelector('#liveSumberTab .tab-mini-btn[data-sumber="gdrive"]')
        : (document.querySelector('#liveSumberTab .tab-mini-btn[data-sumber="server"]') || document.querySelector('#liveSumberTab .tab-mini-btn[data-sumber="unggah"]'));
      if (sumberTab) sumberTab.classList.add('aktif');
      const sm = j.sumber ? 'gdrive' : 'server';
      el('liveGrupUnggah')?.classList.toggle('sembunyi', sm !== 'unggah');
      el('liveGrupLokal')?.classList.toggle('sembunyi', !(sm === 'lokal' || sm === 'server'));
      el('liveGrupGdrive')?.classList.toggle('sembunyi', sm !== 'gdrive');
      if (el('liveAutoJam')) el('liveAutoJam').value = j.jam || (j.mulai || '').slice(11, 16) || '';
        perbaruiTombolCopyAll();
        toast('Setingan jam ' + (j.jam || (j.mulai || '').slice(11,16)) + ' dimuat sebagai sumber. Ubah setelan lalu gunakan Copy setelan ke semua jam.', 'ok');
        el('liveJudul')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }).catch(e => toast(e.message, 'galat'));
  }

  async function hapusSemuaJadwalChannel() {
    const cid = channelLiveTerpilih();
    if (!cid) { toast('Pilih channel dulu', 'galat'); return; }
    const daftarEl = el('autoLiveDaftar');
    const jumlahKartu = daftarEl ? daftarEl.querySelectorAll('.jadwal-item').length : 0;
    if (!confirm('Hapus SEMUA jadwal channel ini (' + jumlahKartu + ' item)?\nTidak bisa dibatalkan.')) return;

    const btn = el('autoLiveHapusSemuaBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Menghapus…'; }

    // Kosongkan tampilan dulu supaya user langsung lihat perubahan
    if (daftarEl) daftarEl.innerHTML = '<div class="petunjuk">Menghapus…</div>';

    try {
      const d = await api('/studio/auto-live/hapus-semua', {
        method: 'POST',
        body: JSON.stringify({ channelId: cid })
      });
      toast((d.jumlah || 0) + ' jadwal dihapus', 'ok');
      setJamHarianChannel(cid, []);
      if (daftarEl) daftarEl.innerHTML = '<div class="petunjuk">Semua jadwal channel ini sudah dihapus.</div>';
      muatAutoLive({ bukaPanel: true });
    } catch (e) {
      toast('Gagal hapus: ' + e.message, 'galat');
      if (daftarEl) daftarEl.innerHTML = '<div class="petunjuk">Gagal menghapus. Coba lagi.</div>';
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🗑 Hapus semua jadwal channel ini'; }
    }
  }

  async function muatDaftarMulti() {
    const sumber = el('liveGdrive')?.value || '';
    if (!sumber) { toast('Isi tautan folder GDrive dulu di sumber video', 'galat'); return; }
    const box = el('liveMultiDaftar');
    if (box) box.innerHTML = 'Memuat…';
    try {
      const d = await api('/studio/gdrive/daftar?tautan=' + encodeURIComponent(sumber));
      const videos = (d.daftar || []).filter(f => /\.(mp4|mkv|webm|mov|avi|m4v)$/i.test(f.nama || ''));
      if (!videos.length) { if (box) box.innerHTML = 'Tidak ada video.'; return; }
      window._multiVideos = videos;
      if (box) {
        box.innerHTML = '<div class="petunjuk">' + videos.length + ' video:</div>' +
          videos.map((v, i) => `<div class="pill" style="margin:2px">${i+1}. ${esc(v.nama)}</div>`).join('');
      }
      toast(videos.length + ' video dimuat', 'ok');
    } catch (e) {
      if (box) box.innerHTML = 'Gagal: ' + e.message;
      toast(e.message, 'galat');
    }
  }

  async function buatMultiVideo() {
    const cid = channelLiveTerpilih();
    if (!cid) { toast('Pilih channel dulu', 'galat'); return; }
    const videos = window._multiVideos || [];
    if (!videos.length) { toast('Muat daftar video dulu', 'galat'); return; }
    const master = Number(el('liveMultiMaster')?.value) || 5;
    const jumlahEvent = Number(el('liveMultiEvent')?.value) || 25;
    const geser = Number(el('liveMultiGeser')?.value) || 5;
    const durasiSatuan = el('liveMultiDurasiSatuan')?.value || 'menit';
    const faktorDurasi = durasiSatuan === 'jam' ? 60 : 1;
    const durasiMinInput = Number(el('liveMultiDurasiMin')?.value);
    const durasiMaxInput = Number(el('liveMultiDurasiMax')?.value);
    if (!Number.isFinite(durasiMinInput) || !Number.isFinite(durasiMaxInput) || durasiMinInput < 1 || durasiMaxInput < durasiMinInput) {
      toast('Durasi minimum/maksimum tidak valid. Maksimum harus sama atau lebih besar dari minimum.', 'galat'); return;
    }
    const durasiMinMenit = Math.round(durasiMinInput * faktorDurasi);
    const durasiMaxMenit = Math.round(durasiMaxInput * faktorDurasi);
    if (durasiMinMenit < 1 || durasiMaxMenit > 1440) { toast('Durasi harus antara 1 menit dan 24 jam.', 'galat'); return; }
    // Input UI menggunakan format 12 jam + AM/PM; API tetap menerima HH:mm format 24 jam.
    const konversiJam12Ke24 = (nilai, ampm) => {
      const m = String(nilai || '').trim().match(/^(0?[1-9]|1[0-2]):([0-5][0-9])$/);
      if (!m) return '';
      let jam = Number(m[1]) % 12;
      if (ampm === 'PM') jam += 12;
      return String(jam).padStart(2, '0') + ':' + m[2];
    };
    const mulai = konversiJam12Ke24(el('liveMultiMulai')?.value, el('liveMultiMulaiAmPm')?.value || 'AM');
    const selesai = konversiJam12Ke24(el('liveMultiSelesai')?.value, el('liveMultiSelesaiAmPm')?.value || 'PM');
    if (!mulai || !selesai) { toast('Jam harus format 12 jam, contoh 08:00 AM atau 06:30 PM', 'galat'); return; }
    const streamKeysInput = (el('liveMultiKeys')?.value || '').split(/\r?\n/).map(k => k.trim()).filter(Boolean);
    if (!streamKeysInput.length) { toast('Tempel minimal satu stream key di kotak Stream Key', 'galat'); return; }
    // Acak salinan key yang ditempel pengguna; isi textarea tidak diubah dan tidak membuat key baru.
    for (let i = streamKeysInput.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [streamKeysInput[i], streamKeysInput[j]] = [streamKeysInput[j], streamKeysInput[i]];
    }

    const btn = el('liveMultiBuatBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Membuat…'; }
    try {
      const body = kumpulkanLiveSettingsPerChannel();
      body.channelId = cid;
      body.videos = videos;
      body.master = master;
      body.jumlahEvent = jumlahEvent;
      body.geser = geser;
      body.durasiMinMenit = durasiMinMenit;
      body.durasiMaxMenit = durasiMaxMenit;
      body.mulai = mulai;
      body.selesai = selesai;
      body.streamKeys = streamKeysInput;
      const d = await api('/studio/auto-live/multi', { method: 'POST', body: JSON.stringify(body) });
      const ringkas = (d.hasil || []).map(h => `${h.jam} (${h.durasi}m)`).join(' → ');
      if (el('liveMultiHasil')) el('liveMultiHasil').innerHTML = `✅ ${d.hasil.length} event dibuat<br><span class="petunjuk">${ringkas}</span>`;
      toast(d.hasil.length + ' event dibuat', 'ok');
      muatAutoLive();
    } catch (e) {
      toast(e.message, 'galat');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Buat Jadwal Multi Video'; }
    }
  }

  async function buatRantaiAcak() {
    const cid = channelLiveTerpilih();
    if (!cid) { toast('Pilih channel dulu', 'galat'); return; }
    const mulai = el('liveRantaiMulai')?.value || '';
    const selesai = el('liveRantaiSelesai')?.value || '';
    const jumlah = Number(el('liveRantaiJumlah')?.value) || 0;
    if (!mulai || !selesai) { toast('Isi jam mulai dan selesai', 'galat'); return; }
    if (jumlah < 2) { toast('Jumlah event minimal 2', 'galat'); return; }

    const btn = el('liveRantaiBuatBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Membuat…'; }
    try {
      const body = kumpulkanLiveSettingsPerChannel();
      body.channelId = cid;
      body.mulai = mulai;
      body.selesai = selesai;
      body.jumlah = jumlah;
      const d = await api('/studio/auto-live/rantai', { method: 'POST', body: JSON.stringify(body) });
      const hasil = d.hasil || [];
      const ringkas = hasil.map(h => `${h.jam} (${h.durasi} mnt)`).join(' → ');
      if (el('liveRantaiHasil')) el('liveRantaiHasil').innerHTML = `✅ ${hasil.length} event dibuat:<br><span class="petunjuk">${ringkas}</span>`;
      toast(`${hasil.length} event rantai dibuat`, 'ok');
      muatAutoLive();
    } catch (e) {
      toast(e.message, 'galat');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Buat Rantai Acak'; }
    }
  }

  async function simpanAutoLive({ diam = false } = {}) {
    const body = kumpulkanFormLive();
    if (!body) return null;
    if (!jamHarian.length) {
      const massal = parseJamMassal(el('liveAutoJamMassal')?.value || '');
      if (massal.hasil.length) {
        jamHarian = massal.hasil.slice();
        renderJamChip();
      } else {
        tambahJamHarian();
      }
    }
    simpanJamHarianKeState();
    const jamList = jamHarian.slice();
    if (!jamList.length) { toast('Isi jam mulai (WIB) dulu — satu-satu atau massal', 'galat'); return null; }
    if (!body.durasiMin && !body.durasiMax) {
      toast('Isi durasi siaran dulu supaya bisa berhenti otomatis', 'galat'); return null;
    }
    const tombol = [el('liveSimpanBtn'), el('liveAutoSimpanBtn')].filter(Boolean);
    tombol.forEach(b => { b.disabled = true; b.textContent = '◌ Menyimpan…'; });
    try {
      await simpanLiveSettingsPerChannel({ silent: true });
      const d = await api('/studio/auto-live', { method: 'POST', body: JSON.stringify({ ...body, jam: jamList[0], jamList }) });
      if (!diam) toast(`Setingan disimpan — auto live tiap hari ${jamList.join(', ')} WIB`, 'ok');
      muatAutoLive();
      return d;
    } catch (e) { toast(e.message, 'galat'); return null; }
    finally {
      if (el('liveSimpanBtn')) { el('liveSimpanBtn').disabled = false; el('liveSimpanBtn').textContent = '💾 Save'; }
      if (el('liveAutoSimpanBtn')) { el('liveAutoSimpanBtn').disabled = false; el('liveAutoSimpanBtn').textContent = '💾 Simpan Auto Live Harian'; }
    }
  }

  async function simpanModeAcakHarian() {
    const body = kumpulkanFormLive();
    if (!body) return;
    // Ambil jam dari input Opsi 4
    let jamList = [];
    const modeMassal = !el('liveAcakJamModeMassal')?.classList.contains('sembunyi');
    if (modeMassal) {
      const massal = parseJamMassal(el('liveAcakJamMassal')?.value || '');
      jamList = massal.hasil || [];
    } else {
      const j = normalJam(el('liveAcakJam')?.value || '');
      if (j) jamList = [j];
      // Juga gabungkan yang sudah ada di chip jika ada
      if (jamHarian.length) jamList = [...new Set([...jamHarian, ...jamList])];
    }
    if (!jamList.length) { toast('Isi jam dasar dulu (satu-satu atau massal)', 'galat'); return; }
    const minE = Number(el('liveAcakMinEvent')?.value) || 1;
    const maxE = Number(el('liveAcakMaxEvent')?.value) || jamList.length;
    const acakMenit = Number(el('liveAcakMenit')?.value) || 0;
    const geser = Number(el('liveAcakGeser')?.value) || 5;
    const jumlahPerJam = Number(el('liveAcakJumlahPerJam')?.value) || 1;
    const minVisitor = Number(el('liveAcakMinVisitor')?.value) || 2;
    const extendMenit = Number(el('liveAcakExtendMenit')?.value) || 60;
    const streamKeys = (el('liveAcakKeys')?.value || '').split(/\r?\n/).map(k => k.trim()).filter(Boolean);
    if (minE > maxE) { toast('Min event tidak boleh lebih besar dari Max', 'galat'); return; }
    const btn = el('liveAcakSimpanBtn');
    if (btn) { btn.disabled = true; btn.textContent = '◌ Menyimpan…'; }
    try {
      await simpanLiveSettingsPerChannel({ silent: true });
      const d = await api('/studio/auto-live/acak', { method: 'POST', body: JSON.stringify({
        ...body,
        jamList,
        minEvent: minE,
        maxEvent: maxE,
        acakMenit,
        geser,
        jumlahPerJam,
        minVisitor,
        extendMenit,
        streamKeys
      }) });
      toast(`Mode Acak Harian disimpan — ${jamList.length} jam dasar, tiap hari ${minE}–${maxE} event${streamKeys.length ? ', ' + streamKeys.length + ' stream key' : ''}`, 'ok');
      muatAutoLive();
    } catch (e) { toast(e.message, 'galat'); }
    finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan Mode Acak Harian'; }
    }
  }

  async function simpanModeDurasiAcak() {
    const body = kumpulkanFormLive();
    if (!body) return;
    // Pakai field yang sama persis dengan Opsi 4
    let jamList = [];
    const modeMassal = !el('liveAcakJamModeMassal')?.classList.contains('sembunyi');
    if (modeMassal) {
      const massal = parseJamMassal(el('liveAcakJamMassal')?.value || '');
      jamList = massal.hasil || [];
    } else {
      const j = normalJam(el('liveAcakJam')?.value || '');
      if (j) jamList = [j];
      if (jamHarian.length) jamList = [...new Set([...jamHarian, ...jamList])];
    }
    if (!jamList.length) { toast('Isi jam dasar dulu (sama seperti Opsi 4)', 'galat'); return; }
    const minE = Number(el('liveAcakMinEvent')?.value) || 1;
    const maxE = Number(el('liveAcakMaxEvent')?.value) || jamList.length;
    const acakMenit = Number(el('liveAcakMenit')?.value) || 0;
    const geser = Number(el('liveAcakGeser')?.value) || 5;
    const jumlahPerJam = Number(el('liveAcakJumlahPerJam')?.value) || 1;
    const minVisitor = Number(el('liveAcakMinVisitor')?.value) || 2;
    const extendMenit = Number(el('liveAcakExtendMenit')?.value) || 60;
    const streamKeys = (el('liveAcakKeys')?.value || '').split(/\r?\n/).map(k => k.trim()).filter(Boolean);
    // Durasi unik khusus Opsi 5 (abaikan Durasi siaran utama)
    const minDur = Number(el('liveOpsi5MinDur')?.value) || 5;
    const maxDur = Number(el('liveOpsi5MaxDur')?.value) || 30;
    if (minE > maxE) { toast('Min event tidak boleh lebih besar dari Max', 'galat'); return; }
    if (minDur > maxDur) { toast('Min durasi tidak boleh lebih besar dari Max durasi', 'galat'); return; }
    const btn = el('liveAcakSimpanBtn'); // tombol yang sama
    if (btn) { btn.disabled = true; btn.textContent = '◌ Menyimpan…'; }
    try {
      await simpanLiveSettingsPerChannel({ silent: true });
      const d = await api('/studio/auto-live/acak', { method: 'POST', body: JSON.stringify({
        ...body,
        jamList,
        minEvent: minE,
        maxEvent: maxE,
        acakMenit,
        geser,
        jumlahPerJam,
        minVisitor,
        extendMenit,
        streamKeys,
        acakDurasiUnik: true,
        durasiMinAcak: minDur,
        durasiMaxAcak: maxDur
      }) });
      toast(`Mode Durasi Acak Unik disimpan — ${jamList.length} jam dasar, tiap hari ${minE}–${maxE} event, durasi unik ${minDur}–${maxDur} mnt`, 'ok');
      muatAutoLive();
    } catch (e) { toast(e.message, 'galat'); }
    finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan Mode Acak Harian'; }
    }
  }

  // Tombol baru: Simpan + Buat Event langsung di YouTube Studio
  async function simpanAutoLiveBuatEvent() {
    const body = kumpulkanFormLive();
    if (!body) return null;
    // Pakai logika yang sama dengan simpanAutoLive untuk ambil jam
    if (!jamHarian.length) {
      const massal = parseJamMassal(el('liveAutoJamMassal')?.value || '');
      if (massal.hasil.length) {
        jamHarian = massal.hasil.slice();
        renderJamChip();
      } else {
        tambahJamHarian();
      }
    }
    simpanJamHarianKeState();
    const jamList = jamHarian.slice();
    if (!jamList.length) { toast('Isi jam mulai (WIB) dulu — satu-satu atau massal', 'galat'); return null; }
    if (!body.durasiMin && !body.durasiMax) {
      toast('Isi durasi siaran dulu supaya bisa berhenti otomatis', 'galat'); return null;
    }
    const tombol = [el('liveAutoBuatEventBtn')].filter(Boolean);
    tombol.forEach(b => { b.disabled = true; b.textContent = '◌ Membuat event…'; });
    try {
      await simpanLiveSettingsPerChannel({ silent: true });
      const d = await api('/studio/auto-live', { method: 'POST', body: JSON.stringify({ ...body, jam: jamList[0], jamList, buatEvent: true }) });
      const events = (d && d.event) || [];
      const berhasil = events.filter(e => e.broadcastId && !e.galat).length;
      const gagal = events.filter(e => e.galat).length;
      console.log('[BuatEvent]', d);
      if (!events.length) {
        toast('Tidak ada event yang diproses. Cek apakah jam sudah diisi.', 'galat');
      } else if (gagal && !berhasil) {
        toast('Gagal: ' + (events[0]?.galat || 'cek console'), 'galat');
      } else if (gagal) {
        toast(`${berhasil} berhasil, ${gagal} gagal`, 'ok');
      } else {
        toast(`${berhasil} event dibuat di YouTube Studio`, 'ok');
      }
      muatAutoLive();
      return d;
    } catch (e) { toast(e.message, 'galat'); return null; }
    finally {
      if (el('liveAutoBuatEventBtn')) { el('liveAutoBuatEventBtn').disabled = false; el('liveAutoBuatEventBtn').textContent = '📅 Buat Event YouTube'; }
    }
  }

  function perbaruiTombolCopyAll() {
    const btn = el('liveCopyAllBtn');
    if (!btn) return;
    const cid = channelLiveTerpilih();
    const jam = normalJam(autoLiveCopySourceJam || '');
    const aktif = !!autoLiveCopySourceId && autoLiveCopySourceChannelId === cid;
    btn.disabled = !aktif;
    btn.textContent = aktif
      ? `⧉ Copy ${jam || 'setelan sumber'} → semua jam`
      : '⧉ Copy setelan ke semua jam';
    btn.title = aktif
      ? 'Salin semua setelan dari jam sumber ke semua jadwal dalam channel ini. Jam tujuan tetap; video/gambar diacak unik dari folder channel.'
      : 'Klik Edit setelan ini pada salah satu jam (misalnya 06:00) untuk menjadikannya sumber.';
  }

  async function simpanSetelanSumberUntukCopy(sourceId) {
    const body = kumpulkanFormLive();
    if (!body) return null;
    const d = await api('/studio/auto-live/' + encodeURIComponent(sourceId) + '/settings', {
      method: 'PUT',
      body: JSON.stringify(body)
    });
    return d.jadwal || null;
  }

  async function copyToAllDariForm(sourceId = '') {
    const cid = channelLiveTerpilih();
    let id = String(sourceId || autoLiveCopySourceId || '').trim();
    if (!id) {
      const jam = normalJam(el('liveAutoJam')?.value || '');
      const d = await api('/studio/auto-live?channelId=' + encodeURIComponent(cid));
      const row = (d.daftar || []).find(x => normalJam(x.jam || (x.mulai || '').slice(11,16)) === jam);
      if (row) { id = String(row.id); autoLiveCopySourceId = id; autoLiveCopySourceChannelId = cid; }
    }
    if (!id || autoLiveCopySourceChannelId !== cid) {
      toast('Pilih/Edit dulu satu jam sumber, misalnya 06:00.', 'galat');
      return;
    }
    const btn = el('liveCopyAllBtn');
    if (btn) { btn.disabled = true; btn.textContent = '◌ Copy…'; }
    try {
      // Simpan perubahan form HANYA ke slot sumber. Jam slot sumber tidak disentuh.
      await simpanSetelanSumberUntukCopy(id);
      const berkasVideo = (el('liveBerkas')?.value || '').trim();
      const folderVideo = berkasVideo.replace(/[\\/][^\\/]+$/, '') || '';
      const th = (typeof kumpulkanThumbnail === 'function') ? kumpulkanThumbnail() : {};
      const folderGambar = (th.folder || (th.berkas || '').replace(/[\\/][^\\/]+$/, '') || folderVideo || '').trim();
      const d = await api('/studio/auto-live/' + encodeURIComponent(id) + '/salin', {
        method: 'POST',
        body: JSON.stringify({
          sasaran: 'jam',
          folder: folderVideo,
          folderVideo,
          folderGambar
        })
      });
      const hasil = d.hasil || [];
      const contoh = hasil.slice(0, 3).map(x => `${x.jam}:${x.video || '-'}`).join(' · ');
      toast(`Copy ${hasil.length} jam · jam tetap · video/gambar diacak (${d.jumlahVideo || 0} video, ${d.jumlahGambar || 0} gambar)${contoh ? ' · ' + contoh : ''}`, 'ok');
      await muatAutoLive({ bukaPanel: true });
    } catch (e) {
      toast(e.message, 'galat');
    } finally {
      perbaruiTombolCopyAll();
    }
  }

  function bacaPilihanSchedulerLokal() {
    try {
      const a = JSON.parse(localStorage.getItem(SCHEDULER_CHANNEL_STORAGE) || '[]');
      return Array.isArray(a) ? a.map(String) : [];
    } catch (_) { return []; }
  }

  function simpanPilihanSchedulerLokal(ids) {
    schedulerChannelIds = [...new Set((ids || []).map(String).filter(Boolean))];
    try { localStorage.setItem(SCHEDULER_CHANNEL_STORAGE, JSON.stringify(schedulerChannelIds)); } catch (_) {}
  }

  function renderPilihanScheduler(channels, activeIds) {
    const box = el('autoLiveSchedulerChannels');
    if (!box) return;
    const daftar = Array.isArray(channels) ? channels : [];
    const aktifSet = new Set((activeIds || []).map(String));
    box.innerHTML = daftar.length ? daftar.map(c => {
      const id = String(c.id || '');
      const nama = c.name || c.nama || id;
      const cek = aktifSet.has(id) ? ' checked' : '';
      return `<label class="scheduler-channel-check"><input type="checkbox" data-scheduler-channel="${esc(id)}"${cek}><span>${esc(nama)}</span></label>`;
    }).join('') : '<div class="petunjuk">Belum ada channel.</div>';
    box.querySelectorAll('[data-scheduler-channel]').forEach(cb => {
      cb.addEventListener('change', () => {
        const ids = [...box.querySelectorAll('[data-scheduler-channel]:checked')].map(x => String(x.dataset.schedulerChannel || ''));
        simpanPilihanSchedulerLokal(ids);
      });
    });
  }

  function ambilPilihanScheduler() {
    const box = el('autoLiveSchedulerChannels');
    if (box) {
      return [...box.querySelectorAll('[data-scheduler-channel]:checked')].map(x => String(x.dataset.schedulerChannel || '')).filter(Boolean);
    }
    return schedulerChannelIds.length ? schedulerChannelIds : bacaPilihanSchedulerLokal();
  }

  function tampilStatusScheduler(aktif, channelIds) {
    const e = el('autoLiveSchedulerStatus');
    const start = el('autoLiveStartBtn');
    const stop = el('autoLiveStopBtn');
    if (Array.isArray(channelIds)) {
      schedulerChannelIds = channelIds.map(String);
      simpanPilihanSchedulerLokal(schedulerChannelIds);
      const box = el('autoLiveSchedulerChannels');
      if (box) box.querySelectorAll('[data-scheduler-channel]').forEach(cb => { cb.checked = schedulerChannelIds.includes(String(cb.dataset.schedulerChannel || '')); });
    }
    if (e) {
      const jumlah = Array.isArray(channelIds) ? channelIds.length : 0;
      e.textContent = aktif ? (jumlah ? `scheduler AKTIF · ${jumlah} channel` : 'scheduler AKTIF') : 'scheduler STOP';
      e.className = 'kartu-aksi ' + (aktif ? 'teks-hijau' : 'teks-merah');
    }
    // START harus selalu bisa diklik sebagai aba-aba eksplisit user.
    // Jika scheduler sudah aktif, klik START cukup menyegarkan sesi START
    // tanpa membuat live tambahan di luar jadwal.
    if (start) { start.disabled = false; start.setAttribute('aria-disabled', 'false'); }
    if (stop) stop.disabled = !aktif;
  }

  async function mulaiSchedulerJadwal() {
    const btn = el('autoLiveStartBtn');
    if (btn) { btn.disabled = true; btn.textContent = '◌ START…'; }
    try {
      const channelIds = ambilPilihanScheduler();
      if (!channelIds.length) {
        toast('Centang minimal satu channel terlebih dahulu.', 'galat');
        return;
      }
      simpanPilihanSchedulerLokal(channelIds);
      const d = await api('/studio/jadwal/start', { method: 'POST', body: JSON.stringify({ channelIds }) });
      tampilStatusScheduler(!!(d.scheduler && d.scheduler.aktif), d.scheduler && d.scheduler.channelIds);
      toast(`Scheduler START untuk ${channelIds.length} channel. Hanya channel yang dicentang yang akan menjalankan jadwal auto live harian.`, 'ok');
      muatAutoLive();
    } catch (e) {
      toast(e.message, 'galat');
      tampilStatusScheduler(false);
    } finally {
      if (btn) btn.textContent = '▶ START';
    }
  }

  async function stopSchedulerJadwal() {
    const btn = el('autoLiveStopBtn');
    if (btn) { btn.disabled = true; btn.textContent = '◌ STOP…'; }
    try {
      const d = await api('/studio/jadwal/stop', { method: 'POST' });
      tampilStatusScheduler(!!(d.scheduler && d.scheduler.aktif));
      toast('Scheduler STOP. Tidak ada live baru yang akan dimulai sampai Anda menekan START lagi. Live jadwal yang sedang berjalan tetap sampai durasinya habis. Live abadi ikut dihentikan (tekan START lagi untuk menyalakannya).', 'ok');
    } catch (e) {
      toast(e.message, 'galat');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '■ STOP'; }
    }
  }

  async function toggleAutoLive(id, aktif) {
    try {
      const ids = String(id||'').split(',').filter(Boolean);
      for (const i of ids) await api('/studio/auto-live/' + i + '/aktif', { method: 'POST', body: JSON.stringify({ aktif }) });
      toast(aktif ? 'Auto live diaktifkan' : 'Auto live dimatikan', 'ok');
      muatAutoLive();
    } catch (e) { toast(e.message, 'galat'); }
  }

  async function simpanAIJadwal(id) {
    const cb = document.querySelector(`[data-ai-jadwal="${id}"]`);
    const nilai = !!(cb && cb.checked);
    try {
      await api('/studio/jadwal/' + encodeURIComponent(id), {
        method: 'PUT',
        body: JSON.stringify({ madeWithAI: nilai })
      });
      toast(nilai ? 'Jadwal ini ditandai AI' : 'Jadwal ini ditandai original', 'ok');
      muatAutoLive({ bukaPanel: true });
    } catch (e) { toast(e.message, 'galat'); }
  }

  async function simpanInlineJadwal(id, silent) {
    const cb = document.querySelector(`[data-ai-jadwal="${id}"]`);
    const madeWithAI = !!(cb && cb.checked);
    const videoSel = document.querySelector(`select.inline-video[data-jadwal-id="${id}"]`);
    const gambarSel = document.querySelector(`select.inline-gambar[data-jadwal-id="${id}"]`);
    const minInp = document.querySelector(`input.inline-durasi-min[data-jadwal-id="${id}"]`);
    const maxInp = document.querySelector(`input.inline-durasi-max[data-jadwal-id="${id}"]`);

    const berkas = videoSel ? videoSel.value : '';
    const gambarBerkas = gambarSel ? gambarSel.value : '';
    const durasiMin = minInp ? Number(minInp.value) || 0 : 0;
    const durasiMax = maxInp ? Number(maxInp.value) || 0 : 0;

    if (durasiMin > 0 && durasiMax > 0 && durasiMin > durasiMax) {
      if (!silent) toast('Durasi minimum tidak boleh lebih besar dari maksimum', 'galat');
      throw new Error('Durasi tidak valid');
    }

    try {
      // Save AI flag
      await api('/studio/jadwal/' + encodeURIComponent(id), {
        method: 'PUT',
        body: JSON.stringify({ madeWithAI })
      });

      // Save other settings (video, gambar, durasi)
      const payload = {
        durasiMin,
        durasiMax,
        durasiMenit: durasiMin === durasiMax ? durasiMin : 0
      };
      if (berkas) payload.berkas = berkas;
      if (gambarBerkas) {
        payload.thumbnail = { mode: 'berkas', berkas: gambarBerkas };
      }

      await api('/studio/auto-live/' + encodeURIComponent(id) + '/settings', {
        method: 'PUT',
        body: JSON.stringify(payload)
      });

      if (!silent) {
        toast('Setelan jadwal disimpan', 'ok');
        muatAutoLive({ bukaPanel: true });
      }
    } catch (e) {
      if (!silent) toast(e.message, 'galat');
      throw e;
    }
  }


  async function simpanSemuaInline() {
    const btn = el('autoLiveSaveAllBtn');
    const items = document.querySelectorAll('.jadwal-item');
    if (!items.length) { toast('Tidak ada jadwal untuk disimpan', 'info'); return; }

    if (btn) { btn.disabled = true; btn.textContent = '💾 Menyimpan…'; }
    let ok = 0, gagal = 0;
    const ids = [];
    items.forEach(item => {
      const saveBtn = item.querySelector('[data-autolive-simpan]');
      if (saveBtn && saveBtn.dataset.autoliveSimpan) ids.push(saveBtn.dataset.autoliveSimpan);
    });

    for (const id of ids) {
      try {
        await simpanInlineJadwal(id, true); // silent mode
        ok++;
      } catch (e) {
        gagal++;
        console.warn('Gagal simpan', id, e.message);
      }
    }

    if (btn) { btn.disabled = false; btn.textContent = '💾 Save All'; }
    if (gagal === 0) {
      toast('Save All selesai: ' + ok + ' jadwal disimpan', 'ok');
    } else {
      toast('Save All: ' + ok + ' berhasil, ' + gagal + ' gagal', 'galat');
    }
    muatAutoLive({ bukaPanel: true });
  }

  async function simpanStreamKey(id) {
    const input = document.querySelector(`[data-stream-key="${id}"]`);
    const key = input ? input.value.trim() : '';
    try {
      await api('/studio/auto-live/' + encodeURIComponent(id) + '/stream-key', {
        method: 'POST',
        body: JSON.stringify({ streamKey: key })
      });
      toast('Stream key disimpan', 'ok');
    } catch (e) {
      toast(e.message, 'galat');
    }
  }

  async function hapusAutoLive(id) {
    if (!id) { toast('ID jadwal tidak ada', 'galat'); return; }
    if (!confirm('Hapus jadwal ini?')) return;
    try {
      const ids = String(id||'').split(',').filter(Boolean);
      for (const i of ids) {
        await api('/studio/auto-live/' + encodeURIComponent(i), { method: 'DELETE' });
      }
      toast('Jadwal dihapus', 'ok');
      muatAutoLive({ bukaPanel: true });
    } catch (e) { toast('Gagal hapus: ' + e.message, 'galat'); }
  }

  async function salinAutoLive(id, sasaran) {
    autoLiveCopySourceId = String(id || '');
    autoLiveCopySourceChannelId = channelLiveTerpilih();
    perbaruiTombolCopyAll();
    return copyToAllDariForm(autoLiveCopySourceId);
  }

  async function periksaBerkasLive() {
    // WAJIB dibatasi ke #liveSumberTab. Kalau tidak, tab SAMPUL yang sedang
    // aktif (data-thumb) ikut terbaca sebagai sumber video → berkas video
    // tertukar dengan data sampul dan siaran gagal.
    const sumber = document.querySelector('#liveSumberTab .tab-mini-btn.aktif')?.dataset.sumber || 'lokal';
    const berkas = sumber === 'gdrive' ? el('liveGdrive').value.trim() : el('liveBerkas').value.trim();
    if (!berkas) { toast('Pilih sumber dulu', 'galat'); return; }
    const kotak = el('liveInfoBerkas');
    kotak.classList.remove('sembunyi');
    kotak.className = 'info-kotak';
    kotak.textContent = 'Memeriksa…';
    try {
      const d = await api('/studio/live/check', { method: 'POST', body: JSON.stringify({ berkas: sumber === 'gdrive' ? '' : berkas, sumber: sumber === 'gdrive' ? berkas : '' }) });
      const i = d.info || {};
      const ok = i.bisaCopy !== false && !/tidak ditemukan|gagal/i.test(i.alasan || '');
      kotak.className = 'info-kotak ' + (ok ? 'info-ok' : 'info-galat');
      kotak.innerHTML = `
        <div class="info-baris"><span>Berkas</span><b>${esc(d.nama || i.nama || '')}</b></div>
        <div class="info-baris"><span>Kelayakan copy</span><b>${i.bisaCopy ? 'Layak di-copy (tanpa encode ulang)' : 'Perlu encode'}</b></div>
        ${i.resolusi ? `<div class="info-baris"><span>Resolusi</span><b>${esc(i.resolusi)}</b></div>` : ''}
        ${i.orientasi ? `<div class="info-baris"><span>Orientasi</span><b>${esc(i.orientasi)}</b></div>` : ''}
        ${i.fps ? `<div class="info-baris"><span>Frame rate</span><b>${esc(i.fps)} fps</b></div>` : ''}
        ${i.durasi ? `<div class="info-baris"><span>Durasi</span><b>${durasi(i.durasi)}</b></div>` : ''}
        ${i.codecVideo ? `<div class="info-baris"><span>Codec</span><b>${esc(i.codecVideo)}${i.codecAudio ? ' + ' + esc(i.codecAudio) : ''}</b></div>` : ''}
        ${d.aset && d.aset.ukuran ? `<div class="info-baris"><span>Ukuran</span><b>${ukuran(d.aset.ukuran)}${d.aset.dariCache ? ' (cache)' : ''}</b></div>` : ''}
        ${i.alasan ? `<div class="info-baris"><span>Catatan</span><b>${esc(i.alasan)}</b></div>` : ''}`;
    } catch (e) {
      kotak.className = 'info-kotak info-galat';
      kotak.textContent = e.message;
    }
  }

  async function stopSiaran(id) {
    try { await api('/studio/live/stop/' + id, { method: 'POST', body: JSON.stringify({}) });
      toast('Siaran dihentikan', 'ok'); muatLive(); muatRiwayat(); }
    catch (e) { toast(e.message, 'galat'); }
  }

  async function muatLogSiaran(id) {
    try {
      const d = await api('/studio/live/' + id + '/log');
      const n = document.querySelector(`[data-log-siaran="${id}"]`);
      if (n) n.textContent = (d.stderr || '').slice(-2200) || '(belum ada keluaran)';
    } catch (_) {}
  }

  // Alasan gagal + log per siaran. Yang sedang dibuka diingat supaya tidak
  // menutup sendiri saat tabel dimuat ulang.
  const logRiwayatTerbuka = new Set();
  function detailRiwayat(s) {
    const alasan = s.status === 'gagal' || s.status === 'terputus'
      ? `<div class="teks-merah">Penyebab: ${esc(s.galat || s.galatTerakhir || 'tidak tercatat')}</div>` : '';
    const log = (s.riwayat || []).map(r => `${new Date(r.waktu).toLocaleTimeString('id-ID')}  ${r.pesan}`).join('\n');
    if (!log) return alasan;
    return `${alasan}<details data-log-riwayat="${esc(s.id)}"${logRiwayatTerbuka.has(s.id) ? ' open' : ''}>
      <summary>Lihat log</summary><div class="siaran-log" style="white-space:pre-wrap">${esc(log)}</div></details>`;
  }
  document.addEventListener('toggle', (ev) => {
    const d = ev.target;
    const id = d && d.dataset && d.dataset.logRiwayat;
    if (id) logRiwayatTerbuka[d.open ? 'add' : 'delete'](id);
  }, true);

  async function muatRiwayat() {
    try {
      const d = await api('/studio/live');
      // Riwayat = siaran yang sudah berakhir (selesai/berhenti/gagal/terputus).
      // Dulu memakai `d.siaran` lalu disaring `status !== 'live'`, sehingga
      // entri "menyiapkan"/"menghubungkan" ikut nongol di riwayat.
      const semua = d.selesai || (d.siaran || []).filter(s => !s.aktif && s.status !== 'live');
      const cid = channelLiveTerpilih();
      const daftar = cid ? semua.filter(s => String(s.channelId || '') === cid) : [];
      isi('riwayatSiaran', daftar.length ? `<table class="tabel">
        <thead><tr><th>Judul</th><th>Channel</th><th>Status</th><th>Mode</th><th>Mulai</th><th>Durasi</th></tr></thead>
        <tbody>${daftar.map(s => `<tr>
          <td>${esc(s.judulDipakai || s.judul || s.id)}${s.abadi ? ' <span class="pill pill-ungu">live abadi</span>' : ''}
            ${detailRiwayat(s)}</td>
          <td>${esc(s.channelNama || s.namaChannel || '—')}</td>
          <td><span class="pill ${s.status === 'selesai' ? 'pill-ok' : s.status === 'gagal' ? 'pill-galat' : 'pill-abu'}">${esc(s.status)}</span></td>
          <td>${esc(s.modeDipakai || '—')}</td>
          <td>${jamLengkap(s.mulai)}</td>
          <td class="angka">${durasi(s.durasiDetik)}</td>
        </tr>`).join('')}</tbody></table></div>`
        : kosong('Belum ada riwayat', 'Riwayat muncul setelah ada siaran.', '◷'));
    } catch (_) {}
  }


  async function muatDaftarGdriveLive() {
    const inp = el('liveGdrive');
    const kotak = el('liveGdriveDaftar');
    if (!inp || !kotak) return;
    const tautan = (inp.value || '').trim();
    kotak.innerHTML = '';
    if (!tautan) return;
    const baris = tautan.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (!baris.some(x => /\/folders\//i.test(x))) return;
    kotak.innerHTML = '<div class="petunjuk" style="padding:8px">◌ Membaca isi folder…</div>';
    try {
      const d = await api('/studio/live/daftar-gdrive', { method: 'POST', body: JSON.stringify({ tautan, jenis: 'video' }) });
      const berkas = d.berkas || [];
      if (!berkas.length) {
        kotak.innerHTML = '<div class="petunjuk" style="padding:8px">Folder kosong atau tidak publik.</div>';
        return;
      }
      kotak.innerHTML = '<div class="petunjuk" style="padding:4px 8px 6px;font-weight:600;background:var(--ungu-halus,#f3e8ff);border-radius:6px;margin-bottom:6px">' +
        '✅ ' + berkas.length + ' berkas di folder. Pemilihan folder → hasil diacak ke jadwal.<br><span style="font-weight:500">Setiap slot jadwal akan dapat file acak dari daftar ini (bukan pilih 1-1).</span></div>' +
        berkas.map(b => {
          const nama = esc(b.nama || ('berkas-' + String(b.id).slice(0,8)));
          const isImg = /\.(jpe?g|png|webp|gif|bmp)$/i.test(b.nama || '');
          return `<div class="unggah-item" style="padding:6px 8px;border-radius:6px;display:flex;align-items:center;gap:8px;opacity:0.9;">
            <span>${isImg ? '🖼' : '🎬'}</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${nama}</span>
            <span style="font-size:11px;color:var(--teks-redup,#888)">urut</span>
          </div>`;
        }).join('');
    } catch (e) {
      kotak.innerHTML = '<div class="petunjuk" style="padding:8px;color:var(--merah-galat)">❌ ' + esc(e.message) + '</div>';
    }
  }
  (function(){
    const btn = el('liveGdriveLihatBtn');
    const inp = el('liveGdrive');
    if (btn) btn.addEventListener('click', muatDaftarGdriveLive);
    if (inp) inp.addEventListener('change', muatDaftarGdriveLive);
  })();


  async function muatDaftarGdriveThumb() {
    const inp = el('thumbTautan');
    const kotak = el('thumbGdriveDaftar');
    if (!inp || !kotak) return;
    const tautan = (inp.value || '').trim();
    kotak.innerHTML = '';
    if (!tautan || !/\/folders\//i.test(tautan)) return;
    kotak.innerHTML = '<div class="petunjuk" style="padding:8px">◌ Membaca isi folder…</div>';
    try {
      let d;
      try {
        d = await api('/studio/live/daftar-gdrive', { method: 'POST', body: JSON.stringify({ tautan, jenis: 'gambar' }) });
      } catch (e1) {
        // Fallback ke endpoint thumbnail jika route live belum ada / 404
        d = await api('/studio/thumbnail/daftar-gdrive', { method: 'POST', body: JSON.stringify({ tautan }) });
        d.berkas = d.gambar || d.berkas || [];
      }
      const berkas = d.berkas || [];
      if (!berkas.length) {
        kotak.innerHTML = '<div class="petunjuk" style="padding:8px">Tidak ada gambar di folder ini.</div>';
        return;
      }
      kotak.innerHTML = '<div class="petunjuk" style="padding:4px 8px 6px;font-weight:600;background:var(--ungu-halus,#f3e8ff);border-radius:6px;margin-bottom:6px">' +
        '✅ ' + berkas.length + ' gambar di folder. Pemilihan folder → hasil diacak ke jadwal.<br><span style="font-weight:500">Setiap slot jadwal akan dapat gambar acak dari daftar ini.</span></div>' +
        berkas.map(b => {
          const nama = esc(b.nama || ('gambar-' + String(b.id).slice(0,8)));
          return `<div class="unggah-item" style="padding:6px 8px;border-radius:6px;display:flex;align-items:center;gap:8px;opacity:0.9;">
            <span>🖼</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${nama}</span>
            <span style="font-size:11px;color:var(--teks-redup,#888)">urut</span>
          </div>`;
        }).join('');
    } catch (e) {
      kotak.innerHTML = '<div class="petunjuk" style="padding:8px;color:var(--merah-galat)">❌ ' + esc(e.message) + '</div>';
    }
  }
  (function(){
    const btn = el('thumbGdriveLihatBtn');
    const inp = el('thumbTautan');
    if (btn) btn.addEventListener('click', muatDaftarGdriveThumb);
    if (inp) {
      inp.addEventListener('change', muatDaftarGdriveThumb);
      inp.addEventListener('blur', muatDaftarGdriveThumb);
    }
  })();

  // Acak isi folder (server atau GDrive) ke semua slot jadwal channel
  

  // Tampilkan isi folder server + acak ke jadwal
  async function muatDaftarServer() {
    const kotak = el('liveServerDaftar');
    if (!kotak) return;
    const path = (el('liveBerkas')?.value || '').trim();
    kotak.innerHTML = '';
    if (!path) return;
    kotak.innerHTML = '<div class="petunjuk" style="padding:8px">◌ Membaca folder server…</div>';
    try {
      // Coba pakai endpoint aset channel atau daftar folder
      const cid = channelLiveTerpilih();
      let berkas = [];
      if (cid) {
        const d = await api('/web/aset/channel/' + encodeURIComponent(cid));
        berkas = (d.berkas || []).filter(b => b.jenis === 'video');
      }
      if (!berkas.length) {
        kotak.innerHTML = '<div class="petunjuk" style="padding:8px">Folder kosong atau belum ada video di aset channel.</div>';
        return;
      }
      kotak.innerHTML = '<div class="petunjuk" style="padding:4px 8px 6px;font-weight:600;background:var(--ungu-halus,#f3e8ff);border-radius:6px;margin-bottom:6px">' +
        '✅ ' + berkas.length + ' video di folder server. Hasil akan diacak ke jadwal.</div>' +
        berkas.map(b => `<div class="unggah-item" style="padding:6px 8px;border-radius:6px;display:flex;align-items:center;gap:8px;opacity:0.9;">
          <span>🎬</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.nama)}</span>
          <span style="font-size:11px;color:var(--teks-redup,#888)">acak</span>
        </div>`).join('');
    } catch (e) {
      kotak.innerHTML = '<div class="petunjuk" style="padding:8px;color:var(--merah-galat)">❌ ' + esc(e.message) + '</div>';
    }
  }

  // Wire button acak server
  (function(){
    const btn = el('btnAcakServer');
    if (btn) btn.onclick = acakFolderKeJadwal;
    // Refresh list when berkas changes
    const inp = el('liveBerkas');
    if (inp) {
      const orig = inp.onchange;
      inp.addEventListener('change', muatDaftarServer);
      inp.addEventListener('input', muatDaftarServer);
    }
  })();

  async function acakFolderKeJadwal() {
    const cid = channelLiveTerpilih();
    if (!cid) { toast('Pilih channel dulu', 'galat'); return; }

    // Kumpulkan daftar video & gambar
    let videos = [];
    let gambar = [];

    const gdriveVideo = (el('liveGdrive')?.value || '').trim();
    if (gdriveVideo && /\/folders\//i.test(gdriveVideo)) {
      try {
        const d = await api('/studio/live/daftar-gdrive', { method: 'POST', body: JSON.stringify({ tautan: gdriveVideo, jenis: 'video' }) });
        videos = (d.berkas || []).map(b => b.nama || ('gdrive-' + String(b.id||'').slice(0,8)));
      } catch (e) { toast('Gagal baca folder video: ' + e.message, 'galat'); }
    }

    try {
      const d = await api('/web/aset/channel/' + encodeURIComponent(cid));
      const berkas = Array.isArray(d.berkas) ? d.berkas : [];
      if (!videos.length) videos = berkas.filter(b => b.jenis === 'video').map(b => b.nama);
      gambar = berkas.filter(b => b.jenis === 'gambar').map(b => b.nama);
    } catch (_) {}

    const gdriveThumb = (el('thumbTautan')?.value || '').trim();
    if (gdriveThumb && /\/folders\//i.test(gdriveThumb)) {
      try {
        const d = await api('/studio/live/daftar-gdrive', { method: 'POST', body: JSON.stringify({ tautan: gdriveThumb, jenis: 'gambar' }) });
        const extra = (d.berkas || []).map(b => b.nama || ('gdrive-' + String(b.id||'').slice(0,8)));
        gambar = gambar.concat(extra.filter(n => !gambar.includes(n)));
      } catch (e) {}
    }

    if (!videos.length && !gambar.length) {
      toast('Tidak ada file di folder. Pilih folder dulu.', 'galat');
      return;
    }

    const dJ = await api('/studio/auto-live?channelId=' + encodeURIComponent(cid));
    const slots = (dJ.daftar || []).filter(j => String(j.channelId) === String(cid));
    if (!slots.length) { toast('Belum ada jadwal', 'galat'); return; }

    // Shuffle unik
    function buatAntrianUnik(arr) {
      if (!arr.length) return [];
      const s = [...arr];
      for (let i = s.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [s[i], s[j]] = [s[j], s[i]];
      }
      return s;
    }

    const antrianVideo = buatAntrianUnik(videos);
    const antrianGambar = buatAntrianUnik(gambar);
    let idxV = 0, idxG = 0;

    // Ambil judul & deskripsi dasar untuk di-spintax
    const judulDasar = (el('liveJudul')?.value || '').trim();
    const deskDasar = (el('liveDeskripsi')?.value || '').trim();
    const tagsDasar = (el('liveTags')?.value || '').trim();

    async function spinTeks(teks) {
      if (!teks || !teks.includes('{')) return teks;
      try {
        const d = await api('/studio/spintax', { method: 'POST', body: JSON.stringify({ teks }) });
        return (d.contoh && d.contoh[0]) || teks;
      } catch (_) { return teks; }
    }

    // Kategori rotasi sederhana
    const kategoriPool = ['10','22','23','24','25','26','27','28']; // Music, People, Comedy, Entertainment, etc.
    function acakKategori() {
      return kategoriPool[Math.floor(Math.random() * kategoriPool.length)];
    }

    // Geser jam acak ±15 menit
    function geserJam(jamStr) {
      if (!jamStr || !/^\d{1,2}:\d{2}$/.test(jamStr)) return jamStr;
      const [h, m] = jamStr.split(':').map(Number);
      let total = h * 60 + m;
      const geser = Math.floor(Math.random() * 31) - 15; // -15 sampai +15
      total = Math.max(0, Math.min(23*60+59, total + geser));
      const nh = Math.floor(total / 60);
      const nm = total % 60;
      return String(nh).padStart(2,'0') + ':' + String(nm).padStart(2,'0');
    }

    let sukses = 0;
    for (const j of slots) {
      let videoBaru = j.videoNama || '';
      if (antrianVideo.length) {
        videoBaru = antrianVideo[idxV % antrianVideo.length];
        idxV++;
        if (idxV % antrianVideo.length === 0) {
          const ulang = buatAntrianUnik(videos);
          antrianVideo.splice(0, antrianVideo.length, ...ulang);
        }
      }

      let gambarBaru = j.gambarNama || '';
      if (antrianGambar.length) {
        gambarBaru = antrianGambar[idxG % antrianGambar.length];
        idxG++;
        if (idxG % antrianGambar.length === 0) {
          const ulang = buatAntrianUnik(gambar);
          antrianGambar.splice(0, antrianGambar.length, ...ulang);
        }
      }

      // Spintax judul & deskripsi
      const judulBaru = await spinTeks(judulDasar) || j.judul || '';
      const deskBaru = await spinTeks(deskDasar) || j.deskripsi || '';
      const tagsBaru = await spinTeks(tagsDasar) || j.tags || '';

      // Geser jam
      const jamAsli = j.jam || (j.mulai || '').slice(11,16);
      const jamBaru = geserJam(jamAsli);

      // Rotasi kategori
      const katBaru = acakKategori();

      try {
        await api('/studio/auto-live/' + encodeURIComponent(j.id), {
          method: 'PUT',
          body: JSON.stringify({
            videoNama: videoBaru,
            gambarNama: gambarBaru,
            judul: judulBaru,
            deskripsi: deskBaru,
            tags: tagsBaru,
            jam: jamBaru,
            kategoriId: katBaru,
            loop: false  // matikan loop panjang biar lebih aman
          })
        });
        sukses++;
      } catch (e) {
        console.warn('Gagal update', j.id, e);
      }
    }

    toast('Anti-shadowban diterapkan ke ' + sukses + ' jadwal\n• Video & thumbnail di-shuffle unik\n• Judul/deskripsi di-spintax\n• Jam digeser ±15 menit\n• Kategori dirotasi\n• Loop dimatikan', 'ok');
    if (typeof muatAutoLive === 'function') muatAutoLive({ bukaPanel: true });
  }

  // Tambah tombol acak di UI (setelah list GDrive)
  (function tambahTombolAcak() {
    const gdriveDaftar = el('liveGdriveDaftar');
    if (gdriveDaftar && !document.getElementById('btnAcakFolderVideo')) {
      const btn = document.createElement('button');
      btn.id = 'btnAcakFolderVideo';
      btn.className = 'btn btn-utama btn-kecil';
      btn.style.marginTop = '8px';
      btn.textContent = '🎲 Acak folder ke semua jadwal';
      btn.onclick = acakFolderKeJadwal;
      gdriveDaftar.parentNode.insertBefore(btn, gdriveDaftar.nextSibling);
    }
    const thumbDaftar = el('thumbGdriveDaftar');
    if (thumbDaftar && !document.getElementById('btnAcakFolderThumb')) {
      const btn = document.createElement('button');
      btn.id = 'btnAcakFolderThumb';
      btn.className = 'btn btn-utama btn-kecil';
      btn.style.marginTop = '8px';
      btn.textContent = '🎲 Acak folder sampul ke jadwal';
      btn.onclick = acakFolderKeJadwal;
      thumbDaftar.parentNode.insertBefore(btn, thumbDaftar.nextSibling);
    }
  })();

  // ═══════════ 5. LOGS ═══════════
  async function muatLog(paksa) {
    try {
      const level = el('logLevel')?.value || '';
      const cari = el('logCari')?.value || '';
      const q = new URLSearchParams();
      if (level) q.set('level', level);
      if (cari) q.set('cari', cari);
      q.set('batas', '500');
      const d = await api('/studio/logs?' + q.toString());
      const baris = d.baris || [];
      const kotak = el('logEntri');
      if (kotak) {
        kotak.innerHTML = baris.length ? baris.map(barisLog).join('')
          : kosong('Tidak ada log cocok', 'Ubah filter atau bersihkan pencarian.', '≡');
        if (ikutLog && !cari) kotak.scrollTop = kotak.scrollHeight;
      }
      const s = d.statistik || {};
      isi('logStat', `${s.total || 0} baris · galat ${s.error || 0}`);
      isi('navLogBadge', s.error ? String(s.error) : '');
    } catch (e) { isi('logEntri', kosong('Gagal memuat log', e.message, '≡')); }
  }

  // ═══════════ 6. SETTINGS ═══════════
  // ═══════════ KREDENSIAL OAUTH MULTI (menu Setting) ═══════════
  //  Permintaan user: Client ID & Client Secret bisa banyak (multi
  //  kredensial), plus data realtime sisa/total kuota token.
  async function muatKredensial() {
    let k = { kredensial: [], ringkas: {}, reset: null };
    try { k = await api('/studio/kredensial'); } catch (_) {}

    // ── AKAR BUG "data tetap 0/0 unit" ──────────────────────────────────
    //  Kartu dulu dibangun dari `k.kredensial` yang HANYA memuat identitas
    //  (id/label/clientId/aktif) — TIDAK ada terpakai/sisa/total/persen/
    //  channel. Jadi setiap kartu selalu menampilkan "0 / 0 unit",
    //  "0 unit · 0 panggilan API", dan "0 channel" walau kredensialnya
    //  benar-benar tersimpan. Sumber kebenaran kuota ada di
    //  `k.kuota.kredensial` → gabungkan keduanya.
    const mentah = k.kredensial || k.daftar || [];
    const kuota = k.kuota || {};
    const kuotaMap = new Map((kuota.kredensial || []).map(x => [String(x.id), x]));
    const daftar = mentah.map(m => ({ ...m, ...(kuotaMap.get(String(m.id)) || {}) }));
    const r = k.ringkas || kuota.ringkas || {};
    const reset = k.reset || kuota.reset || null;
    isi('kredJumlah', daftar.length ? `${daftar.length} kredensial · ${angka(r.terpakai || 0)} / ${angka(r.total || 0)} unit hari ini` : '');

    // Ringkasan sisa/total (realtime)
    const batang = (p) => `<div class="batang-beban"><div class="batang-isi" style="width:${Math.min(100, Number(p) || 0)}%"></div></div>`;

    const kartu = daftar.length ? daftar.map(x => `
      <div class="siaran-kartu">
        <div class="siaran-atas">
          <span class="siaran-judul">${esc(x.label || x.clientId)}</span>
          ${x.aktif ? '<span class="pill pill-ok">aktif</span>' : '<span class="pill pill-abu">nonaktif</span>'}
          ${x.clientSecretAda ? '<span class="pill pill-ungu">secret tersimpan</span>' : '<span class="pill pill-warn">secret belum diisi</span>'}
          ${x.sudahLogin
            ? '<span class="pill pill-ok">Google login ✓</span>'
            : '<span class="pill pill-warn">Belum login</span>'}
          <span class="pill pill-abu">${x.channel || (x.channelPakai && x.channelPakai.length) || 0} channel</span>
        </div>
        <div class="siaran-meta">
          <span style="font-size:11px;word-break:break-all">${esc(x.clientId || '')}</span>
        </div>
        <div class="info-baris"><span>Client Secret</span><b style="font-size:11px">${esc(x.clientSecretMask || (x.clientSecretAda ? '••••••••' : '— belum diisi —'))}</b></div>
        <div class="info-baris"><span>Sisa kuota hari ini</span><b>${angka(x.sisa)} / ${angka(x.total)} unit</b></div>
        ${batang(x.persen)}
        <div class="info-baris"><span>Terpakai</span><b>${angka(x.terpakai)} unit · ${angka(x.panggilan)} panggilan API</b></div>
        ${((x.channelPakai && x.channelPakai.length) ? `<div class="petunjuk">Ditempel ke: ${x.channelPakai.map(c => esc(c.name || c.id)).join(', ')}</div>` : '<div class="petunjuk">Belum ditempel ke channel mana pun.</div>')}
        <div class="baris-aksi atas-1">
          <div class="baris-kiri">
            <button class="btn btn-hantu btn-kecil" data-kred-edit="${esc(x.id)}">Ubah</button>
            <button class="btn btn-hantu btn-kecil" data-kred-toggle="${esc(x.id)}" data-aktif="${x.aktif ? '1' : '0'}">${x.aktif ? 'Nonaktifkan' : 'Aktifkan'}</button>
          </div>
          <div class="baris-kanan">
            <button class="btn btn-bahaya btn-kecil" data-kred-hapus="${esc(x.id)}">Hapus</button>
          </div>
        </div>
      </div>`).join('') : kosong('Belum ada kredensial', 'Tambahkan Client ID & Client Secret dari Google Cloud Console. Boleh lebih dari satu.', '🔑');

    isi('setelanKredensial', `
      <div class="info-kotak">
        <div class="info-baris"><span>Total sisa kuota</span><b>${angka(r.sisa || 0)} / ${angka(r.total || 0)} unit</b></div>
        ${batang(r.persen)}
        <div class="info-baris"><span>Reset berikutnya</span><b>${reset ? reset.wib + ' WIB (' + reset.jamLagi + ' jam lagi)' : '—'}</b></div>
        <div class="petunjuk">Kuota 10.000/hari per <b>proyek</b> Google Cloud. Tiap kredensial harus <b>Login Google sendiri</b> (satu-satu) supaya rolling 403 memakai token yang benar-benar beda.</div>
      </div>
      <div class="atas-1">${kartu}</div>
      <div class="baris-aksi atas-1">
        <div class="baris-kiri">
          <button class="btn btn-utama btn-kecil" id="kredTambahBtn">+ Tambah Kredensial</button>
          <button class="btn btn-hantu btn-kecil" id="kredSegarBtn">⟳ Segarkan Kuota</button>
        </div>
        <div class="baris-kanan"><span class="petunjuk" id="kredWaktu">${k.reset ? 'reset ' + k.reset.wib + ' WIB' : ''}</span></div>
      </div>`);

    el('kredTambahBtn').onclick = () => formKredensial(null);
    el('kredSegarBtn').onclick = () => muatKredensial();
    document.querySelectorAll('[data-kred-edit]').forEach(b => {
      b.onclick = () => {
        const x = daftar.find(y => String(y.id) === b.dataset.kredEdit);
        formKredensial(x);
      };
    });
    document.querySelectorAll('[data-kred-toggle]').forEach(b => {
      b.onclick = async () => {
        try {
          await api('/studio/kredensial/' + b.dataset.kredToggle, {
            method: 'PUT', body: JSON.stringify({ aktif: b.dataset.aktif !== '1' })
          });
          toast('Status kredensial diubah', 'ok');
          muatKredensial();
        } catch (e) { toast(e.message, 'galat'); }
      };
    });
    // ── TOMBOL HAPUS KREDENSIAL ─────────────────────────────────────────
    //  Dihapus dari DB (oauth_credentials + api_kuota) dan channel yang
    //  memakainya dikembalikan ke kosong — lihat main/kredensial.js hapus().
    //  Ada konfirmasi karena tindakan ini tidak bisa dibatalkan.
    document.querySelectorAll('[data-kred-hapus]').forEach(b => {
      b.onclick = async () => {
        const x = daftar.find(y => String(y.id) === b.dataset.kredHapus) || {};
        const nama = x.label || x.clientId || b.dataset.kredHapus;
        if (!confirm(`Hapus kredensial "${nama}"?\n\nClient ID & Client Secret akan dihapus permanen.\nChannel yang memakai kredensial ini dikembalikan ke "belum ditunjuk".`)) return;
        b.disabled = true; b.textContent = '◌ Menghapus…';
        try {
          await api('/studio/kredensial/' + b.dataset.kredHapus, { method: 'DELETE' });
          toast('Kredensial dihapus', 'ok');
          muatKredensial();
        } catch (e) {
          toast(e.message, 'galat');
          b.disabled = false; b.textContent = 'Hapus';
        }
      };
    });

    muatKuotaKredensial();
  }

  // Data kuota realtime (auto-refresh saat menu Setting terbuka)
  async function muatKuotaKredensial() {
    try {
      const k = await api('/studio/kredensial/kuota');
      const r = k.ringkas || {};
      const baris = (k.kredensial || []).map(x => `
        <div class="info-baris">
          <span>${esc(x.label || x.clientId)}</span>
          <b>${angka(x.terpakai)} / ${angka(x.total)} unit <span class="pill ${x.persen > 80 ? 'pill-warn' : 'pill-ok'}">${x.persen}%</span></b>
        </div>`).join('');
      isi('setelanKuota', `
        <div class="info-kotak">
          <div class="info-baris"><span>Terpakai hari ini</span><b>${angka(r.terpakai || 0)} unit</b></div>
          <div class="info-baris"><span>Sisa</span><b>${angka(r.sisa || 0)} unit</b></div>
          <div class="info-baris"><span>Total kapasitas</span><b>${angka(r.total || 0)} unit</b></div>
          <div class="info-baris"><span>Kredensial aktif</span><b>${angka(r.jumlahKredensial || 0)}</b></div>
        </div>
        <div class="atas-1">${baris || '<div class="petunjuk">Belum ada kredensial terdaftar.</div>'}</div>
        <div class="petunjuk">Dihitung dari setiap panggilan YouTube API yang dilakukan aplikasi ini. Angka bertambah saat Tarik Data / Live.</div>
      `);
      isi('kuotaWaktu', 'realtime');
    } catch (_) {}
  }

  // Form tambah/ubah kredensial — pilihan channel tempat kredensial ditempel
  async function formKredensial(x) {
    const baru = !x;
    let channels = [];
    try {
      const d = await api('/channels');
      channels = daftarChannelDari(d);
    } catch (_) { channels = []; }

    // Owner diambil dari sumber kebenaran credential-channel, bukan dari
    // pointer legacy / daftar channel yang bisa stale di browser.
    let ownerId = '';
    try {
      const kr = await api('/studio/kredensial');
      const daftarKr = kr.daftar || kr.kredensial || [];
      const cocok = daftarKr.find(k => String(k.id) === String(x && x.id));
      const pemilik = cocok && Array.isArray(cocok.channelPakai) ? cocok.channelPakai : [];
      ownerId = pemilik.length ? String(pemilik[0].id) : '';
    } catch (_) {}

    const opsiChannel = channels.length
      ? `<div class="grup" id="krChannelGrup">
          <label>Pilih SATU pemilik credential</label>
          <div class="petunjuk"><b>Satu credential hanya boleh dimiliki satu channel.</b> Pilih satu channel lalu Simpan. Jika credential sebelumnya milik channel lain, assignment lama otomatis dicabut. Satu channel tetap boleh memiliki banyak credential yang berbeda.</div>
          <select id="krChannelSelect" class="input" style="margin-top:8px">
            <option value="">Tidak ditempel ke channel</option>
            ${channels.map(c => {
              const id = String(c.id);
              const nama = c.name || c.youtube_channel_name || c.youtubeChannelName || id;
              return `<option value="${esc(id)}" ${ownerId === id ? 'selected' : ''}>${esc(nama)} · ${esc(id)}${ownerId && ownerId !== id ? ' — akan mengambil credential ini' : ''}</option>`;
            }).join('')}
          </select>
          ${ownerId ? `<div class="petunjuk" style="margin-top:6px">Pemilik saat ini: <b>${esc((channels.find(c => String(c.id) === ownerId) || {}).name || ownerId)}</b></div>` : ''}
        </div>`
      : `<div class="petunjuk">Belum ada channel. Credential tetap bisa disimpan tanpa pemilik, lalu ditempel ke satu channel setelah channel dibuat.</div>`;


    modal(baru ? 'Tambah Kredensial OAuth' : 'Ubah Kredensial OAuth', `
      <div class="grup"><label>Label (nama bebas)</label>
        <input id="krLabel" class="input" value="${esc(x ? x.label || '' : '')}" placeholder="Contoh: Proyek A"></div>
      <div class="grup"><label>Client ID</label>
        <input id="krId" class="input" value="${esc(x ? x.clientId || '' : '')}" placeholder="xxxxx.apps.googleusercontent.com"></div>
      <div class="grup"><label>Client Secret</label>
        <input id="krSecret" class="input" type="password" placeholder="${baru ? 'GOCSPX-…' : 'kosongkan bila tidak diubah'}"></div>
      <label class="centang"><input type="checkbox" id="krAktif" ${!x || x.aktif ? 'checked' : ''}> Aktifkan kredensial ini</label>
      ${opsiChannel}
      <div class="petunjuk">Buat di Google Cloud Console → APIs &amp; Services → Credentials → OAuth client ID
        (tipe: <b>Desktop app</b>). Redirect URI memakai port bebas
        <b>http://localhost:&lt;port&gt;</b> — port itu otomatis diizinkan Google untuk tipe Desktop app,
        jadi tidak perlu didaftarkan manual (bila diminta, isi <b>http://localhost</b>).
        Panduan lengkap: <b>dokumentasi/google-cloud-oauth.md</b></div>
    `, `<button class="btn btn-hantu" data-tutup-modal>Batal</button>
        <button class="btn btn-utama" id="krSimpanBtn">Simpan</button>`);

    el('krSimpanBtn').onclick = async () => {
      const body = {
        label: el('krLabel').value.trim(),
        clientId: el('krId').value.trim(),
        aktif: el('krAktif').checked,
        channelId: (el('krChannelSelect') || {}).value || ''
      };
      const sec = el('krSecret').value.trim();
      if (sec) body.clientSecret = sec;
      if (!body.clientId) { toast('Client ID wajib diisi', 'galat'); return; }
      if (baru && !sec) { toast('Client Secret wajib diisi', 'galat'); return; }
      try {
        if (baru) await api('/studio/kredensial', { method: 'POST', body: JSON.stringify(body) });
        else await api('/studio/kredensial/' + x.id, { method: 'PUT', body: JSON.stringify(body) });
        tutupModal();
        toast(body.channelId ? 'Kredensial disimpan dan ditempel ke 1 channel' : 'Kredensial disimpan tanpa pemilik channel', 'ok');
        muatKredensial();
        try { muatChannel(); } catch (_) {}
      } catch (e) { toast(e.message, 'galat'); }
    };
  }

  async function muatSetelan() {
    isi('setelanLisensi', `
      <div class="info-baris"><span>Access</span><b>Username + Password</b></div>
      <div class="info-baris"><span>License activation</span><b>Disabled</b></div>
      <div class="petunjuk">YTmads berjalan tanpa serial number atau aktivasi lisensi.</div>
    `);

    try {
      const s = await api('/studio/live/stats');
      isi('setelanFFmpeg', `
        <div class="info-baris"><span>FFmpeg</span><b>${s.ffmpegAda ? 'Ada' : 'Tidak ada'}</b></div>
        <div class="info-baris"><span>FFprobe</span><b>${s.ffprobeAda ? 'Ada' : 'Tidak ada'}</b></div>
        <div class="info-baris"><span>Lokasi</span><b style="font-size:11px;word-break:break-all">${esc(s.ffmpeg || '—')}</b></div>
        <div class="petunjuk">Taruh <b>ffmpeg.exe</b> &amp; <b>ffprobe.exe</b> se-folder dengan peluncur aplikasi.</div>
      `);
    } catch (_) {}

    // ── Kredensial OAuth multi (menu Setting) ──────────────────────────
    //  Permintaan user: "tambahkan di menu setting untuk atur credinal
    //  Client ID dan Client secret nah dan bisa multi credinal dan ada data
    //  realtim sisa/total token". Kartu "Preferensi Aplikasi" DIHAPUS.
    await muatKredensial();

    isi('setelanSistem', `
      <div class="info-baris"><span>Aplikasi</span><b>${esc(infoApp.aplikasi || 'YTmads Studio')} ${esc(infoApp.versi || '')}</b></div>
      <div class="info-baris"><span>Mode</span><b>profil Chrome (tanpa Electron)</b></div>
      <div class="info-baris"><span>Folder data</span><b style="font-size:11px;word-break:break-all">${esc((infoApp.folder && infoApp.folder.aplikasi) || '—')}</b></div>
      <div class="info-baris"><span>Folder profil</span><b style="font-size:11px;word-break:break-all">${esc((infoApp.folder && infoApp.folder.profil) || '—')}</b></div>
      <div class="info-baris"><span>Berkas log</span><b style="font-size:11px;word-break:break-all">${esc((infoApp.folder && infoApp.folder.log) || '—')}</b></div>
      <div class="info-baris"><span>Chrome</span><b style="font-size:11px;word-break:break-all">${esc(infoApp.chrome || 'tidak ditemukan')}</b></div>
      <div class="info-baris"><span>ID perangkat</span><b>${esc(infoApp.device || '—')}</b></div>
      <div class="info-baris"><span>Platform</span><b>${esc(navigator.platform)}</b></div>
      <div class="petunjuk">Semua data (database, profil Chrome, log, lisensi) tersimpan di folder aplikasi — bisa dipindah ke flashdisk.</div>
    `);

    pasangTombolCadangan();
  }

  function pasangTombolCadangan() {
    const status = (t) => { const n = el('cadanganStatus'); if (n) n.textContent = t || ''; };
    if (el('cadanganSimpanBtn') && !el('cadanganSimpanBtn').dataset.siap) {
      el('cadanganSimpanBtn').dataset.siap = '1';
      el('cadanganSimpanBtn').onclick = async () => {
        try {
          status('Menyusun cadangan…');
          const d = await api('/studio/cadangan');
          if (!d || d.ok !== true || !d.paket || !d.paket.tabel || !d.paket.snapshotDatabase) throw new Error(d?.error || 'Snapshot database lengkap tidak tersedia');
          const total = Number(d.paket.totalBaris || Object.values(d.paket.tabel).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0));
          if (total < 1) throw new Error('Cadangan kosong. File tidak disimpan.');
          const blob = new Blob([JSON.stringify(d.paket, null, 2)], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = d.nama || 'ytmads-cadangan.json';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 2000);
          status('Cadangan diunduh: ' + (d.nama || 'ytmads-cadangan.json'));
          toast('Cadangan tersimpan', 'ok');
        } catch (e) {
          status('Gagal: ' + e.message);
          toast(e.message, 'galat');
        }
      };
    }
    if (el('cadanganImporBtn') && !el('cadanganImporBtn').dataset.siap) {
      el('cadanganImporBtn').dataset.siap = '1';
      el('cadanganImporBtn').onclick = () => el('cadanganBerkas')?.click();
    }
    if (el('cadanganBerkas') && !el('cadanganBerkas').dataset.siap) {
      el('cadanganBerkas').dataset.siap = '1';
      el('cadanganBerkas').onchange = async () => {
        const f = el('cadanganBerkas').files && el('cadanganBerkas').files[0];
        el('cadanganBerkas').value = '';
        if (!f) return;
        try {
          status('Membaca ' + f.name + '…');
          const teks = await f.text();
          const paket = JSON.parse(teks);
          if (!paket || paket.jenis !== 'ytmads-cadangan' || !paket.tabel || typeof paket.tabel !== 'object' || (Number(paket.versiPaket) >= 3 && !paket.snapshotDatabase)) throw new Error('Format cadangan tidak sah atau snapshot database lengkap tidak ada');
          const total = Number(paket.totalBaris || Object.values(paket.tabel).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0));
          if (total < 1) throw new Error('File cadangan kosong. Data aplikasi tidak diubah.');
          // Untuk pratinjau & gabung cukup bagian tabel (tanpa snapshot biner yang besar).
          const ringan = { jenis: paket.jenis, versiPaket: paket.versiPaket, dibuat: paket.dibuat, tabel: paket.tabel };
          const pv = await api('/studio/cadangan/pratinjau', { method: 'POST', body: JSON.stringify({ paket: ringan }) });
          if (!pv || pv.ok !== true) throw new Error(pv?.error || 'Gagal membaca isi cadangan');
          status('Pilih cara impor untuk ' + f.name);
          tampilPilihanImpor(f.name, paket, ringan, pv);
        } catch (e) {
          status('Gagal impor: ' + e.message);
          toast(e.message, 'galat');
        }
      };
    }

    function tampilPilihanImpor(namaBerkas, paketPenuh, paketRingan, pv) {
      const daftar = (pv.channel || []).map(c =>
        `<li>${esc(c.nama)} — <b>${c.status === 'baru' ? 'baru' : 'sudah ada'}</b></li>`).join('');
      modal('Impor cadangan: ' + namaBerkas,
        `<div class="petunjuk">Isi cadangan: <b>${pv.baru}</b> channel baru, <b>${pv.sudahAda}</b> channel sudah ada di aplikasi ini.</div>
         ${daftar ? `<ul style="margin:8px 0 12px 18px">${daftar}</ul>` : ''}
         <div class="petunjuk"><b>Tambahkan</b>: data baru ditambahkan, data yang sudah ada dibiarkan (paling aman).<br>
         <b>Tambahkan &amp; perbarui</b>: data baru ditambahkan, data yang sama ditimpa isi cadangan.<br>
         <b>Timpa semua</b>: seluruh data di aplikasi ini diganti total dengan isi cadangan.<br>
         Salinan pengaman otomatis dibuat sebelum impor.</div>`,
        `<button class="btn btn-hantu" data-tutup-modal>Batal</button>
         <button class="btn btn-utama" id="imporTambahBtn">Tambahkan</button>
         <button class="btn" id="imporPerbaruiBtn">Tambahkan &amp; perbarui</button>
         <button class="btn btn-bahaya" id="imporTimpaBtn">Timpa semua</button>`);
      const jalankan = async (mode) => {
        if (mode === 'timpa' && !confirm('Timpa semua akan MENGHAPUS seluruh data yang ada sekarang dan menggantinya dengan isi cadangan. Lanjutkan?')) return;
        tutupModal();
        const status = (t) => { const n = el('cadanganStatus'); if (n) n.textContent = t || ''; };
        try {
          status('Mengimpor…');
          const body = mode === 'timpa' ? { paket: paketPenuh, mode } : { paket: paketRingan, mode };
          const d = await api('/studio/cadangan/impor', { method: 'POST', body: JSON.stringify(body) });
          if (!d || d.ok !== true) throw new Error(d?.error || 'Impor gagal');
          if (mode === 'timpa') {
            if (!Number(d.totalDipulihkan || 0) && !Number(d.tabelDipulihkan || 0)) throw new Error('Tidak ada data yang berhasil dipulihkan');
            const ringkas = d.mode === 'snapshot-penuh' ? ('snapshot utuh, ' + d.tabelDipulihkan + ' tabel') : Object.keys(d.dipulihkan || {}).map(k => k + ':' + d.dipulihkan[k]).join(', ');
            status('Dipulihkan (timpa). Muat ulang halaman agar seluruh setelan tampil. (' + ringkas + ')');
          } else {
            const nb = (d.channelBaru || []).length, ns = (d.channelSudahAda || []).length;
            status('Selesai: ' + nb + ' channel baru ditambahkan' + (ns ? ', ' + ns + ' sudah ada' + (mode === 'perbarui' ? ' (diperbarui)' : ' (dibiarkan)') : '') +
              '. Baris baru: ' + (d.baru || 0) + (mode === 'perbarui' ? ', diperbarui: ' + (d.diperbarui || 0) : '') + '. Muat ulang halaman.');
          }
          toast('Cadangan diimpor', 'ok');
        } catch (e) {
          status('Gagal impor: ' + e.message);
          toast(e.message, 'galat');
        }
      };
      el('imporTambahBtn').onclick = () => jalankan('tambah');
      el('imporPerbaruiBtn').onclick = () => jalankan('perbarui');
      el('imporTimpaBtn').onclick = () => jalankan('timpa');
    }
  }

  // ── Pemilih berkas ──
  async function pilihBerkas(banyak) {
    if (typeof window.bukaPenjelajahBerkas !== 'function') return null;
    const cid = channelLiveTerpilih();
    if (!cid) { toast('Pilih channel dulu', 'galat'); return null; }
    try {
      const a = await api('/web/live-assets?channelId=' + encodeURIComponent(cid));
      return await window.bukaPenjelajahBerkas({ mode: 'video', banyak: !!banyak, rootDir: a.folder, lockRoot: true });
    } catch (e) { toast(e.message, 'galat'); return null; }
  }

  // ═══════════════════════════════════════════════════════════════
  //  POIN 2 — SAMPUL / THUMBNAIL
  //
  //  Empat mode (sesuai permintaan user):
  //    single        → 1 berkas gambar di PC
  //    folder        → 1 gambar ACAK dari folder di PC
  //    gdrive-file   → 1 berkas gambar dari tautan Google Drive
  //    gdrive-folder → 1 gambar ACAK dari folder Google Drive
  //
  //  Pemilihan gambar acak dilakukan di SERVER (src/main/thumb.js) saat
  //  siaran dimulai, jadi tiap siaran baru bisa dapat sampul berbeda.
  // ═══════════════════════════════════════════════════════════════
  let thumbMode = '';

  /** Rakit objek thumbnail dari form (mode kosong = tanpa sampul). */
  function kumpulkanThumbnail() {
    if (!thumbMode) return { mode: '' };
    const o = { mode: thumbMode };
    if (thumbMode === 'single' || thumbMode === 'unggah') {
      o.mode = 'single';
      o.berkas = (el('thumbBerkas')?.value || '').trim();
    }
    if (thumbMode === 'folder') o.folder = (el('thumbFolder')?.value || '').trim();
    if (thumbMode === 'gdrive-file' || thumbMode === 'gdrive-folder') {
      o.tautan = (el('thumbTautan')?.value || '').trim();
      // Kalau tautan adalah folder, paksa mode acak folder supaya semua list dipakai
      if (/\/folders\//i.test(o.tautan)) o.mode = 'gdrive-folder';
    }
    return o;
  }

  /** Tampilkan/sembunyikan isian sesuai tab mode yang aktif. */
  function tampilkanGrupThumb() {
    const b = el('thumbGrupBerkas'), f = el('thumbGrupFolder'), t = el('thumbGrupTautan');
    // Versi WEB: tambahan tab "unggah" — unggah gambar sampul dari HP / PC.
    const u = el('thumbGrupUnggah');
    if (u) u.classList.toggle('sembunyi', thumbMode !== 'unggah');
    if (b) b.classList.toggle('sembunyi', thumbMode !== 'single');
    if (f) f.classList.toggle('sembunyi', thumbMode !== 'folder');
    if (t) t.classList.toggle('sembunyi', !(thumbMode === 'gdrive-file' || thumbMode === 'gdrive-folder'));
    const pt = el('thumbTautanPetunjuk');
    if (pt) {
      pt.innerHTML = thumbMode === 'gdrive-folder'
        ? 'Tempel tautan <b>folder</b> Google Drive (harus "Anyone with the link"). Gambar dipakai berurutan (1→2→3→1…) dari folder itu.'
        : 'Tempel tautan <b>berkas</b> gambar Google Drive yang bisa diakses publik.';
    }
    if (thumbMode) kosongkanInfoThumb();
  }

  function kosongkanInfoThumb() {
    const k = el('thumbInfo');
    if (!k) return;
    k.classList.add('sembunyi'); k.innerHTML = '';
  }

  function pesanInfoThumb(html, jenis) {
    const k = el('thumbInfo');
    if (!k) return;
    k.classList.remove('sembunyi');
    k.className = 'info-kotak' + (jenis === 'galat' ? ' info-galat' : jenis === 'ok' ? ' info-ok' : '');
    k.innerHTML = html;
  }

  /** Pilih 1 berkas gambar di PC (penjelajah mode 'gambar'). */
  async function pilihThumbBerkas() {
    let p = null;
    if (typeof window.bukaPenjelajahBerkas === 'function') {
      const cid = channelLiveTerpilih();
      if (!cid) { toast('Pilih channel dulu', 'galat'); return; }
      try {
        const a = await api('/web/live-assets?channelId=' + encodeURIComponent(cid));
        p = await window.bukaPenjelajahBerkas({ mode: 'gambar', rootDir: a.folder, lockRoot: true });
      } catch (e) { toast(e.message, 'galat'); return; }
    }
    if (!p || !p[0]) return;
    el('thumbBerkas').value = p[0];
    await ujiThumb();
  }

  /** Pilih FOLDER gambar di PC (penjelajah mode 'folder'). */
  async function pilihThumbFolder() {
    let p = null;
    if (typeof window.bukaPenjelajahBerkas === 'function') {
      const cid = channelLiveTerpilih();
      if (!cid) { toast('Pilih channel dulu', 'galat'); return; }
      try {
        const a = await api('/web/live-assets?channelId=' + encodeURIComponent(cid));
        p = await window.bukaPenjelajahBerkas({ mode: 'folder', rootDir: a.folder, lockRoot: true });
      } catch (e) { toast(e.message, 'galat'); return; }
    }
    if (!p || !p[0]) return;
    el('thumbFolder').value = p[0];
    await cekIsiFolderThumb();
  }

  /** Hitung berapa gambar di folder terpilih (biar user tahu ada isinya). */
  async function cekIsiFolderThumb() {
    const folder = (el('thumbFolder')?.value || '').trim();
    if (!folder) { toast('Pilih folder dulu', 'galat'); return; }
    pesanInfoThumb('◌ Menghitung gambar di folder…');
    try {
      const d = await api('/studio/thumbnail/daftar-folder', { method: 'POST', body: JSON.stringify({ folder }) });
      if (!d.jumlah) {
        pesanInfoThumb(`⚠️ Tidak ada berkas JPG/PNG di folder itu.<br><span class="petunjuk">${esc(folder)}</span>`, 'galat');
        return;
      }
      const contoh = (d.gambar || []).slice(0, 4).map(g => esc(g.nama)).join(', ');
      pesanInfoThumb(`✅ <b>${d.jumlah} gambar</b> siap dipakai berurutan di folder itu.<br>` +
        `<span class="petunjuk">Contoh: ${contoh}${d.jumlah > 4 ? ', …' : ''}</span>`, 'ok');
    } catch (e) { pesanInfoThumb('❌ ' + esc(e.message), 'galat'); }
  }

  /** Uji pilih 1 gambar TANPA memasang ke YouTube (pratinjau). */
  async function ujiThumb() {
    const th = kumpulkanThumbnail();
    if (!th.mode) { kosongkanInfoThumb(); return; }
    if (th.mode === 'gdrive-file' || th.mode === 'gdrive-folder') {
      if (!th.tautan) return;
    }
    pesanInfoThumb('◌ Memilih gambar…');
    try {
      const d = await api('/studio/thumbnail/uji', { method: 'POST', body: JSON.stringify(th) });
      const t = d.terpilih || {};
      const mb = Math.round((t.ukuran || 0) / 1048576 * 100) / 100;
      const preview = t.previewUrl
        ? `<div class="thumb-preview-wrap"><img class="thumb-preview" src="${esc(t.previewUrl)}" alt="Pratinjau thumbnail" loading="lazy"></div>`
        : '';
      pesanInfoThumb(
        preview +
        `✅ Gambar terpilih: <b>${esc(t.nama || '-')}</b><br>` +
        `<span class="petunjuk">${esc(t.asal || '')} · ${mb} MB` +
        (t.dariCache ? ' · dari simpanan' : '') +
        (t.daftar ? ` · ${t.daftar} gambar di folder` : '') + '</span><br>' +
        `<span class="petunjuk">Gambar ini akan dipakai saat siaran. Gambar berikutnya dipilih berurutan setiap siaran baru.</span>`, 'ok');
    } catch (e) { pesanInfoThumb('❌ ' + esc(e.message), 'galat'); }
  }

  /** Cek berapa gambar di folder Google Drive (butuh folder publik). */
  async function cekFolderGDriveThumb() {
    const tautan = (el('thumbTautan')?.value || '').trim();
    if (!tautan) { toast('Tempel tautan folder Google Drive dulu', 'galat'); return; }
    pesanInfoThumb('◌ Membaca folder Google Drive…');
    try {
      const d = await api('/studio/thumbnail/daftar-gdrive', { method: 'POST', body: JSON.stringify({ tautan }) });
      const contoh = (d.gambar || []).slice(0, 4).map(g => esc(g.nama)).join(', ');
      pesanInfoThumb(`✅ <b>${d.jumlah} gambar</b> di folder Google Drive itu.<br>` +
        `<span class="petunjuk">Contoh: ${contoh}${d.jumlah > 4 ? ', …' : ''}</span>`, 'ok');
    } catch (e) { pesanInfoThumb('❌ ' + esc(e.message), 'galat'); }
  }

  // Reset seluruh state form Live Streaming ketika berpindah channel.
  // Tidak ada fallback ke channel lain: channel baru/tanpa setelan = kosong.
  function kosongkanFormLivePerChannel() {
    const ids = [
      'liveJudul','liveDeskripsi','liveTags','liveBerkas','liveGdrive',
      'liveSubtitleJudul','liveSubtitleDeskripsi','liveAutoJamMassal'
    ];
    ids.forEach(id => { if (el(id)) el(id).value = ''; });
    if (el('livePrivasi')) el('livePrivasi').value = '';
    setOrientasi('original');
    if (el('liveVerticalGaya')) el('liveVerticalGaya').value = 'blur';
    if (el('liveKategori')) el('liveKategori').value = '';
    if (el('liveDurasiMin')) el('liveDurasiMin').value = '';
    if (el('liveDurasiMax')) el('liveDurasiMax').value = '';
    if (el('liveAutoJam')) el('liveAutoJam').value = '';
    if (el('liveLoop')) el('liveLoop').checked = false;
    if (el('liveOtomatis')) el('liveOtomatis').checked = false;
    if (el('liveAutoSubtitle')) el('liveAutoSubtitle').checked = false;
    if (el('livePerpanjangPenonton')) el('livePerpanjangPenonton').checked = false;
    if (el('liveMadeWithAI')) el('liveMadeWithAI').checked = false;
    if (el('liveMadeWithAIJadwal')) el('liveMadeWithAIJadwal').checked = false;
    if (el('liveMadeWithAI')) el('liveMadeWithAI').checked = false;
    if (el('liveMadeWithAIJadwal')) el('liveMadeWithAIJadwal').checked = false;

    document.querySelectorAll('#liveSumberTab .tab-mini-btn').forEach(b => b.classList.remove('aktif'));
    const sumberDefault = document.querySelector('#liveSumberTab .tab-mini-btn[data-sumber="unggah"]')
      || document.querySelector('#liveSumberTab .tab-mini-btn');
    if (sumberDefault) sumberDefault.classList.add('aktif');
    el('liveGrupUnggah')?.classList.remove('sembunyi');
    el('liveGrupLokal')?.classList.add('sembunyi');
    el('liveGrupGdrive')?.classList.add('sembunyi');

    thumbMode = '';
    document.querySelectorAll('#thumbTab .tab-mini-btn').forEach(b => b.classList.remove('aktif'));
    const thumbKosong = document.querySelector('#thumbTab .tab-mini-btn[data-thumb=""]')
      || document.querySelector('#thumbTab .tab-mini-btn');
    if (thumbKosong) thumbKosong.classList.add('aktif');
    ['thumbBerkas','thumbFolder','thumbTautan'].forEach(id => { if (el(id)) el(id).value = ''; });
    tampilkanGrupThumb();
    kosongkanInfoThumb();

    // Isian Opsi 4/5 dan daftar hasil muat juga milik channel sebelumnya.
    const bawaan = {
      liveAcakJamMassal: '', liveAcakKeys: '', liveAcakMinEvent: 8, liveAcakMaxEvent: 15, liveAcakMenit: 15,
      liveAcakGeser: 5, liveAcakJumlahPerJam: 1, liveAcakMinVisitor: 2, liveAcakExtendMenit: 60,
      liveAcakMaxExtend: 2, liveOpsi5MinDur: 5, liveOpsi5MaxDur: 30
    };
    Object.entries(bawaan).forEach(([id, v]) => { if (el(id)) el(id).value = v; });
    if (el('liveAcakAbadi')) el('liveAcakAbadi').checked = false;
    terapkanAbadiPilihan({});
    ['liveAcakJamChip','liveGdriveDaftar','thumbGdriveDaftar','thumbUnggahDaftar'].forEach(id => { if (el(id)) el(id).innerHTML = ''; });
    el('liveInfoBerkas')?.classList.add('sembunyi');

    jamHarian = [];
    renderJamChip();
    if (el('liveAutoPengaturanIsi')) el('liveAutoPengaturanIsi').classList.add('sembunyi');
    if (el('liveAutoToggleBtn')) el('liveAutoToggleBtn').textContent = '⚙ Tampilkan pengaturan jadwal';
  }

  // ═══════════ EVENT ═══════════
  function pasangEvent() {
    document.querySelectorAll('.nav-item').forEach(n => {
      n.onclick = () => pindahHalaman(n.dataset.hal);
    });
    document.addEventListener('click', (e) => {
      const t = e.target.closest('[data-tutup-modal]'); if (t) { tutupModal(); return; }
      const buka = e.target.closest('[data-buka-hal]'); if (buka) { pindahHalaman(buka.dataset.bukaHal); return; }

      const ch = e.target.closest('[data-ch-oauth]'); if (ch) { loginGoogle(ch.dataset.chOauth, ch.dataset.kredId || ''); return; }
      const cs = e.target.closest('[data-ch-status]'); if (cs) { cekStatusChannel(cs.dataset.chStatus); return; }
      const chd = e.target.closest('[data-ch-hapus]'); if (chd) { hapusChannel(chd.dataset.chHapus, ''); return; }
      const che = e.target.closest('[data-ch-edit]'); if (che) { ubahChannel(che.dataset.chEdit); return; }

      const sl = e.target.closest('[data-siaran-log]'); if (sl) { muatLogSiaran(sl.dataset.siaranLog); return; }
      const ss = e.target.closest('[data-siaran-stop]'); if (ss) { stopSiaran(ss.dataset.siaranStop); return; }
      // POIN 3 — auto live harian (di dalam kartu Mulai Siaran)
      const at = e.target.closest('[data-autolive-toggle]');
      if (at) { toggleAutoLive(at.dataset.autoliveToggle, at.dataset.aktif !== '1'); return; }
      const sk = e.target.closest('[data-simpan-key]'); if (sk) { simpanStreamKey(sk.dataset.simpanKey); return; }
      const ah = e.target.closest('[data-autolive-hapus]'); if (ah) { hapusAutoLive(ah.dataset.autoliveHapus); return; }
      const asave = e.target.closest('[data-autolive-simpan]');
      if (asave) { simpanInlineJadwal(asave.dataset.autoliveSimpan); return; }
      const am = e.target.closest('[data-autolive-muat]'); if (am) { muatSetinganAutoLive(am.dataset.autoliveMuat); return; }
      const as = e.target.closest('[data-autolive-salin]');
      if (as) {
        const id = String(as.dataset.autoliveSalin || '');
        muatSetinganAutoLive(id).then(() => copyToAllDariForm(id)).catch(err => toast(err.message, 'galat'));
        return;
      }
    });

    el('modalLapis').onclick = (e) => { if (e.target.id === 'modalLapis') tutupModal(); };
    el('segarkanBtn').onclick = () => { muatHalaman(halamanAktif); toast('Diperbarui', 'info'); };

    el('tambahChannelBtn').onclick = tambahChannel;
    el('deteksiChromeBtn').onclick = async () => {
      try { const d = await api('/studio/profiles/chrome'); toast(d.ditemukan ? 'Chrome: ' + d.ditemukan : 'Chrome tidak ditemukan', d.ditemukan ? 'ok' : 'galat'); muatChannel(); }
      catch (e) { toast(e.message, 'galat'); }
    };

    el('tarikAnalyticBtn').onclick = tarikAnalytic;
    el('segarkanTokenBtn').onclick = async () => {
      const b = el('segarkanTokenBtn'); b.disabled = true;
      try { const d = await api('/studio/tokens/refresh-all', { method: 'POST', body: JSON.stringify({}) });
        const ok = (d.hasil || []).filter(x => x.ok).length;
        toast(`Token disegarkan: ${ok} berhasil`, 'ok'); muatAnalytic(); }
      catch (e) { toast(e.message, 'galat'); }
      finally { b.disabled = false; }
    };

    // Live
    el('pilihBerkasBtn').onclick = async () => {
      const p = await pilihBerkas();
      if (p && p[0]) { el('liveBerkas').value = p[0]; if (!el('liveJudul').value) el('liveJudul').value = p[0].split(/[\\/]/).pop().replace(/\.[^.]+$/, ''); }
    };
    document.querySelectorAll('#liveSumberTab .tab-mini-btn').forEach(b => {
      b.onclick = () => {
        document.querySelectorAll('#liveSumberTab .tab-mini-btn').forEach(x => x.classList.remove('aktif'));
        b.classList.add('aktif');
        // Versi WEB punya 3 sumber: unggah (dari HP/PC), server (telusuri berkas
        // di dalam server), dan gdrive (tautan). Grup "Berkas Server" memakai
        // #liveGrupLokal yang sudah ada di studio.js.
        const s = b.dataset.sumber;
        el('liveGrupUnggah')?.classList.toggle('sembunyi', s !== 'unggah');
        el('liveGrupLokal').classList.toggle('sembunyi', !(s === 'lokal' || s === 'server'));
        el('liveGrupGdrive').classList.toggle('sembunyi', s !== 'gdrive');
      };
    });
    el('livePeriksaBtn').onclick = periksaBerkasLive;
    if (el('liveSimpanBtn')) el('liveSimpanBtn').onclick = () => simpanLiveSettingsPerChannel();
    if (el('liveCopyAllBtn')) el('liveCopyAllBtn').onclick = () => copyToAllDariForm();
    el('liveMulaiBtn').onclick = mulaiSiaran;
    // POIN 3 — simpan auto live harian dari formulir Mulai Siaran
    el('liveAutoSimpanBtn').onclick = simpanAutoLive;
    if (el('liveAutoBuatEventBtn')) el('liveAutoBuatEventBtn').onclick = simpanAutoLiveBuatEvent;

    // Opsi 1 / Opsi 2 switch — pastikan selalu bisa diklik
    function aktifkanMode(mode) {
      document.querySelectorAll('#liveModeTab .tab-mini-btn').forEach(x => {
        x.classList.toggle('aktif', x.dataset.liveMode === mode);
      });
      const tetap = el('liveModeTetap');
      const rantai = el('liveModeRantai');
      const multi = el('liveModeMulti');
      const acak = el('liveModeAcak');
      const durasiAcak = el('liveModeDurasiAcak');
      const petunjuk = el('liveModePetunjuk');
      if (tetap) tetap.classList.toggle('sembunyi', mode !== 'tetap');
      if (rantai) rantai.classList.toggle('sembunyi', mode !== 'rantai');
      if (multi) multi.classList.toggle('sembunyi', mode !== 'multivideo');
      if (acak) acak.classList.toggle('sembunyi', mode !== 'acak' && mode !== 'durasiacak');
      if (durasiAcak) durasiAcak.classList.add('sembunyi'); // tidak dipakai lagi
      const opsi5Dur = el('liveOpsi5Durasi');
      if (opsi5Dur) opsi5Dur.classList.toggle('sembunyi', mode !== 'durasiacak');
      if (petunjuk) {
        if (mode === 'tetap') petunjuk.innerHTML = '<b>Opsi 1:</b> Isi jam mulai. Tiap event durasi acak, endstream saja.';
        else if (mode === 'rantai') petunjuk.innerHTML = '<b>Opsi 2:</b> Rentang jam + jumlah event. Durasi acak, saling nyambung.';
        else if (mode === 'multivideo') petunjuk.innerHTML = '<b>Opsi 3:</b> Daftar video GDrive. Tiap video di-live N kali. Durasi acak dalam rentang jam.';
        else if (mode === 'acak') petunjuk.innerHTML = '<b>Opsi 4:</b> Jam dasar diisi seperti Opsi 1. Tiap hari jumlah event & menit mulai diacak otomatis.';
        else if (mode === 'durasiacak') petunjuk.innerHTML = '<b>Opsi 5:</b> Sama persis seperti Opsi 4 (jam, jumlah event, dll). Bedanya: durasi tiap event diacak unik (tidak ada yang sama).';
      }
    }
    document.querySelectorAll('#liveModeTab .tab-mini-btn').forEach(b => {
      b.onclick = () => aktifkanMode(b.dataset.liveMode || 'tetap');
    });
    // Pastikan tombol Opsi 2 bisa diklik meski panel baru dibuka
    if (el('liveRantaiBuatBtn')) {
      el('liveRantaiBuatBtn').onclick = buatRantaiAcak;
      el('liveRantaiBuatBtn').disabled = false;
    }
    if (el('liveMultiMuatBtn')) el('liveMultiMuatBtn').onclick = muatDaftarMulti;
    if (el('liveMultiBuatBtn')) el('liveMultiBuatBtn').onclick = buatMultiVideo;
    if (el('liveAcakSimpanBtn')) el('liveAcakSimpanBtn').onclick = () => {
      const modeAktif = document.querySelector('#liveModeTab .tab-mini-btn.aktif')?.dataset.liveMode;
      if (modeAktif === 'durasiacak') simpanModeDurasiAcak();
      else simpanModeAcakHarian();
    };

    // Opsi 4 — tab jam satu/massal
    document.querySelectorAll('#liveAcakJamModeTab .tab-mini-btn').forEach(b => {
      b.onclick = () => {
        document.querySelectorAll('#liveAcakJamModeTab .tab-mini-btn').forEach(x => x.classList.remove('aktif'));
        b.classList.add('aktif');
        const mode = b.dataset.acakJamMode;
        el('liveAcakJamModeSatu')?.classList.toggle('sembunyi', mode !== 'satu');
        el('liveAcakJamModeMassal')?.classList.toggle('sembunyi', mode !== 'massal');
      };
    });
    if (el('liveAcakTambahJamBtn')) el('liveAcakTambahJamBtn').onclick = () => {
      const j = normalJam(el('liveAcakJam')?.value || '');
      if (!j) return;
      if (!jamHarian.includes(j)) jamHarian.push(j);
      jamHarian.sort();
      renderJamChipAcak();
    };
    if (el('liveAcakJamMassalBtn')) el('liveAcakJamMassalBtn').onclick = () => {
      const massal = parseJamMassal(el('liveAcakJamMassal')?.value || '');
      jamHarian = [...new Set([...jamHarian, ...(massal.hasil || [])])].sort();
      renderJamChipAcak();
      toast(massal.hasil.length + ' jam ditambahkan', 'ok');
    };
    if (el('liveAcakJamMassalGantiBtn')) el('liveAcakJamMassalGantiBtn').onclick = () => {
      const massal = parseJamMassal(el('liveAcakJamMassal')?.value || '');
      jamHarian = (massal.hasil || []).slice();
      renderJamChipAcak();
      toast('Jam diganti', 'ok');
    };

    // Opsi 5 — tab jam satu/massal
    document.querySelectorAll('#liveDurasiAcakJamModeTab .tab-mini-btn').forEach(b => {
      b.onclick = () => {
        document.querySelectorAll('#liveDurasiAcakJamModeTab .tab-mini-btn').forEach(x => x.classList.remove('aktif'));
        b.classList.add('aktif');
        const mode = b.dataset.durasiacakJamMode;
        el('liveDurasiAcakJamModeSatu')?.classList.toggle('sembunyi', mode !== 'satu');
        el('liveDurasiAcakJamModeMassal')?.classList.toggle('sembunyi', mode !== 'massal');
      };
    });
    if (el('liveDurasiAcakTambahJamBtn')) el('liveDurasiAcakTambahJamBtn').onclick = () => {
      const j = normalJam(el('liveDurasiAcakJam')?.value || '');
      if (!j) return;
      if (!jamHarian.includes(j)) jamHarian.push(j);
      jamHarian.sort();
      // reuse chip or simple toast
      toast('Jam ' + j + ' ditambahkan', 'ok');
    };

    function renderJamChipAcak() {
      const box = el('liveAcakJamChip');
      if (!box) return;
      if (!jamHarian.length) {
        box.innerHTML = '<div class="petunjuk">Belum ada jam dasar. Tambah satu-satu atau massal.</div>';
        return;
      }
      box.innerHTML = '<div class="petunjuk" style="margin-bottom:6px">Jam dasar yang akan diacak:</div>' +
        jamHarian.map(j => `<span class="pill pill-ungu" style="margin:0 6px 6px 0">${esc(j)} WIB</span>`).join('');
    }

    if (el('liveAutoToggleBtn')) el('liveAutoToggleBtn').onclick = () => {
      const box = el('liveAutoPengaturanIsi');
      if (!box) return;
      const hidden = box.classList.toggle('sembunyi');
      el('liveAutoToggleBtn').textContent = hidden ? '⚙ Tampilkan pengaturan jadwal' : '⌃ Sembunyikan pengaturan jadwal';
      if (!hidden) {
        const cid = channelLiveTerpilih();
        muatStateJamChannel(cid);
      }
    };

    if (el('liveChannel')) el('liveChannel').addEventListener('change', async () => {
      // Putus semua response request channel sebelumnya SEBELUM membaca data baru.
      ++autoLiveLoadSeq;
      const cid = channelLiveTerpilih();
      autoLiveCopySourceId = '';
      autoLiveCopySourceChannelId = '';
      autoLiveCopySourceJam = '';
      perbaruiTombolCopyAll();
      document.querySelectorAll('#liveChannelTabs [data-live-channel-tab]').forEach(b => {
        const aktif = String(b.dataset.liveChannelTab || '') === cid;
        b.classList.toggle('aktif', aktif);
        b.setAttribute('aria-selected', aktif ? 'true' : 'false');
      });
      window.dispatchEvent(new CustomEvent('ytmads:live-channel-changed', { detail: { channelId: cid } }));
      muatRiwayat();
      // Every channel switch starts from a clean view. The schedule list is
      // hidden until the user explicitly asks to see this channel's slots.
      const panel = el('autoLiveDaftarPanel');
      const panelBtn = el('autoLiveDaftarToggleBtn');
      if (panel) panel.hidden = true;
      if (panelBtn) { panelBtn.textContent = '▸ Tampilkan jadwal channel ini'; panelBtn.setAttribute('aria-expanded', 'false'); }
      // Hapus isi panel secara visual SEKETIKA. Jangan biarkan kartu channel
      // sebelumnya terlihat selama request channel baru berlangsung.
      const daftarEl = el('autoLiveDaftar');
      if (daftarEl) daftarEl.innerHTML = cid ? '<div class="petunjuk">Memuat jadwal channel ini…</div>' : '<div class="petunjuk">Pilih channel terlebih dahulu.</div>';
      // Reset state lokal lebih dulu. Ini mencegah jam/setelan channel lama
      // tertinggal saat channel baru belum mempunyai jadwal.
      setJamHarianChannel(cid, []);
      kosongkanFormLivePerChannel();
      channelBelumDimuat = cid;
      try {
        const [settings, d] = await Promise.all([
          muatLiveSettingsPerChannel(cid),
          api('/studio/auto-live?channelId=' + encodeURIComponent(cid))
        ]);
        if (cid !== channelLiveTerpilih()) return;
        // Settings are independent from schedules. A new channel has no row => {} => blank form.
        // Fallback: jika live_channel_settings kosong tapi ada jadwal, ambil setelan dari jadwal pertama
        // supaya form tidak kosong setelah ganti hari / reload.
        let stPakai = settings;
        const rows = (d.daftar || []).filter(x => String(x.channelId || '') === cid);
        if ((!stPakai || !Object.keys(stPakai).length) && rows.length) {
          const j = rows[0];
          stPakai = {
            judul: j.judul || '',
            deskripsi: j.deskripsi || '',
            tags: j.tags || [],
            orientasi: j.orientasi || '',
            verticalStyle: j.verticalStyle || '',
            privasi: j.privasi || '',
            kategoriId: j.kategoriId || '',
            durasiMin: j.durasiMin || 0,
            durasiMax: j.durasiMax || 0,
            loop: !!j.loop,
            otomatis: true,
            autoSubtitle: !!j.autoSubtitle,
            subtitleJudul: j.subtitleJudul || '',
            subtitleDeskripsi: j.subtitleDeskripsi || '',
            sumberMode: j.berkas ? 'lokal' : (j.sumber ? 'gdrive' : 'unggah'),
            berkas: j.berkas || '',
            sumber: j.sumber || '',
            thumbnail: j.thumbnail || null,
            madeWithAI: !!j.madeWithAI
          };
        }
        terapkanLiveSettingsPerChannel(stPakai);
        channelBelumDimuat = '';
        if (!rows.length) {
          setJamHarianChannel(cid, []);
          if (daftarEl) daftarEl.innerHTML = '<div class="petunjuk">Channel ini belum memiliki jadwal. Setelan form tetap hanya milik channel ini.</div>';
          return;
        }
        const jams = [...new Set(rows.map(x => x.jam || (x.mulai || '').slice(11, 16)).map(normalJam).filter(Boolean))].sort();
        setJamHarianChannel(cid, jams);
        // Form values come ONLY from live_channel_settings (or fallback from jadwal).
        muatAutoLive();
      } catch (_) {
        setJamHarianChannel(cid, []);
        kosongkanFormLivePerChannel();
        if (daftarEl) daftarEl.innerHTML = cid
          ? '<div class="petunjuk">Setelan channel ini belum tersedia. Form dikosongkan.</div>'
          : '<div class="petunjuk">Pilih channel terlebih dahulu.</div>';
      }
    });
    if (el('autoLiveSegarBtn')) el('autoLiveSegarBtn').onclick = muatAutoLive;
    // Hapus semua — binding langsung + delegation
    const btnHapusSemua = el('autoLiveHapusSemuaBtn');
    if (btnHapusSemua) {
      btnHapusSemua.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        hapusSemuaJadwalChannel();
      };
    }
    document.addEventListener('click', (e) => {
      if (e.target.closest('#autoLiveHapusSemuaBtn')) {
        e.preventDefault();
        e.stopPropagation();
        hapusSemuaJadwalChannel();
      }
    });
    if (el('autoLiveDaftarToggleBtn')) el('autoLiveDaftarToggleBtn').onclick = () => {
      const panel = el('autoLiveDaftarPanel');
      const btn = el('autoLiveDaftarToggleBtn');
      if (!panel || !btn) return;
      const hidden = !panel.hidden;
      panel.hidden = hidden;
      btn.textContent = hidden ? '▸ Tampilkan jadwal channel ini' : '▾ Sembunyikan jadwal channel ini';
      btn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      if (!hidden) muatAutoLive({ bukaPanel: true });
    };
    if (el('autoLiveBahanLokalBtn')) el('autoLiveBahanLokalBtn').onclick = muatBahanLokal;
    if (el('autoLiveSaveAllBtn')) el('autoLiveSaveAllBtn').onclick = simpanSemuaInline;
    if (el('autoLiveReloadSumberBtn')) el('autoLiveReloadSumberBtn').onclick = async () => {
      const cid = channelLiveTerpilih();
      if (!cid) { toast('Pilih channel dulu', 'galat'); return; }
      const btn = el('autoLiveReloadSumberBtn');
      if (btn) { btn.disabled = true; btn.textContent = '🔄 Memuat…'; }
      try {
        await populateInlineSelects(cid);
        const vCount = document.querySelectorAll('select.inline-video option').length;
        const gCount = document.querySelectorAll('select.inline-gambar option').length;
        toast('Sumber di-reload: ' + vCount + ' video · ' + gCount + ' gambar', 'ok');
      } catch (e) {
        toast(e.message, 'galat');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '🔄 Reload sumber'; }
      }
    };
    if (el('autoLiveStartBtn')) el('autoLiveStartBtn').onclick = mulaiSchedulerJadwal;
    if (el('autoLiveStopBtn')) el('autoLiveStopBtn').onclick = stopSchedulerJadwal;
    // Jangan mengunci START berdasarkan asumsi UI lama. Ambil status nyata dari server.
    tampilStatusScheduler(false);
    api('/studio/jadwal').then(d => {
      tampilStatusScheduler(!!(d.scheduler && d.scheduler.aktif), d.scheduler && d.scheduler.channelIds);
    }).catch(() => {
      // Jika API belum siap, START tetap bisa ditekan user.
      tampilStatusScheduler(false);
    });
    if (el('liveOrientasi')) el('liveOrientasi').addEventListener('change', perbaruiTampilanOrientasi);
    const tabOri = el('liveOrientasiTab');
    if (tabOri) {
      tabOri.addEventListener('click', (e) => {
        const b = e.target.closest('[data-orientasi]');
        if (!b) return;
        setOrientasi(b.dataset.orientasi);
      });
    }
    perbaruiTampilanOrientasi();
    if (el('liveAutoTambahJamBtn')) el('liveAutoTambahJamBtn').onclick = () => tambahJamHarian();
    if (el('liveAutoJam')) el('liveAutoJam').addEventListener('change', perbaruiTombolCopyAll);
    document.querySelectorAll('#liveJamModeTab .tab-mini-btn').forEach(b => {
      b.onclick = () => gantiModeJam(b.dataset.jamMode || 'satu');
    });
    if (el('liveAutoJamMassalBtn')) el('liveAutoJamMassalBtn').onclick = () => masukkanJamMassal({ ganti: false });
    if (el('liveAutoJamMassalGantiBtn')) el('liveAutoJamMassalGantiBtn').onclick = () => masukkanJamMassal({ ganti: true });
    if (el('liveAutoJamChip')) el('liveAutoJamChip').addEventListener('click', e => {
      const b = e.target.closest('[data-hapus-jam]');
      if (!b) return;
      jamHarian = jamHarian.filter(x => x !== b.dataset.hapusJam);
      simpanJamHarianKeState();
      renderJamChip();
    });
    renderJamChip();
    perbaruiTombolCopyAll();
    // Default: hide the schedule list. It is an opt-in detail panel.
    if (el('autoLiveDaftarPanel')) el('autoLiveDaftarPanel').hidden = true;
    if (el('autoLiveDaftarToggleBtn')) { el('autoLiveDaftarToggleBtn').textContent = '▸ Tampilkan jadwal channel ini'; el('autoLiveDaftarToggleBtn').setAttribute('aria-expanded', 'false'); }
    if (el('liveSubtitleDariJudulBtn')) el('liveSubtitleDariJudulBtn').onclick = () => {
      if (el('liveSubtitleJudul')) el('liveSubtitleJudul').value = el('liveJudul')?.value || '';
      if (el('liveSubtitleDeskripsi')) el('liveSubtitleDeskripsi').value = el('liveDeskripsi')?.value || el('liveJudul')?.value || '';
      if (el('liveAutoSubtitle')) el('liveAutoSubtitle').checked = true;
      if (el('liveMadeWithAI')) el('liveMadeWithAI').checked = false;
    if (el('liveMadeWithAIJadwal')) el('liveMadeWithAIJadwal').checked = false;
      if (el('liveMadeWithAI')) el('liveMadeWithAI').checked = false;
    if (el('liveMadeWithAIJadwal')) el('liveMadeWithAIJadwal').checked = false; // default original
      toast('Template terjemahan judul & deskripsi diambil dari judul & deskripsi utama', 'ok');
    };
    if (el('liveSubtitleSalinDeskripsiBtn')) el('liveSubtitleSalinDeskripsiBtn').onclick = () => {
      if (el('liveSubtitleDeskripsi')) el('liveSubtitleDeskripsi').value = el('liveSubtitleJudul')?.value || '';
      toast('Deskripsi terjemahan disalin dari judul terjemahan', 'ok');
    };

    // ── POIN 2: event form sampul / thumbnail ──────────────────────────
    document.querySelectorAll('#thumbTab .tab-mini-btn').forEach(b => {
      b.onclick = () => {
        document.querySelectorAll('#thumbTab .tab-mini-btn').forEach(x => x.classList.remove('aktif'));
        b.classList.add('aktif');
        thumbMode = b.dataset.thumb || '';
        tampilkanGrupThumb();
      };
    });
    // Live abadi: pilih video / thumbnail sendiri
    ['liveAcakAbadi', 'liveAbadiVideoMode', 'liveAbadiThumbMode'].forEach(id => {
      if (el(id)) el(id).onchange = () => { tampilkanAbadiPilihan(); pratinjauAbadiThumb(); };
    });
    if (el('liveAbadiVideoPilihBtn')) el('liveAbadiVideoPilihBtn').onclick = async () => {
      const p = await pilihAbadiBerkas('video');
      if (p) el('liveAbadiVideoBerkas').value = p;
    };
    if (el('liveAbadiThumbPilihBtn')) el('liveAbadiThumbPilihBtn').onclick = async () => {
      const p = await pilihAbadiBerkas('gambar');
      if (p) { el('liveAbadiThumbBerkas').value = p; pratinjauAbadiThumb(); }
    };
    if (el('liveAbadiThumbTautan')) el('liveAbadiThumbTautan').onchange = pratinjauAbadiThumb;
    tampilkanAbadiPilihan();
    if (el('thumbPilihBtn')) el('thumbPilihBtn').onclick = pilihThumbBerkas;
    if (el('thumbFolderBtn')) el('thumbFolderBtn').onclick = pilihThumbFolder;
    if (el('thumbFolderCek')) el('thumbFolderCek').onclick = cekIsiFolderThumb;
    if (el('thumbTautan')) {
      // Saat tautan ditempel, langsung dicek (folder) atau dipratinjau (berkas)
      el('thumbTautan').onchange = () => {
        if (thumbMode === 'gdrive-folder') cekFolderGDriveThumb();
        else if (thumbMode === 'gdrive-file') ujiThumb();
      };
    }
    el('liveStopSemuaBtn').onclick = async () => {
      const cid = channelLiveTerpilih();
      if (!cid) { toast('Pilih channel dulu', 'galat'); return; }
      try {
        const d = await api('/studio/live');
        const aktif = (d.aktif || []).filter(s => String(s.channelId || '') === cid);
        for (const s of aktif) await api('/studio/live/stop/' + encodeURIComponent(s.id), { method: 'POST', body: JSON.stringify({}) });
        toast(aktif.length ? `Siaran channel dihentikan: ${aktif.length}` : 'Tidak ada siaran aktif pada channel ini', 'ok');
        muatLive();
      } catch (e) { toast(e.message, 'galat'); }
    };

    // Log
    el('logLevel').onchange = () => muatLog();
    let tCari = null;
    el('logCari').oninput = () => { clearTimeout(tCari); tCari = setTimeout(() => muatLog(), 380); };
    el('logAuto').onchange = () => { ikutLog = el('logAuto').checked; };
    el('logBersihkanBtn').onclick = async () => {
      try { await api('/studio/logs', { method: 'DELETE' }); toast('Log dibersihkan', 'ok'); muatLog(); }
      catch (e) { toast(e.message, 'galat'); }
    };
    el('logUnduhBtn').onclick = () => { window.open('/api/studio/logs/file', '_blank'); };

    // ── Kategori (item 4) ──
    muatKategori();

  }

  async function ubahChannel(channelId) {
    let c = null;
    try { const d = await api('/channels'); c = daftarChannelDari(d).find(x => String(x.id) === String(channelId)); } catch (_) {}
    modal('Ubah Channel', `
      <div class="grup"><label>Nama channel</label>
        <input id="ubNama" class="input" value="${esc(c?.name || '')}"></div>
      <div class="grup"><label>Email Google</label>
        <input id="ubEmail" class="input" value="${esc(c?.email || '')}"></div>
    `, `<button class="btn btn-hantu" data-tutup-modal>Batal</button>
        <button class="btn btn-utama" id="ubSimpanBtn">Simpan</button>`);
    el('ubSimpanBtn').onclick = async () => {
      try {
        await api('/channels/' + channelId, { method: 'PUT', body: JSON.stringify({
          name: el('ubNama').value.trim(), email: el('ubEmail').value.trim()
        }) });
        tutupModal(); toast('Channel diperbarui', 'ok'); muatChannel();
      } catch (e) { toast(e.message, 'galat'); }
    };
  }

  // ── KATEGORI SIARAN (item 4) ──
  //  Permintaan user: "tambahkan form untuk atur kategori". Daftar diambil
  //  dari server (satu sumber kebenaran dengan backend) supaya id yang
  //  dikirim selalu id resmi YouTube, bukan tebakan.
  let petaKategori = {};
  function namaKategori(id) {
    return petaKategori[String(id)] || (id ? 'Kategori ' + id : 'Musik');
  }
  async function muatKategori() {
    try {
      const d = await api('/studio/kategori');
      const daftar = d.kategori || [];
      petaKategori = {};
      daftar.forEach(k => { petaKategori[String(k.id)] = k.nama; });
      const opsi = daftar.map(k =>
        `<option value="${esc(k.id)}"${String(k.id) === String(d.bawaan || '10') ? ' selected' : ''}>${esc(k.nama)}</option>`
      ).join('');
      const a = el('liveKategori');
      if (a) { const lama = a.value; a.innerHTML = opsi; if (lama) a.value = lama; }
    } catch (_) {}
  }

  // ── Jam & timer ──
  function mulaiJam() {
    const tulis = () => { const n = el('jamSistem'); if (n) n.textContent = new Date().toLocaleTimeString('id-ID'); };
    tulis(); jamTimer = setInterval(tulis, 1000);
  }
  function mulaiPolling() {
    clearInterval(logTimer); clearInterval(liveTimer); clearInterval(dasborTimer); clearInterval(detakDurasi);
    // Tidak ada polling API. Dasbor, log, dan daftar siaran dimuat sekali
    // saat menunya dibuka (muatHalaman). Angka itu tidak perlu ditarik ulang
    // tiap menit — ganti hari pun isinya sama kalau tidak ada yang mulai siaran.
    logTimer = null;
    liveTimer = null;
    dasborTimer = null;
    // Detak durasi lokal saja (tidak ke server): jam di kartu siaran tetap jalan.
    detakDurasi = setInterval(() => {
      if (halamanAktif !== 'live') return;
      document.querySelectorAll('[data-siaran]').forEach(kartu => {
        const id = kartu.dataset.siaran;
        const awal = durasiAcuan.get(id);
        if (!awal) return;
        const n = kartu.querySelector('[data-durasi]');
        if (n) n.textContent = durasi(Math.floor((Date.now() - awal) / 1000));
      });
    }, 1000);
  }

  async function mulaiApp() {
    try { infoApp = await api('/studio/info'); } catch (_) { infoApp = {}; }
    isi('merekVersi', 'v' + (infoApp.versi || '1.0.0'));
    mulaiJam();
    pasangEvent();
    pindahHalaman('dasbor');
    mulaiPolling();
    try {
      const s = await api('/studio/live/stats');
      isi('statusFFmpeg', s.ffmpegAda
        ? '<span class="titik titik-hijau"></span><span class="status-teks">FFmpeg siap</span>'
        : '<span class="titik titik-kuning"></span><span class="status-teks">FFmpeg belum ada</span>');
    } catch (_) {}
  }

  // ── Boot ──
  // Tidak ada serial number / aktivasi lisensi.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => periksaLisensi());
  } else {
    periksaLisensi();
  }

  window.ytmadsStudio = { pindahHalaman, muatHalaman, periksaLisensi, toast, modal, tutupModal };
})();

  // Sinkronisasi checkbox AI (form utama & jadwal)
  document.addEventListener('change', (e) => {
    if (e.target && (e.target.id === 'liveMadeWithAI' || e.target.id === 'liveMadeWithAIJadwal')) {
      const val = e.target.checked;
      const a = el('liveMadeWithAI');
      const b = el('liveMadeWithAIJadwal');
      if (a) a.checked = val;
      if (b) b.checked = val;
    }
  });

  // Default: checkbox AI selalu kosong (user yang tentukan)
  document.addEventListener('DOMContentLoaded', () => {
    const a = el('liveMadeWithAI');
    const b = el('liveMadeWithAIJadwal');
    if (a) a.checked = false;
    if (b) b.checked = false;
  });

  // Paksa checkbox AI selalu kosong kecuali user yang centang
  function paksaAIKosong() {
    const a = document.getElementById('liveMadeWithAI');
    const b = document.getElementById('liveMadeWithAIJadwal');
    if (a && a.dataset.userSet !== '1') a.checked = false;
    if (b && b.dataset.userSet !== '1') b.checked = false;
  }
  // Tandai kalau user yang mengubah
  document.addEventListener('change', function(e) {
    if (e.target && (e.target.id === 'liveMadeWithAI' || e.target.id === 'liveMadeWithAIJadwal')) {
      e.target.dataset.userSet = '1';
    }
  });
  // Jalankan beberapa kali biar menang dari restore lain
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', paksaAIKosong);
  } else {
    paksaAIKosong();
  }
  setTimeout(paksaAIKosong, 100);
  setTimeout(paksaAIKosong, 500);
  setTimeout(paksaAIKosong, 1500);

