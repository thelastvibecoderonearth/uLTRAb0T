import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';

const outDir = path.resolve(process.cwd(), '.tmp-tests');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const testFiles = fs
  .readdirSync(path.resolve(process.cwd(), 'tests'))
  .filter((f) => f.endsWith('.test.ts'))
  .sort();

const outputs = [];
for (const file of testFiles) {
  const outfile = path.join(outDir, file.replace(/\.ts$/, '.mjs'));
  buildSync({
    entryPoints: [path.resolve(process.cwd(), 'tests', file)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile,
    packages: 'external',
  });
  outputs.push(outfile);
}

try {
  execFileSync(process.execPath, ['--test', ...outputs], { stdio: 'inherit' });
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
