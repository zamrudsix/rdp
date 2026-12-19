#!/usr/bin/env node
// Membuat installer/files.wxs: daftar semua file di folder stage (komponen WiX klasik, cocok WiX 4.0.x).
// Pakai: node installer/buat-berkas-wxs.js <folder-stage> <keluaran.wxs>
'use strict';
const fs = require('fs');
const path = require('path');
const [,, stage, keluar] = process.argv;
if (!stage || !keluar) { console.error('Pakai: node buat-berkas-wxs.js <stage> <keluaran.wxs>'); process.exit(1); }
const akar = path.resolve(stage);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let nDir = 0, nFile = 0;
const komponen = [];

// Dua tahap: (1) bangun pohon direktori dan catat id tiap folder; (2) buat komponen per file.
const peta = new Map(); // path absolut -> id direktori
peta.set(akar, 'INSTALLFOLDER');
function pohon(abs, ind) {
  let xml = '';
  for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(abs, e.name);
    if (e.isDirectory()) {
      const id = 'd_' + (++nDir);
      peta.set(p, id);
      xml += `${ind}<Directory Id="${id}" Name="${esc(e.name)}">\n${pohon(p, ind + '  ')}${ind}</Directory>\n`;
    } else if (e.isFile()) {
      komponen.push({ p, dirId: peta.get(abs) });
    }
  }
  return xml;
}
const xmlPohon = pohon(akar, '      ');

let xmlKomp = '';
komponen.forEach((k, i) => {
  nFile++;
  xmlKomp += `      <Component Id="c_${i + 1}" Directory="${k.dirId}" Guid="*">\n` +
             `        <File Id="f_${i + 1}" Source="${esc(k.p)}" KeyPath="yes" />\n` +
             `      </Component>\n`;
});

const hasil = `<?xml version="1.0" encoding="utf-8"?>
<!-- DIHASILKAN OTOMATIS oleh buat-berkas-wxs.js — jangan diedit -->
<Wix xmlns="http://wixtoolset.org/schemas/v4/wxs">
  <Fragment>
    <DirectoryRef Id="INSTALLFOLDER">
${xmlPohon}    </DirectoryRef>
  </Fragment>
  <Fragment>
    <ComponentGroup Id="AppFiles">
${xmlKomp}    </ComponentGroup>
  </Fragment>
</Wix>
`;
fs.writeFileSync(keluar, hasil, 'utf8');
console.log(`files.wxs: ${nFile} file, ${nDir} folder -> ${keluar}`);
