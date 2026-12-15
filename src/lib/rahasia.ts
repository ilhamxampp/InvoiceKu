import './env';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { databasePath } from './sqlite';

/**
 * Enkripsi token integrasi (Fonnte, Moota) sebelum disimpan di database.
 *
 * AES-256-GCM: selain merahasiakan, juga menolak isi yang diubah-ubah. Kuncinya TIDAK
 * disimpan di database, jadi salinan backup database yang bocor tidak membocorkan token.
 *
 * Sumber kunci, berurutan:
 *   1. INTEGRASI_KEY di .env — 64 karakter hex (32 byte)
 *   2. berkas data/kunci-integrasi.key di sebelah database, dibuat otomatis sekali (izin 600)
 *
 * Bila kuncinya hilang, token yang tersimpan tidak bisa dibuka lagi dan harus diisi ulang;
 * datanya yang lain tidak terpengaruh.
 */
let kunciCache: Buffer | null = null;

function kunci(): Buffer {
  if (kunciCache) return kunciCache;
  const env = (process.env.INTEGRASI_KEY || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(env)) return (kunciCache = Buffer.from(env, 'hex'));
  const berkas = join(dirname(databasePath), 'kunci-integrasi.key');
  if (!existsSync(berkas)) {
    mkdirSync(dirname(berkas), { recursive: true });
    writeFileSync(berkas, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    try { chmodSync(berkas, 0o600); } catch { /* Windows */ }
  }
  const isi = readFileSync(berkas, 'utf8').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(isi)) throw new Error('Berkas kunci integrasi rusak');
  return (kunciCache = Buffer.from(isi, 'hex'));
}

/** "v1:<iv>:<tag>:<isi>" dalam base64url. String kosong tetap kosong. */
export function enkripsi(teks: string): string {
  if (!teks) return '';
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kunci(), iv);
  const isi = Buffer.concat([c.update(teks, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), isi.toString('base64url')].join(':');
}

/** Membuka hasil enkripsi(). Mengembalikan '' bila kosong atau tidak bisa dibuka. */
export function dekripsi(sandi: string | null | undefined): string {
  if (!sandi) return '';
  try {
    const [versi, iv, tag, isi] = sandi.split(':');
    if (versi !== 'v1' || !iv || !tag || !isi) return '';
    const d = createDecipheriv('aes-256-gcm', kunci(), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(isi, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/** "••••a91f" — cukup untuk mengenali token mana yang terpasang, tanpa membukanya. */
export const samarkan = (teks: string) => (teks ? `••••${teks.slice(-4)}` : '');
