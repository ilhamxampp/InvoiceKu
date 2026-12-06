import './env';
import Database from 'better-sqlite3';
import type { Database as SqliteDatabase } from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Satu-satunya tempat koneksi SQLite dibuka.
 *
 * Aplikasi ini memakai SQLite sebagai basis data produksi, jadi tiga hal harus benar
 * sejak koneksi dibuka — bukan ditambal belakangan:
 *
 * 1. `busy_timeout` — SQLite hanya mengizinkan SATU penulis pada satu waktu. Tanpa
 *    timeout, penulis kedua (webhook bank, scheduler, checkout portal) langsung gagal
 *    dengan SQLITE_BUSY. Dengan timeout, ia mengantre beberapa milidetik lalu lanjut.
 * 2. `synchronous = FULL` — ini data keuangan. NORMAL lebih cepat, tetapi transaksi
 *    yang sudah di-commit bisa hilang saat listrik mati mendadak.
 * 3. Penutupan yang rapi — tanpa `close()`, file -wal tidak pernah di-checkpoint dan
 *    terus membengkak. Database 237 KB dengan WAL 4,1 MB adalah gejala persis ini.
 */

export const databasePath = resolve(process.cwd(), process.env.DATABASE_PATH || 'data/invoiceku.db');

/** Checkpoint berkala supaya -wal tidak tumbuh tanpa batas pada proses yang hidup lama. */
const CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;

const SYNCHRONOUS_MODES = ['OFF', 'NORMAL', 'FULL', 'EXTRA'];

function openDatabase(): SqliteDatabase {
  mkdirSync(dirname(databasePath), { recursive: true });
  const database = new Database(databasePath);

  // WAL: pembaca tidak memblokir penulis, dan sebaliknya.
  database.pragma('journal_mode = WAL');
  // SQLite mematikan foreign key secara default pada setiap koneksi baru.
  database.pragma('foreign_keys = ON');
  database.pragma('busy_timeout = 5000');

  const requested = (process.env.SQLITE_SYNCHRONOUS || 'FULL').toUpperCase();
  const synchronous = SYNCHRONOUS_MODES.includes(requested) ? requested : 'FULL';
  if (synchronous !== requested) {
    console.warn(`[invoiceku] SQLITE_SYNCHRONOUS "${requested}" tidak dikenal, memakai FULL.`);
  }
  database.pragma(`synchronous = ${synchronous}`);

  registerLifecycle(database);
  return database;
}

function registerLifecycle(database: SqliteDatabase) {
  let closed = false;

  const timer = setInterval(() => {
    try {
      database.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      // Checkpoint yang gagal karena ada pembaca aktif bukan error: coba lagi nanti.
    }
  }, CHECKPOINT_INTERVAL_MS);
  timer.unref?.();

  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    try {
      database.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* abaikan: proses tetap harus bisa berhenti */
    }
    try {
      database.close();
    } catch {
      /* abaikan */
    }
  };

  process.once('exit', close);

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      close();
      // Node mematikan perilaku bawaan sinyal begitu ada listener terpasang. Kalau
      // listener ini satu-satunya (mis. `npm start`), kita yang harus keluar. Kalau
      // ada listener lain (astro dev punya sendiri), biarkan dia yang mengatur.
      if (process.listenerCount(signal) === 0) process.exit(0);
    });
  }
}

/**
 * Koneksi di-cache pada globalThis karena `astro dev` mengevaluasi ulang modul saat
 * hot reload. Tanpa cache, setiap reload membuka koneksi baru yang tidak pernah ditutup.
 */
const CONNECTION_KEY = Symbol.for('invoiceku.sqlite.connection');
const globalStore = globalThis as unknown as Record<symbol, SqliteDatabase | undefined>;

export const db: SqliteDatabase = (globalStore[CONNECTION_KEY] ??= openDatabase());

/**
 * Transaksi tulis.
 *
 * `BEGIN IMMEDIATE` mengambil kunci penulis sejak awal. Transaksi biasa (`BEGIN`)
 * dimulai sebagai pembaca lalu naik menjadi penulis di tengah jalan — dan bila penulis
 * lain sudah masuk duluan, SQLite mengembalikan SQLITE_BUSY yang tidak bisa diantre
 * ulang oleh busy_timeout. Semua operasi yang menulis harus lewat sini.
 */
export function writeTx<T>(fn: () => T): T {
  return db.transaction(fn).immediate();
}
