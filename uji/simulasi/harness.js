// Harness uji: modul ASLI jadwal.js + live.js + ffmpeg asli. Hanya DB (sqlite memori), gdrive, panel, aset yang di-stub.
// Output RTMP diganti ke berkas .flv lokal supaya status 'live' nyata tanpa jaringan.
const Module = require('module');
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const SRC = process.argv[2];                       // folder src/inti yang diuji
const WORK = path.resolve(__dirname, process.env.WORK || 'out'); fs.mkdirSync(WORK, { recursive: true });
const raw = new DatabaseSync(':memory:');
const fakeDB = {
  exec(sql, p = []) { const r = raw.prepare(sql).all(...p); if (!r.length) return []; return [{ columns: Object.keys(r[0]), values: r.map(x => Object.values(x)) }]; },
  run(sql, p = []) { raw.prepare(sql).run(...p); }
};
raw.exec(`CREATE TABLE channels (id TEXT, name TEXT); CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
 CREATE TABLE live_channel_settings (channel_id TEXT PRIMARY KEY, settings_json TEXT, updated_at TEXT);
 INSERT INTO channels VALUES ('C1','Channel Uji');`);
const stubs = {
  './db': { getDB: () => fakeDB, saveDB() {} },
  './gdrive': {}, './token': {}, './kredensial': {}, './thumb': {}, './subtitle': {}, './spintax': { susun: x => x },
  './panel': { bacaKonfig: () => ({ folderUnggahan: __dirname }), AKAR: __dirname },
  './aset': { folderKanalId: () => __dirname },
};
const orig = Module._load;
Module._load = function (req, parent, ...r) {
  if (parent && parent.filename && parent.filename.startsWith(SRC) && stubs[req]) return stubs[req];
  return orig.call(this, req, parent, ...r);
};
const logbuf = require(path.join(SRC, 'logbuf.js'));
const jadwal = require(path.join(SRC, 'jadwal.js'));
const live = require(path.join(SRC, 'live.js'));
let nOut = 0;
const asli = live.mulaiLive;
live.mulaiLive = (o) => asli({ ...o, rtmpUrl: path.join(WORK, `out${++nOut}.flv`), mode: 'encode', channelId: o.channelId });
const t0 = Date.now();
const T = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's';
module.exports = { done() { try { live.hentikanSemua(); } catch (_) {} setTimeout(() => process.exit(0), 1500); }, raw, fakeDB, jadwal, live, T, t0, WORK, setSetting(js) { raw.prepare("INSERT OR REPLACE INTO live_channel_settings VALUES ('C1', ?, '')").run(JSON.stringify(js)); } };
