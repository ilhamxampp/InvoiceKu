import type { Database as SqliteDatabase } from 'better-sqlite3';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { db } from './sqlite';

/**
 * Migrasi skema bernomor.
 *
 * Sebelumnya skema dibangun dengan `CREATE TABLE IF NOT EXISTS` yang dijalankan setiap
 * kali proses start, ditambah tambalan ad-hoc (`ALTER TABLE` bersyarat, bahkan satu
 * `DROP TABLE`). Pola itu tidak bisa dipakai di produksi: tidak ada yang tahu versi
 * skema sebuah database, dan `IF NOT EXISTS` diam-diam melewati tabel yang bentuknya
 * sudah berubah.
 *
 * Aturan main sekarang:
 * - Setiap perubahan skema = satu entri baru dengan `version` naik satu.
 * - Migrasi yang sudah pernah dirilis TIDAK PERNAH diedit lagi — buat entri baru.
 * - Versi tersimpan di `PRAGMA user_version`, riwayatnya di tabel `schema_migrations`.
 * - Setiap migrasi berjalan dalam satu transaksi: sukses seluruhnya, atau batal semua.
 *
 * Catatan SQLite: `ALTER TABLE` sangat terbatas (tidak bisa mengubah tipe atau
 * constraint kolom). Untuk perubahan semacam itu polanya adalah buat tabel baru →
 * salin data → hapus tabel lama → rename, seluruhnya di dalam satu migrasi.
 */

export type Migration = {
  version: number;
  name: string;
  up: (database: SqliteDatabase) => void;
};

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'skema-penagihan',
    /**
     * Skema lengkap modul penagihan InvoiceKU dalam satu migrasi.
     *
     * Tabel inti: organizations (identitas/kop perusahaan), users + user_organizations
     * (akun dan peran master/admin), customers (pelanggan), invoices + invoice_items
     * (tagihan dan rincian barang/jasa), payments + payment_allocations (pembayaran,
     * termasuk cicilan, potongan PPh, dan status verifikasi), notification_jobs
     * (antrean sekaligus log pengiriman WhatsApp/email).
     *
     * Verifikasi pembayaran: setiap pembayaran lahir berstatus 'menunggu'. Sisa tagihan
     * invoice baru berkurang setelah pembayaran 'terverifikasi'; pembayaran 'ditolak'
     * tidak memengaruhi invoice.
     */
    up: (database) => {
      database.exec(`
CREATE TABLE organizations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, singkatan TEXT, email TEXT, phone TEXT, address TEXT,
  currency TEXT NOT NULL DEFAULT 'IDR', zona TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  invoice_prefix TEXT NOT NULL DEFAULT 'INV', payment_prefix TEXT NOT NULL DEFAULT 'KWT', credit_prefix TEXT NOT NULL DEFAULT 'CR',
  invoice_digit INTEGER, invoice_berlanjut INTEGER NOT NULL DEFAULT 0,
  payment_terms INTEGER NOT NULL DEFAULT 14, lokasi_bawaan TEXT,
  logo TEXT, signer_name TEXT, signer_title TEXT, letter_city TEXT, nib TEXT, npwp TEXT,
  tax_status TEXT NOT NULL DEFAULT 'pkp' CHECK (tax_status IN ('pkp','non_pkp')),
  fonnte_token_enc TEXT, integrasi_diubah_at TEXT, integrasi_diubah_oleh TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE users (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('master','admin')),
  job_title TEXT, phone TEXT, is_master_utama INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE user_organizations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('master','admin')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, organization_id)
);
CREATE INDEX idx_user_org ON user_organizations(organization_id);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT, expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE customers (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'company', source TEXT NOT NULL DEFAULT 'manual',
  email TEXT, phone TEXT, address TEXT, npwp TEXT, payment_terms INTEGER, notes TEXT,
  portal_token TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT
);
CREATE INDEX idx_customers_aktif ON customers(organization_id, deleted_at, archived_at);
CREATE TABLE contacts (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT, receives_invoices INTEGER NOT NULL DEFAULT 1,
  portal_token TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT
);
CREATE TABLE bank_accounts (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id),
  bank_name TEXT NOT NULL, account_number TEXT NOT NULL, account_holder TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT
);
CREATE INDEX idx_bank_org ON bank_accounts(organization_id, deleted_at);
CREATE TABLE invoices (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES customers(id), bank_account_id TEXT REFERENCES bank_accounts(id),
  number TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','sent','partial','paid','overdue','cancelled')),
  issue_date TEXT NOT NULL, due_date TEXT NOT NULL, lokasi TEXT,
  subtotal INTEGER NOT NULL DEFAULT 0, tax_total INTEGER NOT NULL DEFAULT 0, discount_total INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0, balance INTEGER NOT NULL DEFAULT 0,
  ppn_enabled INTEGER, ppn_rate REAL, jumlah_set INTEGER NOT NULL DEFAULT 1, rumus_set TEXT NOT NULL DEFAULT 'semua',
  notes TEXT, signer_name TEXT, signer_title TEXT, keterangan_email TEXT, keterangan_wa TEXT,
  public_token TEXT NOT NULL UNIQUE, sent_at TEXT, paid_at TEXT, cancelled_at TEXT,
  created_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, deleted_by TEXT
);
CREATE INDEX idx_invoices_org ON invoices(organization_id, status);
CREATE INDEX idx_invoices_aktif ON invoices(organization_id, deleted_at, archived_at);
CREATE TABLE invoice_items (
  id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'barang' CHECK (category IN ('barang','jasa')),
  quantity REAL NOT NULL DEFAULT 1, unit TEXT, unit_price INTEGER NOT NULL DEFAULT 0, tax_rate REAL NOT NULL DEFAULT 0,
  line_total INTEGER NOT NULL DEFAULT 0, grup TEXT, urutan INTEGER
);
CREATE TABLE payments (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  number TEXT NOT NULL UNIQUE,
  gross_amount INTEGER, pph_mode TEXT, pph_rate REAL, pph_amount INTEGER NOT NULL DEFAULT 0,
  amount INTEGER NOT NULL, method TEXT NOT NULL, reference TEXT, paid_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','terverifikasi','ditolak')),
  dicatat_oleh TEXT, diverifikasi_oleh TEXT, diverifikasi_at TEXT, alasan_tolak TEXT,
  signer_name TEXT, signer_title TEXT,
  created_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, deleted_by TEXT
);
CREATE INDEX idx_payments_org ON payments(organization_id, paid_at);
CREATE INDEX idx_payments_status ON payments(organization_id, status);
CREATE TABLE payment_allocations (
  id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id), amount INTEGER NOT NULL
);
CREATE TABLE credits (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES customers(id), payment_id TEXT REFERENCES payments(id),
  number TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, balance INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual', notes TEXT,
  created_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, deleted_by TEXT
);
CREATE INDEX idx_credits_org ON credits(organization_id, deleted_at, archived_at);
CREATE TABLE credit_applications (
  id TEXT PRIMARY KEY, credit_id TEXT NOT NULL REFERENCES credits(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id), amount INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE notification_jobs (
  id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  channel TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
  scheduled_at TEXT NOT NULL, sent_at TEXT, detail TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5, next_attempt_at TEXT
);
CREATE INDEX idx_jobs_antre ON notification_jobs(status, next_attempt_at);
CREATE INDEX idx_jobs_invoice ON notification_jobs(invoice_id, channel, type, status);
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id), actor_id TEXT,
  entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL, payload TEXT, created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_entity ON audit_events(organization_id, entity_type, entity_id);
CREATE TABLE document_counters (
  organization_id TEXT NOT NULL, type TEXT NOT NULL, period TEXT NOT NULL, value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, type, period)
);
CREATE TABLE form_kirim (
  token TEXT PRIMARY KEY, organization_id TEXT NOT NULL, jenis TEXT NOT NULL, dokumen_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE scheduler_runs (name TEXT PRIMARY KEY, locked_until TEXT, last_run_at TEXT, last_result TEXT);
CREATE TABLE login_log (
  id TEXT PRIMARY KEY, waktu TEXT NOT NULL, user_id TEXT, nama TEXT, email TEXT, role TEXT,
  organization_id TEXT, perusahaan TEXT, hasil TEXT NOT NULL CHECK (hasil IN ('berhasil','gagal')),
  alasan TEXT, ip TEXT, user_agent TEXT
);
CREATE INDEX idx_login_log_waktu ON login_log(waktu);
`);
    },
  },
];

export const LATEST_VERSION = migrations.reduce((max, m) => Math.max(max, m.version), 0);

export const schemaVersion = (database: SqliteDatabase = db) =>
  database.pragma('user_version', { simple: true }) as number;

export type MigrationResult = { from: number; to: number; applied: string[] };

/**
 * Salinan utuh database tepat sebelum migrasi menyentuhnya.
 *
 * Disimpan di data/arsip/, BUKAN di folder backup harian: rotasi backup memangkas salinan
 * lama, dan salinan pra-migrasi justru yang paling dibutuhkan berminggu-minggu kemudian
 * ketika ada yang baru menyadari sesuatu berubah. `serialize()` membaca halaman database
 * secara konsisten (termasuk isi -wal), tidak seperti menyalin berkasnya mentah-mentah.
 *
 * Gagal menyimpan snapshot MENGGAGALKAN migrasi: lebih baik aplikasi tidak menyala daripada
 * mengubah skema data keuangan tanpa jalan pulang.
 */
function simpanSnapshotPraMigrasi(database: SqliteDatabase, dari: number, ke: number) {
  const berkas = database.name;
  if (!berkas || berkas === ':memory:') return;
  const folder = join(dirname(berkas), 'arsip');
  mkdirSync(folder, { recursive: true });
  const stempel = new Date().toISOString().replace(/[:.]/g, '-');
  const tujuan = join(folder, `pra-migrasi-v${dari}-ke-v${ke}-${stempel}.db`);
  writeFileSync(tujuan, database.serialize());
  console.log(`[invoiceku] snapshot pra-migrasi: ${tujuan}`);
}

/** Terapkan seluruh migrasi yang belum pernah dijalankan pada database ini. */
export function migrate(database: SqliteDatabase = db): MigrationResult {
  database.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
  );

  const from = schemaVersion(database);
  const pending = migrations.filter((m) => m.version > from).sort((a, b) => a.version - b.version);
  if (!pending.length) return { from, to: from, applied: [] };
  if (from > 0) simpanSnapshotPraMigrasi(database, from, pending[pending.length - 1]!.version);

  // applied_at ditulis eksplisit dalam ISO-8601 UTC, bukan lewat DEFAULT CURRENT_TIMESTAMP
  // yang memakai format berbeda. Lihat migrasi 2.
  const record = database.prepare('INSERT OR REPLACE INTO schema_migrations (version,name,applied_at) VALUES (?,?,?)');
  for (const migration of pending) {
    database.transaction(() => {
      migration.up(database);
      record.run(migration.version, migration.name, new Date().toISOString());
      // user_version hanya menerima literal, bukan parameter terikat. Nilainya berasal
      // dari daftar di atas (bukan input pengguna), jadi interpolasi di sini aman.
      database.pragma(`user_version = ${migration.version}`);
    }).immediate();
    console.log(`[invoiceku] migrasi ${migration.version} "${migration.name}" diterapkan`);
  }

  return { from, to: pending[pending.length - 1]!.version, applied: pending.map((m) => m.name) };
}
