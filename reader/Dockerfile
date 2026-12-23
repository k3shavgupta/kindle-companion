# Aviato Reader — production image (x86_64 or arm64).
# Build:  docker compose build      Run: docker compose up -d
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS hindi
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv ca-certificates \
    && python3 -m venv /opt/hindi/.venv \
    && /opt/hindi/.venv/bin/pip install --no-cache-dir --only-binary=:all: ctranslate2==4.9.4 sentencepiece==0.2.3
COPY scripts/install-hindi.py /tmp/install-hindi.py
RUN python3 /tmp/install-hindi.py

FROM node:22-bookworm-slim
ARG INSTALL_CALIBRE=false
# OCR (English + Hindi), PDF tools, and Devanagari fonts for the Hindi image fallback.
RUN apt-get update && apt-get install -y --no-install-recommends \
      tesseract-ocr tesseract-ocr-hin poppler-utils fonts-noto-core fonts-freefont-ttf tini python3 libgomp1 \
    && if [ "$INSTALL_CALIBRE" = "true" ]; then apt-get install -y --no-install-recommends calibre; fi \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production PORT=8080 DATA_DIR=/app/data
COPY --from=hindi /opt/hindi /opt/hindi
COPY scripts/hindi.py ./scripts/hindi.py
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY drizzle ./drizzle
COPY public ./public
COPY fixtures ./fixtures
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/src/server.js"]
