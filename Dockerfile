# Qumri: Railway (yoki istalgan Docker server) uchun. npm paketlari kerak emas.
# Piper: bepul, kalitsiz inglizcha ovoz (ochiq kodli, MIT). ffmpeg: MP3 va Telegram ovozli xabari (OGG) uchun.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/piper/voices \
 && (curl -fsSL https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz | tar xz -C /opt \
  && for v in en-us-lessac-medium en-us-ryan-medium; do \
       curl -fsSL https://github.com/rhasspy/piper/releases/download/v0.0.2/voice-$v.tar.gz | tar xz -C /opt/piper/voices; \
     done \
  || echo "Piper ovozini yuklab bo'lmadi: ilova Groq/Gemini ovozida ishlaydi")
WORKDIR /app
COPY . .
ENV NODE_ENV=production TRUST_PROXY=1 PIPER_BIN=/opt/piper/piper PIPER_VOICES=/opt/piper/voices
# Railway PORT ni o'zi beradi; bazani Volume ichida saqlang: DB_PATH=/data/qumri.db
CMD ["node", "--disable-warning=ExperimentalWarning", "server/server.js"]
