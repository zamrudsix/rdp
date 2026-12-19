#!/usr/bin/env bash
# Cek kelas CSS yang dipakai versi web — apakah sudah ada di studio.css baru.
CSS=/root/ytmads-web/src/web/css/studio.css
for k in unggah-item unggah-nama unggah-ukuran unggah-kotak unggah-ikon unggah-judul \
         unggah-sub unggah-baris unggah-progres unggah-progres-isi unggah-daftar \
         kosong-kecil setelan-baris setelan-judul tarik terbuka tampak hilang \
         titik-hijau titik-kuning masuk-layar masuk-kotak masuk-ikon masuk-sub \
         masuk-pesan masuk-kaki stat-kartu beban-isi beban-nilai batang-beban \
         batang-isi tab-mini tab-mini-btn aksi-cepat jam tema-btn tema-ikon \
         status-pil versi-kecil nav-lapis nav-buka modal-lapis toast-wadah \
         info-ok jadwal-item jadwal-mati log-lv pill-ok pill-warn pill-galat pill-abu; do
  n=$(grep -c "\.$k" "$CSS")
  if [ "$n" -eq 0 ]; then printf 'KURANG  %s\n' "$k"; fi
done
echo "--- selesai ---"
