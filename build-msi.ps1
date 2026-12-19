# Bangun YTmads-Studio-<versi>.msi — jalankan di WINDOWS (PowerShell).
# Butuh: Node.js 20, .NET SDK 8 (untuk WiX). Pakai:  .\build-msi.ps1 -Version 1.0.0
param([string]$Version = "1.0.0")
$ErrorActionPreference = "Stop"
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Versi harus x.y.z (angka), mis. 1.0.0" }

$root  = $PSScriptRoot
$stage = Join-Path $root "dist\app"
Remove-Item (Join-Path $root "dist") -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$stage\runtime\ffmpeg" | Out-Null

Write-Host "1/5 Salin aplikasi..."
Push-Location $root
npm ci --omit=dev
if ($LASTEXITCODE -ne 0) { throw "npm ci gagal" }
Pop-Location

# Hanya kecualikan folder di AKAR project (jalur lengkap). Jangan pakai nama saja:
# node_modules\sql.js\dist dll. harus tetap ikut.
$buang = @("dist",".git",".github","uji","data","logs","live-assets","unggahan","aset","profiles","cache","installer","wix","webtop-config","storage") |
         ForEach-Object { Join-Path $root $_ }
robocopy $root $stage /E /XD @buang /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy gagal ($LASTEXITCODE)" }
# robocopy memakai kode 1-7 untuk "berhasil"; reset agar langkah ini tidak dianggap gagal
$global:LASTEXITCODE = 0

# Buang berkas yang tidak perlu di akar saja
foreach ($pola in @("config.json","*.zip","README-V*.md","Dockerfile*","docker-*","docker-compose*.yml",".dockerignore","*.msi","build-msi.ps1","*.sqlite")) {
  Get-ChildItem -Path $stage -Filter $pola -File -Force -ErrorAction SilentlyContinue | Remove-Item -Force
}
Copy-Item "$root\installer\ytmads.vbs","$root\installer\ytmads-server.vbs" $stage -Force

Write-Host "2/5 Unduh Node.js (runtime)..."
$nodeVer = "v20.18.0"
$tmp = Join-Path $env:TEMP "ytmads-build"; New-Item -ItemType Directory -Force $tmp | Out-Null
Invoke-WebRequest "https://nodejs.org/dist/$nodeVer/node-$nodeVer-win-x64.zip" -OutFile "$tmp\node.zip"
Expand-Archive "$tmp\node.zip" $tmp -Force
Copy-Item "$tmp\node-$nodeVer-win-x64\node.exe" "$stage\runtime\node.exe" -Force

Write-Host "3/5 Unduh FFmpeg..."
Invoke-WebRequest "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip" -OutFile "$tmp\ffmpeg.zip"
Expand-Archive "$tmp\ffmpeg.zip" "$tmp\ff" -Force
$bin = Get-ChildItem "$tmp\ff" -Recurse -Filter ffmpeg.exe | Select-Object -First 1
Copy-Item $bin.FullName "$stage\runtime\ffmpeg\" -Force
Copy-Item (Join-Path $bin.DirectoryName "ffprobe.exe") "$stage\runtime\ffmpeg\" -Force

Write-Host "4/5 Pasang WiX dan buat daftar file..."
if (-not (Get-Command wix -ErrorAction SilentlyContinue)) {
  dotnet tool install --global wix --version 4.0.5
  $env:PATH += ";$env:USERPROFILE\.dotnet\tools"
}
$daftar = Join-Path $root "installer\files.wxs"
node "$root\installer\buat-berkas-wxs.js" $stage $daftar
if ($LASTEXITCODE -ne 0) { throw "gagal membuat files.wxs" }

Write-Host "5/5 Bangun MSI..."
$out = Join-Path $root "YTmads-Studio-$Version.msi"
wix build "$root\installer\ytmads.wxs" $daftar -arch x64 -d Version=$Version -o $out
if ($LASTEXITCODE -ne 0) { throw "wix build gagal" }
Write-Host "SELESAI: $out"
