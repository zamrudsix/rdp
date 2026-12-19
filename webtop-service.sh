#!/usr/bin/with-contenv bash
# Layanan s6: menjalankan YTmads di dalam webtop, otomatis tiap container start.
export YTMADS_HOME=/config/ytmads YTMADS_HOST=0.0.0.0 YTMADS_PORT=7620
APP=/opt/ytmads
mkdir -p /config/ytmads/unggahan /config/ytmads/aset
for n in unggahan aset; do
  [ -e "$APP/$n" ] && [ ! -L "$APP/$n" ] && rm -rf "$APP/$n"
  ln -sfn "/config/ytmads/$n" "$APP/$n"
done
[ -f "$APP/config.json" ] && [ ! -L "$APP/config.json" ] && mv "$APP/config.json" /config/ytmads/config.json
ln -sfn /config/ytmads/config.json "$APP/config.json"
# Ikon desktop + buka otomatis di desktop webtop
mkdir -p /config/Desktop /config/.config/autostart
cat > /config/Desktop/YTmads.desktop <<'DSK'
[Desktop Entry]
Type=Application
Name=YTmads Studio
Exec=/usr/local/bin/ytmads-buka
Icon=applications-internet
Terminal=false
DSK
cp /config/Desktop/YTmads.desktop /config/.config/autostart/YTmads.desktop
chmod +x /config/Desktop/YTmads.desktop
chown -R abc:abc /config/ytmads /config/Desktop /config/.config/autostart
cd "$APP"
exec s6-setuidgid abc node server.js
