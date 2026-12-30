FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Keep peer resolution consistent with workspace .npmrc
COPY .npmrc package.json tsconfig.base.json tsconfig.json ./
COPY artifacts/web/package.json ./artifacts/web/package.json
COPY artifacts/api-server/package.json ./artifacts/api-server/package.json
COPY lib/db/package.json ./lib/db/package.json
COPY lib/api-zod/package.json ./lib/api-zod/package.json
COPY lib/api-client-react/package.json ./lib/api-client-react/package.json
COPY scripts/package.json ./scripts/package.json

# Install workspace dependencies using Node 22 + npm (avoids Bun lockfileVersion 2 mismatch)
RUN npm install --legacy-peer-deps --no-audit --no-fund

# Copy only the source needed to build the web SPA and Node.js WhatsApp server
COPY artifacts/web ./artifacts/web
COPY artifacts/api-server ./artifacts/api-server
COPY lib ./lib

# Build React SPA (artifacts/web/dist) and bundled server (artifacts/api-server/dist/index.mjs)
RUN npm run --workspace=@workspace/web build \
 && npm run --workspace=@workspace/api-server build

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Install only the exact runtime external dependencies imported by dist/index.mjs
RUN printf '%s\n' \
  '{' \
  '  "name": "ultimate-bot-railway",' \
  '  "private": true,' \
  '  "type": "module",' \
  '  "scripts": {' \
  '    "start": "node --enable-source-maps ./artifacts/api-server/dist/index.mjs"' \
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

# Copy built server, built React SPA, and worker source files used by text-only diagnostics
COPY --from=builder /app/artifacts/api-server/dist ./artifacts/api-server/dist
COPY --from=builder /app/artifacts/web/dist ./artifacts/web/dist
COPY --from=builder /app/artifacts/api-server/src/whatsapp ./artifacts/api-server/src/whatsapp

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--enable-source-maps", "./artifacts/api-server/dist/index.mjs"]
