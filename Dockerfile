FROM node:24-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

ENV NODE_ENV=production \
    PORT=3210 \
    MUSIC_DIR=/music \
    DATA_DIR=/data \
    TZ=Asia/Kuala_Lumpur

RUN mkdir -p /data/art && chown -R node:node /data /app
USER node

EXPOSE 3210

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD wget -qO- http://127.0.0.1:3210/api/health >/dev/null || exit 1

CMD ["node", "server/index.js"]
