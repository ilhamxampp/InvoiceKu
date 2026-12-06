// Mengisi basis data dengan DATA DEMO fiktif (lihat src/lib/seed.ts).
//
//   npm run seed              isi data demo bila basis data masih kosong
//   npm run seed -- --reset   hapus berkas basis data lokal lalu isi ulang
//
// Lokasi basis data: DATABASE_PATH di .env (bawaan data/invoiceku.db).
import { build } from 'esbuild';
import { existsSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();

function bacaEnv(kunci) {
  if (process.env[kunci]) return process.env[kunci];
  if (!existsSync(resolve(root, '.env'))) return '';
  const baris = readFileSync(resolve(root, '.env'), 'utf8').split(/\r?\n/).find((l) => l.trim().startsWith(`${kunci}=`));
  return baris ? baris.slice(baris.indexOf('=') + 1).trim() : '';
}

const dbPath = resolve(root, bacaEnv('DATABASE_PATH') || 'data/invoiceku.db');

if (process.argv.includes('--reset')) {
  for (const akhiran of ['', '-wal', '-shm']) rmSync(dbPath + akhiran, { force: true });
  console.log(`[seed] basis data lama dihapus: ${dbPath}`);
}

const keluar = resolve(root, 'node_modules/.cache/invoiceku/seed.mjs');
mkdirSync(dirname(keluar), { recursive: true });
await build({
  stdin: {
    contents: "import { isiDataDemo, AKUN_DEMO, TOKEN_PORTAL_DEMO } from './src/lib/seed';\nisiDataDemo();\nconsole.log('[seed] selesai. Akun demo:', AKUN_DEMO, '\\nPortal pelanggan demo: /portal/' + TOKEN_PORTAL_DEMO);\n",
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  outfile: keluar,
  logLevel: 'error',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
await import(pathToFileURL(keluar).href);
