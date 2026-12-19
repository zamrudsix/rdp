// ═══════════════════════════════════════════════════════════════
//  Konfigurasi pm2 — YTmads Studio versi WEB
//
//  Jalankan:  pm2 start ecosystem.config.js
//  Simpan:    pm2 save
//  Autostart: pm2 startup   (lalu jalankan perintah yang dicetak)
// ═══════════════════════════════════════════════════════════════
module.exports = {
  apps: [
    {
      name: 'ytmads-web',
      script: 'server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',

      // Versi web dibuka dari jaringan, jadi dengarkan semua antarmuka.
      env: {
        NODE_ENV: 'production',
        YTMADS_HOST: '0.0.0.0',
        YTMADS_PORT: '7620',
      },

      // Nyalakan ulang otomatis kalau memori membengkak (ffmpeg bisa boros).
      max_memory_restart: '1500M',

      // Beri jeda saat mematikan supaya siaran tidak terputus mendadak.
      kill_timeout: 8000,
      wait_ready: false,

      // Tulis catatan ke berkas agar mudah diperiksa.
      error_file: 'logs/pm2-galat.log',
      out_file: 'logs/pm2-keluar.log',
      merge_logs: true,
      time: true,

      autorestart: true,
      watch: false,
    },
  ],
};
