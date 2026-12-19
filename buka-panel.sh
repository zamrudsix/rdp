#!/bin/bash
# Tunggu panel siap, lalu buka sebagai "jendela aplikasi" (tanpa address bar/tab) di desktop webtop.
URL=http://localhost:7620
for i in $(seq 1 60); do
  curl -s -o /dev/null "$URL" && break
  sleep 2
done
for b in chromium chromium-browser google-chrome-stable google-chrome; do
  if command -v "$b" >/dev/null 2>&1; then
    exec "$b" --no-sandbox --app="$URL" --start-maximized --user-data-dir=/config/.ytmads-app \
      --no-first-run --disable-features=Translate --window-size=1600,900
  fi
done
exec xdg-open "$URL"
