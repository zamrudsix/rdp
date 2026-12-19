// ═══════════════════════════════════════════
//  OAuth headless — untuk mode browser (profil Chrome)
//  Meniru alur "InstalledAppFlow" yang di Electron dikerjakan lewat
//  ipcMain 'oauth:openPopup': buka server sementara, arahkan browser
//  ke Google, tangkap kode, lalu tutup.
// ═══════════════════════════════════════════
'use strict';

const http = require('http');
const { execFile } = require('child_process');

/** Membuka URL di browser bawaan sistem (Windows/macOS/Linux). */
function bukaBrowser(url) {
  return new Promise((resolve) => {
    try {
      if (process.platform === 'win32') {
        // 'start' adalah perintah cmd, jadi harus lewat cmd /c
        execFile('cmd', ['/c', 'start', '', url], { windowsHide: true }, () => resolve(true));
      } else if (process.platform === 'darwin') {
        execFile('open', [url], () => resolve(true));
      } else {
        execFile('xdg-open', [url], () => resolve(true));
      }
    } catch (_) {
      resolve(false);
    }
  });
}

const HALAMAN = (judul, pesan, warna) => `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"><title>${judul}</title></head>
<body style="background:#141422;color:#e2e8f0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
  <div style="text-align:center;padding:32px;max-width:520px">
    <h2 style="color:${warna};margin:0 0 12px">${judul}</h2>
    <p style="margin:0 0 8px">${pesan}</p>
    <p style="color:#64748b;margin:0">Tab ini boleh ditutup.</p>
  </div>
  <script>setTimeout(function(){ window.close(); }, 2500);</script>
</body></html>`;

/**
 * Menjalankan OAuth: buka server sementara di port bebas, arahkan browser
 * ke Google, dan tunggu kode otorisasi kembali.
 *
 * @param {object} opsi
 * @param {string} opsi.authUrl   URL otorisasi Google (sudah berisi state)
 * @param {string} opsi.channelId id kanal (untuk log)
 * @param {number} opsi.port      port yang dipakai (harus bebas)
 * @param {number} opsi.timeoutMs batas tunggu (bawaan 180000)
 * @returns {Promise<{code?:string, redirectUri?:string, error?:string}>}
 */
function mulaiOAuth({ authUrl, channelId, port, timeoutMs = 180000, sudahDibuka = false }) {
  // Google mensyaratkan 'localhost', bukan 127.0.0.1, untuk aplikasi desktop
  const REDIRECT_URI = `http://localhost:${port}`;

  return new Promise((resolve) => {
    let selesai = false;
    const selesaikan = (hasil) => {
      if (selesai) return;
      selesai = true;
      clearTimeout(pengaturWaktu);
      try { server.close(); } catch (_) { /* sudah tertutup */ }
      resolve(hasil);
    };

    const server = http.createServer((req, res) => {
      let urlObj;
      try {
        urlObj = new URL(req.url, REDIRECT_URI);
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Permintaan tidak valid');
        return;
      }

      const code = urlObj.searchParams.get('code');
      const error = urlObj.searchParams.get('error');

      if (error) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HALAMAN('Otorisasi Gagal', String(error), '#ef4444'));
        selesaikan({ error: String(error) });
      } else if (code) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HALAMAN('&#10003; Berhasil Terhubung', 'Akun YouTube sudah tersambung ke YTmads.', '#22c55e'));
        selesaikan({ code, redirectUri: REDIRECT_URI });
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HALAMAN('Menunggu...', 'Belum ada kode otorisasi diterima.', '#eab308'));
      }
    });

    const pengaturWaktu = setTimeout(() => {
      selesaikan({ error: 'timeout' });
    }, timeoutMs);

    server.on('error', (err) => {
      selesaikan({ error: 'server: ' + err.message });
    });

    server.listen(port, 'localhost', async () => {
      // Pastikan redirect_uri yang dikirim ke Google sama dengan port kita
      let finalUrl = authUrl;
      if (finalUrl.includes('redirect_uri=')) {
        finalUrl = finalUrl.replace(/redirect_uri=[^&]*/, 'redirect_uri=' + encodeURIComponent(REDIRECT_URI));
      } else {
        finalUrl += (finalUrl.includes('?') ? '&' : '?') + 'redirect_uri=' + encodeURIComponent(REDIRECT_URI);
      }
      console.log(`[OAuth] Menunggu kode di ${REDIRECT_URI} (kanal ${channelId})`);
      // Bila pemanggil sudah membuka URL-nya sendiri (mis. di profil Chrome
      // milik channel), jangan buka lagi di browser sistem — nanti muncul
      // dua tab izin dan user bisa salah pilih akun.
      if (sudahDibuka) return;
      const terbuka = await bukaBrowser(finalUrl);
      if (!terbuka) console.log('[OAuth] Gagal membuka browser otomatis — buka URL ini manual:', finalUrl);
    });
  });
}

module.exports = { mulaiOAuth, bukaBrowser };
