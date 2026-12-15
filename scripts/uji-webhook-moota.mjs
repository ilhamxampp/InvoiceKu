// Uji verifikasi webhook Moota SECARA OFFLINE, memakai data contoh dan secret palsu.
//
//   npm run uji:moota
//
// Tidak ada koneksi keluar dan tidak ada basis data yang disentuh: skrip ini hanya memanggil
// verifyMootaWebhook (src/lib/moota.ts) dengan payload contoh di scripts/contoh/webhook-moota.json,
// lalu memastikan tanda tangan yang benar diterima dan yang salah/kosong/diubah ditolak.
import { build } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = process.cwd();
const keluar = resolve(root, 'node_modules/.cache/invoiceku/moota.mjs');
mkdirSync(dirname(keluar), { recursive: true });
await build({
  entryPoints: [resolve(root, 'src/lib/moota.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node20',
  packages: 'external', outfile: keluar, logLevel: 'error',
});
const { verifyMootaWebhook, signMootaPayload } = await import(pathToFileURL(keluar).href);

const SECRET_PALSU = 'secret-contoh-bukan-milik-siapa-pun';
const body = readFileSync(resolve(root, 'scripts/contoh/webhook-moota.json'), 'utf8');
const kepala = (sig) => new Headers(sig === undefined ? {} : { Signature: sig });

let lulus = 0;
const uji = (nama, fn) => { fn(); lulus++; console.log(`  ok  ${nama}`); };

uji('tanda tangan benar diterima, 2 mutasi terbaca', () => {
  const r = verifyMootaWebhook(body, kepala(signMootaPayload(body, SECRET_PALSU)), SECRET_PALSU);
  assert.equal(r.ok, true);
  assert.equal(r.mutations.length, 2);
  assert.deepEqual(r.mutations.map((m) => [m.type, m.amount]), [['CR', 2000123], ['DB', 6500]]);
});
uji('tanda tangan dari secret lain ditolak (401)', () => {
  const r = verifyMootaWebhook(body, kepala(signMootaPayload(body, 'secret-lain')), SECRET_PALSU);
  assert.equal(r.ok, false); assert.equal(r.status, 401);
});
uji('tanpa header Signature ditolak (401)', () => {
  const r = verifyMootaWebhook(body, kepala(undefined), SECRET_PALSU);
  assert.equal(r.ok, false); assert.equal(r.status, 401);
});
uji('body diubah setelah ditandatangani ditolak (401)', () => {
  const sig = signMootaPayload(body, SECRET_PALSU);
  const r = verifyMootaWebhook(body.replace('2000123', '9000123'), kepala(sig), SECRET_PALSU);
  assert.equal(r.ok, false); assert.equal(r.status, 401);
});
uji('secret belum diatur ditolak (503)', () => {
  const r = verifyMootaWebhook(body, kepala('apa-saja'), '');
  assert.equal(r.ok, false);
});

console.log(`\n${lulus} uji webhook Moota lulus (offline, data contoh, secret palsu).`);
