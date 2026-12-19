# Menjalankan YTmads Web dengan Docker

Berlaku sama di Windows (Docker Desktop), Ubuntu, dan Mac.

```bash
docker compose up -d --build     # pertama kali (build + jalan)
```
Buka: http://localhost:7620  (di VPS: http://IP-VPS:7620)

Perintah berguna:
```bash
docker compose logs -f           # lihat log
docker compose restart           # restart
docker compose down              # stop (data TETAP aman di volume)
docker compose up -d --build     # update setelah kode diganti
docker compose exec ytmads node alat/sandi.js   # atur sandi panel dari terminal
```
Data (database, aset, unggahan, log, config.json) ada di volume `ytmads-storage`.
Backup: `docker run --rm -v ytmads-storage:/s -v "$PWD":/b alpine tar czf /b/backup.tgz -C /s .`

Catatan:
- Ganti port: ubah `"7620:7620"` di docker-compose.yml, mis. `"80:7620"`.
- Mode login Chrome/profil (fitur yang butuh Chrome desktop) tidak tersedia di container.
- ID mesin untuk lisensi bisa berubah bila container dibuat ulang di host lain.
