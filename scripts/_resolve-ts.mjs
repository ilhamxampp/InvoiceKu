// Pemuat kecil untuk unit test: kode src/lib memakai impor tanpa ekstensi ('./db'), yang di
// Node (tanpa Vite) perlu dicoba sebagai './db.ts'. Dipakai lewat `node --import ./scripts/_resolve-ts.mjs`.
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spesifier, konteks, lanjut) {
  try { return await lanjut(spesifier, konteks); }
  catch (e) {
    if ((spesifier.startsWith('./') || spesifier.startsWith('../')) && !/\\.[cm]?[jt]s$/.test(spesifier)) return lanjut(spesifier + '.ts', konteks);
    throw e;
  }
}`));
