import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

async function buildServer() {
  const outDir = path.resolve(rootDir, 'dist');

  await esbuild({
    entryPoints: [path.resolve(rootDir, 'server/index.ts')],
    platform: 'node',
    bundle: true,
    format: 'esm',
    outdir: outDir,
    outExtension: { '.js': '.mjs' },
    logLevel: 'info',
    external: [
      '*.node',
      'sharp',
      'better-sqlite3',
      'sqlite3',
      'canvas',
      'bcrypt',
      'argon2',
      'fsevents',
      'bufferutil',
      'utf-8-validate',
      'pg-native',
      'pg',
      'qrcode',
      '@whiskeysockets/baileys',
      '@hapi/boom',
      'protobufjs',
    ],
    sourcemap: 'linked',
    banner: {
      js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
`,
    },
  });
}

buildServer().catch((err) => {
  console.error(err);
  process.exit(1);
});
