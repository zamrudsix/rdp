# YTmads di dalam Webtop (desktop Ubuntu via browser)

    docker compose -f docker-compose.webtop.yml up -d --build

1. Buka desktop:  http://localhost:6070   (Cloud Shell: Web Preview -> port 6070)
2. Di desktop buka Chromium -> http://localhost:7620
3. Login: ponco / ponco999

Aplikasi menyala otomatis setiap container start. Data ada di ./webtop-config/ytmads
Log layanan: docker logs webtop
Ganti sandi: docker exec -u abc -w /opt/ytmads webtop node alat/sandi.js atur SANDIBARU
Update: ganti kode, lalu jalankan perintah di atas lagi (data tetap).
