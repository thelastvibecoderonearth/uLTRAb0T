FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Single root package.json — clean, deterministic Node 22 build
COPY .npmrc package.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

# Copy app source and build both frontend (dist/public) and server (dist/index.mjs)
COPY index.html vite.config.ts build.mjs tsconfig.json tsconfig.server.json ./
COPY src ./src
COPY server ./server
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Install only the runtime external packages imported by dist/index.mjs
RUN printf '%s\n' \
  '{' \
  '  "name": "ultimate-bot",' \
  '  "private": true,' \
  '  "type": "module",' \
  '  "scripts": {' \
  '    "start": "node --enable-source-maps ./dist/index.mjs"' \
  '  },' \
  '  "dependencies": {' \
  '    "@hapi/boom": "10.0.1",' \
  '    "@whiskeysockets/baileys": "7.0.0-rc14",' \
  '    "pg": "^8.23.1",' \
  '    "qrcode": "^1.5.4"' \
  '  }' \
  '}' > package.json \
 && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund \
 && npm cache clean --force

# Copy built SPA + server + worker source files used by text-only diagnostics
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server/whatsapp ./server/whatsapp

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--enable-source-maps", "./dist/index.mjs"]
