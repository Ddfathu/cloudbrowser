# cloudbrowser — Dockerfile (Railway)
# Chrome Headless Shell + Node server. Railway injects PORT; set CB_TOKEN
# as a service variable (bukan di file ini).
FROM node:22-slim

# Dependensi sistem untuk chrome-headless-shell
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates fonts-liberation unzip \
    libnss3 libnspr4 libdbus-1-3 libexpat1 libxcb1 libxkbcommon0 \
    libatspi2.0-0 libatk1.0-0 libatk-bridge2.0-0 libx11-xcb1 libcups2 libdrm2 libgbm1 libasound2 \
    libpango-1.0-0 libcairo2 libx11-6 libxcomposite1 libxdamage1 \
    libxext6 libxfixes3 libxrandr2 libxrender1 libxtst6 libxshmfence1 libgl1 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Chrome Headless Shell — versi dipin sama seperti yang sudah teruji lokal
RUN npx -y @puppeteer/browsers install chrome-headless-shell@158.0.8127.107 --path /app/browsers
ENV CHROME_BIN=/app/browsers/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell

COPY server.js ./

EXPOSE 8080
CMD ["node", "server.js"]
