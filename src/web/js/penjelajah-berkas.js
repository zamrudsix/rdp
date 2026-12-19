// ═══════════════════════════════════════════
//  Penjelajah Berkas untuk mode browser (profil Chrome)
//
//  Browser tidak memberikan path asli berkas dari <input type="file">,
//  sedangkan FFmpeg butuh path. Jadi berkas dipilih lewat penjelajah
//  sisi-server ini, yang mengembalikan path asli.
//
//  CATATAN PERBAIKAN (2026-09-21):
//  Versi sebelumnya memakai kelas CSS milik template lain
//  (`modal-overlay`, `modal-header`, `modal-body`, `modal-footer`,
//  `form-input`, `btn-secondary`, `btn-primary`, `btn-sm`) yang TIDAK
//  ADA di css/studio.css. Akibatnya modal tidak punya `position:fixed`
//  dan terlempar ke dasar <body> — di luar layar. Klik tombol "Pilih"
//  jadi tampak tidak ada reaksi, tanpa galat apa pun di console.
//  Sekarang memakai kelas asli proyek: modal-lapis / modal / modal-kepala
//  / modal-isi / modal-kaki + btn / btn-utama / btn-hantu / btn-kecil / input.
// ═══════════════════════════════════════════
(function () {
  'use strict';

  const EKSTENSI_VIDEO = '.mp4,.mkv,.mov,.avi,.webm,.flv,.m4v,.mpg,.mpeg,.ts,.m2ts,.wmv,.3gp,.ogv';

  // Base URL API — mandiri, tidak bergantung pada variabel global app.js
  const API_BASE = (typeof window !== 'undefined' && window.API)
    ? window.API
    : (location.origin + '/api');

  function formatUkuran(byte) {
    if (!byte) return '';
    const unit = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, n = byte;
    while (n >= 1024 && i < unit.length - 1) { n /= 1024; i++; }
    return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${unit[i]}`;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Kelas dasar tiap baris isi (folder / berkas)
  const GAYA_BARIS = 'display:flex;align-items:center;gap:10px;padding:9px 12px;' +
    'cursor:pointer;border-bottom:1px solid var(--garis)';
  const GAYA_PESAN = 'padding:24px;text-align:center;color:var(--teks-3)';

  /**
   * Membuka penjelajah berkas.
   * @param {object} opsi
   * @param {'video'|'gambar'} opsi.mode
   * @param {boolean} opsi.banyak  boleh pilih lebih dari satu berkas
   * @returns {Promise<string[]|null>} daftar path asli, atau null bila dibatalkan
   */
  function bukaPenjelajahBerkas(opsi) {
    opsi = opsi || {};
    const modeGambar = opsi.mode === 'gambar';
    // POIN 2 — mode 'folder': user memilih FOLDER-nya, bukan berkas.
    // Dipakai untuk "Acak dari folder" (thumbnail & sumber video).
    const modeFolder = opsi.mode === 'folder';
    const mode = modeGambar ? 'gambar' : 'video';
    const banyak = !!opsi.banyak;
    const rootDir = opsi.rootDir ? String(opsi.rootDir) : '';
    const lockRoot = !!opsi.lockRoot && !!rootDir;

    return new Promise((resolve) => {
      let dirSekarang = rootDir || '';
      const terpilih = new Set();

      // Kelas .modal-lapis sudah punya position:fixed + backdrop di studio.css
      const lapis = document.createElement('div');
      lapis.className = 'modal-lapis';
      lapis.id = 'pbLapis';
      lapis.style.zIndex = '60';
      lapis.innerHTML = `
        <div class="modal" style="max-width:820px;width:92vw">
          <div class="modal-kepala">
            <h3>📂 Pilih ${modeFolder ? 'Folder' : mode === 'gambar' ? 'Gambar' : 'Video'}${banyak ? ' (bisa banyak)' : ''}</h3>
            <button class="modal-tutup" id="pbTutup" title="Tutup">&times;</button>
          </div>
          <div class="modal-isi">
            <div style="display:flex;gap:8px;margin-bottom:10px;align-items:center">
              <button class="btn btn-hantu btn-kecil" id="pbNaik" title="Folder induk">⬆️ Naik</button>
              <input class="input" id="pbPath" style="flex:1;font-size:12px" placeholder="Path folder…" ${lockRoot ? 'readonly' : ''}>
              <button class="btn btn-hantu btn-kecil" id="pbBuka" ${lockRoot ? 'style="display:none"' : ''}>Buka</button>
            </div>
            <div id="pbDrive" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px"></div>
            <div id="pbIsi" style="border:1px solid var(--garis);border-radius:10px;max-height:46vh;overflow:auto;background:rgba(0,0,0,.22)"></div>
            <div id="pbStatus" style="font-size:12px;color:var(--teks-3);margin-top:10px"></div>
          </div>
          <div class="modal-kaki">
            <button class="btn btn-hantu" id="pbBatal">Batal</button>
            <button class="btn btn-utama" id="pbPakai" style="display:${modeFolder ? 'inline-flex' : 'none'}">Pakai folder ini</button>
            <button class="btn btn-utama" id="pbPilih" style="display:${banyak ? 'inline-flex' : 'none'}">Tambahkan 0 berkas</button>
          </div>
        </div>`;

      document.body.appendChild(lapis);

      const elIsi = lapis.querySelector('#pbIsi');
      const elPath = lapis.querySelector('#pbPath');
      const elStatus = lapis.querySelector('#pbStatus');
      const elDrive = lapis.querySelector('#pbDrive');
      const elPilih = lapis.querySelector('#pbPilih');
      const elPakai = lapis.querySelector('#pbPakai');

      function tutup(hasil) {
        lapis.remove();
        document.removeEventListener('keydown', tombolEsc);
        resolve(hasil);
      }
      function tombolEsc(e) { if (e.key === 'Escape') tutup(null); }
      document.addEventListener('keydown', tombolEsc);

      function perbaruiTombol() {
        if (!banyak) return;
        elPilih.textContent = `Tambahkan ${terpilih.size} berkas`;
        elPilih.disabled = terpilih.size === 0;
      }

      function diDalamRoot(p) {
        if (!lockRoot) return true;
        const norm = String(p || '').replace(/[\\/]+$/, '');
        const root = String(rootDir || '').replace(/[\\/]+$/, '');
        const a = norm.toLowerCase();
        const b = root.toLowerCase();
        return a === b || a.startsWith(b + (root.includes('\\') ? '\\' : '/'));
      }

      function gambarIsi(data) {
        if (!data || data.error) {
          elIsi.innerHTML = `<div style="${GAYA_PESAN};color:#fca5a5">${esc((data && data.error) || 'Gagal membaca folder')}</div>`;
          return;
        }
        if (lockRoot && !diDalamRoot(data.dir)) { return muat(rootDir); }
        dirSekarang = data.dir;
        elPath.value = data.dir;

        // Daftar drive (Windows)
        if (data.drive && data.drive.length > 1) {
          elDrive.innerHTML = data.drive
            .map(d => `<button class="btn btn-hantu btn-kecil" data-drive="${esc(d)}">${esc(d)}</button>`)
            .join('');
          elDrive.querySelectorAll('[data-drive]').forEach(b => {
            b.onclick = () => muat(b.dataset.drive);
          });
        } else {
          elDrive.innerHTML = '';
        }

        const barisFolder = (data.folder || []).filter(f => diDalamRoot(f.path)).map(f => `
          <div class="pb-item" data-masuk="${esc(f.path)}" style="${GAYA_BARIS}">
            <span>📁</span><span style="flex:1">${esc(f.nama)}</span><span style="color:var(--teks-3)">›</span>
          </div>`).join('');

        const barisBerkas = (data.berkas || []).map(f => `
          <div class="pb-item" data-berkas="${esc(f.path)}" style="${GAYA_BARIS}">
            ${banyak
              ? `<input type="checkbox" data-centang="${esc(f.path)}" ${terpilih.has(f.path) ? 'checked' : ''}>`
              : '<span>🎞️</span>'}
            <span style="flex:1">${esc(f.nama)}</span>
            <span style="color:var(--teks-3);font-size:12px">${formatUkuran(f.ukuran)}</span>
          </div>`).join('');

        if (!barisFolder && !barisBerkas) {
          elIsi.innerHTML = `<div style="${GAYA_PESAN}">` +
            (modeFolder ? 'Folder ini tidak punya sub-folder atau berkas.'
                        : 'Tidak ada berkas ' + (mode === 'gambar' ? 'gambar' : 'video') + ' di folder ini.') +
            `</div>`;
        } else {
          elIsi.innerHTML = barisFolder + barisBerkas;
        }

        elIsi.querySelectorAll('[data-masuk]').forEach(el => {
          el.onclick = () => muat(el.dataset.masuk);
        });
        elIsi.querySelectorAll('[data-berkas]').forEach(el => {
          el.onclick = (ev) => {
            const p = el.dataset.berkas;
            // Mode folder: klik berkas tidak memilih apa pun (folder yang dipilih)
            if (modeFolder) return;
            if (!banyak) { tutup([p]); return; }
            // Klik di area centang → jangan dobel
            if (ev.target.tagName === 'INPUT') return;
            if (terpilih.has(p)) terpilih.delete(p); else terpilih.add(p);
            const cb = el.querySelector('input[type=checkbox]');
            if (cb) cb.checked = terpilih.has(p);
            perbaruiTombol();
          };
        });
        elIsi.querySelectorAll('[data-centang]').forEach(cb => {
          cb.onclick = (ev) => {
            ev.stopPropagation();
            const p = cb.dataset.centang;
            if (cb.checked) terpilih.add(p); else terpilih.delete(p);
            perbaruiTombol();
          };
        });

        elStatus.textContent = `${(data.folder || []).length} folder · ${(data.berkas || []).length} berkas` +
          (banyak ? ` · ${terpilih.size} dipilih` : '');
        perbaruiTombol();
      }

      async function muat(dir) {
        if (lockRoot && !diDalamRoot(dir || rootDir)) dir = rootDir;
        elIsi.innerHTML = `<div style="${GAYA_PESAN}">Memuat…</div>`;
        try {
          const url = `${API_BASE}/files/browse?mode=${mode}` + (dir ? `&dir=${encodeURIComponent(dir)}` : '');
          const res = await fetch(url);
          gambarIsi(await res.json());
        } catch (e) {
          elIsi.innerHTML = `<div style="${GAYA_PESAN};color:#fca5a5">Gagal memuat: ${esc(e.message)}</div>`;
        }
      }

      lapis.querySelector('#pbTutup').onclick = () => tutup(null);
      lapis.querySelector('#pbBatal').onclick = () => tutup(null);
      lapis.querySelector('#pbBuka').onclick = () => muat(elPath.value.trim());
      lapis.querySelector('#pbNaik').onclick = () => {
        if (lockRoot) {
          if (dirSekarang !== rootDir) muat(rootDir);
          return;
        }
        const p = (dirSekarang || '').replace(/[\\/]+$/, '');
        const induk = p.replace(/[\\/][^\\/]*$/, '');
        if (induk && induk !== p) muat(induk); else muat('');
      };
      elPath.onkeydown = (e) => { if (e.key === 'Enter') muat(elPath.value.trim()); };
      elPilih.onclick = () => tutup(Array.from(terpilih));
      // Mode folder → kembalikan folder yang sedang dibuka
      if (elPakai) elPakai.onclick = () => { if (dirSekarang) tutup([dirSekarang]); };

      // Klik latar gelap = batal (perilaku modal lain di app)
      lapis.addEventListener('mousedown', (e) => { if (e.target === lapis) tutup(null); });

      perbaruiTombol();
      muat(rootDir || '');
    });
  }

  /**
   * Pemilih berkas terpadu: pakai dialog Electron bila ada,
   * kalau tidak pakai penjelajah berkas sisi-server.
   */
  async function pilihBerkasVideo(opsi) {
    opsi = opsi || {};
    if (window.ytmads && window.ytmads.dialog) {
      const paths = await window.ytmads.dialog.openVideo();
      return paths && paths.length ? paths : null;
    }
    return bukaPenjelajahBerkas({ mode: 'video', banyak: !!opsi.banyak });
  }

  window.bukaPenjelajahBerkas = bukaPenjelajahBerkas;
  window.pilihBerkasVideo = pilihBerkasVideo;
  window.EKSTENSI_VIDEO_UI = EKSTENSI_VIDEO;
})();
