#!/bin/sh
# Arahkan semua berkas yang bisa berubah ke /storage supaya awet saat container diganti.
set -e
mkdir -p /storage/data /storage/live-assets /storage/logs /storage/unggahan /storage/aset
for n in unggahan aset; do
  [ -e "/app/$n" ] && [ ! -L "/app/$n" ] && rm -rf "/app/$n"
  ln -sfn "/storage/$n" "/app/$n"
done
# config.json (sandi panel, port, dll) — ditulis aplikasi, jadi cukup tautkan
[ -f /app/config.json ] && [ ! -L /app/config.json ] && mv /app/config.json /storage/config.json
ln -sfn /storage/config.json /app/config.json
exec "$@"
