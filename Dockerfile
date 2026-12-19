# YTmads Studio Web — image Docker (Linux, jalan sama di Windows/Ubuntu/Mac)
FROM node:20-bookworm-slim

# ffmpeg wajib untuk live streaming; tini supaya sinyal stop diteruskan rapi
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .
RUN chmod +x /app/docker-entrypoint.sh

# Semua data tersimpan di /storage (dipasang sebagai volume)
ENV NODE_ENV=production \
    YTMADS_HOST=0.0.0.0 \
    YTMADS_PORT=7620 \
    YTMADS_HOME=/storage

EXPOSE 7620
VOLUME ["/storage"]

ENTRYPOINT ["/usr/bin/tini", "--", "/app/docker-entrypoint.sh"]
CMD ["node", "server.js"]
