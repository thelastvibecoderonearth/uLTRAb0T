import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: rootDir,
  publicDir: false,
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(rootDir, 'dist/public'),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/admin/api': 'http://127.0.0.1:3000',
      '/internal': 'http://127.0.0.1:3000',
      '/health': 'http://127.0.0.1:3000',
      '/healthz': 'http://127.0.0.1:3000',
      '/manifest.webmanifest': 'http://127.0.0.1:3000',
      '/service-worker.js': 'http://127.0.0.1:3000',
      '/icon.svg': 'http://127.0.0.1:3000',
    },
  },
});
