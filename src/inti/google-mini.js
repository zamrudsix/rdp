'use strict';
// ═══════════════════════════════════════════
//  Shim ringan pengganti paket "googleapis" penuh.
//
//  Paket "googleapis" berukuran ~106 MB karena memuat definisi
//  SELURUH API Google. Aplikasi ini hanya butuh YouTube Data API v3
//  dan OAuth2 client, jadi kita pakai "@googleapis/youtube" (~1 MB)
//  dan menyusun ulang bentuk objek yang sama persis:
//
//     google.auth.OAuth2(clientId, clientSecret, redirectUri)
//     google.youtube({ version: 'v3', auth })
//
//  Dengan begitu sisa kode tidak perlu diubah.
// ═══════════════════════════════════════════

const { youtube_v3 } = require('@googleapis/youtube');
const { OAuth2Client } = require('google-auth-library');

const google = {
  youtube: ({ version, auth } = {}) =>
    new youtube_v3.Youtube({ version: version || 'v3', auth }),
  auth: {
    OAuth2: OAuth2Client
  }
};

module.exports = { google };
