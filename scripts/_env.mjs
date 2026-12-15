import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Pemuat .env kecil untuk skrip baris perintah.
 *
 * Skrip di folder ini dijalankan di luar Astro, jadi tidak bisa memakai src/lib/env.ts.
 * Aturannya sama: variabel yang sudah ada di environment tidak pernah ditimpa.
 */
export function loadEnv(file = '.env') {
  const path = resolve(process.cwd(), file);
  if (!existsSync(path)) return;
  for (const baris of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const isi = baris.trim();
    if (!isi || isi.startsWith('#')) continue;
    const eq = isi.indexOf('=');
    if (eq < 1) continue;
    const key = isi.slice(0, eq).trim();
    let value = isi.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export const databasePath = () => resolve(process.cwd(), process.env.DATABASE_PATH || 'data/invoiceku.db');
export const backupDir = () => resolve(process.cwd(), process.env.BACKUP_DIR || 'data/backups');
export const backupKeep = () => Math.max(1, Number(process.env.BACKUP_KEEP || 14) || 14);

/** Tabel yang jumlah barisnya dijadikan bukti bahwa salinan benar-benar berisi data. */
export const TABEL_INTI = ['organizations', 'users', 'customers', 'invoices', 'invoice_items', 'payments', 'payment_allocations'];

export function ringkasIsi(db) {
  const hasil = {};
  for (const tabel of TABEL_INTI) {
    try {
      hasil[tabel] = db.prepare(`SELECT count(*) c FROM ${tabel}`).get().c;
    } catch {
      hasil[tabel] = null; // tabel belum ada pada database yang sangat lama
    }
  }
  return hasil;
}
