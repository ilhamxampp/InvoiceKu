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

const hasColumn = (database: SqliteDatabase, table: string, column: string) =>
  (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);

const hasTable = (database: SqliteDatabase, table: string) =>
  Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'baseline',
    /**
     * Bentuk skema apa adanya saat sistem migrasi diperkenalkan.
     *
     * Semuanya `IF NOT EXISTS` supaya database yang sudah berisi data (yang selama ini
     * dibangun oleh kode lama) cukup ditandai sebagai versi 1 tanpa satu pun perubahan.
     * Database baru mendapat bentuk yang sama persis.
     */
    up: (database) => {
      database.exec(`
CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, phone TEXT, address TEXT, currency TEXT NOT NULL DEFAULT 'IDR', invoice_prefix TEXT NOT NULL DEFAULT 'INV', payment_terms INTEGER NOT NULL DEFAULT 14, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','staff','customer')), customer_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (organization_id) REFERENCES organizations(id));
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT, phone TEXT, address TEXT, payment_terms INTEGER, notes TEXT, portal_token TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (organization_id) REFERENCES organizations(id));
CREATE TABLE IF NOT EXISTS contacts (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT, receives_invoices INTEGER NOT NULL DEFAULT 1, portal_token TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT, unit_price INTEGER NOT NULL DEFAULT 0, tax_rate REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, FOREIGN KEY (organization_id) REFERENCES organizations(id));
CREATE TABLE IF NOT EXISTS quotes (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, customer_id TEXT NOT NULL, number TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'draft', issue_date TEXT NOT NULL, expiry_date TEXT, subtotal INTEGER NOT NULL DEFAULT 0, tax_total INTEGER NOT NULL DEFAULT 0, discount_total INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (organization_id) REFERENCES organizations(id), FOREIGN KEY (customer_id) REFERENCES customers(id));
CREATE TABLE IF NOT EXISTS quote_items (id TEXT PRIMARY KEY, quote_id TEXT NOT NULL, description TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 1, unit_price INTEGER NOT NULL DEFAULT 0, tax_rate REAL NOT NULL DEFAULT 0, line_total INTEGER NOT NULL DEFAULT 0, FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, customer_id TEXT NOT NULL, quote_id TEXT, number TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'draft', issue_date TEXT NOT NULL, due_date TEXT NOT NULL, subtotal INTEGER NOT NULL DEFAULT 0, tax_total INTEGER NOT NULL DEFAULT 0, discount_total INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, balance INTEGER NOT NULL DEFAULT 0, notes TEXT, public_token TEXT NOT NULL UNIQUE, sent_at TEXT, paid_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (organization_id) REFERENCES organizations(id), FOREIGN KEY (customer_id) REFERENCES customers(id), FOREIGN KEY (quote_id) REFERENCES quotes(id));
CREATE TABLE IF NOT EXISTS invoice_items (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, description TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 1, unit_price INTEGER NOT NULL DEFAULT 0, tax_rate REAL NOT NULL DEFAULT 0, line_total INTEGER NOT NULL DEFAULT 0, FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, customer_id TEXT NOT NULL, number TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, method TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'completed', reference TEXT, paid_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (organization_id) REFERENCES organizations(id), FOREIGN KEY (customer_id) REFERENCES customers(id));
CREATE TABLE IF NOT EXISTS payment_allocations (id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, invoice_id TEXT NOT NULL, amount INTEGER NOT NULL, FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE, FOREIGN KEY (invoice_id) REFERENCES invoices(id));
CREATE TABLE IF NOT EXISTS notification_jobs (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, channel TEXT NOT NULL, type TEXT NOT NULL, scheduled_at TEXT NOT NULL, sent_at TEXT, status TEXT NOT NULL DEFAULT 'queued', attempt_count INTEGER NOT NULL DEFAULT 0, FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS audit_events (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, actor_id TEXT, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL, payload TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (organization_id) REFERENCES organizations(id));
CREATE INDEX IF NOT EXISTS idx_invoices_org ON invoices(organization_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_org ON payments(organization_id, paid_at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_events(organization_id, entity_type, entity_id);
`);

      // Jalur warisan: skema recurring paling awal menyimpan satu item di kolom header.
      // Database sepanjang itu hanya ada di mesin pengembangan lama; dipertahankan agar
      // tetap bisa naik versi. Aman dihapus setelah tidak ada lagi database sekuno itu.
      if (hasTable(database, 'recurring_templates') && hasColumn(database, 'recurring_templates', 'item_description')) {
        const rows = (database.prepare('SELECT count(*) c FROM recurring_templates').get() as { c: number }).c;
        if (rows === 0) database.exec('DROP TABLE recurring_templates');
      }

      database.exec(`
CREATE TABLE IF NOT EXISTS recurring_templates (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, customer_id TEXT NOT NULL, name TEXT NOT NULL, frequency TEXT NOT NULL, next_run_at TEXT NOT NULL, due_days INTEGER NOT NULL DEFAULT 14, auto_send INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, notes TEXT, last_run_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (organization_id) REFERENCES organizations(id), FOREIGN KEY (customer_id) REFERENCES customers(id));
CREATE TABLE IF NOT EXISTS recurring_items (id TEXT PRIMARY KEY, template_id TEXT NOT NULL, description TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 1, unit_price INTEGER NOT NULL DEFAULT 0, tax_rate REAL NOT NULL DEFAULT 0, FOREIGN KEY (template_id) REFERENCES recurring_templates(id) ON DELETE CASCADE);
`);

      if (!hasColumn(database, 'notification_jobs', 'detail')) {
        database.exec('ALTER TABLE notification_jobs ADD COLUMN detail TEXT');
      }
      if (!hasColumn(database, 'invoices', 'cancelled_at')) {
        database.exec('ALTER TABLE invoices ADD COLUMN cancelled_at TEXT');
      }
    },
  },

  {
    version: 2,
    name: 'normalisasi-cap-waktu',
    /**
     * Menyatukan format cap waktu peristiwa menjadi ISO-8601 UTC ber-akhiran Z.
     *
     * Sebelumnya ada dua format hidup berdampingan dalam satu tabel:
     *   created_at  → DEFAULT CURRENT_TIMESTAMP  → "2026-08-31 16:06:13"   (UTC, spasi)
     *   sent_at/... → new Date().toISOString()   → "2026-08-31T16:06:13.000Z"
     * Keduanya UTC, jadi konversi ini hanya mengubah penulisan — tidak menggeser waktu.
     *
     * TANGGAL DOKUMEN sengaja tidak ikut: issue_date, due_date, expiry_date, dan
     * next_run_at adalah tanggal kalender ("jatuh tempo 30 September"), bukan titik
     * waktu. Memaksanya ke UTC justru bisa menggeser jatuh tempo satu hari.
     */
    up: (database) => {
      const instants: [table: string, column: string][] = [
        ['organizations', 'created_at'],
        ['users', 'created_at'],
        ['sessions', 'created_at'],
        ['sessions', 'expires_at'],
        ['customers', 'created_at'],
        ['contacts', 'created_at'],
        ['quotes', 'created_at'],
        ['invoices', 'created_at'],
        ['invoices', 'sent_at'],
        ['invoices', 'paid_at'],
        ['invoices', 'cancelled_at'],
        ['payments', 'created_at'],
        ['payments', 'paid_at'],
        ['notification_jobs', 'scheduled_at'],
        ['notification_jobs', 'sent_at'],
        ['audit_events', 'created_at'],
        ['recurring_templates', 'created_at'],
        ['recurring_templates', 'last_run_at'],
        ['schema_migrations', 'applied_at'],
      ];

      let converted = 0;
      for (const [table, column] of instants) {
        if (!hasTable(database, table) || !hasColumn(database, table, column)) continue;
        // Syarat NOT LIKE '%T%' membuat migrasi ini aman diulang dan melewati nilai yang
        // sudah berformat ISO. Syarat strftime IS NOT NULL menjaga kolom NOT NULL dari
        // nilai tak terbaca yang akan berubah jadi NULL.
        const result = database
          .prepare(
            `UPDATE ${table} SET ${column} = strftime('%Y-%m-%dT%H:%M:%fZ', ${column})
             WHERE ${column} IS NOT NULL
               AND ${column} NOT LIKE '%T%'
               AND strftime('%Y-%m-%dT%H:%M:%fZ', ${column}) IS NOT NULL`
          )
          .run();
        converted += result.changes;
      }
      console.log(`[invoiceku] normalisasi cap waktu: ${converted} nilai dikonversi ke ISO-8601 UTC`);
    },
  },

  {
    version: 3,
    name: 'pencacah-nomor-dokumen',
    /**
     * Pencacah nomor dokumen, terpisah per organisasi / jenis / tahun.
     *
     * Menggantikan `SELECT count(*) + 1` yang bisa diperebutkan dua penulis bersamaan
     * dan tidak pernah kembali ke 00001 saat tahun berganti.
     *
     * Pencacah disemai dari nomor tertinggi yang sudah ada supaya dokumen berikutnya
     * melanjutkan urutan, bukan mengulang dari awal dan menabrak constraint UNIQUE.
     * Format nomor warisan: PREFIX/TAHUN/URUTAN, contoh "INV/2026/00001" — tiga huruf
     * prefiks, tahun empat digit, sisanya urutan.
     */
    up: (database) => {
      database.exec(`
CREATE TABLE IF NOT EXISTS document_counters (
  organization_id TEXT NOT NULL,
  type TEXT NOT NULL,
  period TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, type, period)
);`);

      const sources: [type: string, table: string][] = [
        ['invoice', 'invoices'],
        ['quote', 'quotes'],
        ['payment', 'payments'],
      ];

      for (const [type, table] of sources) {
        if (!hasTable(database, table)) continue;
        const seeded = database
          .prepare(
            `INSERT INTO document_counters (organization_id, type, period, value)
             SELECT organization_id, ?, substr(number, 5, 4), MAX(CAST(substr(number, 10) AS INTEGER))
             FROM ${table}
             WHERE number LIKE '___/____/%'
             GROUP BY organization_id, substr(number, 5, 4)
             ON CONFLICT(organization_id, type, period) DO UPDATE SET
               value = MAX(value, excluded.value)`
          )
          .run(type);
        if (seeded.changes) {
          console.log(`[invoiceku] pencacah ${type}: ${seeded.changes} periode disemai dari nomor yang ada`);
        }

        // Nomor yang tidak mengikuti pola di atas tidak ikut tersemai. Itu bukan
        // kegagalan — nextNumber() akan melewati nomor yang sudah terpakai — tetapi
        // perlu terlihat kalau jumlahnya banyak.
        const unparsed = (
          database.prepare(`SELECT count(*) c FROM ${table} WHERE number NOT LIKE '___/____/%'`).get() as { c: number }
        ).c;
        if (unparsed) {
          console.warn(`[invoiceku] ${unparsed} nomor ${type} di luar pola PREFIX/TAHUN/URUTAN, dilewati saat penyemaian`);
        }
      }
    },
  },

  {
    version: 4,
    name: 'arsip-dan-hapus-lunak',
    /**
     * Tiga tingkat keberadaan dokumen, mengikuti pola Invoice Ninja.
     *
     *   Aktif     archived_at IS NULL  AND deleted_at IS NULL
     *   Diarsip   archived_at terisi   → disembunyikan dari daftar, TETAP dihitung di
     *                                    laporan dan saldo. Dokumennya sah, hanya tidak
     *                                    perlu dilihat sehari-hari.
     *   Dihapus   deleted_at terisi    → hilang dari daftar DAN dari laporan/saldo.
     *
     * Keduanya bisa dipulihkan, dan tidak ada baris yang benar-benar hilang dari disk.
     * Dokumen keuangan tidak boleh lenyap tanpa jejak — itu sebabnya `DELETE` sungguhan
     * dihapus dari aplikasi.
     */
    up: (database) => {
      const tables = ['customers', 'contacts', 'products', 'quotes', 'invoices', 'payments', 'recurring_templates'];
      for (const table of tables) {
        if (!hasTable(database, table)) continue;
        for (const column of ['archived_at', 'deleted_at']) {
          if (!hasColumn(database, table, column)) {
            database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
          }
        }
      }

      // Daftar aktif selalu menyaring dua kolom ini, jadi indeksnya ikut disiapkan.
      database.exec(`
CREATE INDEX IF NOT EXISTS idx_invoices_aktif ON invoices(organization_id, deleted_at, archived_at);
CREATE INDEX IF NOT EXISTS idx_customers_aktif ON customers(organization_id, deleted_at, archived_at);
CREATE INDEX IF NOT EXISTS idx_quotes_aktif ON quotes(organization_id, deleted_at, archived_at);
CREATE INDEX IF NOT EXISTS idx_payments_aktif ON payments(organization_id, deleted_at, archived_at);
`);
    },
  },

  {
    version: 5,
    name: 'antrean-notifikasi-v2',
    /**
     * Antrean pesan keluar yang tahan gagal.
     *
     * Bentuk lama memproses seluruh antrean dalam satu permintaan, tanpa jeda, tanpa
     * percobaan ulang, dan tanpa penjaga kirim-ganda. Begitu WhatsApp sungguhan
     * dinyalakan, pola itu berbahaya: pengingat massal akan menembak berulang setiap
     * kali scheduler jalan, dan nomor pengirim berisiko diblokir.
     *
     *   next_attempt_at  paling cepat kapan pekerjaan ini boleh dicoba lagi
     *   max_attempts     batas percobaan sebelum menyerah dan ditandai gagal
     */
    up: (database) => {
      if (!hasColumn(database, 'notification_jobs', 'next_attempt_at')) {
        database.exec('ALTER TABLE notification_jobs ADD COLUMN next_attempt_at TEXT');
      }
      if (!hasColumn(database, 'notification_jobs', 'max_attempts')) {
        database.exec('ALTER TABLE notification_jobs ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 5');
      }

      // Pekerjaan yang sudah mengantre sebelum migrasi ini boleh langsung dicoba.
      database.prepare(
        "UPDATE notification_jobs SET next_attempt_at = scheduled_at WHERE status='queued' AND next_attempt_at IS NULL"
      ).run();

      database.exec(`
CREATE INDEX IF NOT EXISTS idx_jobs_antre ON notification_jobs(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_jobs_invoice ON notification_jobs(invoice_id, channel, type, status);
`);
    },
  },

  {
    version: 6,
    name: 'kunci-scheduler',
    /**
     * Kunci sewa (lease) untuk tugas terjadwal.
     *
     * Scheduler berjalan di dalam proses aplikasi. Kunci ini mencegah dua hal:
     * satu putaran yang lambat bertumpuk dengan putaran berikutnya, dan — yang lebih
     * berbahaya — dua instance aplikasi yang tanpa sengaja menunjuk berkas database
     * yang sama lalu sama-sama menerbitkan invoice berulang.
     *
     * Kunci memakai batas waktu, bukan bendera boolean: bila proses mati di tengah
     * pekerjaan, kunci kedaluwarsa sendiri dan tidak macet selamanya.
     */
    up: (database) => {
      database.exec(`
CREATE TABLE IF NOT EXISTS scheduler_runs (
  name TEXT PRIMARY KEY,
  locked_until TEXT,
  last_run_at TEXT,
  last_result TEXT
);`);
    },
  },

  {
    version: 7,
    name: 'banyak-organisasi',
    /**
     * Satu pemilik, banyak bisnis — seperti multi-company Invoice Ninja.
     *
     * Seluruh query di aplikasi ini memang sudah tersekat `organization_id` sejak awal,
     * jadi pemisahan datanya sudah benar. Yang ditambahkan di sini hanya cara seorang
     * pengguna memiliki lebih dari satu organisasi dan berpindah di antaranya.
     *
     * Organisasi aktif disimpan pada SESI, bukan pada pengguna: dua peramban milik orang
     * yang sama bisa membuka dua bisnis berbeda sekaligus, dan berpindah di satu tempat
     * tidak menarik tempat lain ikut berpindah.
     *
     * `users.organization_id` dipertahankan sebagai organisasi bawaan saat sesi baru
     * dibuat — sehingga seluruh kode lama tetap berjalan tanpa perubahan.
     */
    up: (database) => {
      database.exec(`
CREATE TABLE IF NOT EXISTS user_organizations (
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, organization_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id) REFERENCES organizations(id)
);
CREATE INDEX IF NOT EXISTS idx_user_org ON user_organizations(organization_id);
`);

      // Keanggotaan yang sudah tersirat pada users.organization_id dijadikan eksplisit.
      database.prepare(
        `INSERT OR IGNORE INTO user_organizations (user_id, organization_id, role, created_at)
         SELECT id, organization_id, role, created_at FROM users WHERE organization_id IS NOT NULL`
      ).run();

      if (!hasColumn(database, 'sessions', 'organization_id')) {
        database.exec('ALTER TABLE sessions ADD COLUMN organization_id TEXT');
      }

      // Pola penomoran per organisasi. Kolom invoice_prefix sudah ada sejak awal tetapi
      // tidak pernah dibaca kodenya; dua saudaranya ditambahkan agar lengkap.
      for (const [kolom, bawaan] of [['quote_prefix', 'QTE'], ['payment_prefix', 'PAY']] as const) {
        if (!hasColumn(database, 'organizations', kolom)) {
          database.exec(`ALTER TABLE organizations ADD COLUMN ${kolom} TEXT NOT NULL DEFAULT '${bawaan}'`);
        }
      }
    },
  },

  {
    version: 8,
    name: 'credit-dan-kelebihan-bayar',
    /**
     * Credit (nota kredit) — saldo milik pelanggan yang bisa dipakai membayar invoice.
     *
     * Ini prasyarat mutlak sebelum pencocokan mutasi bank bisa dipasang. Mekanisme kode
     * unik SENGAJA menghasilkan kelebihan bayar: tagihan Rp 1.500.000 ditagih sebagai
     * Rp 1.500.347 supaya transfernya bisa dikenali. Tanpa credit, kelebihan Rp 347 itu
     * tidak punya tempat dan pembayarannya terpaksa ditolak.
     *
     * Credit lahir dari dua sumbu:
     *   overpayment  sisa pembayaran yang melebihi tagihan
     *   manual       diterbitkan sendiri, mis. pengembalian atau potongan
     *
     * `balance` menurun saat credit dipakai; riwayat pemakaiannya ada di
     * credit_applications sehingga selalu bisa ditelusuri ke invoice mana perginya.
     */
    up: (database) => {
      database.exec(`
CREATE TABLE IF NOT EXISTS credits (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  number TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  payment_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT,
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  FOREIGN KEY (payment_id) REFERENCES payments(id)
);
CREATE INDEX IF NOT EXISTS idx_credits_org ON credits(organization_id, deleted_at, archived_at);
CREATE INDEX IF NOT EXISTS idx_credits_customer ON credits(customer_id);

CREATE TABLE IF NOT EXISTS credit_applications (
  id TEXT PRIMARY KEY,
  credit_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (credit_id) REFERENCES credits(id) ON DELETE CASCADE,
  FOREIGN KEY (invoice_id) REFERENCES invoices(id)
);
CREATE INDEX IF NOT EXISTS idx_credit_app_invoice ON credit_applications(invoice_id);
`);

      // Awalan nomor credit, sejalan dengan awalan dokumen lain per organisasi.
      if (!hasColumn(database, 'organizations', 'credit_prefix')) {
        database.exec("ALTER TABLE organizations ADD COLUMN credit_prefix TEXT NOT NULL DEFAULT 'CR'");
      }
    },
  },

  {
    version: 9,
    name: 'moota-mutasi-bank',
    /**
     * Pencocokan mutasi rekening bank (Moota).
     *
     * Moota bukan payment gateway — ia hanya memberi tahu "ada uang masuk Rp X pada
     * jam Y". Mencocokkannya ke invoice adalah tugas aplikasi ini, dan itulah yang
     * ketiga tabel di bawah kerjakan:
     *
     *   bank_accounts    rekening yang dipantau
     *   payment_intents  tagihan + kode unik, supaya satu transfer bisa dikenali
     *   bank_mutations   SETIAP mutasi yang masuk, cocok maupun tidak
     *
     * bank_mutations menyimpan payload mentah tanpa kecuali. Mutasi yang tidak cocok
     * bukan kegagalan yang boleh dibuang — ia harus terlihat di halaman rekonsiliasi
     * agar bisa dicocokkan manusia. Uang masuk yang hilang jejaknya jauh lebih mahal
     * daripada baris basis data.
     */
    up: (database) => {
      database.exec(`
CREATE TABLE IF NOT EXISTS bank_accounts (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  moota_bank_id TEXT,
  bank_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  account_holder TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  archived_at TEXT,
  deleted_at TEXT,
  FOREIGN KEY (organization_id) REFERENCES organizations(id)
);
CREATE INDEX IF NOT EXISTS idx_bank_org ON bank_accounts(organization_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_bank_moota ON bank_accounts(moota_bank_id);

CREATE TABLE IF NOT EXISTS payment_intents (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  bank_account_id TEXT NOT NULL,
  base_amount INTEGER NOT NULL,
  unique_code INTEGER NOT NULL,
  total_amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  matched_mutation_id TEXT,
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (invoice_id) REFERENCES invoices(id),
  FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id)
);
CREATE INDEX IF NOT EXISTS idx_intent_invoice ON payment_intents(invoice_id, status);

-- Dua tagihan terbuka dengan nominal SAMA pada rekening yang sama membuat mutasi
-- masuk tidak mungkin dibedakan. Indeks parsial ini menutup kemungkinan itu sejak awal.
CREATE UNIQUE INDEX IF NOT EXISTS idx_intent_nominal_terbuka
  ON payment_intents(bank_account_id, total_amount) WHERE status='open';

CREATE TABLE IF NOT EXISTS bank_mutations (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  bank_account_id TEXT,
  moota_mutation_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  description TEXT,
  balance INTEGER,
  mutation_at TEXT,
  raw TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unmatched',
  matched_invoice_id TEXT,
  matched_payment_id TEXT,
  note TEXT,
  received_at TEXT NOT NULL,
  FOREIGN KEY (organization_id) REFERENCES organizations(id)
);
CREATE INDEX IF NOT EXISTS idx_mutasi_status ON bank_mutations(organization_id, status, received_at);
`);
    },
  },
  {
    version: 10,
    name: 'kop-surat-dan-penerima-lepas',
    /**
     * Kop surat yang bisa diatur, dan penerima penawaran yang belum terdaftar.
     *
     * Tiga hal ditambahkan sekaligus karena saling bergantung pada satu tampilan cetak:
     *
     *   organizations.logo / signer_*   isi kop dan blok tanda tangan
     *   customers.type / source         menentukan sapaan surat, dan asal-usul baris
     *   quotes.subject                  perihal surat penawaran
     *
     * `logo` disimpan sebagai data URI di dalam basis data, bukan sebagai berkas di
     * disk. Alasannya bukan kepraktisan: `scripts/backup.mjs` menyalin basis data saja.
     * Logo yang hidup sebagai berkas terpisah akan hilang pada setiap pemulihan, dan
     * kop surat semua dokumen ikut kosong tanpa ada yang menyadarinya. Berkas gambar
     * dibatasi 512 KB di lapisan validasi supaya baris ini tetap wajar ukurannya.
     *
     * `customers.type` diberi nilai bawaan 'company'. Data lama tidak bisa ditebak
     * jenisnya dari nama — menebak salah akan mencetak "Bapak/Ibu" di depan nama PT,
     * jadi bawaannya sengaja yang paling netral untuk surat bisnis dan bisa diubah
     * per pelanggan.
     */
    up: (database) => {
      const tambah = (table: string, column: string, definition: string) => {
        if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      };
      tambah('organizations', 'logo', 'logo TEXT');
      tambah('organizations', 'signer_name', 'signer_name TEXT');
      tambah('organizations', 'signer_title', 'signer_title TEXT');
      tambah('customers', 'type', "type TEXT NOT NULL DEFAULT 'company'");
      tambah('customers', 'source', "source TEXT NOT NULL DEFAULT 'manual'");
      tambah('quotes', 'subject', 'subject TEXT');
    },
  },
  {
    version: 11,
    name: 'kota-kepala-surat',
    /**
     * Kota yang tercetak pada kepala surat, diisi sendiri oleh pemilik bisnis.
     *
     * Sebelumnya kota ditebak dari alamat. Tebakan itu bekerja untuk alamat sederhana,
     * tetapi alamat Indonesia yang lengkap berakhir di provinsi ("..., Kab. Sleman,
     * Daerah Istimewa Yogyakarta 55571") atau tidak berpola sama sekali — dan setiap
     * perbaikan aturan memunculkan pola lain yang salah. Menebak isi surat resmi bukan
     * tempat yang pantas untuk heuristik.
     *
     * Kolom ini boleh kosong: bila kosong, tebakan lama tetap dipakai sebagai bawaan,
     * jadi tidak ada yang perlu mengisi apa pun kecuali hasil tebakannya keliru.
     */
    up: (database) => {
      if (!hasColumn(database, 'organizations', 'letter_city')) {
        database.exec('ALTER TABLE organizations ADD COLUMN letter_city TEXT');
      }
    },
  },
  {
    version: 12,
    name: 'identitas-legal-dan-rekening-invoice',
    /**
     * Dua hal yang muncul di kop dan kaki invoice.
     *
     * organizations.nib / npwp
     *   Nomor izin berusaha dan NPWP dicetak di kop surat. Keduanya bagian dari identitas
     *   bisnis, bukan konstanta di dalam kode: satu akun bisa mengelola beberapa bisnis,
     *   dan masing-masing punya nomornya sendiri.
     *
     * invoices.bank_account_id
     *   Rekening tujuan DISIMPAN PADA invoice, bukan dibaca ulang dari daftar rekening saat
     *   dokumen dibuka. Invoice yang sudah dikirim ke pelanggan harus terus menampilkan
     *   rekening yang sama walau rekening utama bisnis berganti setahun kemudian — kalau
     *   dibaca ulang, cetakan lama ikut berubah dan tidak lagi cocok dengan yang diterima
     *   pelanggan. Kolom boleh kosong: invoice lama jatuh ke rekening aktif pertama.
     */
    up: (database) => {
      const tambah = (table: string, column: string, definition: string) => {
        if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      };
      tambah('organizations', 'nib', 'nib TEXT');
      tambah('organizations', 'npwp', 'npwp TEXT');
      tambah('invoices', 'bank_account_id', 'bank_account_id TEXT REFERENCES bank_accounts(id)');
    },
  },
  {
    version: 13,
    name: 'kategori-item-dan-ppn-dokumen',
    /**
     * Pajak pindah dari baris item ke dokumen, dan setiap item punya kategori.
     *
     * Sebelumnya tiap baris membawa tax_rate sendiri. Pada praktiknya satu invoice memakai
     * satu tarif PPN untuk seluruh isinya, sehingga kolom pajak per baris hanya mengulang
     * angka yang sama berulang kali dan membuka peluang salah ketik pada satu baris saja.
     * Sekarang: satu sakelar PPN per dokumen, satu tarif, satu perhitungan.
     *
     * tax_rate pada baris TIDAK dihapus — nilainya adalah catatan sejarah bagaimana dokumen
     * lama dihitung, dan menghapusnya membuat angka pada invoice yang sudah terbit tidak
     * bisa lagi dijelaskan dari datanya sendiri.
     *
     * Dokumen lama diisikan nilai PPN yang setara dengan hasil hitungan lamanya, supaya
     * tampil benar di model baru tanpa satu pun angka berubah: tarifnya dihitung balik dari
     * pajak dan subtotal yang sudah tersimpan.
     */
    up: (database) => {
      const tambah = (table: string, column: string, definition: string) => {
        if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      };

      for (const tabel of ['invoice_items', 'quote_items', 'recurring_items']) {
        if (hasTable(database, tabel)) tambah(tabel, 'category', "category TEXT NOT NULL DEFAULT 'barang'");
      }
      for (const tabel of ['invoices', 'quotes', 'recurring_templates']) {
        if (!hasTable(database, tabel)) continue;
        tambah(tabel, 'ppn_enabled', 'ppn_enabled INTEGER');
        tambah(tabel, 'ppn_rate', 'ppn_rate REAL');
      }
      tambah('invoices', 'signer_name', 'signer_name TEXT');
      tambah('invoices', 'signer_title', 'signer_title TEXT');

      // Dokumen yang sudah ada: sakelar PPN mengikuti ada tidaknya pajak tersimpan, dan
      // tarifnya dihitung balik agar baris "PPN (x%)" menampilkan angka yang benar-benar
      // menghasilkan nominal itu. Dibulatkan dua desimal supaya 11.000000000000002 tidak
      // tercetak di dokumen.
      for (const tabel of ['invoices', 'quotes']) {
        if (!hasTable(database, tabel)) continue;
        database.exec(`
UPDATE ${tabel} SET
  ppn_enabled = CASE WHEN tax_total > 0 THEN 1 ELSE 0 END,
  ppn_rate = CASE WHEN tax_total > 0 AND subtotal > 0
                  THEN ROUND(tax_total * 100.0 / subtotal, 2) ELSE 11 END
WHERE ppn_enabled IS NULL`);
      }
      if (hasTable(database, 'recurring_templates')) {
        database.exec("UPDATE recurring_templates SET ppn_enabled=0, ppn_rate=11 WHERE ppn_enabled IS NULL");
      }
    },
  },
  {
    version: 14,
    name: 'jabatan-pengguna-dan-status-pajak',
    /**
     * users.job_title
     *   Jabatan orang yang menandatangani dokumen. Disimpan pada PENGGUNA, bukan pada
     *   bisnis, karena yang menandatangani adalah orang yang sedang masuk — invoice yang
     *   dibuat staf dan yang dibuat direktur harus menyebut nama dan jabatan berbeda.
     *
     * organizations.tax_status
     *   'pkp'     Pengusaha Kena Pajak — boleh memungut PPN.
     *   'non_pkp' Belum dikukuhkan — TIDAK boleh memungut PPN sama sekali.
     *
     *   Bawaannya 'pkp' supaya dokumen lama yang sudah terlanjur memungut PPN tetap
     *   konsisten dengan datanya sendiri; menyetel 'non_pkp' pada bisnis yang invoicenya
     *   sudah memuat PPN akan membuat riwayatnya saling bertentangan.
     */
    up: (database) => {
      const tambah = (table: string, column: string, definition: string) => {
        if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      };
      tambah('users', 'job_title', 'job_title TEXT');
      tambah('organizations', 'tax_status', "tax_status TEXT NOT NULL DEFAULT 'pkp'");
    },
  },
  {
    version: 15,
    name: 'peran-perusahaan-dan-satuan',
    /**
     * Role per perusahaan, master utama, dan satuan baris tagihan.
     *
     * Perusahaan (tenant) sudah ada sejak awal sebagai `organizations`, dan seluruh data
     * operasional sudah terikat ke organization_id. Migrasi ini TIDAK memindahkan data;
     * yang berubah hanya siapa boleh berbuat apa:
     *
     *   user_organizations.role  'master' | 'owner' | 'admin' (lihat src/lib/akses.ts)
     *     owner lama  -> master   pemilik lama memegang kendali penuh, termasuk kop surat;
     *                             menurunkannya menjadi 'owner' baru diam-diam mencabut hak
     *                             yang selama ini ia pakai.
     *     staff/admin -> admin
     *   users.is_master_utama    akun pertama di sistem. Satu-satunya yang boleh membuat
     *                            perusahaan baru dan master utama lain.
     *
     * Role lama disalin ke _rollback_v15_peran supaya `scripts/rollback-v15.mjs` bisa
     * mengembalikannya persis.
     *
     * Satuan (`unit`) dibiarkan NULL pada baris lama: invoice yang sudah dikirim tidak
     * boleh tiba-tiba tercetak "1 pcs" padahal yang diterima pelanggan hanya "1".
     */
    up: (database) => {
      const tambah = (table: string, column: string, definition: string) => {
        if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      };
      tambah('users', 'is_master_utama', 'is_master_utama INTEGER NOT NULL DEFAULT 0');
      for (const tabel of ['invoice_items', 'quote_items', 'recurring_items']) {
        if (hasTable(database, tabel)) tambah(tabel, 'unit', 'unit TEXT');
      }

      // Keanggotaan yang hanya tersirat lewat users.organization_id dijadikan eksplisit.
      // Akun yang dibuat sesudah migrasi 7 (mis. data contoh) belum punya barisnya, dan
      // akun seperti itu tidak bisa kembali ke perusahaannya sendiri setelah berpindah.
      database.prepare(
        `INSERT OR IGNORE INTO user_organizations (user_id, organization_id, role, created_at)
         SELECT id, organization_id, role, created_at FROM users WHERE organization_id IS NOT NULL`
      ).run();

      database.exec(`CREATE TABLE IF NOT EXISTS _rollback_v15_peran (
  user_id TEXT NOT NULL, organization_id TEXT NOT NULL, role TEXT NOT NULL,
  PRIMARY KEY (user_id, organization_id));`);
      database.prepare('INSERT OR IGNORE INTO _rollback_v15_peran SELECT user_id, organization_id, role FROM user_organizations').run();

      database.exec(`
UPDATE user_organizations SET role='master' WHERE role='owner';
UPDATE user_organizations SET role='admin' WHERE role='staff';`);

      const sudahAda = database.prepare('SELECT 1 FROM users WHERE is_master_utama=1').get();
      if (!sudahAda) {
        const pertama = database.prepare(
          "SELECT id, email FROM users WHERE role<>'customer' ORDER BY created_at, rowid LIMIT 1"
        ).get() as { id: string; email: string } | undefined;
        if (pertama) {
          database.prepare('UPDATE users SET is_master_utama=1 WHERE id=?').run(pertama.id);
          console.log(`[invoiceku] master utama: ${pertama.email} (akun pertama)`);
        }
      }
    },
  },
  {
    version: 16,
    name: 'potongan-pph-kwitansi',
    /**
     * Potongan PPh (bukti potong) pada pembayaran.
     *
     * Pelanggan yang memotong PPh membayar KURANG dari tagihan, tetapi tagihannya tetap
     * lunas: selisihnya disetor pelanggan ke negara dan dibuktikan dengan bukti potong.
     * Karena itu dua angka disimpan terpisah:
     *
     *   gross_amount  Nominal tagihan — yang melunasi invoice (masuk payment_allocations)
     *   amount        Jumlah diterima — uang yang benar-benar masuk; tetap kolom yang
     *                 dijumlahkan laporan "diterima", sehingga laporan kas tidak berubah arti
     *   pph_amount    potongan; pph_mode 'persen' | 'nominal' dan pph_rate (bila persen)
     *
     * signer_*: nama dan jabatan pengguna yang mencatat pembayaran, untuk tanda tangan
     * kwitansi — disimpan saat dicatat supaya kwitansi lama tidak berubah bila pengguna
     * itu kelak berganti jabatan.
     *
     * Baris lama: gross_amount dibiarkan NULL (dibaca sebagai = amount), pph_amount 0.
     */
    up: (database) => {
      const tambah = (table: string, column: string, definition: string) => {
        if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      };
      tambah('payments', 'gross_amount', 'gross_amount INTEGER');
      tambah('payments', 'pph_mode', 'pph_mode TEXT');
      tambah('payments', 'pph_rate', 'pph_rate REAL');
      tambah('payments', 'pph_amount', 'pph_amount INTEGER NOT NULL DEFAULT 0');
      tambah('payments', 'signer_name', 'signer_name TEXT');
      tambah('payments', 'signer_title', 'signer_title TEXT');
    },
  },
  {
    version: 17,
    name: 'grup-dan-urutan-item',
    /**
     * Pengelompokan baris tagihan ke dalam grup berjudul, mis. "Tower triangle 50 meter" lalu
     * "Accessories" lalu "Jasa", masing-masing dengan Sub Total sendiri.
     *
     *   grup    judul grup baris ini; NULL = tidak berkelompok. Sebuah grup adalah baris-baris
     *           BERURUTAN dengan judul yang sama, jadi tidak perlu tabel grup tersendiri.
     *   urutan  posisi baris di dokumen. Selama ini urutan hanya tersirat dari urutan sisip;
     *           sekarang urutan bisa diatur di form, jadi harus disimpan.
     *
     * Baris lama: keduanya NULL dan tetap diurutkan menurut urutan sisipnya (rowid), sehingga
     * invoice lama tampil persis seperti sebelumnya. Tidak ada angka yang berubah — subtotal
     * grup hanya penjumlahan untuk tampilan.
     */
    up: (database) => {
      const tambah = (table: string, column: string, definition: string) => {
        if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      };
      for (const tabel of ['invoice_items', 'quote_items', 'recurring_items']) {
        if (!hasTable(database, tabel)) continue;
        tambah(tabel, 'grup', 'grup TEXT');
        tambah(tabel, 'urutan', 'urutan INTEGER');
      }
    },
  },
  {
    version: 18,
    name: 'invoice-dua-set',
    /**
     * Opsi "2 set" per invoice: seluruh item ditagihkan dua kali.
     *
     * Baris item tetap menyimpan nilai SATU set (qty x harga apa adanya); pengali hanya
     * diterapkan pada subtotal dokumen. Invoice lama bernilai 0 sehingga angkanya tidak
     * berubah sama sekali.
     */
    up: (database) => {
      if (!hasColumn(database, 'invoices', 'dua_set')) database.exec('ALTER TABLE invoices ADD COLUMN dua_set INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 19,
    name: 'mutasi-sebagai-catatan',
    /**
     * Moota dipakai hanya untuk MELIHAT mutasi dan mengabarkan uang masuk, bukan untuk
     * melunasi invoice.
     *
     *   bank_mutations.dilihat_at     kapan uang masuk ini dilihat di aplikasi (NULL = baru)
     *   bank_mutations.notif_detail   hasil kabar WhatsApp untuk mutasi ini
     *   organizations.notif_mutasi_wa nomor WhatsApp penerima kabar uang masuk
     *
     * Status lama diterjemahkan ke dua status baru: kredit -> masuk, debit -> keluar. Mutasi
     * lama dianggap sudah dilihat supaya tidak muncul sebagai notifikasi.
     */
    up: (database) => {
      if (!hasTable(database, 'bank_mutations')) return;
      if (!hasColumn(database, 'bank_mutations', 'dilihat_at')) database.exec('ALTER TABLE bank_mutations ADD COLUMN dilihat_at TEXT');
      if (!hasColumn(database, 'bank_mutations', 'notif_detail')) database.exec('ALTER TABLE bank_mutations ADD COLUMN notif_detail TEXT');
      if (!hasColumn(database, 'organizations', 'notif_mutasi_wa')) database.exec('ALTER TABLE organizations ADD COLUMN notif_mutasi_wa TEXT');
      database.exec("UPDATE bank_mutations SET status=CASE WHEN type='CR' THEN 'masuk' ELSE 'keluar' END, dilihat_at=COALESCE(dilihat_at, received_at)");
    },
  },
  {
    version: 20,
    name: 'portal-super-admin',
    /**
     * Portal /admin untuk pengelola platform, DI ATAS seluruh perusahaan.
     *
     *   platform_admins     akun super admin. Terpisah dari `users`: akun perusahaan
     *                       (admin master, pemilik, admin, termasuk master utama lama) tidak
     *                       berubah sedikit pun dan tidak bisa masuk ke /admin.
     *                       `utama` = pengendali tertinggi (boleh mengelola super admin lain).
     *   platform_sessions   sesi /admin; `id` berisi HASH token cookie, bukan tokennya.
     *   platform_audit      jejak tindakan super admin.
     *   organizations.nonaktif_at  NULL = aktif. Semua perusahaan lama tetap aktif.
     *
     * Hanya MENAMBAH tabel dan satu kolom; tidak ada data lama yang diubah.
     * Pembalikan: scripts/rollback-v20.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS platform_admins (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          utama INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT,
          created_at TEXT NOT NULL,
          last_login_at TEXT
        );
        CREATE TABLE IF NOT EXISTS platform_sessions (
          id TEXT PRIMARY KEY,
          admin_id TEXT NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_platform_sessions_admin ON platform_sessions(admin_id);
        CREATE TABLE IF NOT EXISTS platform_audit (
          id TEXT PRIMARY KEY,
          admin_id TEXT,
          action TEXT NOT NULL,
          target TEXT,
          payload TEXT,
          created_at TEXT NOT NULL
        );
      `);
      if (!hasColumn(database, 'organizations', 'nonaktif_at')) database.exec('ALTER TABLE organizations ADD COLUMN nonaktif_at TEXT');
    },
  },
  {
    version: 21,
    name: 'integrasi-per-perusahaan',
    /**
     * WhatsApp (Fonnte) dan Moota bisa diatur per perusahaan.
     *
     *   fonnte_token_enc      token device Fonnte milik perusahaan (terenkripsi)
     *   moota_secret_enc      secret webhook Moota milik perusahaan (terenkripsi)
     *   moota_api_token_enc   API token Moota, opsional, disimpan untuk keperluan nanti (terenkripsi)
     *   webhook_kode          bagian acak alamat webhook: /api/webhooks/moota/<kode>
     *   moota_terakhir_at     kiriman sah terakhir dari Moota ke alamat itu (tanda "terhubung")
     *   integrasi_diubah_at / integrasi_diubah_oleh  jejak perubahan terakhir
     *
     * Semua kosong secara bawaan: perusahaan yang tidak mengisinya tetap memakai pengaturan
     * server (.env) persis seperti sebelumnya. Pembalikan: scripts/rollback-v21.mjs.
     */
    up: (database) => {
      const kolom: [string, string][] = [
        ['fonnte_token_enc', 'TEXT'], ['moota_secret_enc', 'TEXT'], ['moota_api_token_enc', 'TEXT'],
        ['webhook_kode', 'TEXT'], ['moota_terakhir_at', 'TEXT'], ['integrasi_diubah_at', 'TEXT'], ['integrasi_diubah_oleh', 'TEXT'],
      ];
      for (const [nama, tipe] of kolom) {
        if (!hasColumn(database, 'organizations', nama)) database.exec(`ALTER TABLE organizations ADD COLUMN ${nama} ${tipe}`);
      }
      database.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_webhook_kode ON organizations(webhook_kode) WHERE webhook_kode IS NOT NULL');
    },
  },
  {
    version: 22,
    name: 'pendaftaran-mandiri',
    /**
     * Super admin cukup membuat akun admin master; perusahaannya dilengkapi sendiri.
     *
     *   users.phone                       nomor HP akun (kontak + tujuan info login)
     *   organizations.perlu_dilengkapi_at terisi = perusahaan masih kosong, admin master
     *                                     diarahkan ke /mulai sampai selesai
     *   organizations.dilengkapi_at       kapan pendaftaran mandiri diselesaikan
     *
     * Perusahaan lama: kedua kolom kosong = dianggap sudah lengkap, tidak ada yang berubah.
     * Pembalikan: scripts/rollback-v22.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'users', 'phone')) database.exec('ALTER TABLE users ADD COLUMN phone TEXT');
      if (!hasColumn(database, 'organizations', 'perlu_dilengkapi_at')) database.exec('ALTER TABLE organizations ADD COLUMN perlu_dilengkapi_at TEXT');
      if (!hasColumn(database, 'organizations', 'dilengkapi_at')) database.exec('ALTER TABLE organizations ADD COLUMN dilengkapi_at TEXT');
    },
  },
  {
    version: 23,
    name: 'npwp-pelanggan',
    /**
     * customers.npwp — NPWP pelanggan, diisi saat menambah pelanggan atau di halaman
     * pelanggan. Boleh kosong; pelanggan lama tidak berubah. Pembalikan: scripts/rollback-v23.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'customers', 'npwp')) database.exec('ALTER TABLE customers ADD COLUMN npwp TEXT');
    },
  },
  {
    version: 24,
    name: 'sesi-dari-super-admin',
    /**
     * sessions.oleh_super_admin — id super admin bila sesi ini dibuat lewat "masuk sebagai
     * perusahaan" di portal /admin; NULL untuk login biasa (semua sesi lama).
     * Pembalikan: scripts/rollback-v24.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'sessions', 'oleh_super_admin')) database.exec('ALTER TABLE sessions ADD COLUMN oleh_super_admin TEXT');
    },
  },
  {
    version: 25,
    name: 'karyawan-dan-absensi',
    /**
     * Modul karyawan (staff.invoiceku.test) dan absensi (absen.invoiceku.test), di database yang sama.
     *
     *   karyawan   data kepegawaian satu orang di satu perusahaan. Login-nya memakai baris
     *              `users` yang sama dengan aplikasi (email + hash kata sandi) lewat user_id —
     *              tidak ada tabel akun kedua. akses_invoiceku=1 berarti ia juga anggota
     *              (user_organizations) dan boleh masuk invoiceku.test; 0 berarti hanya staff/absen.
     *   absensi    satu baris per karyawan per tanggal (WIB): jam masuk & pulang (ISO UTC).
     *              sumber 'karyawan' (absen sendiri) atau 'admin' (dikoreksi/ditambah admin).
     *
     * Pembalikan: scripts/rollback-v25.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS karyawan (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
          nama_lengkap TEXT NOT NULL,
          nama_panggilan TEXT,
          no_hp TEXT,
          tanggal_lahir TEXT,
          tanggal_mulai TEXT,
          jabatan TEXT,
          npwp_ktp TEXT,
          gaji INTEGER NOT NULL DEFAULT 0,
          bonus_absensi INTEGER NOT NULL DEFAULT 0,
          akses_invoiceku INTEGER NOT NULL DEFAULT 0,
          nonaktif_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_karyawan_org ON karyawan(organization_id);
        CREATE TABLE IF NOT EXISTS absensi (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          tanggal TEXT NOT NULL,
          masuk_at TEXT,
          pulang_at TEXT,
          catatan TEXT,
          sumber TEXT NOT NULL DEFAULT 'karyawan',
          diubah_oleh TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT,
          UNIQUE (karyawan_id, tanggal)
        );
        CREATE INDEX IF NOT EXISTS idx_absensi_org_tanggal ON absensi(organization_id, tanggal);
      `);
    },
  },
  {
    version: 26,
    name: 'portal-staff',
    /**
     * Portal staff.invoiceku.test (absen.invoiceku.test digabung ke sini):
     *
     *   karyawan.bank_nama/bank_nomor   rekening karyawan
     *   absensi.<masuk|pulang>_lat/lng/akurasi/jarak/lokasi
     *                                   titik GPS saat absen dari HP, jarak (meter) ke kantor, dan
     *                                   label otomatis 'kantor' (di dalam radius) / 'rumah' (di luar)
     *   organizations.kantor_lat/lng/radius
     *                                   titik kantor + radius (meter), diatur superuser perusahaan
     *   aktivitas    isi aktivitas harian, satu per karyawan per tanggal
     *   izin         pengajuan izin/cuti: rentang tanggal, alasan, lampiran opsional (berkas di
     *                data/lampiran/), status menunggu/disetujui/ditolak + putusan superuser
     *   pengumuman   pengumuman per perusahaan untuk beranda karyawan
     *
     * Pembalikan: scripts/rollback-v26.mjs.
     */
    up: (database) => {
      const tambah = (tabel: string, kolom: string, tipe: string) => {
        if (!hasColumn(database, tabel, kolom)) database.exec(`ALTER TABLE ${tabel} ADD COLUMN ${kolom} ${tipe}`);
      };
      tambah('karyawan', 'bank_nama', 'TEXT');
      tambah('karyawan', 'bank_nomor', 'TEXT');
      for (const w of ['masuk', 'pulang']) {
        tambah('absensi', `${w}_lat`, 'REAL');
        tambah('absensi', `${w}_lng`, 'REAL');
        tambah('absensi', `${w}_akurasi`, 'REAL');
        tambah('absensi', `${w}_jarak`, 'INTEGER');
        tambah('absensi', `${w}_lokasi`, 'TEXT');
      }
      tambah('organizations', 'kantor_lat', 'REAL');
      tambah('organizations', 'kantor_lng', 'REAL');
      tambah('organizations', 'kantor_radius', 'INTEGER');
      database.exec(`
        CREATE TABLE IF NOT EXISTS aktivitas (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          tanggal TEXT NOT NULL,
          isi TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT,
          UNIQUE (karyawan_id, tanggal)
        );
        CREATE INDEX IF NOT EXISTS idx_aktivitas_org_tanggal ON aktivitas(organization_id, tanggal);
        CREATE TABLE IF NOT EXISTS izin (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          jenis TEXT NOT NULL CHECK (jenis IN ('izin','cuti')),
          mulai TEXT NOT NULL,
          selesai TEXT NOT NULL,
          alasan TEXT NOT NULL,
          lampiran_berkas TEXT,
          lampiran_nama TEXT,
          lampiran_tipe TEXT,
          status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','disetujui','ditolak')),
          catatan_putusan TEXT,
          diputus_oleh TEXT,
          diputus_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_izin_org ON izin(organization_id, status);
        CREATE INDEX IF NOT EXISTS idx_izin_karyawan ON izin(karyawan_id, mulai);
        CREATE TABLE IF NOT EXISTS pengumuman (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          judul TEXT NOT NULL,
          isi TEXT NOT NULL,
          tanggal TEXT NOT NULL,
          dibuat_oleh TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_pengumuman_org ON pengumuman(organization_id, tanggal);
      `);
    },
  },
  {
    version: 27,
    name: 'kantor-banyak',
    /**
     * kantor_lokasi — SATU perusahaan bisa punya BEBERAPA kantor (mis. cabang di kota lain).
     * Absen di dalam radius salah satu kantor berlabel 'kantor'. Titik tunggal lama
     * (organizations.kantor_lat/lng/radius, v26) dipindahkan ke sini sebagai "Kantor"; kolom
     * lamanya dibiarkan tetapi tidak dipakai lagi. Pembalikan: scripts/rollback-v27.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS kantor_lokasi (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          nama TEXT NOT NULL,
          lat REAL NOT NULL,
          lng REAL NOT NULL,
          radius INTEGER NOT NULL DEFAULT 100,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_kantor_lokasi_org ON kantor_lokasi(organization_id);
      `);
      const lama = database.prepare('SELECT id, kantor_lat, kantor_lng, kantor_radius FROM organizations WHERE kantor_lat IS NOT NULL AND kantor_lng IS NOT NULL').all() as any[];
      const tambah = database.prepare('INSERT INTO kantor_lokasi (id,organization_id,nama,lat,lng,radius,created_at) VALUES (?,?,?,?,?,?,?)');
      for (const o of lama) tambah.run(`ktr_${o.id.slice(-12)}${Date.now().toString(36)}`, o.id, 'Kantor', o.kantor_lat, o.kantor_lng, o.kantor_radius || 100, new Date().toISOString());
    },
  },
  {
    version: 28,
    name: 'zona-waktu-kantor',
    /**
     * Zona waktu per kantor (WIB 'Asia/Jakarta' / WITA 'Asia/Makassar' / WIT 'Asia/Jayapura'):
     *   kantor_lokasi.zona  diisi dari bujur kantor yang sudah ada (lihat zonaDariKoordinat di
     *                       staff.ts); superuser bisa menggantinya.
     *   absensi.zona        zona yang dipakai saat absen itu tercatat (kantor terdekat); jam &
     *                       tanggalnya ditampilkan dalam zona ini. NULL = data lama (WIB).
     * Pembalikan: scripts/rollback-v28.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'kantor_lokasi', 'zona')) database.exec("ALTER TABLE kantor_lokasi ADD COLUMN zona TEXT NOT NULL DEFAULT 'Asia/Jakarta'");
      if (!hasColumn(database, 'absensi', 'zona')) database.exec('ALTER TABLE absensi ADD COLUMN zona TEXT');
      // Indonesia: bujur ≥ 125.5 → WIT; ≥ 114.5 → WITA; selain itu WIB (perkiraan, bisa diubah).
      database.exec(`UPDATE kantor_lokasi SET zona = CASE WHEN lng >= 125.5 THEN 'Asia/Jayapura' WHEN lng >= 114.5 THEN 'Asia/Makassar' ELSE 'Asia/Jakarta' END`);
    },
  },
  {
    version: 29,
    name: 'owner-dan-keterangan',
    /**
     *   invoices.keterangan_email / keterangan_wa
     *       kontak konfirmasi pembayaran di blok "Keterangan" bawah invoice; diisi saat membuat
     *       invoice, bawaannya nilai terakhir yang dipakai perusahaan itu.
     *   platform_admins.peran   'owner' | 'admin'. Super admin UTAMA tetap ditentukan dari email.
     *   platform_admins.user_id akun invoiceku.test milik Owner — dipakai saat Owner "masuk" ke
     *       perusahaan, supaya ia masuk sebagai dirinya sendiri, bukan meminjam akun lain.
     *   user_organizations.dari_owner
     *       1 = keanggotaan yang dibuat otomatis karena peran Owner; dicabut bila perannya turun.
     * Pembalikan: scripts/rollback-v29.mjs.
     */
    up: (database) => {
      const tambah = (t: string, k: string, tipe: string) => { if (!hasColumn(database, t, k)) database.exec(`ALTER TABLE ${t} ADD COLUMN ${k} ${tipe}`); };
      tambah('invoices', 'keterangan_email', 'TEXT');
      tambah('invoices', 'keterangan_wa', 'TEXT');
      tambah('platform_admins', 'peran', "TEXT NOT NULL DEFAULT 'admin'");
      tambah('platform_admins', 'user_id', 'TEXT');
      tambah('user_organizations', 'dari_owner', 'INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 30,
    name: 'nama-kantor-absen',
    /**
     *   absensi.masuk_kantor / pulang_kantor
     *       nama kantor tempat absen (mis. "Kantor Pusat") bila titiknya di dalam radius
     *       kantor itu; NULL untuk absen dari rumah atau koreksi admin.
     * Absen lama berlabel 'kantor' diisi ulang dari titik GPS-nya terhadap kantor perusahaan.
     * Pembalikan: scripts/rollback-v30.mjs.
     */
    up: (database) => {
      for (const k of ['masuk_kantor', 'pulang_kantor']) if (!hasColumn(database, 'absensi', k)) database.exec(`ALTER TABLE absensi ADD COLUMN ${k} TEXT`);
      const kantor = database.prepare('SELECT organization_id, nama, lat, lng, radius FROM kantor_lokasi').all() as any[];
      if (!kantor.length) return;
      const rad = (d: number) => (d * Math.PI) / 180;
      const jarak = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
        const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
        return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
      };
      const cari = (org: string, lat: number | null, lng: number | null) => {
        if (lat == null || lng == null) return null;
        const cocok = kantor.filter((k) => k.organization_id === org).map((k) => ({ k, j: jarak(k, { lat, lng }) })).filter((u) => u.j <= u.k.radius).sort((x, y) => x.j - y.j);
        return cocok[0]?.k.nama ?? null;
      };
      const ubah = database.prepare('UPDATE absensi SET masuk_kantor=?, pulang_kantor=? WHERE id=?');
      const baris = database.prepare("SELECT id, organization_id, masuk_lokasi, masuk_lat, masuk_lng, pulang_lokasi, pulang_lat, pulang_lng FROM absensi WHERE masuk_lokasi='kantor' OR pulang_lokasi='kantor'").all() as any[];
      for (const r of baris) {
        ubah.run(r.masuk_lokasi === 'kantor' ? cari(r.organization_id, r.masuk_lat, r.masuk_lng) : null,
          r.pulang_lokasi === 'kantor' ? cari(r.organization_id, r.pulang_lat, r.pulang_lng) : null, r.id);
      }
    },
  },
  {
    version: 31,
    name: 'lokasi-lapangan',
    /**
     * Label lokasi absen di luar radius kantor berganti nama dari 'rumah' menjadi 'lapangan'
     * (absensi.masuk_lokasi / pulang_lokasi). Pembalikan: scripts/rollback-v31.mjs.
     */
    up: (database) => {
      database.exec("UPDATE absensi SET masuk_lokasi='lapangan' WHERE masuk_lokasi='rumah'");
      database.exec("UPDATE absensi SET pulang_lokasi='lapangan' WHERE pulang_lokasi='rumah'");
    },
  },
  {
    version: 32,
    name: 'staff-lengkap',
    /**
     * Portal staff seperti aplikasi presensi lengkap:
     *   divisi                      daftar divisi per perusahaan (karyawan.divisi_id)
     *   karyawan.kode               ID karyawan "KRY-0001", urut per perusahaan
     *   karyawan.status_kerja       tetap | kontrak | magang | harian
     *   karyawan.bonus_aktivitas    Rp per aktivitas harian yang diisi
     *   karyawan.kuota_cuti         kuota cuti tahunan pribadi (NULL = ikut perusahaan)
     *   karyawan.pin_hash           PIN verifikasi 6 digit (bcrypt), dipakai mengajukan pinjaman
     *   karyawan.foto_berkas        foto profil di data/foto (tidak ikut cadangan DB)
     *   karyawan.notif_absen / notif_persetujuan   kabar WhatsApp (bisa dimatikan sendiri)
     *   karyawan.diingatkan_at      kapan terakhir diingatkan absen lewat WhatsApp
     *   organizations.kuota_cuti_tahunan   bawaan 12 hari
     *   izin.jenis                  tambah 'sakit' (tidak memotong kuota cuti) — tabel dibangun ulang
     *   tugas, tugas_update         penugasan per divisi dengan progres
     *   pinjaman                    pinjaman / kasbon karyawan dengan persetujuan
     * Pembalikan: scripts/rollback-v32.mjs.
     */
    up: (database) => {
      const tambah = (t: string, k: string, tipe: string) => { if (!hasColumn(database, t, k)) database.exec(`ALTER TABLE ${t} ADD COLUMN ${k} ${tipe}`); };
      database.exec(`
        CREATE TABLE IF NOT EXISTS divisi (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          nama TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_divisi_org_nama ON divisi(organization_id, nama COLLATE NOCASE);
      `);
      tambah('karyawan', 'divisi_id', 'TEXT');
      tambah('karyawan', 'kode', 'TEXT');
      tambah('karyawan', 'status_kerja', "TEXT NOT NULL DEFAULT 'tetap'");
      tambah('karyawan', 'bonus_aktivitas', 'INTEGER NOT NULL DEFAULT 0');
      tambah('karyawan', 'kuota_cuti', 'INTEGER');
      tambah('karyawan', 'pin_hash', 'TEXT');
      tambah('karyawan', 'foto_berkas', 'TEXT');
      tambah('karyawan', 'notif_absen', 'INTEGER NOT NULL DEFAULT 1');
      tambah('karyawan', 'notif_persetujuan', 'INTEGER NOT NULL DEFAULT 1');
      tambah('karyawan', 'diingatkan_at', 'TEXT');
      tambah('organizations', 'kuota_cuti_tahunan', 'INTEGER NOT NULL DEFAULT 12');
      // ID karyawan urut per perusahaan, menurut tanggal dibuat.
      const urut = new Map<string, number>();
      const isiKode = database.prepare('UPDATE karyawan SET kode=? WHERE id=?');
      for (const r of database.prepare('SELECT id, organization_id FROM karyawan WHERE kode IS NULL ORDER BY created_at, id').all() as any[]) {
        const n = (urut.get(r.organization_id) ?? (database.prepare("SELECT count(*) c FROM karyawan WHERE organization_id=? AND kode IS NOT NULL").get(r.organization_id) as any).c) + 1;
        urut.set(r.organization_id, n);
        isiKode.run(`KRY-${String(n).padStart(4, '0')}`, r.id);
      }
      database.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_karyawan_org_kode ON karyawan(organization_id, kode)');
      // izin.jenis: CHECK lama hanya izin/cuti. Tidak ada tabel yang merujuk izin, jadi aman dibangun ulang.
      const ddl = (database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='izin'").get() as any)?.sql || '';
      if (!ddl.includes("'sakit'")) {
        database.exec(`
          CREATE TABLE izin_baru (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL REFERENCES organizations(id),
            karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
            jenis TEXT NOT NULL CHECK (jenis IN ('izin','cuti','sakit')),
            mulai TEXT NOT NULL,
            selesai TEXT NOT NULL,
            alasan TEXT NOT NULL,
            lampiran_berkas TEXT,
            lampiran_nama TEXT,
            lampiran_tipe TEXT,
            status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','disetujui','ditolak')),
            catatan_putusan TEXT,
            diputus_oleh TEXT,
            diputus_at TEXT,
            created_at TEXT NOT NULL
          );
          INSERT INTO izin_baru (id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,created_at)
            SELECT id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,created_at FROM izin;
          DROP TABLE izin;
          ALTER TABLE izin_baru RENAME TO izin;
        `);
      }
      database.exec(`
        CREATE INDEX IF NOT EXISTS idx_izin_org_status ON izin(organization_id, status);
        CREATE INDEX IF NOT EXISTS idx_izin_karyawan ON izin(karyawan_id, mulai);
        CREATE TABLE IF NOT EXISTS tugas (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          divisi_id TEXT,
          judul TEXT NOT NULL,
          deskripsi TEXT,
          prioritas TEXT NOT NULL DEFAULT 'sedang' CHECK (prioritas IN ('rendah','sedang','tinggi')),
          deadline TEXT,
          status TEXT NOT NULL DEFAULT 'tersedia' CHECK (status IN ('tersedia','dikerjakan','selesai','batal')),
          karyawan_id TEXT REFERENCES karyawan(id),
          progres INTEGER NOT NULL DEFAULT 0,
          dibuat_oleh TEXT,
          diambil_at TEXT,
          selesai_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_tugas_org_status ON tugas(organization_id, status);
        CREATE TABLE IF NOT EXISTS tugas_update (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          tugas_id TEXT NOT NULL REFERENCES tugas(id),
          karyawan_id TEXT REFERENCES karyawan(id),
          progres INTEGER NOT NULL,
          catatan TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tugas_update_tugas ON tugas_update(tugas_id, created_at);
        CREATE TABLE IF NOT EXISTS pinjaman (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          jenis TEXT NOT NULL DEFAULT 'pinjaman' CHECK (jenis IN ('pinjaman','kasbon')),
          nominal INTEGER NOT NULL,
          tenor_bulan INTEGER NOT NULL DEFAULT 1,
          keterangan TEXT,
          status TEXT NOT NULL DEFAULT 'diajukan' CHECK (status IN ('diajukan','disetujui','ditolak','lunas')),
          catatan_putusan TEXT,
          diputus_oleh TEXT,
          diputus_at TEXT,
          lunas_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pinjaman_org_status ON pinjaman(organization_id, status);
      `);
    },
  },
  {
    version: 33,
    name: 'admin-no-hp',
    /**
     * platform_admins.phone   No. HP (WhatsApp) akun dashboard /admin — dipakai "Lupa kata
     *                         sandi" di /admin/login. Pembalikan: scripts/rollback-v33.mjs.
     */
    up(database) {
      if (!database.prepare('PRAGMA table_info(platform_admins)').all().some((c: any) => c.name === 'phone')) {
        database.exec('ALTER TABLE platform_admins ADD COLUMN phone TEXT');
      }
    },
  },
  {
    version: 34,
    name: 'kantor-template-singkatan',
    /**
     *   organizations.singkatan          nama pendek (mis. "PCS") untuk tempat sempit; dokumen
     *                                    resmi tetap memakai nama lengkap
     *   organizations.zona               zona waktu perusahaan (acuan dokumen & cadangan bila
     *                                    kantor belum diisi) — diisi dari kantor pertamanya
     *   organizations.notif_absen_aktif  saklar WhatsApp setelah absen (1 = seperti sebelumnya)
     *   organizations.template_absen     template pesan absen; NULL = template bawaan
     *   karyawan.kantor_id               kantor penempatan → zona absen "Lapangan"
     *   absen_notif_log                  status kirim WhatsApp setelah absen (berhasil/gagal)
     * Pembalikan: scripts/rollback-v34.mjs.
     */
    up(database) {
      if (!hasColumn(database, 'organizations', 'singkatan')) database.exec('ALTER TABLE organizations ADD COLUMN singkatan TEXT');
      if (!hasColumn(database, 'organizations', 'zona')) {
        database.exec("ALTER TABLE organizations ADD COLUMN zona TEXT NOT NULL DEFAULT 'Asia/Jakarta'");
        database.exec(`UPDATE organizations SET zona = COALESCE((SELECT k.zona FROM kantor_lokasi k WHERE k.organization_id=organizations.id ORDER BY k.created_at LIMIT 1), 'Asia/Jakarta')`);
      }
      if (!hasColumn(database, 'organizations', 'notif_absen_aktif')) database.exec('ALTER TABLE organizations ADD COLUMN notif_absen_aktif INTEGER NOT NULL DEFAULT 1');
      if (!hasColumn(database, 'organizations', 'template_absen')) database.exec('ALTER TABLE organizations ADD COLUMN template_absen TEXT');
      if (!hasColumn(database, 'karyawan', 'kantor_id')) database.exec('ALTER TABLE karyawan ADD COLUMN kantor_id TEXT');
      database.exec(`
        CREATE TABLE IF NOT EXISTS absen_notif_log (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          karyawan_id TEXT NOT NULL,
          absensi_id TEXT,
          jenis TEXT NOT NULL,
          nomor TEXT,
          status TEXT NOT NULL CHECK (status IN ('terkirim','simulasi','gagal','dilewati')),
          keterangan TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_absen_notif_log_org ON absen_notif_log(organization_id, created_at);
      `);
    },
  },
  {
    version: 35,
    name: 'dokumen-karyawan',
    /**
     *   karyawan.ktp_berkas / npwp_berkas   foto KTP & NPWP yang diunggah karyawan sendiri di
     *                                       staff.invoiceku.test; berkasnya di data/dokumen-karyawan
     *                                       (tidak ikut cadangan DB). Pembalikan: scripts/rollback-v35.mjs.
     */
    up(database) {
      if (!hasColumn(database, 'karyawan', 'ktp_berkas')) database.exec('ALTER TABLE karyawan ADD COLUMN ktp_berkas TEXT');
      if (!hasColumn(database, 'karyawan', 'npwp_berkas')) database.exec('ALTER TABLE karyawan ADD COLUMN npwp_berkas TEXT');
    },
  },
  {
    version: 36,
    name: 'siaran-wa',
    /**
     *   wa_template          template pesan WhatsApp di dashboard admin (super admin utama & Owner)
     *   wa_siaran            satu kali kirim ke semua karyawan / satu perusahaan (organization_id
     *                        NULL = semua perusahaan) beserta hitungan terkirim & gagal
     *   wa_siaran_penerima   hasil per karyawan. Tanpa foreign key: riwayat tetap utuh walau
     *                        karyawan / perusahaannya dihapus. Pembalikan: scripts/rollback-v36.mjs.
     */
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS wa_template (
          id TEXT PRIMARY KEY, nama TEXT NOT NULL, isi TEXT NOT NULL, dibuat_oleh TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS wa_siaran (
          id TEXT PRIMARY KEY, template_id TEXT, isi TEXT NOT NULL, organization_id TEXT, sasaran TEXT NOT NULL,
          total INTEGER NOT NULL DEFAULT 0, terkirim INTEGER NOT NULL DEFAULT 0, gagal INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'berjalan', oleh TEXT, oleh_nama TEXT, created_at TEXT NOT NULL, selesai_at TEXT
        );
        CREATE TABLE IF NOT EXISTS wa_siaran_penerima (
          siaran_id TEXT NOT NULL, karyawan_id TEXT NOT NULL, organization_id TEXT, nama TEXT, nomor TEXT,
          status TEXT NOT NULL DEFAULT 'antre', keterangan TEXT, dikirim_at TEXT,
          PRIMARY KEY (siaran_id, karyawan_id)
        );
        CREATE INDEX IF NOT EXISTS idx_wa_siaran_waktu ON wa_siaran(created_at);
      `);
    },
  },
  {
    version: 37,
    name: 'gaji-bulanan',
    /**
     *   gaji_bulanan   daftar gaji per karyawan per bulan (YYYY-MM), dibuat otomatis dari gaji di
     *                  data karyawan. Nama/jabatan/rekening/gaji disalin (snapshot) supaya bulan
     *                  yang sudah lewat tidak ikut berubah. Tanpa foreign key: riwayat tetap ada
     *                  walau karyawannya dihapus. Pembalikan: scripts/rollback-v37.mjs.
     */
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS gaji_bulanan (
          id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, karyawan_id TEXT NOT NULL, bulan TEXT NOT NULL,
          nama TEXT NOT NULL, jabatan TEXT, bank_nama TEXT, bank_nomor TEXT, gaji INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'belum', dibayar_at TEXT, dibayar_oleh TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          UNIQUE (karyawan_id, bulan)
        );
        CREATE INDEX IF NOT EXISTS idx_gaji_bulanan_org ON gaji_bulanan(organization_id, bulan);
      `);
    },
  },
  {
    version: 38,
    name: 'komponen-gaji',
    /**
     *   gaji_bulanan.bonus/lembur/potongan/cicilan   komponen yang diisi manual per baris (rupiah).
     *                  Generate & perubahan gaji pokok TIDAK menyentuh kolom ini.
     *                  Diterima = gaji + bonus + lembur − potongan − cicilan.
     *   gaji_log       riwayat perubahan gaji pokok: siapa, kapan, nilai lama/baru, periode
     *                  gaji bulanan yang ikut berubah (JSON).
     *   organizations.pendaftaran_draf   isian /mulai yang disimpan bertahap (JSON), dihapus saat selesai.
     * Aman dijalankan ulang (cek kolom/tabel). Pembalikan: scripts/rollback-v38.mjs.
     */
    up(database) {
      for (const kolom of ['bonus', 'lembur', 'potongan', 'cicilan']) {
        if (!hasColumn(database, 'gaji_bulanan', kolom)) database.exec(`ALTER TABLE gaji_bulanan ADD COLUMN ${kolom} INTEGER NOT NULL DEFAULT 0`);
      }
      if (!hasColumn(database, 'organizations', 'pendaftaran_draf')) database.exec('ALTER TABLE organizations ADD COLUMN pendaftaran_draf TEXT');
      database.exec(`
        CREATE TABLE IF NOT EXISTS gaji_log (
          id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, karyawan_id TEXT NOT NULL, nama TEXT,
          oleh TEXT, oleh_nama TEXT, sumber TEXT NOT NULL, gaji_lama INTEGER, gaji_baru INTEGER,
          periode TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gaji_log_org ON gaji_log(organization_id, created_at);
      `);
    },
  },

  {
    version: 39,
    name: 'peran-tiket-cicilan-tunjangan',
    /**
     * - peran_log: jejak setiap perubahan peran pengguna (siapa, siapa diubah, lama → baru, kapan).
     * - tiket (TKT-YYYYMM-0001 per bulan per perusahaan) + tugas.tiket_id.
     * - pinjaman_cicilan: cicilan otomatis saat pinjaman disetujui; terhubung ke gaji bulanan.
     * - tunjangan di data karyawan & gaji bulanan; gaji_log.komponen (gaji / tunjangan).
     * Semua dibungkus pengecekan — aman dijalankan berulang. Rollback: scripts/rollback-v39.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'karyawan', 'tunjangan')) database.exec('ALTER TABLE karyawan ADD COLUMN tunjangan INTEGER NOT NULL DEFAULT 0');
      if (!hasColumn(database, 'gaji_bulanan', 'tunjangan')) database.exec('ALTER TABLE gaji_bulanan ADD COLUMN tunjangan INTEGER NOT NULL DEFAULT 0');
      if (!hasColumn(database, 'gaji_log', 'komponen')) database.exec("ALTER TABLE gaji_log ADD COLUMN komponen TEXT NOT NULL DEFAULT 'gaji'");
      if (!hasColumn(database, 'tugas', 'tiket_id')) database.exec('ALTER TABLE tugas ADD COLUMN tiket_id TEXT');
      database.exec(`
        CREATE TABLE IF NOT EXISTS peran_log (
          id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT NOT NULL, user_nama TEXT, user_email TEXT,
          oleh TEXT, oleh_nama TEXT, sumber TEXT NOT NULL, peran_lama TEXT, peran_baru TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_peran_log_org ON peran_log(organization_id, created_at);
        CREATE TABLE IF NOT EXISTS tiket (
          id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, nomor TEXT NOT NULL, judul TEXT NOT NULL,
          customer_id TEXT, deskripsi TEXT, prioritas TEXT NOT NULL DEFAULT 'sedang', status TEXT NOT NULL DEFAULT 'terbuka',
          dibuat_oleh TEXT, dibuat_nama TEXT, created_at TEXT NOT NULL, updated_at TEXT, selesai_at TEXT,
          UNIQUE (organization_id, nomor)
        );
        CREATE INDEX IF NOT EXISTS idx_tiket_org ON tiket(organization_id, status, created_at);
        CREATE INDEX IF NOT EXISTS idx_tugas_tiket ON tugas(tiket_id);
        CREATE TABLE IF NOT EXISTS pinjaman_cicilan (
          id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, pinjaman_id TEXT NOT NULL, karyawan_id TEXT NOT NULL,
          urutan INTEGER NOT NULL, jumlah INTEGER NOT NULL, bulan TEXT NOT NULL, nominal INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'belum', gaji_id TEXT, lunas_at TEXT, created_at TEXT NOT NULL, updated_at TEXT,
          UNIQUE (pinjaman_id, urutan)
        );
        CREATE INDEX IF NOT EXISTS idx_cicilan_karyawan ON pinjaman_cicilan(karyawan_id, bulan);
      `);
    },
  },

  {
    version: 40,
    name: 'bayar-cicilan',
    /**
     * Alur pembayaran cicilan: metode per pinjaman (potong_gaji bawaan / transfer), rekening
     * penerima cicilan per perusahaan, bukti transfer per cicilan (berkas di data/bukti-cicilan,
     * nama acak), dan log setiap perubahan status cicilan. Status cicilan baru: 'menunggu'.
     * Semua dibungkus pengecekan — aman dijalankan berulang. Rollback: scripts/rollback-v40.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'pinjaman', 'metode_bayar')) database.exec("ALTER TABLE pinjaman ADD COLUMN metode_bayar TEXT NOT NULL DEFAULT 'potong_gaji'");
      if (!hasColumn(database, 'organizations', 'rekening_cicilan_id')) database.exec('ALTER TABLE organizations ADD COLUMN rekening_cicilan_id TEXT');
      for (const [kolom, tipe] of [['bukti_berkas', 'TEXT'], ['bukti_tipe', 'TEXT'], ['bukti_tanggal', 'TEXT'], ['bukti_catatan', 'TEXT'], ['bukti_at', 'TEXT'],
        ['alasan_tolak', 'TEXT'], ['diverifikasi_oleh', 'TEXT'], ['diverifikasi_at', 'TEXT']] as const) {
        if (!hasColumn(database, 'pinjaman_cicilan', kolom)) database.exec(`ALTER TABLE pinjaman_cicilan ADD COLUMN ${kolom} ${tipe}`);
      }
      database.exec(`
        CREATE TABLE IF NOT EXISTS cicilan_log (
          id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, cicilan_id TEXT NOT NULL, pinjaman_id TEXT NOT NULL,
          oleh TEXT, oleh_nama TEXT, status_lama TEXT, status_baru TEXT NOT NULL, alasan TEXT, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cicilan_log ON cicilan_log(pinjaman_id, created_at);
      `);
    },
  },

  {
    version: 41,
    name: 'template-wa-otomatis',
    /**
     * Template pesan WhatsApp otomatis per perusahaan (absen masuk/pulang, ulang tahun, persetujuan,
     * info login, invoice berulang), diatur Owner di dashboard admin. Baris yang belum ada = template
     * bawaan. Template absen lama (organizations.template_absen / notif_absen_aktif) disalin ke
     * absen_masuk & absen_pulang supaya isinya tidak berubah. wa_otomatis_log mencegah ucapan
     * ulang tahun terkirim dua kali (kunci unik per karyawan per tahun).
     * Aman dijalankan berulang. Rollback: scripts/rollback-v41.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS wa_template_otomatis (
          organization_id TEXT NOT NULL, jenis TEXT NOT NULL, isi TEXT, aktif INTEGER NOT NULL DEFAULT 1,
          diubah_oleh TEXT, diubah_nama TEXT, diubah_at TEXT,
          PRIMARY KEY (organization_id, jenis)
        );
        CREATE TABLE IF NOT EXISTS wa_otomatis_log (
          id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, karyawan_id TEXT, jenis TEXT NOT NULL, kunci TEXT NOT NULL UNIQUE,
          nomor TEXT, status TEXT NOT NULL, keterangan TEXT, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_wa_otomatis_log ON wa_otomatis_log(organization_id, created_at);
      `);
      if (hasColumn(database, 'organizations', 'template_absen')) {
        const salin = database.prepare(`INSERT OR IGNORE INTO wa_template_otomatis (organization_id, jenis, isi, aktif, diubah_nama, diubah_at)
          VALUES (?, ?, ?, ?, 'Migrasi template absen lama', ?)`);
        for (const o of database.prepare('SELECT id, template_absen, notif_absen_aktif FROM organizations').all() as any[]) {
          if (!o.template_absen && o.notif_absen_aktif !== 0) continue;
          for (const jenis of ['absen_masuk', 'absen_pulang']) salin.run(o.id, jenis, o.template_absen || null, o.notif_absen_aktif === 0 ? 0 : 1, new Date().toISOString());
        }
      }
    },
  },

  {
    version: 42,
    name: 'tugas-lintas-moota-uji',
    /**
     * - tugas.lintas: tugas lintas perusahaan (dibuat super admin platform di mode "Semua perusahaan").
     * - bank_mutations.nomor_rekening: nomor rekening dari Moota, untuk penanda "rekening belum
     *   terdaftar" bila tidak cocok dengan rekening perusahaan.
     * - organizations.moota_terakhir_isi / moota_tolak_terakhir: ringkasan webhook terakhir yang
     *   diterima / ditolak (tombol "Uji koneksi"). Tidak pernah berisi secret.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v42.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'tugas', 'lintas')) database.exec('ALTER TABLE tugas ADD COLUMN lintas INTEGER NOT NULL DEFAULT 0');
      if (!hasColumn(database, 'bank_mutations', 'nomor_rekening')) database.exec('ALTER TABLE bank_mutations ADD COLUMN nomor_rekening TEXT');
      if (!hasColumn(database, 'organizations', 'moota_terakhir_isi')) database.exec('ALTER TABLE organizations ADD COLUMN moota_terakhir_isi TEXT');
      if (!hasColumn(database, 'organizations', 'moota_tolak_terakhir')) database.exec('ALTER TABLE organizations ADD COLUMN moota_tolak_terakhir TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_tugas_lintas ON tugas(lintas)');
    },
  },

  {
    version: 43,
    name: 'hapus-dokumen-kirim-sekali',
    /**
     * - deleted_by pada quotes / invoices / payments / credits: siapa yang menghapus (lunak);
     *   kapan sudah ada di deleted_at.
     * - form_kirim: token sekali pakai per form dokumen — kiriman kedua dengan token yang sama
     *   tidak membuat dokumen baru.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v43.mjs.
     */
    up: (database) => {
      for (const t of ['quotes', 'invoices', 'payments', 'credits']) {
        if (!hasColumn(database, t, 'deleted_by')) database.exec(`ALTER TABLE ${t} ADD COLUMN deleted_by TEXT`);
      }
      database.exec(`
        CREATE TABLE IF NOT EXISTS form_kirim (
          token TEXT PRIMARY KEY, organization_id TEXT NOT NULL, jenis TEXT NOT NULL, dokumen_id TEXT, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_form_kirim_waktu ON form_kirim(created_at);
      `);
    },
  },

  {
    version: 44,
    name: 'kuota-cuti-perusahaan-absen-tanpa-lokasi',
    /**
     * - Kuota cuti diatur per PERUSAHAAN, tidak lagi per karyawan:
     *     organizations.cuti_tahunan  hari per tahun kalender, bawaan 20
     *     organizations.cuti_menikah  bawaan 5
     *     organizations.cuti_sakit / cuti_izin   NULL = tanpa batas (perilaku sebelumnya)
     *   Kolom lama organizations.kuota_cuti_tahunan dan karyawan.kuota_cuti dibiarkan (untuk
     *   rollback) tetapi tidak dibaca lagi. Semua perusahaan yang ada mendapat 20 & 5 hari.
     * - izin.jenis: tambah 'menikah' (tabel dibangun ulang; tidak ada tabel yang merujuk izin).
     * - absensi.masuk_akurasi_rendah / pulang_akurasi_rendah: akurasi GPS lebih besar daripada
     *   radius kantor terdekat — absen tetap diterima, ditandai untuk diperiksa admin.
     * - absen_pengajuan: absen tanpa lokasi (GPS gagal) yang menunggu persetujuan; baru masuk
     *   ke absensi setelah disetujui.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v44.mjs.
     */
    up: (database) => {
      const kolomBaru = !hasColumn(database, 'organizations', 'cuti_tahunan');
      if (kolomBaru) database.exec('ALTER TABLE organizations ADD COLUMN cuti_tahunan INTEGER NOT NULL DEFAULT 20');
      if (!hasColumn(database, 'organizations', 'cuti_menikah')) database.exec('ALTER TABLE organizations ADD COLUMN cuti_menikah INTEGER NOT NULL DEFAULT 5');
      if (!hasColumn(database, 'organizations', 'cuti_sakit')) database.exec('ALTER TABLE organizations ADD COLUMN cuti_sakit INTEGER');
      if (!hasColumn(database, 'organizations', 'cuti_izin')) database.exec('ALTER TABLE organizations ADD COLUMN cuti_izin INTEGER');
      const jumlahOrg = (database.prepare('SELECT count(*) c FROM organizations').get() as any).c as number;
      if (kolomBaru) {
        const beda = hasColumn(database, 'organizations', 'kuota_cuti_tahunan')
          ? database.prepare('SELECT name, kuota_cuti_tahunan k FROM organizations WHERE kuota_cuti_tahunan <> 20').all() as any[] : [];
        const pribadi = hasColumn(database, 'karyawan', 'kuota_cuti')
          ? (database.prepare('SELECT count(*) c FROM karyawan WHERE kuota_cuti IS NOT NULL').get() as any).c : 0;
        console.log(`[invoiceku] kuota cuti: ${jumlahOrg} perusahaan diperbarui (cuti tahunan 20 hari, cuti menikah 5 hari, sakit & izin tanpa batas)`);
        for (const o of beda) console.log(`[invoiceku]   ${o.name}: cuti tahunan ${o.k} → 20 hari`);
        if (pribadi) console.log(`[invoiceku]   ${pribadi} karyawan punya kuota pribadi — tidak dipakai lagi, mengikuti kuota perusahaan`);
      } else {
        console.log('[invoiceku] kuota cuti: kolom perusahaan sudah ada — 0 perusahaan diperbarui');
      }

      const ddl = (database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='izin'").get() as any)?.sql || '';
      if (!ddl.includes("'menikah'")) {
        database.exec(`
          CREATE TABLE izin_baru (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL REFERENCES organizations(id),
            karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
            jenis TEXT NOT NULL CHECK (jenis IN ('izin','cuti','sakit','menikah')),
            mulai TEXT NOT NULL,
            selesai TEXT NOT NULL,
            alasan TEXT NOT NULL,
            lampiran_berkas TEXT,
            lampiran_nama TEXT,
            lampiran_tipe TEXT,
            status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','disetujui','ditolak')),
            catatan_putusan TEXT,
            diputus_oleh TEXT,
            diputus_at TEXT,
            created_at TEXT NOT NULL
          );
          INSERT INTO izin_baru (id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,created_at)
            SELECT id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,created_at FROM izin;
          DROP TABLE izin;
          ALTER TABLE izin_baru RENAME TO izin;
        `);
      }
      database.exec(`
        CREATE INDEX IF NOT EXISTS idx_izin_org_status ON izin(organization_id, status);
        CREATE INDEX IF NOT EXISTS idx_izin_karyawan ON izin(karyawan_id, mulai);
      `);

      if (!hasColumn(database, 'absensi', 'masuk_akurasi_rendah')) database.exec('ALTER TABLE absensi ADD COLUMN masuk_akurasi_rendah INTEGER NOT NULL DEFAULT 0');
      if (!hasColumn(database, 'absensi', 'pulang_akurasi_rendah')) database.exec('ALTER TABLE absensi ADD COLUMN pulang_akurasi_rendah INTEGER NOT NULL DEFAULT 0');
      database.exec(`
        CREATE TABLE IF NOT EXISTS absen_pengajuan (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          tanggal TEXT NOT NULL,
          aksi TEXT NOT NULL CHECK (aksi IN ('masuk','pulang')),
          waktu TEXT NOT NULL,
          zona TEXT NOT NULL,
          keterangan TEXT NOT NULL,
          sebab TEXT,
          lat REAL, lng REAL, akurasi REAL,
          status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','disetujui','ditolak')),
          catatan_putusan TEXT,
          diputus_oleh TEXT,
          diputus_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_absen_pengajuan_org ON absen_pengajuan(organization_id, status);
        CREATE INDEX IF NOT EXISTS idx_absen_pengajuan_karyawan ON absen_pengajuan(karyawan_id, tanggal);
      `);
    },
  },

  {
    version: 45,
    name: 'nomor-invoice-berlanjut-jumlah-set',
    /**
     * - invoices.nomor_lama: nomor sebelum penomoran ulang (skrip penomoran ulang, tidak disertakan di salinan demo).
     *   Tidak pernah dihapus; tampil sebagai "Nomor sebelumnya" di detail invoice.
     * - organizations.invoice_digit (NULL = 5) & invoice_berlanjut (1 = urutan invoice tidak
     *   kembali ke awal setiap tahun; pencacahnya document_counters period '*'). Hanya diubah
     *   untuk perusahaan yang dirapikan penomorannya — perusahaan lain tetap seperti semula.
     * - invoices.jumlah_set (bawaan 1; invoice "2 set" lama menjadi 2) menggantikan dua_set
     *   (dua_set tetap diisi untuk rollback).
     * - invoices.rumus_set: 'semua' = rumus lama (barang + jasa dikali set, nilai tersimpan tidak
     *   dihitung ulang), 'barang' = rumus baru (barang × set + jasa) untuk invoice yang dibuat /
     *   diedit sejak v45. Hanya menentukan baris ringkasan yang ditampilkan.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v45.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'invoices', 'nomor_lama')) database.exec('ALTER TABLE invoices ADD COLUMN nomor_lama TEXT');
      if (!hasColumn(database, 'organizations', 'invoice_digit')) database.exec('ALTER TABLE organizations ADD COLUMN invoice_digit INTEGER');
      if (!hasColumn(database, 'organizations', 'invoice_berlanjut')) database.exec('ALTER TABLE organizations ADD COLUMN invoice_berlanjut INTEGER NOT NULL DEFAULT 0');
      if (!hasColumn(database, 'invoices', 'jumlah_set')) {
        database.exec('ALTER TABLE invoices ADD COLUMN jumlah_set INTEGER NOT NULL DEFAULT 1');
        database.exec('UPDATE invoices SET jumlah_set=2 WHERE dua_set=1');
      }
      if (!hasColumn(database, 'invoices', 'rumus_set')) database.exec("ALTER TABLE invoices ADD COLUMN rumus_set TEXT NOT NULL DEFAULT 'semua'");
    },
  },

  {
    version: 46,
    name: 'lokasi-invoice-aktivitas-tugas-bonus',
    /**
     * - invoices.lokasi (opsional, teks bebas ≤ 60) & organizations.lokasi_bawaan: baris
     *   Tanggal Tagihan | Lokasi | Jatuh Tempo di invoice. Invoice lama dibiarkan kosong.
     * - aktivitas_tugas: entri aktivitas otomatis dari tugas — 'ambil' saat tugas diambil,
     *   'lanjutan' setiap absen masuk selama tugas masih dikerjakan. Satu entri per karyawan
     *   per tanggal per tugas; catatan boleh diisi karyawan. Aktivitas teks harian tetap di tabel
     *   aktivitas (keputusan pemilik 19/11/2026).
     * - organizations.bonus_aktivitas_harian (Rp/hari, bawaan 0) + bonus_aktivitas_log (siapa,
     *   kapan, lama, baru): menggantikan karyawan.bonus_aktivitas (tidak dibaca lagi).
     * - bonus_aktivitas_hari: bonus yang tercatat per karyawan per tanggal (absen masuk +
     *   minimal satu aktivitas), nominal dibekukan saat tercatat; status 'dapat' / 'batal'.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v46.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'invoices', 'lokasi')) database.exec('ALTER TABLE invoices ADD COLUMN lokasi TEXT');
      if (!hasColumn(database, 'organizations', 'lokasi_bawaan')) database.exec('ALTER TABLE organizations ADD COLUMN lokasi_bawaan TEXT');
      if (!hasColumn(database, 'organizations', 'bonus_aktivitas_harian')) database.exec('ALTER TABLE organizations ADD COLUMN bonus_aktivitas_harian INTEGER NOT NULL DEFAULT 0');
      database.exec(`
        CREATE TABLE IF NOT EXISTS aktivitas_tugas (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          tanggal TEXT NOT NULL,
          tugas_id TEXT NOT NULL,
          jenis TEXT NOT NULL CHECK (jenis IN ('ambil','lanjutan')),
          catatan TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT,
          UNIQUE (karyawan_id, tanggal, tugas_id)
        );
        CREATE INDEX IF NOT EXISTS idx_aktivitas_tugas_tugas ON aktivitas_tugas(tugas_id, tanggal);
        CREATE TABLE IF NOT EXISTS bonus_aktivitas_hari (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          tanggal TEXT NOT NULL,
          nominal INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('dapat','batal')),
          keterangan TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT,
          UNIQUE (karyawan_id, tanggal)
        );
        CREATE INDEX IF NOT EXISTS idx_bonus_aktivitas_org ON bonus_aktivitas_hari(organization_id, tanggal);
        CREATE TABLE IF NOT EXISTS bonus_aktivitas_log (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          oleh TEXT, oleh_nama TEXT,
          nilai_lama INTEGER NOT NULL, nilai_baru INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bonus_aktivitas_log ON bonus_aktivitas_log(organization_id, created_at);
      `);
    },
  },

  {
    version: 47,
    name: 'log-login-api-v1',
    /**
     * - login_log: setiap login berhasil / gagal di invoiceku.test, staff.invoiceku.test, dan dashboard admin
     *   (waktu, akun, peran, jabatan, perusahaan, kantor & zonanya, hasil, IP, user agent,
     *   subdomain). Dipangkas otomatis setelah 180 hari (scheduler).
     * - api_key: kunci API read-only /api/v1 — HANYA hash SHA-256 yang disimpan (kunci asli
     *   ditampilkan sekali saat dibuat). organization_id NULL = lintas perusahaan (hanya super
     *   admin utama). Bisa dicabut (dicabut_at).
     * - api_log: setiap pemanggilan API (waktu, nama kunci, endpoint, jumlah baris, status) —
     *   tidak pernah berisi nilai kunci. Dipangkas setelah 180 hari.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v47.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS login_log (
          id TEXT PRIMARY KEY,
          waktu TEXT NOT NULL,
          user_id TEXT, nama TEXT, email TEXT,
          role TEXT, jabatan TEXT,
          organization_id TEXT, perusahaan TEXT,
          kantor TEXT, zona TEXT,
          hasil TEXT NOT NULL CHECK (hasil IN ('berhasil','gagal')),
          alasan TEXT,
          ip TEXT, user_agent TEXT, subdomain TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_login_log_waktu ON login_log(waktu);
        CREATE INDEX IF NOT EXISTS idx_login_log_org ON login_log(organization_id, waktu);
        CREATE TABLE IF NOT EXISTS api_key (
          id TEXT PRIMARY KEY,
          nama TEXT NOT NULL,
          hash TEXT NOT NULL UNIQUE,
          awalan TEXT NOT NULL,
          organization_id TEXT,
          dibuat_oleh TEXT, dibuat_nama TEXT,
          created_at TEXT NOT NULL,
          terakhir_dipakai TEXT,
          dicabut_at TEXT, dicabut_oleh TEXT
        );
        CREATE TABLE IF NOT EXISTS api_log (
          id TEXT PRIMARY KEY,
          waktu TEXT NOT NULL,
          key_id TEXT, key_nama TEXT,
          endpoint TEXT NOT NULL, query TEXT,
          baris INTEGER NOT NULL DEFAULT 0,
          status INTEGER NOT NULL,
          ip TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_api_log_waktu ON api_log(waktu);
      `);
    },
  },

  {
    version: 48,
    name: 'persetujuan-cuti-akses-permukaan',
    /**
     * Cuti:
     * - izin.jenis: tambah 'kedukaan' (cuti luar biasa, tanpa batas hari). Kategori 'izin' DIHAPUS
     *   dari pilihan; nilai lama tetap sah di CHECK supaya catatan lama bisa dibaca.
     * - izin.status: tambah 'dibatalkan' (pengajuan tidak lagi dihapus permanen).
     * - izin.bentrok: JSON penugasan yang bentrok dengan rentang cuti saat diajukan.
     *   (tabel dibangun ulang; tidak ada tabel lain yang merujuk izin)
     * - izin_riwayat: setiap kejadian (diajukan, disetujui, ditolak, dibatalkan): siapa, kapan, alasan.
     * - penyetuju_cuti: pemetaan pengguna → perusahaan yang boleh ia setujui cutinya. organization_id
     *   '*' = semua perusahaan; mode 'kecualikan' mengecualikan satu perusahaan dari '*'.
     *   Diatur super admin platform di /admin/akses — tidak ada email yang ditulis di kode.
     * - Cuti menikah 5 → 3 hari untuk perusahaan yang masih memakai bawaan 5 (dicatat di audit);
     *   perusahaan baru mendapat 3 lewat trigger (kolom lama berdefault 5).
     * - Pengajuan berkategori 'izin' yang masih aktif ditandai 'dibatalkan' (tidak dihapus);
     *   kuota yang terpakai otomatis kembali karena saldo tidak menghitung yang dibatalkan.
     *   Setiap pembatalan dicatat di izin_riwayat dan audit_events.
     * Akses permukaan:
     * - akses_permukaan: akun invoiceku.test yang boleh berpindah antara invoiceku.test, staff.invoiceku.test, dan
     *   /admin tanpa logout, ditautkan ke akun /admin-nya. Hanya memudahkan perpindahan — hak di
     *   tiap permukaan tetap mengikuti peran akun itu di sana.
     * - permukaan_token: token serah-terima sekali pakai (hanya hash SHA-256, berlaku 60 detik).
     * Aman dijalankan berulang. Rollback: scripts/rollback-v48.mjs.
     */
    up: (database) => {
      const ddl = (database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='izin'").get() as any)?.sql || '';
      if (!ddl.includes("'kedukaan'")) {
        database.exec(`
          CREATE TABLE izin_baru (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL REFERENCES organizations(id),
            karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
            jenis TEXT NOT NULL CHECK (jenis IN ('izin','cuti','sakit','menikah','kedukaan')),
            mulai TEXT NOT NULL,
            selesai TEXT NOT NULL,
            alasan TEXT NOT NULL,
            lampiran_berkas TEXT,
            lampiran_nama TEXT,
            lampiran_tipe TEXT,
            status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','disetujui','ditolak','dibatalkan')),
            catatan_putusan TEXT,
            diputus_oleh TEXT,
            diputus_at TEXT,
            bentrok TEXT,
            created_at TEXT NOT NULL
          );
          INSERT INTO izin_baru (id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,created_at)
            SELECT id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,created_at FROM izin;
          DROP TABLE izin;
          ALTER TABLE izin_baru RENAME TO izin;
        `);
      }
      database.exec(`
        CREATE INDEX IF NOT EXISTS idx_izin_org_status ON izin(organization_id, status);
        CREATE INDEX IF NOT EXISTS idx_izin_karyawan ON izin(karyawan_id, mulai);
        CREATE TABLE IF NOT EXISTS izin_riwayat (
          id TEXT PRIMARY KEY,
          izin_id TEXT NOT NULL,
          organization_id TEXT NOT NULL,
          aksi TEXT NOT NULL CHECK (aksi IN ('diajukan','disetujui','ditolak','dibatalkan')),
          oleh_jenis TEXT NOT NULL CHECK (oleh_jenis IN ('karyawan','pengguna','platform','sistem')),
          oleh_id TEXT,
          oleh_nama TEXT,
          alasan TEXT,
          bentrok TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_izin_riwayat ON izin_riwayat(izin_id, created_at);
        CREATE TABLE IF NOT EXISTS penyetuju_cuti (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          organization_id TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'izinkan' CHECK (mode IN ('izinkan','kecualikan')),
          dibuat_oleh TEXT,
          created_at TEXT NOT NULL,
          UNIQUE (user_id, organization_id)
        );
        CREATE TABLE IF NOT EXISTS akses_permukaan (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          platform_admin_id TEXT REFERENCES platform_admins(id) ON DELETE SET NULL,
          boleh_invoiceku INTEGER NOT NULL DEFAULT 1,
          boleh_staff INTEGER NOT NULL DEFAULT 1,
          boleh_admin INTEGER NOT NULL DEFAULT 1,
          diubah_oleh TEXT,
          diubah_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS permukaan_token (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          tujuan TEXT NOT NULL CHECK (tujuan IN ('invoiceku','staff','admin')),
          expires_at TEXT NOT NULL,
          dipakai_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS trg_cuti_menikah_bawaan AFTER INSERT ON organizations
          WHEN NEW.cuti_menikah = 5
          BEGIN UPDATE organizations SET cuti_menikah = 3 WHERE id = NEW.id; END;
      `);

      const stempel = new Date().toISOString();
      const idBaru = (awalan: string) => `${awalan}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;

      // Cuti menikah 5 → 3 (hanya yang masih bawaan 5); idempoten karena syaratnya = 5.
      const nikah = database.prepare('SELECT id FROM organizations WHERE cuti_menikah=5').all() as { id: string }[];
      for (const o of nikah) {
        database.prepare('UPDATE organizations SET cuti_menikah=3 WHERE id=?').run(o.id);
        database.prepare('INSERT INTO audit_events (id,organization_id,actor_id,entity_type,entity_id,action,payload,created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(idBaru('aud'), o.id, 'migrasi:v48', 'organization', o.id, 'kuota_cuti', JSON.stringify({ menikah: { dari: 5, ke: 3 } }), stempel);
      }
      console.log(`[invoiceku] cuti menikah 5 → 3 hari: ${nikah.length} perusahaan`);

      // Kategori Izin dihapus: tandai dibatalkan + catat pengembalian kuota. Idempoten (status<>'dibatalkan').
      const izinLama = database.prepare("SELECT id, organization_id, karyawan_id, status, mulai, selesai FROM izin WHERE jenis='izin' AND status<>'dibatalkan'").all() as any[];
      for (const r of izinLama) {
        const hari = Math.round((Date.parse(r.selesai) - Date.parse(r.mulai)) / 864e5) + 1;
        const kembali = r.status === 'disetujui' ? hari : 0;
        const alasan = `Kategori Izin dihapus (v48). Status sebelumnya: ${r.status}. Kuota izin yang dikembalikan: ${kembali} hari.`;
        database.prepare("UPDATE izin SET status='dibatalkan' WHERE id=?").run(r.id);
        database.prepare('INSERT INTO izin_riwayat (id,izin_id,organization_id,aksi,oleh_jenis,oleh_id,oleh_nama,alasan,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(idBaru('izr'), r.id, r.organization_id, 'dibatalkan', 'sistem', 'migrasi:v48', 'Sistem (migrasi v48)', alasan, stempel);
        database.prepare('INSERT INTO audit_events (id,organization_id,actor_id,entity_type,entity_id,action,payload,created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(idBaru('aud'), r.organization_id, 'migrasi:v48', 'izin', r.id, 'kuota_dikembalikan', JSON.stringify({ karyawan: r.karyawan_id, statusLama: r.status, mulai: r.mulai, selesai: r.selesai, hariDikembalikan: kembali }), stempel);
      }
      console.log(`[invoiceku] kategori Izin dihapus: ${izinLama.length} pengajuan ditandai dibatalkan`);
    },
  },
  {
    version: 49,
    name: 'gaji-otomatis-log',
    /**
     * Gaji bulanan dibuat OTOMATIS tiap tanggal 1 pukul 00.05 waktu kantor perusahaan
     * (lib/gajiOtomatis.ts) — tombol Generate dihapus. Setiap eksekusi dicatat di gaji_otomatis_log:
     * kapan, perusahaan, periode, pemicu (jadwal / halaman = jaring pengaman / cron), jumlah baris
     * dibuat & dilewati, dan galat. TIDAK ada nominal gaji di log ini.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v49.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS gaji_otomatis_log (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          bulan TEXT NOT NULL,
          zona TEXT NOT NULL,
          pemicu TEXT NOT NULL CHECK (pemicu IN ('jadwal','halaman','cron','uji')),
          dibuat INTEGER NOT NULL DEFAULT 0,
          dilewati INTEGER NOT NULL DEFAULT 0,
          galat TEXT,
          mulai_at TEXT NOT NULL,
          selesai_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_gaji_otomatis_log ON gaji_otomatis_log(organization_id, bulan, mulai_at);
      `);
    },
  },
  {
    version: 50,
    name: 'status-gaji-kategori-cuti-uu',
    /**
     * - gaji_status_log: setiap perubahan status bayar gaji (siapa, kapan, dari → ke), dari halaman
     *   gaji perusahaan maupun portal platform. Tanpa nominal.
     * - karyawan.jenis_kelamin ('L'/'P', boleh kosong): kategori cuti melahirkan/keguguran/mendampingi
     *   istri hanya untuk jenis kelamin yang sesuai. Data lama KOSONG — perlu dilengkapi.
     * - izin: jenis cuti sesuai aturan negara (menikahkan/mengkhitankan/membaptiskan anak, melahirkan
     *   + perpanjangan, keguguran, mendampingi istri melahirkan/keguguran); kolom hubungan (cuti
     *   kedukaan) dan induk_id (perpanjangan cuti melahirkan → pengajuan cuti melahirkannya).
     *   Tabel dibangun ulang (CHECK jenis), isi lama disalin apa adanya.
     * - kuota_cuti: kuota per perusahaan per kategori (menggantikan kolom organizations.cuti_*, yang
     *   dibiarkan untuk rollback). Nilai lama disalin; yang di bawah ketentuan undang-undang
     *   dinaikkan ke batas minimum dan dicatat di audit_events.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v50.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS gaji_status_log (
          id TEXT PRIMARY KEY,
          gaji_id TEXT NOT NULL,
          organization_id TEXT NOT NULL,
          dari TEXT NOT NULL,
          ke TEXT NOT NULL,
          oleh_jenis TEXT NOT NULL CHECK (oleh_jenis IN ('pengguna','platform')),
          oleh_id TEXT,
          oleh_nama TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gaji_status_log ON gaji_status_log(gaji_id, created_at);
        CREATE TABLE IF NOT EXISTS kuota_cuti (
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          kunci TEXT NOT NULL,
          nilai INTEGER,
          diubah_at TEXT NOT NULL,
          PRIMARY KEY (organization_id, kunci)
        );
      `);
      if (!hasColumn(database, 'karyawan', 'jenis_kelamin')) {
        database.exec("ALTER TABLE karyawan ADD COLUMN jenis_kelamin TEXT CHECK (jenis_kelamin IN ('L','P'))");
      }
      const ddl = (database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='izin'").get() as any)?.sql || '';
      if (!ddl.includes("'melahirkan_lanjut'")) {
        database.exec(`
          CREATE TABLE izin_baru (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL REFERENCES organizations(id),
            karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
            jenis TEXT NOT NULL CHECK (jenis IN ('izin','cuti','sakit','menikah','kedukaan','menikahkan_anak','khitan_anak','baptis_anak',
              'melahirkan','melahirkan_lanjut','keguguran','dampingi_melahirkan','dampingi_keguguran')),
            mulai TEXT NOT NULL,
            selesai TEXT NOT NULL,
            alasan TEXT NOT NULL,
            lampiran_berkas TEXT,
            lampiran_nama TEXT,
            lampiran_tipe TEXT,
            status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','disetujui','ditolak','dibatalkan')),
            catatan_putusan TEXT,
            diputus_oleh TEXT,
            diputus_at TEXT,
            bentrok TEXT,
            hubungan TEXT CHECK (hubungan IN ('pasangan','orang_tua','anak','serumah')),
            induk_id TEXT,
            created_at TEXT NOT NULL
          );
          INSERT INTO izin_baru (id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,bentrok,created_at)
            SELECT id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,catatan_putusan,diputus_oleh,diputus_at,bentrok,created_at FROM izin;
          DROP TABLE izin;
          ALTER TABLE izin_baru RENAME TO izin;
          CREATE INDEX IF NOT EXISTS idx_izin_org_status ON izin(organization_id, status);
          CREATE INDEX IF NOT EXISTS idx_izin_karyawan ON izin(karyawan_id, mulai);
        `);
      }
      // Kuota lama → kuota_cuti (sekali; baris yang sudah ada tidak ditimpa). Minimum undang-undang:
      // cuti tahunan 12 hari (Pasal 79 UU 13/2003), cuti menikah 3 hari (Pasal 93 ayat 4).
      const stempel = new Date().toISOString();
      const idBaru = (awalan: string) => `${awalan}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
      const orgs = database.prepare('SELECT id, cuti_tahunan, cuti_menikah, cuti_sakit FROM organizations').all() as any[];
      const isi = database.prepare('INSERT OR IGNORE INTO kuota_cuti (organization_id,kunci,nilai,diubah_at) VALUES (?,?,?,?)');
      let dinaikkan = 0;
      for (const o of orgs) {
        const tahunan = Math.max(Number(o.cuti_tahunan ?? 20), 12);
        const menikah = Math.max(Number(o.cuti_menikah ?? 3), 3);
        const baru = [isi.run(o.id, 'cuti', tahunan, stempel).changes, isi.run(o.id, 'menikah', menikah, stempel).changes, isi.run(o.id, 'sakit', o.cuti_sakit ?? null, stempel).changes];
        if (baru.some(Boolean) && (tahunan !== Number(o.cuti_tahunan ?? 20) || menikah !== Number(o.cuti_menikah ?? 3))) {
          dinaikkan++;
          database.prepare('INSERT INTO audit_events (id,organization_id,actor_id,entity_type,entity_id,action,payload,created_at) VALUES (?,?,?,?,?,?,?,?)')
            .run(idBaru('aud'), o.id, 'migrasi:v50', 'organization', o.id, 'kuota_cuti',
              JSON.stringify({ alasan: 'dinaikkan ke minimum undang-undang', tahunan: { dari: o.cuti_tahunan, ke: tahunan }, menikah: { dari: o.cuti_menikah, ke: menikah } }), stempel);
        }
      }
      console.log(`[invoiceku] kuota cuti per kategori disalin: ${orgs.length} perusahaan, ${dinaikkan} dinaikkan ke minimum undang-undang`);
    },
  },
  {
    version: 51,
    name: 'verifikasi-pembayaran',
    /**
     * Verifikasi pembayaran (salinan InvoiceKU): pembayaran yang dicatat manual lahir berstatus
     * 'menunggu'; sisa tagihan invoice baru berkurang setelah 'terverifikasi'. Pembayaran
     * 'ditolak' tidak pernah mengubah invoice. Baris lama dianggap sudah terverifikasi (DEFAULT),
     * jadi data yang sudah ada tidak berubah makna.
     */
    up: (database) => {
      if (!hasColumn(database, 'payments', 'status')) {
        database.exec("ALTER TABLE payments ADD COLUMN status TEXT NOT NULL DEFAULT 'terverifikasi' CHECK (status IN ('menunggu','terverifikasi','ditolak'))");
      }
      for (const kolom of ['dicatat_oleh', 'diverifikasi_oleh', 'diverifikasi_at', 'alasan_tolak']) {
        if (!hasColumn(database, 'payments', kolom)) database.exec(`ALTER TABLE payments ADD COLUMN ${kolom} TEXT`);
      }
      database.exec('CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(organization_id, status)');
    },
  },
  {
    version: 52,
    name: 'bonus-absen-dua-perangkat-wa',
    /**
     * - organizations.bonus_absen_nominal (Rp per absen, bawaan 0 = nonaktif) + bonus_absen_log
     *   (siapa mengubah, lama → baru). Hanya Super admin perusahaan & Pemilik yang boleh mengubah.
     * - bonus_absen: satu transaksi bonus per karyawan per tanggal absen (UNIQUE karyawan_id+tanggal,
     *   sehingga refresh / kiriman ganda tidak membuat baris kedua). Nominal dibekukan saat tercatat;
     *   bulan = periode gaji yang dituju; status tercatat → dibayar (ikut gaji) / dibatalkan.
     *   Bonus ini dibayarkan BERSAMA gaji bulanan (baris terpisah dari gaji pokok & tunjangan).
     * - wa_perangkat: dua perangkat Fonnte per perusahaan (urutan 1 & 2: nama, nomor, token
     *   terenkripsi, aktif). Token lama organizations.fonnte_token_enc disalin ke Perangkat 1 (apa
     *   adanya, kunci enkripsi sama); kolom lama dibiarkan untuk rollback, tidak dibaca lagi.
     * - organizations.wa_strategi ('cadangan' = Perangkat 1 utama, Perangkat 2 cadangan;
     *   'bergantian' = pembagian beban) + wa_giliran (penunjuk giliran).
     * - wa_kirim_log: setiap percobaan kirim WhatsApp perusahaan — perangkat mana, berhasil/gagal.
     *   Tanpa token dan tanpa isi pesan.
     * Aman dijalankan berulang. Rollback: scripts/rollback-v52.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'organizations', 'bonus_absen_nominal')) database.exec('ALTER TABLE organizations ADD COLUMN bonus_absen_nominal INTEGER NOT NULL DEFAULT 0');
      if (!hasColumn(database, 'organizations', 'wa_strategi')) database.exec("ALTER TABLE organizations ADD COLUMN wa_strategi TEXT NOT NULL DEFAULT 'cadangan' CHECK (wa_strategi IN ('cadangan','bergantian'))");
      if (!hasColumn(database, 'organizations', 'wa_giliran')) database.exec('ALTER TABLE organizations ADD COLUMN wa_giliran INTEGER NOT NULL DEFAULT 0');
      database.exec(`
        CREATE TABLE IF NOT EXISTS bonus_absen (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          karyawan_id TEXT NOT NULL REFERENCES karyawan(id),
          absensi_id TEXT,
          tanggal TEXT NOT NULL,
          waktu TEXT NOT NULL,
          nominal INTEGER NOT NULL CHECK (nominal >= 0),
          sumber TEXT NOT NULL DEFAULT 'absensi' CHECK (sumber IN ('absensi')),
          bulan TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'tercatat' CHECK (status IN ('tercatat','dibayar','dibatalkan')),
          gaji_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT,
          UNIQUE (karyawan_id, tanggal)
        );
        CREATE INDEX IF NOT EXISTS idx_bonus_absen_periode ON bonus_absen(karyawan_id, bulan, status);
        CREATE INDEX IF NOT EXISTS idx_bonus_absen_org ON bonus_absen(organization_id, bulan);
        CREATE TABLE IF NOT EXISTS bonus_absen_log (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          oleh TEXT, oleh_nama TEXT,
          nilai_lama INTEGER NOT NULL, nilai_baru INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bonus_absen_log ON bonus_absen_log(organization_id, created_at);
        CREATE TABLE IF NOT EXISTS wa_perangkat (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          urutan INTEGER NOT NULL CHECK (urutan IN (1,2)),
          nama TEXT,
          nomor TEXT,
          token_enc TEXT,
          aktif INTEGER NOT NULL DEFAULT 1,
          diubah_at TEXT,
          diubah_oleh TEXT,
          UNIQUE (organization_id, urutan)
        );
        CREATE TABLE IF NOT EXISTS wa_kirim_log (
          id TEXT PRIMARY KEY,
          organization_id TEXT,
          perangkat INTEGER,
          perangkat_nama TEXT,
          tujuan TEXT,
          status TEXT NOT NULL CHECK (status IN ('terkirim','gagal')),
          keterangan TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_wa_kirim_log ON wa_kirim_log(organization_id, created_at);
      `);
      // Token Fonnte yang sudah dipakai perusahaan menjadi Perangkat 1 (sekali; baris yang ada tidak ditimpa).
      const stempel = new Date().toISOString();
      const idBaru = (awalan: string) => `${awalan}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
      const ada = database.prepare("SELECT id FROM organizations WHERE fonnte_token_enc IS NOT NULL AND fonnte_token_enc<>''").all() as { id: string }[];
      const isi = database.prepare("INSERT OR IGNORE INTO wa_perangkat (id,organization_id,urutan,nama,nomor,token_enc,aktif,diubah_at,diubah_oleh) SELECT ?, id, 1, 'Perangkat 1', NULL, fonnte_token_enc, 1, ?, 'migrasi:v51' FROM organizations WHERE id=?");
      let disalin = 0;
      for (const o of ada) disalin += isi.run(idBaru('wap'), stempel, o.id).changes;
      console.log(`[invoiceku] token Fonnte lama disalin ke Perangkat 1: ${disalin} perusahaan`);
    },
  },
  {
    version: 53,
    name: 'peran-pengelola-api',
    /**
     * Peran platform TERBATAS (pertama: "Pengelola API"), disimpan sebagai DATA:
     * - platform_peran: definisi peran. `terbatas`=1 berarti akun hanya boleh membuka rute di
     *   `rute_izin` (JSON); selain itu 403 dari middleware. `menu` (JSON) = satu-satunya butir
     *   sidebar, `beranda` = tujuan setelah login, `pakai_cakupan`=1 berarti kunci API yang ia
     *   buat/lihat/cabut dibatasi cakupan perusahaannya. Tidak mewarisi izin peran lain.
     * - platform_admin_cakupan: perusahaan yang boleh dilayani akun ber-cakupan. Hanya super
     *   admin utama yang menetapkan. Kosong = tidak bisa membuat kunci apa pun.
     * - platform_admins.nama_pengguna (opsional, unik, untuk login tanpa email),
     *   wajib_ganti_sandi (1 = hanya halaman ganti kata sandi sampai diganti), sandi_diganti_at.
     * Hanya MENAMBAH; akun & peran lama tidak berubah. Aman dijalankan berulang.
     * Rollback: scripts/rollback-v53.mjs.
     */
    up: (database) => {
      if (!hasColumn(database, 'platform_admins', 'nama_pengguna')) database.exec('ALTER TABLE platform_admins ADD COLUMN nama_pengguna TEXT');
      if (!hasColumn(database, 'platform_admins', 'wajib_ganti_sandi')) database.exec('ALTER TABLE platform_admins ADD COLUMN wajib_ganti_sandi INTEGER NOT NULL DEFAULT 0');
      if (!hasColumn(database, 'platform_admins', 'sandi_diganti_at')) database.exec('ALTER TABLE platform_admins ADD COLUMN sandi_diganti_at TEXT');
      database.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_admins_nama_pengguna ON platform_admins(lower(nama_pengguna)) WHERE nama_pengguna IS NOT NULL;
        CREATE TABLE IF NOT EXISTS platform_peran (
          kode TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          keterangan TEXT,
          terbatas INTEGER NOT NULL DEFAULT 1,
          rute_izin TEXT NOT NULL DEFAULT '[]',
          menu TEXT NOT NULL DEFAULT '[]',
          beranda TEXT NOT NULL,
          pakai_cakupan INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS platform_admin_cakupan (
          admin_id TEXT NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          ditetapkan_oleh TEXT,
          created_at TEXT NOT NULL,
          PRIMARY KEY (admin_id, organization_id)
        );
        CREATE INDEX IF NOT EXISTS idx_api_key_dibuat_oleh ON api_key(dibuat_oleh);
      `);
      database.prepare(`INSERT OR IGNORE INTO platform_peran (kode,label,keterangan,terbatas,rute_izin,menu,beranda,pakai_cakupan,created_at)
        VALUES (?,?,?,1,?,?,?,1,?)`).run(
        'pengelola_api', 'Pengelola API',
        'Hanya halaman API key: melihat, membuat, dan mencabut kunci dalam cakupan perusahaannya, serta mengganti kata sandi sendiri.',
        JSON.stringify(['/admin/api-key', '/admin/api/api-key', '/admin/ganti-sandi', '/admin/api/ganti-sandi', '/admin/api/logout']),
        JSON.stringify([{ key: 'api-key', ikon: '⚿', label: 'API key', href: '/admin/api-key' }]),
        '/admin/api-key', new Date().toISOString(),
      );
    },
  },
  {
    version: 54,
    name: 'log-ubah-rekening',
    /**
     * Ubah rekening tujuan transfer (nama bank, nomor, atas nama) di /pengaturan. Setiap
     * percobaan dicatat di rekening_log: siapa, kapan, perusahaan, kolom yang berubah, nilai
     * sebelum & sesudah (JSON), diterapkan ke invoice lama atau hanya invoice baru, jumlah
     * invoice terdampak, keterangan, dan status (berhasil / gagal + pesan galat). Baris
     * 'gagal' ditulis DI LUAR transaksi perubahan, jadi tetap ada walau perubahannya dibatalkan.
     * Hanya MENAMBAH tabel; tidak mengubah data lama. Aman dijalankan berulang.
     * Rollback: scripts/rollback-v54.mjs.
     */
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS rekening_log (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          bank_account_id TEXT NOT NULL,
          bank_account_baru_id TEXT,
          aktor_id TEXT,
          aktor_nama TEXT NOT NULL,
          aktor_peran TEXT,
          sumber TEXT NOT NULL DEFAULT 'pengaturan',
          kolom TEXT NOT NULL DEFAULT '[]',
          sebelum TEXT NOT NULL DEFAULT '{}',
          sesudah TEXT NOT NULL DEFAULT '{}',
          terapkan TEXT,
          jumlah_invoice INTEGER NOT NULL DEFAULT 0,
          keterangan TEXT,
          status TEXT NOT NULL,
          galat TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rekening_log_org ON rekening_log(organization_id, created_at);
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
