import './env';
import bcrypt from 'bcryptjs';
import { db, writeTx } from './sqlite';
import { hariIni, zonaSah } from './waktu';
import { migrate } from './migrations';
import type { Pph } from './pph';

// Koneksi dan pragma-nya ada di src/lib/sqlite.ts, seluruh DDL di src/lib/migrations.ts.
// Skema disiapkan sekali saat modul ini pertama kali dimuat; file ini murni logika bisnis.
migrate();

export const uid = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;

/**
 * Dua jenis waktu, sengaja dibedakan:
 *
 * `now()`    CAP WAKTU PERISTIWA — kapan sesuatu terjadi. Selalu ISO-8601 UTC ber-Z.
 *            Dipakai untuk created_at, sent_at, paid_at, dan sejenisnya. Setiap
 *            penulisan harus memanggil ini, bukan DEFAULT CURRENT_TIMESTAMP milik
 *            SQLite yang memakai format berbeda ("2026-08-31 16:06:13").
 *
 * `isoDay()` TANGGAL DOKUMEN — tanggal kalender tanpa zona waktu, dihitung dalam zona
 *            perusahaan pengguna (lib/waktu.ts; WIB di luar permintaan), BUKAN zona
 *            server — supaya batas hari tidak meleset. Dipakai untuk issue_date,
 *            due_date, expiry_date, next_run_at, supaya "jatuh tempo hari ini" yang
 *            diisi pengguna tidak meleset satu hari.
 */
export const now = () => new Date().toISOString();
/** Invoice memuat minimal satu item berkategori JASA — syarat opsi Potongan PPh di form pembayaran. */
export const invoiceAdaJasa = (invoiceId: string) => Boolean(db.prepare("SELECT 1 FROM invoice_items WHERE invoice_id=? AND category='jasa' LIMIT 1").get(invoiceId));
/** Nama untuk tempat sempit: singkatan perusahaan bila diisi, selain itu nama lengkap. Dokumen resmi tetap nama lengkap. */
export const namaPendek = (org: { name?: string | null; singkatan?: string | null } | null | undefined) => (org?.singkatan || '').trim() || org?.name || '';
export const isoDay = (date = new Date()) => hariIni(undefined, date);
export const addDays = (date: Date, days: number) => hariIni(undefined, new Date(date.getTime() + days * 864e5));
/**
 * Jenis penerima dokumen.
 *
 * Bukan sekadar label: surat ke badan usaha disapa lewat jabatan ('Pimpinan PT ...'),
 * sedangkan ke perorangan disapa langsung ('Bapak/Ibu ...'). Menyapa PT dengan
 * 'Bapak/Ibu' membuat surat penawaran terbaca sembrono.
 */
export type CustomerType = 'company' | 'person';

/** Dari mana baris pelanggan berasal: didaftarkan sendiri, atau lahir dari sebuah dokumen. */
export const CUSTOMER_SOURCES = ['manual', 'quote', 'invoice'] as const;
export type CustomerSource = (typeof CUSTOMER_SOURCES)[number];

export const INVOICE_STATUSES = ['draft', 'sent', 'partial', 'paid', 'overdue', 'cancelled'] as const;

export function audit(organizationId: string, entityType: string, entityId: string, action: string, payload?: unknown, actorId?: string) {
  db.prepare('INSERT INTO audit_events (id,organization_id,actor_id,entity_type,entity_id,action,payload,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(uid('aud'), organizationId, actorId || null, entityType, entityId, action, payload ? JSON.stringify(payload) : null, now());
}

/* ---------- arsip & hapus lunak ---------- */

/**
 * Tiga tingkat keberadaan dokumen:
 *
 *   Aktif     tampil di daftar, dihitung di laporan
 *   Diarsip   disembunyikan dari daftar, TETAP dihitung di laporan dan saldo
 *   Dihapus   hilang dari daftar dan dari laporan — tapi barisnya tetap ada di disk
 *
 * Dokumen keuangan tidak boleh lenyap tanpa jejak, jadi aplikasi ini tidak pernah
 * menjalankan DELETE pada entitas di bawah. Keduanya bisa dipulihkan.
 */
const LIFECYCLE_TABLES = {
  customer: 'customers',
  product: 'products',
  quote: 'quotes',
  invoice: 'invoices',
  payment: 'payments',
  recurring: 'recurring_templates',
  credit: 'credits',
} as const;

export type LifecycleEntity = keyof typeof LIFECYCLE_TABLES;
export type LifecycleAction = 'archive' | 'restore' | 'delete';
export const LIFECYCLE_ENTITIES = Object.keys(LIFECYCLE_TABLES) as LifecycleEntity[];
export const isLifecycleEntity = (value: string): value is LifecycleEntity =>
  Object.prototype.hasOwnProperty.call(LIFECYCLE_TABLES, value);

/** Penyaring daftar: hanya yang aktif. `alias` adalah alias tabel dalam query. */
const AKTIF = (alias: string) => `${alias}.deleted_at IS NULL AND ${alias}.archived_at IS NULL`;
/** Penyaring angka keuangan: yang diarsip tetap dihitung, yang dihapus tidak. */
const TERHITUNG = (alias: string) => `${alias}.deleted_at IS NULL`;

/** Tabel yang mencatat SIAPA yang menghapus (kolom deleted_by, v43). */
const CATAT_PENGHAPUS = new Set(['quotes', 'invoices', 'payments', 'credits']);

/**
 * Menghapus (lunak) kwitansi = MEMBATALKAN pembayarannya: sisa tagihan invoice yang dilunasinya
 * dikembalikan (Lunas → Sebagian / Belum), dan credit dari kelebihan bayarnya ikut dihapus.
 * Ditolak bila credit itu sudah terpakai — uangnya sudah dipakai melunasi invoice lain.
 * Baris alokasi TIDAK dihapus, supaya pemulihan bisa menerapkannya lagi persis.
 */
function batalkanPembayaran(paymentId: string, stamp: string, actorId?: string) {
  const credit = db.prepare('SELECT * FROM credits WHERE payment_id=? AND deleted_at IS NULL').get(paymentId) as any;
  if (credit && credit.balance < credit.amount) {
    throw new Error(`Kelebihan bayar dari kwitansi ini sudah dipakai (credit ${credit.number}) — kwitansi tidak bisa dihapus`);
  }
  const hariIni = isoDay();
  for (const a of db.prepare('SELECT * FROM payment_allocations WHERE payment_id=?').all(paymentId) as any[]) {
    const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(a.invoice_id) as any;
    if (!inv) continue;
    const saldo = Math.min(inv.total, inv.balance + a.amount);
    const status = inv.status === 'cancelled' ? 'cancelled'
      : saldo < inv.total ? 'partial'
      : !inv.sent_at ? 'draft'
      : inv.due_date < hariIni ? 'overdue' : 'sent';
    db.prepare('UPDATE invoices SET balance=?, status=?, paid_at=NULL WHERE id=?').run(saldo, status, inv.id);
  }
  if (credit) db.prepare('UPDATE credits SET deleted_at=COALESCE(deleted_at,?), deleted_by=? WHERE id=?').run(stamp, actorId || null, credit.id);
}

/** Memulihkan kwitansi = menerapkan lagi pembayarannya ke invoice (dan memulihkan credit-nya). */
function terapkanUlangPembayaran(paymentId: string) {
  for (const a of db.prepare('SELECT * FROM payment_allocations WHERE payment_id=?').all(paymentId) as any[]) {
    const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(a.invoice_id) as any;
    if (!inv) continue;
    if (inv.balance < a.amount) throw new Error(`Sisa tagihan ${inv.number} sekarang ${inv.balance} — lebih kecil dari pembayaran kwitansi ini, tidak bisa dipulihkan`);
    const saldo = inv.balance - a.amount;
    db.prepare('UPDATE invoices SET balance=?, status=?, paid_at=? WHERE id=?')
      .run(saldo, inv.status === 'cancelled' ? 'cancelled' : saldo === 0 ? 'paid' : 'partial', saldo === 0 ? now() : null, inv.id);
  }
  db.prepare('UPDATE credits SET deleted_at=NULL, deleted_by=NULL WHERE payment_id=? AND deleted_at IS NOT NULL').run(paymentId);
}

export function setLifecycle(entity: LifecycleEntity, id: string, org: string, action: LifecycleAction, actorId?: string) {
  const table = LIFECYCLE_TABLES[entity];
  const row = db.prepare(`SELECT * FROM ${table} WHERE id=? AND organization_id=?`).get(id, org) as any;
  if (!row) throw new Error('Data tidak ditemukan');

  const stamp = now();
  writeTx(() => {
    if (action === 'archive') {
      db.prepare(`UPDATE ${table} SET archived_at=COALESCE(archived_at,?) WHERE id=?`).run(stamp, id);
    } else if (action === 'delete') {
      if (row.deleted_at) return;
      // Hanya pembayaran terverifikasi yang pernah mengurangi sisa tagihan.
      if (entity === 'payment' && row.status === 'terverifikasi') batalkanPembayaran(id, stamp, actorId);
      db.prepare(`UPDATE ${table} SET deleted_at=COALESCE(deleted_at,?)${CATAT_PENGHAPUS.has(table) ? ', deleted_by=?' : ''} WHERE id=?`)
        .run(...(CATAT_PENGHAPUS.has(table) ? [stamp, actorId || null, id] : [stamp, id]));
    } else {
      if (entity === 'payment' && row.deleted_at && row.status === 'terverifikasi') terapkanUlangPembayaran(id);
      db.prepare(`UPDATE ${table} SET archived_at=NULL, deleted_at=NULL${CATAT_PENGHAPUS.has(table) ? ', deleted_by=NULL' : ''} WHERE id=?`).run(id);
    }
  });

  const verb = action === 'archive' ? 'archived' : action === 'delete' ? 'deleted' : 'restored';
  audit(org, entity, id, verb, null, actorId);
  return db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id) as any;
}

export const archiveRecord = (entity: LifecycleEntity, id: string, org: string, actorId?: string) =>
  setLifecycle(entity, id, org, 'archive', actorId);
export const restoreRecord = (entity: LifecycleEntity, id: string, org: string, actorId?: string) =>
  setLifecycle(entity, id, org, 'restore', actorId);
export const deleteRecord = (entity: LifecycleEntity, id: string, org: string, actorId?: string) =>
  setLifecycle(entity, id, org, 'delete', actorId);

const LIFECYCLE_LABEL_COLUMN: Record<LifecycleEntity, string> = {
  customer: 'name', product: 'name', recurring: 'name',
  quote: 'number', invoice: 'number', payment: 'number', credit: 'number',
};

export const LIFECYCLE_TITLE: Record<LifecycleEntity, string> = {
  customer: 'Pelanggan', product: 'Produk', recurring: 'Template berulang',
  quote: 'Penawaran', invoice: 'Invoice', payment: 'Pembayaran', credit: 'Credit',
};

/** Semua dokumen yang diarsip atau dihapus lunak, untuk halaman pemulihan. */
export function listArchive(org: string) {
  const rows: any[] = [];
  for (const entity of LIFECYCLE_ENTITIES) {
    const table = LIFECYCLE_TABLES[entity];
    const label = LIFECYCLE_LABEL_COLUMN[entity];
    const found = db.prepare(
      `SELECT id, ${label} label, archived_at, deleted_at FROM ${table}
       WHERE organization_id=? AND (archived_at IS NOT NULL OR deleted_at IS NOT NULL)`
    ).all(org) as any[];
    for (const row of found) {
      rows.push({ ...row, entity, title: LIFECYCLE_TITLE[entity], state: row.deleted_at ? 'deleted' : 'archived', at: row.deleted_at || row.archived_at });
    }
  }
  return rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** Kategori baris tagihan. Dipisahkan karena rekap dokumen menjumlahkan keduanya sendiri-sendiri. */
export const KATEGORI_ITEM = ['barang', 'jasa'] as const;
export type KategoriItem = (typeof KATEGORI_ITEM)[number];
export const kategoriValid = (nilai: unknown): KategoriItem =>
  nilai === 'jasa' ? 'jasa' : 'barang';

export type LineInput = { description: string; quantity: number; unitPrice: number; category?: KategoriItem; unit?: string | null; grup?: string | null };

/**
 * Pengaturan PPN sebuah dokumen: satu sakelar dan satu tarif untuk seluruh isinya.
 *
 * Tarif disimpan pada dokumen, bukan dibaca dari pengaturan saat dokumen dibuka. Invoice
 * yang terbit saat tarif 11% harus selamanya menunjukkan 11% walau tarifnya berubah tahun
 * depan — kalau dibaca ulang, angka pada cetakan lama ikut berubah dan tidak lagi cocok
 * dengan yang diterima pelanggan.
 */
export type PpnInput = { enabled: boolean; rate: number };

export const PPN_RATE_DEFAULT = 11;

/**
 * Bolehkah bisnis ini memungut PPN?
 *
 * Hanya Pengusaha Kena Pajak yang boleh. Pemeriksaan ini dipakai DUA KALI — menyembunyikan
 * centang PPN di form, dan menolak PPN saat dokumen disimpan. Yang kedua yang menentukan:
 * tanpa itu, PPN masih bisa masuk lewat permintaan yang dikirim langsung ke API, dan
 * memungut PPN tanpa dikukuhkan sebagai PKP adalah pelanggaran, bukan sekadar salah angka.
 */
export const bolehPungutPpn = (org: any) => org?.tax_status !== 'non_pkp';

/**
 * Menyaring pengaturan PPN sebuah dokumen menurut status pajak bisnisnya.
 *
 * Bisnis Non-PKP selalu menghasilkan dokumen tanpa PPN, apa pun yang dikirim form.
 */
function ppnYangDiizinkan(organizationId: string, ppn?: PpnInput): PpnInput | undefined {
  if (!ppn?.enabled) return ppn;
  if (bolehPungutPpn(getOrganization(organizationId))) return ppn;
  return { enabled: false, rate: ppn.rate };
}

/** Tarif yang masuk akal untuk disimpan: 0–100, dua desimal. */
export const bersihkanTarifPpn = (nilai: unknown) => {
  const n = Number(nilai);
  if (!Number.isFinite(n) || n < 0) return PPN_RATE_DEFAULT;
  return Math.round(Math.min(n, 100) * 100) / 100;
};

/** Jumlah satu baris dalam rupiah utuh. Satu-satunya tempat pembulatan baris terjadi. */
export const jumlahBaris = (item: { quantity: number; unitPrice: number }) =>
  Math.round(item.quantity * item.unitPrice);

/**
 * Rekap nominal sebuah dokumen.
 *
 * Urutan hitungnya menentukan angka akhir, jadi ditulis eksplisit:
 *   barang x set + jasa -> subtotal  (tiap baris sudah dibulatkan; jasa tidak dikali set)
 *   subtotal x tarif -> PPN          (dibulatkan sekali, dari subtotal, bukan per baris)
 *   subtotal + PPN -> total
 *
 * Menghitung PPN dari subtotal — bukan menjumlahkan PPN tiap baris — membuat angkanya
 * sama persis dengan yang didapat pelanggan saat memeriksa sendiri dengan kalkulator.
 */
/** Total akhir penawaran sebelum disimpan (untuk peringatan penawaran kembar). */
export const totalDokumen = (items: LineInput[], ppn?: PpnInput) => totals(items, ppn).total;

/**
 * Jumlah set: hanya BARANG yang dikali (jasa seperti pengiriman tidak bertambah karena barangnya
 * digandakan) — subtotal = barang × set + jasa. Berlaku untuk invoice yang dibuat / diedit sejak
 * v45 (rumus_set 'barang'); invoice lama menyimpan nilainya sendiri dan tidak dihitung ulang.
 */
export const jumlahSetSah = (nilai: unknown) => {
  const teks = String(nilai ?? '').trim();
  if (teks === '') return 1;
  const n = Number(teks);
  if (!Number.isInteger(n) || n < 1) throw new Error('Jumlah set harus bilangan bulat, minimal 1');
  if (n > 1000) throw new Error('Jumlah set paling banyak 1000');
  return n;
};

const totals = (items: LineInput[], ppn?: PpnInput, jumlahSet = 1) => {
  const jumlahKategori = (kategori: KategoriItem) =>
    items.filter((i) => kategoriValid(i.category) === kategori).reduce((sum, i) => sum + jumlahBaris(i), 0);

  const barang = jumlahKategori('barang');
  const jasa = jumlahKategori('jasa');
  const harga1Set = barang + jasa;
  const subtotal = barang * Math.max(1, jumlahSet) + jasa;
  const rate = ppn?.enabled ? bersihkanTarifPpn(ppn.rate) : 0;
  const taxTotal = ppn?.enabled ? Math.round((subtotal * rate) / 100) : 0;
  return { barang, jasa, harga1Set, subtotal, taxTotal, total: subtotal + taxTotal, rate };
};

/**
 * Rekap dokumen yang SUDAH tersimpan, dihitung ulang dari barisnya.
 *
 * Total barang dan jasa tidak disimpan sebagai kolom: keduanya selalu bisa dijumlahkan
 * kembali dari item, dan menyimpannya berarti dua sumber kebenaran yang bisa menyimpang.
 * Yang dipakai untuk subtotal, pajak, dan total adalah nilai yang TERSIMPAN pada dokumen,
 * bukan hasil hitung ulang — supaya dokumen lama tetap menampilkan angka aslinya.
 */
export function rekapDokumen(dokumen: any, items: any[]) {
  const jumlah = (kategori: string) =>
    items.filter((i) => kategoriValid(i.category) === kategori).reduce((sum, i) => sum + Number(i.line_total || 0), 0);
  const barang = jumlah('barang');
  const jasa = jumlah('jasa');
  const pajak = Number(dokumen?.tax_total || 0);
  return {
    barang,
    jasa,
    // Jumlah set & rumusnya: 'barang' (sejak v45) = barang × set + jasa; 'semua' (invoice lama)
    // = (barang + jasa) × set. Hanya menentukan baris ringkasan — subtotal tetap yang tersimpan.
    jumlahSet: Math.max(1, Number(dokumen?.jumlah_set ?? (dokumen?.dua_set ? 2 : 1)) || 1),
    rumusSet: (dokumen?.rumus_set === 'barang' ? 'barang' : 'semua') as 'barang' | 'semua',
    harga1Set: barang + jasa,
    subtotal: Number(dokumen?.subtotal ?? barang + jasa),
    pajak,
    total: Number(dokumen?.total ?? 0),
    ppnAktif: dokumen?.ppn_enabled === null || dokumen?.ppn_enabled === undefined ? pajak > 0 : Boolean(dokumen.ppn_enabled),
    ppnRate: Number(dokumen?.ppn_rate ?? PPN_RATE_DEFAULT),
  };
}

/**
 * Baris ringkasan di atas Subtotal — dipakai sama persis oleh halaman detail invoice dan
 * TabelDokumen (cetak/PDF), supaya pelanggan bisa menelusuri angkanya:
 *   1 set             Total Barang, Total Jasa (seperti biasa)
 *   N set, rumus baru Total Barang, Barang x N set, Total Jasa "tidak dikali jumlah set"
 *   N set, rumus lama Total Barang, Total Jasa, Harga 1 set, Harga N set (xN) — invoice lama
 *                     tidak dihitung ulang, jadi barisnya mengikuti cara hitung saat dibuat.
 */
export function barisRingkasSet(r: { barang: number; jasa: number; jumlahSet?: number; rumusSet?: 'barang' | 'semua' }) {
  const n = Math.max(1, r.jumlahSet || 1);
  const baris: { label: string; nilai: number; ket?: string; garis?: boolean }[] = [];
  if (n > 1 && r.rumusSet === 'barang') {
    baris.push({ label: 'Total Barang', nilai: r.barang });
    baris.push({ label: `Barang x ${n} set`, nilai: r.barang * n });
    if (r.jasa > 0) baris.push({ label: 'Total Jasa', nilai: r.jasa, ket: 'tidak dikali jumlah set' });
    return baris;
  }
  if (r.barang > 0) baris.push({ label: 'Total Barang', nilai: r.barang });
  if (r.jasa > 0) baris.push({ label: 'Total Jasa', nilai: r.jasa });
  if (n > 1) {
    baris.push({ label: 'Harga 1 set', nilai: r.barang + r.jasa, garis: true });
    baris.push({ label: `Harga ${n} set (x${n})`, nilai: (r.barang + r.jasa) * n });
  }
  return baris;
}

type DocType = 'invoice' | 'quote' | 'payment' | 'credit';
const NUMBER_PREFIX = { invoice: 'INV', quote: 'QTE', payment: 'PAY', credit: 'CR' } as const;
const NUMBER_TABLE = { invoice: 'invoices', quote: 'quotes', payment: 'payments', credit: 'credits' } as const;

/**
 * Nomor dokumen berikutnya, diambil dari pencacah khusus di `document_counters`.
 *
 * Cara lama menghitung `SELECT count(*) + 1` lalu mencari nomor bebas. Dua masalah:
 * (1) dua penulis bersamaan — webhook bank, scheduler, checkout portal — bisa membaca
 * hitungan yang sama lalu berebut nomor; (2) hitungan itu tidak pernah kembali ke satu,
 * jadi dokumen pertama tahun depan tidak bermula dari 00001 melainkan melanjutkan
 * jumlah baris yang ada.
 *
 * Pencacah di sini naik lewat satu pernyataan UPSERT atomik, terpisah per organisasi,
 * per jenis dokumen, dan per tahun. Pemanggilnya selalu berada di dalam writeTx,
 * sehingga transaksi yang batal ikut mengembalikan pencacahnya — nomor tidak bolong.
 *
 * Tahun memakai kalender zona perusahaan, sama seperti isoDay(), supaya nomor dokumen
 * sejalan dengan tanggal yang tercetak di dokumen itu sendiri.
 */
const PREFIX_COLUMN = { invoice: 'invoice_prefix', quote: 'quote_prefix', payment: 'payment_prefix', credit: 'credit_prefix' } as const;

/**
 * Awalan nomor milik organisasi. Tiap bisnis boleh punya awalannya sendiri, sehingga
 * dokumen dari dua bisnis tidak terlihat seperti berasal dari satu tempat.
 */
const prefixFor = (organizationId: string, type: DocType) => {
  try {
    const row = db.prepare(`SELECT ${PREFIX_COLUMN[type]} p FROM organizations WHERE id=?`).get(organizationId) as any;
    return (row?.p as string) || NUMBER_PREFIX[type];
  } catch {
    return NUMBER_PREFIX[type];
  }
};

/**
 * Nomor berikutnya yang AKAN dipakai, tanpa menghabiskannya.
 *
 * Dipakai form invoice untuk mengisi kolom nomor sebagai nilai awal. Sengaja tidak memakai
 * nextNumber(): memanggil itu menaikkan pencacah, sehingga sekadar membuka form lalu
 * membatalkannya akan melompati satu nomor dan meninggalkan lubang di urutan.
 */
export function previewNumber(organizationId: string, type: DocType) {
  const prefix = prefixFor(organizationId, type);
  const period = isoDay().slice(0, 4);
  const atur = aturNomor(organizationId, type);
  const baris = db.prepare('SELECT value FROM document_counters WHERE organization_id=? AND type=? AND period=?')
    .get(organizationId, type, atur.berlanjut ? '*' : period) as { value: number } | undefined;
  const taken = db.prepare(`SELECT 1 FROM ${NUMBER_TABLE[type]} WHERE number=?`);
  for (let value = (baris?.value ?? 0) + 1; value < (baris?.value ?? 0) + 1000; value += 1) {
    const number = susunNomor(prefix, period, value, atur.digit);
    if (!taken.get(number)) return number;
  }
  return susunNomor(prefix, period, (baris?.value ?? 0) + 1, atur.digit);
}

/**
 * Pola nomor per perusahaan. Bawaan: 5 digit, urutan kembali ke 00001 setiap tahun. Perusahaan
 * yang penomorannya dirapikan (organizations.invoice_digit / invoice_berlanjut — saat ini hanya
 * invoice PCS) memakai digitnya sendiri dan urutan BERLANJUT lintas tahun: pencacahnya disimpan
 * di document_counters dengan period '*', sedangkan tahun pada nomor tetap tahun berjalan.
 * padStart tidak memotong: urutan 1000 pada pola 3 digit menjadi 4 digit.
 */
function aturNomor(organizationId: string, type: DocType) {
  if (type !== 'invoice') return { digit: 5, berlanjut: false };
  try {
    const r = db.prepare('SELECT invoice_digit d, invoice_berlanjut b FROM organizations WHERE id=?').get(organizationId) as any;
    return { digit: Number(r?.d) || 5, berlanjut: Boolean(r?.b) };
  } catch {
    return { digit: 5, berlanjut: false };
  }
}
const susunNomor = (prefix: string, tahun: string, urut: number, digit: number) => `${prefix}/${tahun}/${String(urut).padStart(digit, '0')}`;

/**
 * Nomor yang ditulis manual oleh pengguna.
 *
 * Dipakai saat melanjutkan penomoran dari sistem lama: nomor terakhir yang sudah dipakai di
 * luar aplikasi ini diketik apa adanya. Dua hal dikerjakan di sini:
 *
 *  1. Menolak nomor yang sudah terpakai — kolom `number` unik secara global, dan membiarkan
 *     constraint database yang menolaknya hanya menghasilkan pesan galat yang tidak terbaca.
 *  2. Menaikkan pencacah bila nomornya mengikuti pola PREFIX/TAHUN/URUT dan urutannya lebih
 *     tinggi daripada pencacah sekarang. Tanpa langkah ini, invoice berikutnya yang dibuat
 *     otomatis akan kembali ke urutan lama dan terbaca seperti mundur ke belakang.
 */
function manualNumber(organizationId: string, type: DocType, diminta: string) {
  const number = diminta.trim();
  if (!number) throw new Error('Nomor dokumen tidak boleh kosong');
  if (number.length > 60) throw new Error('Nomor dokumen maksimal 60 karakter');
  if (db.prepare(`SELECT 1 FROM ${NUMBER_TABLE[type]} WHERE number=?`).get(number)) {
    throw new Error(`Nomor "${number}" sudah dipakai dokumen lain`);
  }

  const prefix = prefixFor(organizationId, type);
  const period = isoDay().slice(0, 4);
  const atur = aturNomor(organizationId, type);
  // Urutan berlanjut: nomor manual bertahun berapa pun ikut menaikkan pencacah bersama.
  const cocok = number.match(new RegExp('^' + prefix + '/' + (atur.berlanjut ? '\\d{4}' : period) + '/(' + '\\d' + '{1,9})$'));
  if (cocok) {
    const urut = Number(cocok[1]);
    db.prepare(
      `INSERT INTO document_counters (organization_id,type,period,value) VALUES (?,?,?,?)
       ON CONFLICT(organization_id,type,period) DO UPDATE SET value = MAX(value, excluded.value)`
    ).run(organizationId, type, atur.berlanjut ? '*' : period, urut);
  }
  return number;
}

/**
 * Nomor kwitansi yang mengikuti nomor invoice yang dibayarnya.
 *
 *   INV/2026/00009  ->  PAY/2026/00009
 *
 * Awalannya tetap milik kwitansi, yang diambil hanya urutannya. Tujuannya supaya sepasang
 * dokumen untuk satu transaksi bisa dicocokkan sekali lihat tanpa membuka isinya.
 *
 * Dua hal yang ditangani:
 *
 *  - Nomor invoice bergaya bebas (mis. "PCS/2026/X-0457") tetap bisa dipakai: yang diambil
 *    adalah kelompok angka TERAKHIR pada nomor itu.
 *  - Pembayaran bertahap menghasilkan beberapa kwitansi untuk satu invoice. Yang kedua dan
 *    seterusnya diberi akhiran -2, -3, karena kolom nomor unik menyeluruh dan tabrakan di
 *    sini akan menggagalkan pencatatan uang yang sudah benar-benar diterima.
 */
export function nomorKwitansiDari(organizationId: string, invoiceNumber: string) {
  const prefix = prefixFor(organizationId, 'payment');
  const period = isoDay().slice(0, 4);
  const terpakai = db.prepare('SELECT 1 FROM payments WHERE number=?');

    const angka = String(invoiceNumber || '').match(/(\d+)(?!.*\d)/);
  if (!angka) return nextNumber(organizationId, 'payment');

  const dasar = prefix + '/' + period + '/' + angka[1];
  if (!terpakai.get(dasar)) return dasar;
  for (let i = 2; i < 200; i += 1) {
    const calon = dasar + '-' + i;
    if (!terpakai.get(calon)) return calon;
  }
  return nextNumber(organizationId, 'payment');
}

const nextNumber = (organizationId: string, type: DocType) => {
  const prefix = prefixFor(organizationId, type);
  const period = isoDay().slice(0, 4);
  const atur = aturNomor(organizationId, type);
  const bump = db.prepare(
    `INSERT INTO document_counters (organization_id,type,period,value) VALUES (?,?,?,1)
     ON CONFLICT(organization_id,type,period) DO UPDATE SET value = value + 1
     RETURNING value`
  );
  const taken = db.prepare(`SELECT 1 FROM ${NUMBER_TABLE[type]} WHERE number=?`);

  // Jaring pengaman: kalau ada nomor warisan yang tidak terbaca saat pencacah disemai,
  // lewati saja alih-alih menabrak constraint UNIQUE.
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const { value } = bump.get(organizationId, type, atur.berlanjut ? '*' : period) as { value: number };
    const number = susunNomor(prefix, period, value, atur.digit);
    if (!taken.get(number)) return number;
  }
  throw new Error(`Tidak menemukan nomor ${type} yang bebas untuk tahun ${period}`);
};

/* ---------- pembacaan dasar ---------- */
export const getInvoice = (id: string) => db.prepare('SELECT i.*,c.name customer_name,c.email customer_email,c.phone customer_phone,c.address customer_address,c.type customer_type,c.portal_token FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(id) as any;
/** Urutan baris dokumen: kolom urutan, atau urutan sisip untuk baris lama yang belum punya. */
const URUT_ITEM = 'ORDER BY urutan IS NULL, urutan, rowid';
export const getInvoiceItems = (id: string) => db.prepare(`SELECT * FROM invoice_items WHERE invoice_id=? ${URUT_ITEM}`).all(id) as any[];
export const getQuote = (id: string) => db.prepare('SELECT q.*,c.name customer_name,c.email customer_email,c.phone customer_phone,c.address customer_address,c.type customer_type FROM quotes q JOIN customers c ON c.id=q.customer_id WHERE q.id=?').get(id) as any;
export const getQuoteItems = (id: string) => db.prepare(`SELECT * FROM quote_items WHERE quote_id=? ${URUT_ITEM}`).all(id) as any[];
export const getInvoicePayments = (id: string) => db.prepare('SELECT p.*,a.amount allocated FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.invoice_id=? ORDER BY p.paid_at DESC').all(id) as any[];

/**
 * Satu pembayaran lengkap dengan alokasinya, untuk kwitansi.
 *
 * Satu pembayaran bisa dialokasikan ke beberapa invoice sekaligus, jadi kwitansi harus
 * menyebut rinciannya — bukan hanya satu nomor invoice. Organisasi ikut disaring di
 * query, bukan sesudahnya: id datang dari URL.
 */
export function getPaymentDetail(id: string, org: string) {
  const payment = db.prepare(
    'SELECT p.*,c.name customer_name,c.address customer_address,c.phone customer_phone,c.type customer_type FROM payments p JOIN customers c ON c.id=p.customer_id WHERE p.id=? AND p.organization_id=?'
  ).get(id, org) as any;
  if (!payment) return null;
  const allocations = db.prepare(
    'SELECT a.amount,i.id invoice_id,i.number,i.total,i.balance,i.issue_date FROM payment_allocations a JOIN invoices i ON i.id=a.invoice_id WHERE a.payment_id=? ORDER BY i.number'
  ).all(id) as any[];
  return { payment, allocations };
}

/**
 * Rekening tujuan transfer untuk sebuah invoice.
 *
 * Yang tersimpan pada invoice didahulukan supaya dokumen yang sudah dikirim tidak berubah
 * isinya. Invoice lama (dibuat sebelum kolomnya ada) jatuh ke rekening aktif pertama —
 * lebih baik menampilkan rekening yang benar-benar dipakai bisnis daripada kosong.
 */
export function invoiceBankAccount(invoice: { bank_account_id?: string | null; organization_id: string }) {
  if (invoice.bank_account_id) {
    const dipilih = db.prepare('SELECT * FROM bank_accounts WHERE id=?').get(invoice.bank_account_id) as any;
    if (dipilih) return dipilih;
  }
  return listBankAccounts(invoice.organization_id).find((r: any) => r.active) ?? null;
}

/* ---------- dokumen ---------- */
/**
 * Kontak konfirmasi pembayaran (blok "Keterangan" invoice) yang TERAKHIR dipakai perusahaan,
 * dan riwayat nilai yang pernah dipakai — supaya tidak perlu diketik ulang.
 */
export function keteranganTerakhir(org: string): { email: string; wa: string } {
  const r = db.prepare(`SELECT keterangan_email e, keterangan_wa w FROM invoices
    WHERE organization_id=? AND (keterangan_email IS NOT NULL OR keterangan_wa IS NOT NULL) ORDER BY created_at DESC LIMIT 1`).get(org) as any;
  return { email: r?.e || '', wa: r?.w || '' };
}
export function riwayatKeterangan(org: string) {
  const ambil = (kolom: string) => (db.prepare(`SELECT ${kolom} v, MAX(created_at) t FROM invoices WHERE organization_id=? AND ${kolom} IS NOT NULL AND ${kolom}<>'' GROUP BY ${kolom} ORDER BY t DESC LIMIT 10`).all(org) as any[]).map((x) => String(x.v));
  return { email: ambil('keterangan_email'), wa: ambil('keterangan_wa') };
}

export function createInvoice(input: { organizationId: string; customerId: string; items: LineInput[]; issueDate?: string; dueDate: string; lokasi?: string; notes?: string; status?: 'draft' | 'sent'; quoteId?: string; number?: string; bankAccountId?: string; ppn?: PpnInput; jumlahSet?: number; signerName?: string; signerTitle?: string; keteranganEmail?: string; keteranganWa?: string; actorId?: string }) {
  if (!input.items.length) throw new Error('Invoice harus memiliki minimal satu item');
  const id = uid('inv');
  const ppn = ppnYangDiizinkan(input.organizationId, input.ppn);
  const jumlahSet = Math.max(1, Math.floor(Number(input.jumlahSet) || 1));
  const sum = totals(input.items, ppn, jumlahSet);
  const status = input.status || 'draft';
  const number = input.number?.trim()
    ? manualNumber(input.organizationId, 'invoice', input.number)
    : nextNumber(input.organizationId, 'invoice');
  // Rekening yang dipilih wajib milik organisasi ini — id-nya datang dari form.
  const bankAccountId = input.bankAccountId
    ? (db.prepare('SELECT id FROM bank_accounts WHERE id=? AND organization_id=?').get(input.bankAccountId, input.organizationId) as any)?.id ?? null
    : null;
  writeTx(() => {
    // Tanpa isian (invoice berulang, konversi penawaran, skrip): pakai kontak terakhir perusahaan.
    const ket = input.keteranganEmail === undefined && input.keteranganWa === undefined ? keteranganTerakhir(input.organizationId) : { email: input.keteranganEmail || '', wa: input.keteranganWa || '' };
    db.prepare('INSERT INTO invoices (id,organization_id,customer_id,quote_id,number,status,issue_date,due_date,subtotal,tax_total,total,balance,notes,public_token,bank_account_id,ppn_enabled,ppn_rate,dua_set,jumlah_set,rumus_set,signer_name,signer_title,sent_at,keterangan_email,keterangan_wa,lokasi,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, input.organizationId, input.customerId, input.quoteId || null, number, status, input.issueDate?.trim() || isoDay(), input.dueDate, sum.subtotal, sum.taxTotal, sum.total, sum.total, input.notes || null, uid('public'), bankAccountId, ppn?.enabled ? 1 : 0, sum.rate || bersihkanTarifPpn(ppn?.rate), jumlahSet > 1 ? 1 : 0, jumlahSet, 'barang', input.signerName?.trim() || null, input.signerTitle?.trim() || null, status === 'sent' ? now() : null, ket.email.trim() || null, ket.wa.trim() || null, input.lokasi?.trim().slice(0, 60) || null, now());
    const stmt = db.prepare('INSERT INTO invoice_items (id,invoice_id,description,quantity,unit_price,tax_rate,category,unit,grup,urutan,line_total) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    input.items.forEach((item, urutan) => stmt.run(uid('item'), id, item.description, item.quantity, item.unitPrice, 0, kategoriValid(item.category), item.unit || null, item.grup || null, urutan, jumlahBaris(item)));
  });
  audit(input.organizationId, 'invoice', id, 'created', { status, items: input.items.length, total: sum.total, number, manual: Boolean(input.number?.trim()), jumlahSet }, input.actorId);
  return getInvoice(id)!;
}

export function createQuote(input: { organizationId: string; customerId: string; items: LineInput[]; expiryDate?: string; notes?: string; subject?: string; ppn?: PpnInput; actorId?: string }) {
  if (!input.items.length) throw new Error('Penawaran harus memiliki minimal satu item');
  const id = uid('qte');
  const ppn = ppnYangDiizinkan(input.organizationId, input.ppn);
  const sum = totals(input.items, ppn);
  writeTx(() => {
    db.prepare('INSERT INTO quotes (id,organization_id,customer_id,number,status,issue_date,expiry_date,subtotal,tax_total,total,notes,subject,ppn_enabled,ppn_rate,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, input.organizationId, input.customerId, nextNumber(input.organizationId, 'quote'), 'draft', isoDay(), input.expiryDate || addDays(new Date(), 14), sum.subtotal, sum.taxTotal, sum.total, input.notes || null, input.subject || null, ppn?.enabled ? 1 : 0, sum.rate || bersihkanTarifPpn(ppn?.rate), now());
    const stmt = db.prepare('INSERT INTO quote_items (id,quote_id,description,quantity,unit_price,tax_rate,category,unit,grup,urutan,line_total) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    input.items.forEach((item, urutan) => stmt.run(uid('qitem'), id, item.description, item.quantity, item.unitPrice, 0, kategoriValid(item.category), item.unit || null, item.grup || null, urutan, jumlahBaris(item)));
  });
  audit(input.organizationId, 'quote', id, 'created', { items: input.items.length, total: sum.total }, input.actorId);
  return getQuote(id)!;
}

export function convertQuote(id: string, org: string, actorId?: string) {
  const quote = getQuote(id);
  if (!quote || quote.organization_id !== org) throw new Error('Penawaran tidak ditemukan');
  if (quote.status === 'converted') throw new Error('Penawaran ini sudah pernah dikonversi');
  const items = getQuoteItems(id).map((i) => ({ description: i.description, quantity: i.quantity, unitPrice: i.unit_price, category: kategoriValid(i.category), unit: i.unit, grup: i.grup }));
  const invoice = createInvoice({ organizationId: org, customerId: quote.customer_id, items, dueDate: addDays(new Date(), 14), notes: quote.notes, status: 'draft', quoteId: id, ppn: { enabled: Boolean(quote.ppn_enabled), rate: Number(quote.ppn_rate ?? PPN_RATE_DEFAULT) }, actorId });
  db.prepare("UPDATE quotes SET status='converted' WHERE id=?").run(id);
  audit(org, 'quote', id, 'converted', { invoiceId: invoice.id }, actorId);
  return invoice;
}

export function sendInvoice(id: string, org: string, actorId?: string) {
  const invoice = getInvoice(id);
  if (!invoice || invoice.organization_id !== org) throw new Error('Invoice tidak ditemukan');
  if (invoice.deleted_at) throw new Error('Invoice yang dihapus tidak bisa dikirim');
  if (invoice.status === 'cancelled') throw new Error('Invoice yang dibatalkan tidak bisa dikirim');
  db.prepare("UPDATE invoices SET status=CASE WHEN status='draft' THEN 'sent' ELSE status END,sent_at=COALESCE(sent_at,?) WHERE id=?").run(now(), id);

  // Tidak ada nominal berkode unik yang dibuat di sini.
  //
  // Dulu setiap invoice yang dikirim mendapat tambahan beberapa rupiah supaya mutasi bank
  // bisa dicocokkan otomatis oleh Moota. Mekanisme itu dicopot atas permintaan pemilik
  // bisnis: pelanggan membayar TEPAT sebesar total tagihan, dan pencocokan dikerjakan
  // manusia lewat halaman Mutasi bank bila suatu saat Moota dinyalakan kembali.
  //
  // Nominal yang ditagih = total apa adanya. Jangan tambahkan apa pun di sini.

  queueJob(id, 'email', 'invoice');
  if (invoice.customer_phone) queueJob(id, 'whatsapp', 'invoice');
  audit(org, 'invoice', id, 'sent', null, actorId);
  return getInvoice(id)!;
}

export function cancelInvoice(id: string, org: string, actorId?: string) {
  const invoice = getInvoice(id);
  if (!invoice || invoice.organization_id !== org) throw new Error('Invoice tidak ditemukan');
  if (invoice.status === 'paid') throw new Error('Invoice yang sudah lunas tidak bisa dibatalkan');
  if (invoice.status === 'cancelled') throw new Error('Invoice ini sudah dibatalkan');
  if (invoice.total !== invoice.balance) throw new Error('Invoice yang sudah menerima pembayaran tidak bisa dibatalkan');
  writeTx(() => {
    db.prepare("UPDATE invoices SET status='cancelled',balance=0,cancelled_at=? WHERE id=?").run(now(), id);
    db.prepare("UPDATE notification_jobs SET status='cancelled' WHERE invoice_id=? AND status='queued'").run(id);
  });
  audit(org, 'invoice', id, 'cancelled', null, actorId);
  return getInvoice(id)!;
}

/**
 * Semua invoice boleh diubah (permintaan pemilik bisnis), kecuali yang sudah dihapus.
 * Untuk invoice yang sudah dibayar, aturan uangnya dijaga di updateInvoice: total baru
 * tidak boleh kurang dari yang sudah diterima.
 */
export function invoiceBisaDiubah(invoice: { deleted_at?: string | null }) {
  return !invoice.deleted_at;
}

/** Batal hanya untuk invoice yang belum menerima uang sama sekali. */
export function invoiceBisaDibatalkan(invoice: { status: string; total: number; balance: number; deleted_at?: string | null }) {
  return !invoice.deleted_at && invoice.status !== 'cancelled' && invoice.status !== 'paid' && invoice.total === invoice.balance;
}

/**
 * Mengubah invoice: pelanggan, tanggal, nomor, rekening, item, PPN, 2 set, penanda tangan,
 * catatan.
 *
 * Uang yang sudah diterima (pembayaran + credit) TETAP: sisa tagihan = total baru dikurangi
 * yang sudah dibayar, dan statusnya mengikuti (lunas / sebagian / belum). Total baru yang
 * lebih kecil dari yang sudah dibayar ditolak — kelebihan itu harus diselesaikan lewat
 * pembayarannya, bukan dihilangkan diam-diam. Invoice batal tetap batal (sisa 0).
 */
export function updateInvoice(id: string, org: string, input: { customerId: string; items: LineInput[]; issueDate?: string; dueDate: string; lokasi?: string; notes?: string; number?: string; bankAccountId?: string; ppn?: PpnInput; jumlahSet?: number; signerName?: string; signerTitle?: string; keteranganEmail?: string; keteranganWa?: string }, actorId?: string) {
  const lama = getInvoice(id);
  if (!lama || lama.organization_id !== org) throw new Error('Invoice tidak ditemukan');
  if (!invoiceBisaDiubah(lama)) throw new Error('Invoice yang sudah dihapus tidak bisa diubah');
  if (!input.items.length) throw new Error('Invoice harus memiliki minimal satu item');
  if (!db.prepare('SELECT 1 FROM customers WHERE id=? AND organization_id=?').get(input.customerId, org)) throw new Error('Pelanggan tidak ditemukan');

  const ppn = ppnYangDiizinkan(org, input.ppn);
  const jumlahSet = Math.max(1, Math.floor(Number(input.jumlahSet) || 1));
  const sum = totals(input.items, ppn, jumlahSet);
  const diminta = input.number?.trim() || lama.number;
  const number = diminta === lama.number ? lama.number : manualNumber(org, 'invoice', diminta);
  const bankAccountId = input.bankAccountId
    ? (db.prepare('SELECT id FROM bank_accounts WHERE id=? AND organization_id=?').get(input.bankAccountId, org) as any)?.id ?? null
    : null;
  const batal = lama.status === 'cancelled';
  const dibayar = batal ? 0 : Math.max(0, Number(lama.total) - Number(lama.balance));
  if (sum.total < dibayar) {
    throw new Error(`Total baru (${new Intl.NumberFormat('id-ID').format(sum.total)}) lebih kecil dari yang sudah dibayar (${new Intl.NumberFormat('id-ID').format(dibayar)}). Koreksi pembayarannya dulu.`);
  }
  const balance = batal ? 0 : sum.total - dibayar;
  const lewatTempo = input.dueDate < isoDay();
  let status: string = lama.status;
  if (!batal) {
    if (dibayar > 0) status = balance === 0 ? 'paid' : lewatTempo ? 'overdue' : 'partial';
    else if (lama.status === 'draft') status = 'draft';
    // Jatuh tempo dimundurkan ke masa depan: invoice tidak lagi terlambat.
    else status = lama.status === 'overdue' && !lewatTempo ? 'sent' : lama.status === 'paid' || lama.status === 'partial' ? 'sent' : lama.status;
  }
  const paidAt = status === 'paid' ? lama.paid_at || now() : null;

  writeTx(() => {
    if (input.keteranganEmail !== undefined || input.keteranganWa !== undefined) {
      db.prepare('UPDATE invoices SET keterangan_email=?, keterangan_wa=? WHERE id=?').run(input.keteranganEmail?.trim() || null, input.keteranganWa?.trim() || null, id);
    }
    if (input.lokasi !== undefined) db.prepare('UPDATE invoices SET lokasi=? WHERE id=?').run(input.lokasi.trim().slice(0, 60) || null, id);
    db.prepare('UPDATE invoices SET customer_id=?,number=?,status=?,paid_at=?,issue_date=?,due_date=?,subtotal=?,tax_total=?,total=?,balance=?,notes=?,bank_account_id=?,ppn_enabled=?,ppn_rate=?,dua_set=?,jumlah_set=?,rumus_set=?,signer_name=?,signer_title=? WHERE id=?')
      .run(input.customerId, number, status, paidAt, input.issueDate?.trim() || lama.issue_date, input.dueDate, sum.subtotal, sum.taxTotal, sum.total, balance, input.notes || null, bankAccountId, ppn?.enabled ? 1 : 0, sum.rate || bersihkanTarifPpn(ppn?.rate), jumlahSet > 1 ? 1 : 0, jumlahSet, 'barang', input.signerName?.trim() || null, input.signerTitle?.trim() || null, id);
    db.prepare('DELETE FROM invoice_items WHERE invoice_id=?').run(id);
    const stmt = db.prepare('INSERT INTO invoice_items (id,invoice_id,description,quantity,unit_price,tax_rate,category,unit,grup,urutan,line_total) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    input.items.forEach((item, urutan) => stmt.run(uid('item'), id, item.description, item.quantity, item.unitPrice, 0, kategoriValid(item.category), item.unit || null, item.grup || null, urutan, jumlahBaris(item)));
  });
  audit(org, 'invoice', id, 'updated', { totalLama: lama.total, total: sum.total, dibayar, status, nomorLama: lama.number !== number ? lama.number : undefined, number, items: input.items.length }, actorId);
  return getInvoice(id)!;
}

/**
 * Menghapus invoice SECARA PERMANEN — barisnya benar-benar hilang dari database.
 *
 * Ini kebalikan sadar dari aturan hapus-lunak di bagian atas berkas, dan karena itu dijaga
 * tiga lapis: hanya role yang diizinkan akses.ts (admin master dan admin), nomor invoice harus
 * diketik ulang persis, dan semuanya terjadi dalam satu transaksi.
 *
 * Relasi yang ditangani, dari yang paling jauh:
 *   credit yang DIPAKAI untuk invoice ini  saldonya dikembalikan ke credit asalnya
 *   kwitansi yang HANYA melunasi invoice ini  ikut dihapus, beserta credit kelebihan
 *                                           bayarnya bila credit itu belum terpakai
 *   mutasi bank yang tercocok              dilepas dan kembali "belum cocok", supaya uang
 *                                           masuknya tetap terlihat dan bisa dicocokkan lagi
 *   tagihan berkode unik, antrean pesan,   dihapus
 *   baris item
 *
 * Dua keadaan DITOLAK alih-alih ditebak: kwitansi yang juga melunasi invoice lain (menghapus
 * sebagiannya mengubah kwitansi yang sudah diterima pelanggan lain), dan credit kelebihan
 * bayar yang sudah terpakai di invoice lain (menghapusnya membuat invoice itu kehilangan
 * asal pelunasannya). Keduanya harus dirapikan manusia lebih dulu.
 *
 * Foreign key aktif di setiap koneksi, jadi bila suatu hari muncul tabel baru yang menunjuk
 * ke invoice dan lupa ditangani di sini, transaksinya gagal utuh — bukan meninggalkan baris
 * yatim.
 */
export function hapusInvoicePermanen(input: { invoiceId: string; organizationId: string; konfirmasiNomor: string; actorId: string }) {
  const invoice = db.prepare('SELECT * FROM invoices WHERE id=? AND organization_id=?').get(input.invoiceId, input.organizationId) as any;
  if (!invoice) throw new Error('Invoice tidak ditemukan');
  if (String(input.konfirmasiNomor || '').trim() !== invoice.number) {
    throw new Error('Nomor invoice yang diketik tidak sama persis — invoice tidak dihapus');
  }

  const ringkasan = writeTx(() => hapusIsiInvoice(invoice));

  // Jejak audit sengaja tetap ada dan mencatat isi invoice yang dihapus: barisnya sudah
  // hilang, jadi inilah satu-satunya tempat orang bisa tahu apa yang pernah ada.
  audit(input.organizationId, 'invoice', invoice.id, 'hard_deleted', {
    number: invoice.number, customer_id: invoice.customer_id, total: invoice.total, balance: invoice.balance,
    status: invoice.status, issue_date: invoice.issue_date, ...ringkasan,
  }, input.actorId);
  return { number: invoice.number as string, ...ringkasan };
}

/**
 * Isi penghapusan permanen satu invoice beserta relasinya. WAJIB dipanggil di dalam writeTx —
 * dipakai hapusInvoicePermanen dan hapusPelangganPermanen (invoice yang sudah di Arsip).
 */
function hapusIsiInvoice(invoice: any) {
  // 1. Credit yang dipakai melunasi invoice ini: kembalikan saldonya.
  const pemakaian = db.prepare('SELECT * FROM credit_applications WHERE invoice_id=?').all(invoice.id) as any[];
  for (const a of pemakaian) {
    db.prepare('UPDATE credits SET balance=balance+? WHERE id=?').run(a.amount, a.credit_id);
  }
  db.prepare('DELETE FROM credit_applications WHERE invoice_id=?').run(invoice.id);

  // 2. Kwitansi yang melunasi invoice ini.
  const kwitansi = db.prepare(
    `SELECT DISTINCT p.* FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.invoice_id=?`
  ).all(invoice.id) as any[];
  const kwitansiDihapus: string[] = [];
  const creditDihapus: string[] = [];
  for (const p of kwitansi) {
    const lain = db.prepare('SELECT count(*) c FROM payment_allocations WHERE payment_id=? AND invoice_id<>?').get(p.id, invoice.id) as any;
    if (lain.c > 0) throw new Error(`Kwitansi ${p.number} juga melunasi invoice lain. Rapikan kwitansi itu lebih dulu.`);
    const credits = db.prepare('SELECT * FROM credits WHERE payment_id=?').all(p.id) as any[];
    for (const c of credits) {
      const dipakai = db.prepare('SELECT count(*) c FROM credit_applications WHERE credit_id=?').get(c.id) as any;
      if (dipakai.c > 0) throw new Error(`Credit ${c.number} dari kelebihan bayar invoice ini sudah dipakai di invoice lain.`);
      db.prepare('DELETE FROM credits WHERE id=?').run(c.id);
      creditDihapus.push(c.number);
    }
    db.prepare('UPDATE bank_mutations SET matched_payment_id=NULL WHERE matched_payment_id=?').run(p.id);
    db.prepare('DELETE FROM payment_allocations WHERE payment_id=?').run(p.id);
    db.prepare('DELETE FROM payments WHERE id=?').run(p.id);
    kwitansiDihapus.push(p.number);
  }

  // 3. Mutasi bank yang dulu tercocok (sebelum mutasi menjadi catatan saja): lepaskan tautannya.
  const mutasi = db.prepare(
    `UPDATE bank_mutations SET status='masuk', matched_invoice_id=NULL, matched_payment_id=NULL, note=?
     WHERE matched_invoice_id=?`
  ).run(`Invoice ${invoice.number} dihapus permanen`, invoice.id).changes;
  db.prepare('UPDATE payment_intents SET matched_mutation_id=NULL WHERE invoice_id=?').run(invoice.id);
  db.prepare('DELETE FROM payment_intents WHERE invoice_id=?').run(invoice.id);

  // 4. Isi invoice itu sendiri.
  db.prepare('DELETE FROM notification_jobs WHERE invoice_id=?').run(invoice.id);
  db.prepare('DELETE FROM invoice_items WHERE invoice_id=?').run(invoice.id);
  db.prepare('DELETE FROM invoices WHERE id=?').run(invoice.id);

  return { kwitansiDihapus, creditDihapus, creditDikembalikan: pemakaian.length, mutasiDilepas: mutasi };
}

export type DokumenPenghalang = { jenis: string; id: string; nomor: string; href: string | null };

/**
 * Dokumen AKTIF yang menghalangi penghapusan pelanggan, lengkap dengan nomor & tautannya.
 *
 * Aktif = belum dihapus lunak; penawaran juga belum dikonversi; template berulang yang masih
 * jalan. Dokumen non-aktif (di Arsip / dikonversi) TIDAK menghalangi — ia ikut dihapus permanen
 * bersama pelanggannya (keputusan pemilik 19/11/2026). Selalu dibatasi perusahaan + pelanggan.
 */
export function dokumenAktifPelanggan(organizationId: string, customerId: string): DokumenPenghalang[] {
  const ambil = (jenis: string, sql: string, href: (id: string) => string | null) =>
    (db.prepare(sql).all(organizationId, customerId) as { id: string; nomor: string }[]).map((r) => ({ jenis, id: r.id, nomor: r.nomor, href: href(r.id) }));
  return [
    ...ambil('invoice', 'SELECT id, number nomor FROM invoices WHERE organization_id=? AND customer_id=? AND deleted_at IS NULL ORDER BY issue_date', (id) => `/invoices/${id}`),
    ...ambil('penawaran', "SELECT id, number nomor FROM quotes WHERE organization_id=? AND customer_id=? AND deleted_at IS NULL AND status<>'converted' ORDER BY issue_date", (id) => `/quotes/${id}`),
    ...ambil('kwitansi', 'SELECT id, number nomor FROM payments WHERE organization_id=? AND customer_id=? AND deleted_at IS NULL ORDER BY paid_at', (id) => `/payments/${id}`),
    ...ambil('credit', 'SELECT id, number nomor FROM credits WHERE organization_id=? AND customer_id=? AND deleted_at IS NULL ORDER BY created_at', (id) => `/credits/${id}`),
    ...ambil('template berulang', "SELECT id, coalesce(nullif(trim(name),''), id) nomor FROM recurring_templates WHERE organization_id=? AND customer_id=? AND deleted_at IS NULL AND active=1", () => '/recurring'),
  ];
}

/** "1 penawaran aktif: TTQ/2026/00003; 2 invoice aktif: …" */
export function teksDokumenPenghalang(daftar: DokumenPenghalang[]) {
  const kelompok = new Map<string, string[]>();
  for (const d of daftar) kelompok.set(d.jenis, [...(kelompok.get(d.jenis) ?? []), d.nomor]);
  return [...kelompok].map(([jenis, nomor]) => `${nomor.length} ${jenis} aktif: ${nomor.join(', ')}`).join('; ');
}

/**
 * Menghapus pelanggan SECARA PERMANEN beserta kontaknya.
 *
 * Ditolak selama pelanggan masih punya dokumen AKTIF (lihat dokumenAktifPelanggan); pesannya
 * menyebut jenis & nomor tiap dokumen. Dokumen NON-aktif — invoice/penawaran/kwitansi/credit/
 * template yang sudah di Arsip, penawaran yang sudah dikonversi, template yang dijeda — ikut
 * dihapus permanen dalam transaksi yang sama (foreign key menuntutnya; keputusan pemilik
 * 19/11/2026). Invoice memakai aturan hapusIsiInvoice (kwitansi, credit, mutasi ikut dirapikan).
 *
 * Konfirmasinya nama pelanggan yang diketik ulang persis. Pemanggil wajib memeriksa
 * izin pelanggan.hapus (akses.ts).
 */
export function hapusPelangganPermanen(input: { customerId: string; organizationId: string; konfirmasiNama: string; actorId: string }) {
  const pelanggan = getCustomer(input.customerId, input.organizationId);
  if (!pelanggan) throw new Error('Pelanggan tidak ditemukan');
  if (String(input.konfirmasiNama || '').trim() !== String(pelanggan.name).trim()) {
    throw new Error('Nama pelanggan yang diketik tidak sama persis — pelanggan tidak dihapus');
  }
  const penghalang = dokumenAktifPelanggan(input.organizationId, pelanggan.id);
  if (penghalang.length) throw new Error(`Pelanggan masih punya ${teksDokumenPenghalang(penghalang)}. Hapus dokumennya lebih dulu.`);

  const org = input.organizationId;
  const ringkasan = writeTx(() => {
    const id = pelanggan.id;
    const nomor = (sql: string) => (db.prepare(sql).all(org, id) as { number: string }[]).map((r) => r.number);
    // Invoice non-aktif (di Arsip) — beserta kwitansi/credit yang hanya melunasinya.
    const invoice = db.prepare('SELECT * FROM invoices WHERE organization_id=? AND customer_id=?').all(org, id) as any[];
    for (const inv of invoice) hapusIsiInvoice(inv);
    // Penawaran non-aktif (di Arsip / dikonversi).
    const penawaran = nomor('SELECT number FROM quotes WHERE organization_id=? AND customer_id=?');
    db.prepare('UPDATE invoices SET quote_id=NULL WHERE quote_id IN (SELECT id FROM quotes WHERE organization_id=? AND customer_id=?)').run(org, id);
    db.prepare('DELETE FROM quote_items WHERE quote_id IN (SELECT id FROM quotes WHERE organization_id=? AND customer_id=?)').run(org, id);
    db.prepare('DELETE FROM quotes WHERE organization_id=? AND customer_id=?').run(org, id);
    // Kwitansi non-aktif yang tersisa (tidak lagi melunasi invoice mana pun).
    const kwitansi = db.prepare('SELECT id, number FROM payments WHERE organization_id=? AND customer_id=?').all(org, id) as any[];
    for (const k of kwitansi) {
      const lain = db.prepare('SELECT count(*) c FROM payment_allocations WHERE payment_id=?').get(k.id) as any;
      if (lain.c > 0) throw new Error(`Kwitansi ${k.number} masih melunasi invoice pelanggan lain. Rapikan kwitansi itu lebih dulu.`);
      db.prepare('UPDATE bank_mutations SET matched_payment_id=NULL WHERE matched_payment_id=?').run(k.id);
      db.prepare('UPDATE credits SET payment_id=NULL WHERE payment_id=?').run(k.id);
      db.prepare('DELETE FROM payments WHERE id=?').run(k.id);
    }
    // Credit non-aktif.
    const credit = db.prepare('SELECT id, number FROM credits WHERE organization_id=? AND customer_id=?').all(org, id) as any[];
    for (const c of credit) {
      const dipakai = db.prepare('SELECT count(*) c FROM credit_applications WHERE credit_id=?').get(c.id) as any;
      if (dipakai.c > 0) throw new Error(`Credit ${c.number} sudah dipakai di invoice lain. Rapikan credit itu lebih dulu.`);
      db.prepare('DELETE FROM credits WHERE id=?').run(c.id);
    }
    // Template berulang yang di Arsip / dijeda.
    db.prepare('DELETE FROM recurring_items WHERE template_id IN (SELECT id FROM recurring_templates WHERE organization_id=? AND customer_id=?)').run(org, id);
    const template = db.prepare('DELETE FROM recurring_templates WHERE organization_id=? AND customer_id=?').run(org, id).changes;
    const kontak = db.prepare('DELETE FROM contacts WHERE customer_id=?').run(id).changes;
    db.prepare('DELETE FROM customers WHERE id=? AND organization_id=?').run(id, org);
    return {
      kontakDihapus: kontak, invoiceArsipDihapus: invoice.map((i) => i.number), penawaranDihapus: penawaran,
      kwitansiDihapus: kwitansi.map((k) => k.number), creditDihapus: credit.map((c) => c.number), templateDihapus: template,
    };
  });
  audit(org, 'customer', pelanggan.id, 'hard_deleted', { name: pelanggan.name, email: pelanggan.email, phone: pelanggan.phone, ...ringkasan }, input.actorId);
  return { ...pelanggan, ...ringkasan };
}

/* ---------- pembayaran ---------- */

/** Status verifikasi pembayaran. Hanya 'terverifikasi' yang mengurangi sisa tagihan. */
export const STATUS_PEMBAYARAN = ['menunggu', 'terverifikasi', 'ditolak'] as const;
export type StatusPembayaran = (typeof STATUS_PEMBAYARAN)[number];
export const LABEL_STATUS_PEMBAYARAN: Record<StatusPembayaran, string> = {
  menunggu: 'Menunggu Verifikasi',
  terverifikasi: 'Terverifikasi',
  ditolak: 'Ditolak',
};

/** Nominal tagihan yang sedang diajukan (menunggu verifikasi) untuk satu invoice. */
export const jumlahMenungguInvoice = (invoiceId: string) => (db.prepare(
  `SELECT COALESCE(SUM(a.amount),0) v FROM payment_allocations a JOIN payments p ON p.id=a.payment_id
   WHERE a.invoice_id=? AND p.status='menunggu' AND p.deleted_at IS NULL`
).get(invoiceId) as { v: number }).v;

/** Jumlah pembayaran yang menunggu verifikasi di satu perusahaan (untuk lencana di menu). */
export const jumlahPembayaranMenunggu = (org: string) => (db.prepare(
  "SELECT count(*) c FROM payments WHERE organization_id=? AND status='menunggu' AND deleted_at IS NULL"
).get(org) as { c: number }).c;

/**
 * Mencatat pembayaran atas sebuah invoice. Pembayaran lahir berstatus MENUNGGU VERIFIKASI:
 * sisa tagihan invoice belum berubah sampai pembayaran diverifikasi (verifikasiPembayaran).
 *
 * POTONGAN PPh. `amount` adalah NOMINAL TAGIHAN yang dilunasi. Bila pelanggan memotong PPh,
 * uang yang benar-benar masuk = amount - pph.amount; itu yang disimpan di payments.amount
 * (dijumlahkan laporan kas), sedangkan invoice berkurang sebesar nominal tagihan karena
 * potongannya dibuktikan dengan bukti potong. Kelebihan bayar tidak bisa digabung dengan PPh.
 *
 * Kelebihan bayar tanpa PPh diterima; saat diverifikasi selisihnya menjadi credit pelanggan.
 */
export function recordPayment(input: {
  organizationId: string; customerId: string; invoiceId: string; amount: number;
  method: string; reference?: string; number?: string; actorId?: string; allowOverpayment?: boolean;
  pph?: Pph; signerName?: string | null; signerTitle?: string | null;
}) {
  const invoice = getInvoice(input.invoiceId);
  if (!invoice || invoice.organization_id !== input.organizationId) throw new Error('Invoice tidak ditemukan');
  if (invoice.deleted_at) throw new Error('Invoice ini sudah dihapus, pulihkan dulu sebelum mencatat pembayaran');
  if (invoice.status === 'cancelled') throw new Error('Invoice ini sudah dibatalkan');
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('Jumlah pembayaran harus lebih besar dari nol');
  if (!Number.isInteger(input.amount)) throw new Error('Jumlah pembayaran harus bilangan bulat rupiah');

  // Sisa yang masih bisa diajukan: sisa tagihan dikurangi pembayaran lain yang belum diverifikasi.
  const sisa = Math.max(0, invoice.balance - jumlahMenungguInvoice(invoice.id));
  if (sisa === 0) throw new Error('Tidak ada sisa tagihan yang bisa dibayar (mungkin masih ada pembayaran yang menunggu verifikasi)');
  if (input.allowOverpayment === false && input.amount > sisa) throw new Error(`Jumlah melebihi sisa tagihan (${sisa})`);

  const pph = input.pph && input.pph.amount > 0 ? input.pph : null;
  if (pph && pph.amount >= input.amount) throw new Error('Potongan PPh harus lebih kecil dari nominal tagihan');
  if (pph && input.amount > sisa) {
    throw new Error(`Nominal tagihan melebihi sisa tagihan (${sisa}) — kelebihan bayar tidak bisa digabung dengan potongan PPh`);
  }
  const diterima = input.amount - (pph?.amount ?? 0);

  const id = uid('pay');
  const number = input.number?.trim()
    ? manualNumber(input.organizationId, 'payment', input.number)
    : nomorKwitansiDari(input.organizationId, invoice.number);

  writeTx(() => {
    db.prepare(`INSERT INTO payments (id,organization_id,customer_id,number,amount,gross_amount,pph_mode,pph_rate,pph_amount,signer_name,signer_title,method,reference,paid_at,status,dicatat_oleh,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'menunggu',?,?)`)
      .run(id, input.organizationId, invoice.customer_id, number, diterima, input.amount,
           input.pph?.mode ?? null, input.pph?.mode === 'persen' ? input.pph.rate : null, pph?.amount ?? 0,
           input.signerName?.trim() || null, input.signerTitle?.trim() || null,
           input.method, input.reference || null, now(), input.actorId || null, now());
    // Alokasi sementara: nominal yang diajukan untuk invoice ini (paling banyak sebesar sisanya).
    db.prepare('INSERT INTO payment_allocations (id,payment_id,invoice_id,amount) VALUES (?,?,?,?)')
      .run(uid('alloc'), id, input.invoiceId, Math.min(input.amount, sisa));
  });

  audit(input.organizationId, 'payment', id, 'recorded',
    { invoiceId: input.invoiceId, nominalTagihan: input.amount, potonganPph: pph?.amount ?? 0, diterima, method: input.method, status: 'menunggu' }, input.actorId);

  // paymentId: kwitansi yang baru dibuat (dipakai pencegah kiriman ganda, lib/dokumenHapus).
  return { ...getInvoice(input.invoiceId)!, paymentId: id };
}

function ambilPembayaranMenunggu(paymentId: string, org: string) {
  const p = db.prepare('SELECT * FROM payments WHERE id=? AND organization_id=?').get(paymentId, org) as any;
  if (!p) throw new Error('Pembayaran tidak ditemukan');
  if (p.deleted_at) throw new Error('Pembayaran ini sudah dihapus');
  if (p.status !== 'menunggu') throw new Error(`Pembayaran ini sudah ${p.status === 'terverifikasi' ? 'diverifikasi' : 'ditolak'}`);
  return p;
}

/**
 * Memverifikasi pembayaran: baru di sini sisa tagihan invoice berkurang dan statusnya menjadi
 * Sebagian atau Lunas. Kelebihan bayar (tanpa PPh) menjadi credit pelanggan.
 */
export function verifikasiPembayaran(input: { paymentId: string; organizationId: string; actorId: string }) {
  const p = ambilPembayaranMenunggu(input.paymentId, input.organizationId);
  const alokasi = db.prepare('SELECT * FROM payment_allocations WHERE payment_id=?').get(p.id) as any;
  if (!alokasi) throw new Error('Pembayaran ini tidak terhubung ke invoice mana pun');
  const invoice = getInvoice(alokasi.invoice_id);
  if (!invoice || invoice.deleted_at) throw new Error('Invoice pembayaran ini sudah dihapus');
  if (invoice.status === 'cancelled') throw new Error('Invoice pembayaran ini sudah dibatalkan');

  const nominal = Number(p.gross_amount ?? p.amount);
  const adaPph = Number(p.pph_amount) > 0;
  if (adaPph && nominal > invoice.balance) {
    throw new Error(`Sisa tagihan ${invoice.number} sekarang ${invoice.balance}, lebih kecil dari nominal pembayaran ber-PPh ini. Tolak pembayaran ini lalu catat ulang.`);
  }
  const dialokasikan = Math.min(nominal, invoice.balance);
  const kelebihan = nominal - dialokasikan;
  let creditId: string | null = null;

  writeTx(() => {
    const balance = invoice.balance - dialokasikan;
    db.prepare('UPDATE payment_allocations SET amount=? WHERE id=?').run(dialokasikan, alokasi.id);
    db.prepare('UPDATE invoices SET balance=?,status=?,paid_at=? WHERE id=?')
      .run(balance, balance === 0 ? 'paid' : invoice.due_date < isoDay() ? 'overdue' : 'partial', balance === 0 ? now() : null, invoice.id);
    if (balance === 0) db.prepare("UPDATE notification_jobs SET status='cancelled' WHERE invoice_id=? AND status='queued' AND type='reminder'").run(invoice.id);
    if (kelebihan > 0) {
      creditId = uid('crd');
      db.prepare('INSERT INTO credits (id,organization_id,customer_id,number,amount,balance,source,payment_id,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(creditId, input.organizationId, invoice.customer_id, nextNumber(input.organizationId, 'credit'), kelebihan, kelebihan,
             'overpayment', p.id, `Kelebihan bayar atas ${invoice.number}`, now());
    }
    db.prepare("UPDATE payments SET status='terverifikasi', diverifikasi_oleh=?, diverifikasi_at=?, alasan_tolak=NULL WHERE id=?")
      .run(input.actorId, now(), p.id);
  });

  audit(input.organizationId, 'payment', p.id, 'verified', { invoice: invoice.number, dialokasikan, kelebihan }, input.actorId);
  if (creditId) audit(input.organizationId, 'credit', creditId, 'created', { dari: 'kelebihan bayar', amount: kelebihan }, input.actorId);
  return { payment: p, invoice: getInvoice(invoice.id)! };
}

/** Menolak pembayaran (mis. dana tidak ditemukan di rekening). Invoice tidak berubah. */
export function tolakPembayaran(input: { paymentId: string; organizationId: string; alasan: string; actorId: string }) {
  const alasan = String(input.alasan || '').trim();
  if (alasan.length < 3) throw new Error('Tulis alasan penolakan (minimal 3 karakter)');
  const p = ambilPembayaranMenunggu(input.paymentId, input.organizationId);
  db.prepare("UPDATE payments SET status='ditolak', diverifikasi_oleh=?, diverifikasi_at=?, alasan_tolak=? WHERE id=?")
    .run(input.actorId, now(), alasan.slice(0, 300), p.id);
  audit(input.organizationId, 'payment', p.id, 'rejected', { alasan }, input.actorId);
  const alokasi = db.prepare('SELECT invoice_id FROM payment_allocations WHERE payment_id=?').get(p.id) as any;
  return { payment: p, invoiceId: alokasi?.invoice_id as string | undefined };
}

/* ---------- credit (nota kredit) ---------- */

export const getCredit = (id: string) => db.prepare(
  'SELECT cr.*, c.name customer_name FROM credits cr JOIN customers c ON c.id=cr.customer_id WHERE cr.id=?'
).get(id) as any;

export const listCredits = (org: string) => db.prepare(
  `SELECT cr.*, c.name customer_name FROM credits cr JOIN customers c ON c.id=cr.customer_id
   WHERE cr.organization_id=? AND ${AKTIF('cr')} ORDER BY cr.created_at DESC`
).all(org) as any[];

/** Sisa saldo credit milik satu pelanggan. */
export const customerCreditBalance = (customerId: string) => (db.prepare(
  'SELECT COALESCE(SUM(balance),0) v FROM credits WHERE customer_id=? AND deleted_at IS NULL'
).get(customerId) as any).v as number;

export const listCreditApplications = (creditId: string) => db.prepare(
  `SELECT a.*, i.number invoice_number, i.id invoice_id FROM credit_applications a
   JOIN invoices i ON i.id=a.invoice_id WHERE a.credit_id=? ORDER BY a.created_at`
).all(creditId) as any[];

/** Credit yang masih punya saldo, untuk dipilih saat membayar sebuah invoice. */
export const availableCredits = (org: string, customerId: string) => db.prepare(
  `SELECT * FROM credits WHERE organization_id=? AND customer_id=? AND balance>0 AND deleted_at IS NULL
   ORDER BY created_at`
).all(org, customerId) as any[];

/** Menerbitkan credit secara manual, mis. potongan atau pengembalian. */
export function createCredit(input: { organizationId: string; customerId: string; amount: number; notes?: string; actorId?: string }) {
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new Error('Nilai credit harus bilangan bulat lebih dari nol');
  const pelanggan = db.prepare('SELECT id FROM customers WHERE id=? AND organization_id=? AND deleted_at IS NULL').get(input.customerId, input.organizationId);
  if (!pelanggan) throw new Error('Pelanggan tidak ditemukan');

  const id = uid('crd');
  db.prepare('INSERT INTO credits (id,organization_id,customer_id,number,amount,balance,source,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, input.organizationId, input.customerId, nextNumber(input.organizationId, 'credit'), input.amount, input.amount, 'manual', input.notes || null, now());
  audit(input.organizationId, 'credit', id, 'created', { dari: 'manual', amount: input.amount }, input.actorId);
  return getCredit(id);
}

/**
 * Memakai credit untuk mengurangi sisa tagihan sebuah invoice.
 *
 * Tidak membuat baris pembayaran: uangnya sudah pernah masuk saat credit terbentuk.
 * Mencatatnya sebagai pembayaran baru akan menghitung uang yang sama dua kali di laporan.
 */
export function applyCredit(input: { creditId: string; invoiceId: string; amount: number; organizationId: string; actorId?: string }) {
  const credit = getCredit(input.creditId);
  if (!credit || credit.organization_id !== input.organizationId) throw new Error('Credit tidak ditemukan');
  if (credit.deleted_at) throw new Error('Credit ini sudah dihapus');

  const invoice = getInvoice(input.invoiceId);
  if (!invoice || invoice.organization_id !== input.organizationId) throw new Error('Invoice tidak ditemukan');
  if (invoice.deleted_at) throw new Error('Invoice ini sudah dihapus');
  if (invoice.status === 'cancelled') throw new Error('Invoice ini sudah dibatalkan');
  if (invoice.customer_id !== credit.customer_id) throw new Error('Credit hanya bisa dipakai untuk invoice pelanggan yang sama');
  if (invoice.balance <= 0) throw new Error('Invoice ini sudah tidak punya sisa tagihan');

  const jumlah = Math.min(Number(input.amount) || 0, credit.balance, invoice.balance);
  if (!Number.isInteger(jumlah) || jumlah <= 0) throw new Error('Jumlah yang dipakai harus bilangan bulat lebih dari nol');

  writeTx(() => {
    db.prepare('INSERT INTO credit_applications (id,credit_id,invoice_id,amount,created_at) VALUES (?,?,?,?,?)')
      .run(uid('capp'), input.creditId, input.invoiceId, jumlah, now());
    db.prepare('UPDATE credits SET balance=balance-? WHERE id=?').run(jumlah, input.creditId);
    const balance = invoice.balance - jumlah;
    db.prepare('UPDATE invoices SET balance=?,status=?,paid_at=? WHERE id=?')
      .run(balance, balance === 0 ? 'paid' : 'partial', balance === 0 ? now() : null, input.invoiceId);
    if (balance === 0) db.prepare("UPDATE notification_jobs SET status='cancelled' WHERE invoice_id=? AND status='queued' AND type='reminder'").run(input.invoiceId);
  });

  audit(input.organizationId, 'credit', input.creditId, 'applied', { invoice: invoice.number, amount: jumlah }, input.actorId);
  return { credit: getCredit(input.creditId), invoice: getInvoice(input.invoiceId), applied: jumlah };
}

/* ---------- rekening bank & mutasi (Moota) ---------- */

export const listBankAccounts = (org: string) => db.prepare(
  `SELECT * FROM bank_accounts b WHERE organization_id=? AND ${AKTIF('b')} AND active=1 ORDER BY created_at`
).all(org) as any[];

export const getBankAccount = (id: string) => db.prepare('SELECT * FROM bank_accounts WHERE id=?').get(id) as any;

/**
 * Semua rekening, termasuk yang sudah dinonaktifkan.
 *
 * listBankAccounts() hanya memberi yang aktif karena itulah yang boleh dipilih untuk invoice
 * baru. Halaman pengaturan butuh daftar utuh: rekening yang dinonaktifkan masih tercetak
 * pada invoice lama, jadi menyembunyikannya sama sekali membuat orang mengira datanya hilang.
 */
export const listAllBankAccounts = (org: string) => db.prepare(
  `SELECT b.*, (SELECT count(*) FROM invoices i WHERE i.bank_account_id=b.id) invoice_count
   FROM bank_accounts b WHERE organization_id=? AND ${AKTIF('b')} ORDER BY active DESC, created_at`
).all(org) as any[];

/**
 * Menyalakan atau mematikan sebuah rekening.
 *
 * Dinonaktifkan, bukan dihapus: invoice yang sudah terbit menunjuk ke baris ini, dan
 * menghapusnya akan membuat dokumen lama kehilangan rekening tujuan yang pernah dicetak
 * di sana.
 */
export function setBankAccountActive(id: string, org: string, active: boolean, actorId?: string) {
  const hasil = db.prepare('UPDATE bank_accounts SET active=? WHERE id=? AND organization_id=?').run(active ? 1 : 0, id, org);
  if (!hasil.changes) throw new Error('Rekening tidak ditemukan');
  audit(org, 'bank_account', id, active ? 'activated' : 'paused', null, actorId);
  return getBankAccount(id);
}

/**
 * Organisasi pemilik rekening yang disebut sebuah mutasi.
 *
 * Moota tidak mengirim id organisasi, jadi kepemilikan disimpulkan dari rekeningnya.
 * Bila rekeningnya tidak dikenali, mutasi tetap harus tercatat di suatu tempat agar
 * bisa dicocokkan manual — organisasi tertua yang dipakai sebagai penampung.
 */
export function findOrganizationForMutation(bankId: string | null, accountNumber: string | null) {
  const bank = db.prepare(
    `SELECT organization_id FROM bank_accounts WHERE deleted_at IS NULL
     AND ((? IS NOT NULL AND moota_bank_id=?) OR (? IS NOT NULL AND replace(account_number,'-','')=replace(?,'-','')))
     LIMIT 1`
  ).get(bankId, bankId, accountNumber, accountNumber) as any;
  if (bank) return bank.organization_id as string;
  const pertama = db.prepare('SELECT id FROM organizations ORDER BY created_at LIMIT 1').get() as any;
  return (pertama?.id as string) || null;
}

export function createBankAccount(input: {
  organizationId: string; bankName: string; accountNumber: string; accountHolder: string;
  mootaBankId?: string; actorId?: string;
}) {
  const bankName = input.bankName?.trim();
  const accountNumber = input.accountNumber?.trim();
  const accountHolder = input.accountHolder?.trim();
  if (!bankName || !accountNumber || !accountHolder) throw new Error('Nama bank, nomor rekening, dan nama pemilik wajib diisi');

  const id = uid('bank');
  db.prepare('INSERT INTO bank_accounts (id,organization_id,moota_bank_id,bank_name,account_number,account_holder,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, input.organizationId, input.mootaBankId?.trim() || null, bankName, accountNumber, accountHolder, now());
  audit(input.organizationId, 'bank_account', id, 'created', { bankName, accountNumber }, input.actorId);
  return getBankAccount(id);
}

/* ---------- mutasi bank (Moota) ---------- */

/**
 * Mutasi rekening dari Moota dipakai sebagai CATATAN, bukan sebagai pembayaran.
 *
 * Setiap mutasi disimpan apa adanya (beserta payload mentahnya) dengan status:
 *   masuk   uang masuk (kredit)
 *   keluar  uang keluar (debit)
 *
 * Tidak ada pencocokan ke invoice, otomatis maupun manual, dan tidak ada kode unik.
 * Invoice tetap hanya lunas lewat "Catat pembayaran" di halaman invoice — sehingga tidak
 * ada jalan dari internet untuk mengubah status tagihan. Mutasi masuk yang belum dilihat
 * ditandai sebagai notifikasi di aplikasi, dan bila nomornya diisi, dikabarkan lewat
 * WhatsApp.
 */
export function listMutations(org: string, opts: { type?: 'CR' | 'DB'; dari?: string; sampai?: string; cari?: string; limit?: number } = {}) {
  const syarat = ['m.organization_id=?'];
  const nilai: any[] = [org];
  if (opts.type) { syarat.push('m.type=?'); nilai.push(opts.type); }
  // Tanggal mutasi menurut bank (mutation_at); bila Moota tidak menyebutnya, waktu diterima.
  if (opts.dari) { syarat.push('substr(COALESCE(m.mutation_at, m.received_at),1,10)>=?'); nilai.push(opts.dari); }
  if (opts.sampai) { syarat.push('substr(COALESCE(m.mutation_at, m.received_at),1,10)<=?'); nilai.push(opts.sampai); }
  if (opts.cari?.trim()) { syarat.push('m.description LIKE ? COLLATE NOCASE'); nilai.push(`%${opts.cari.trim()}%`); }
  nilai.push(opts.limit ?? 500);
  return db.prepare(
    `SELECT m.*, b.bank_name, b.account_number bank_account_number FROM bank_mutations m
     LEFT JOIN bank_accounts b ON b.id=m.bank_account_id
     WHERE ${syarat.join(' AND ')}
     ORDER BY COALESCE(m.mutation_at, m.received_at) DESC, m.received_at DESC LIMIT ?`
  ).all(...nilai) as any[];
}

export const getMutation = (id: string) => db.prepare('SELECT * FROM bank_mutations WHERE id=?').get(id) as any;

/** Uang masuk yang belum dilihat siapa pun di bisnis ini — angka notifikasi di aplikasi. */
export const countMutasiBaru = (org: string) => (db.prepare(
  "SELECT count(*) c FROM bank_mutations WHERE organization_id=? AND type='CR' AND dilihat_at IS NULL"
).get(org) as any).c as number;

/** Rekap uang masuk dalam rentang tanggal terima (YYYY-MM-DD), untuk ringkasan halaman. */
export const rekapUangMasuk = (org: string, dari: string, tipe: 'CR' | 'DB' = 'CR') => db.prepare(
  "SELECT count(*) jumlah, COALESCE(sum(amount),0) total FROM bank_mutations WHERE organization_id=? AND type=? AND substr(COALESCE(mutation_at, received_at),1,10)>=?"
).get(org, tipe, dari) as { jumlah: number; total: number };

/** Saldo rekening menurut mutasi Moota yang paling akhir (yang menyertakan saldo). */
export const saldoTerakhir = (org: string) => db.prepare(
  `SELECT m.balance, m.mutation_at, m.received_at, b.bank_name, b.account_number bank_account_number FROM bank_mutations m
   LEFT JOIN bank_accounts b ON b.id=m.bank_account_id
   WHERE m.organization_id=? AND m.balance IS NOT NULL
   ORDER BY m.received_at DESC, COALESCE(m.mutation_at, m.received_at) DESC LIMIT 1`
).get(org) as any;

/** Dipanggil saat halaman Mutasi bank dibuka: semua uang masuk dianggap sudah dilihat. */
export function tandaiMutasiDilihat(org: string) {
  return db.prepare("UPDATE bank_mutations SET dilihat_at=? WHERE organization_id=? AND dilihat_at IS NULL").run(now(), org).changes;
}

/** Hasil pengiriman notifikasi WhatsApp untuk satu mutasi, supaya terlihat di halaman. */
export function catatNotifMutasi(id: string, detail: string) {
  db.prepare('UPDATE bank_mutations SET notif_detail=? WHERE id=?').run(detail.slice(0, 500), id);
}

/** Nomor WhatsApp penerima kabar uang masuk; boleh beberapa, dipisah koma. Kosong = mati. */
export function setNotifMutasiWa(org: string, nilai: string, userId: string) {
  if (!bolehMembuka(userId, org)) throw new Error('Anda tidak punya akses ke perusahaan itu');
  const bersih = String(nilai || '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 5).join(', ');
  if (bersih.length > 200) throw new Error('Daftar nomor terlalu panjang');
  db.prepare('UPDATE organizations SET notif_mutasi_wa=? WHERE id=?').run(bersih || null, org);
  audit(org, 'organization', org, 'notif_mutasi_diubah', { nomor: bersih ? bersih.split(', ').length : 0 }, userId);
  return getOrganization(org);
}

export type MutationInput = {
  mutationId: string; bankId: string | null; accountNumber: string | null;
  type: 'CR' | 'DB'; amount: number; description: string; balance: number | null;
  mutationAt: string | null; raw: unknown;
};

export type MutationOutcome = 'masuk' | 'keluar' | 'duplicate';

/**
 * Menyimpan satu mutasi dari Moota.
 *
 * Idempoten lewat UNIQUE pada moota_mutation_id: Moota mengirim ulang webhook yang gagal,
 * dan kiriman ulang tidak boleh tercatat (atau dikabarkan) dua kali.
 */
export function ingestMutation(org: string, m: MutationInput): { outcome: MutationOutcome; mutationId: string; bank?: any } {
  const sudahAda = db.prepare('SELECT id FROM bank_mutations WHERE moota_mutation_id=?').get(m.mutationId) as any;
  if (sudahAda) return { outcome: 'duplicate', mutationId: sudahAda.id };

  // Rekening dikenali dari id Moota atau nomor rekeningnya.
  const bank = db.prepare(
    `SELECT * FROM bank_accounts WHERE organization_id=? AND deleted_at IS NULL
     AND (moota_bank_id=? OR replace(replace(replace(account_number,'-',''),' ',''),'.','')=replace(replace(replace(?,'-',''),' ',''),'.',''))`
  ).get(org, m.bankId, m.accountNumber) as any;

  const id = uid('mut');
  const status: MutationOutcome = m.type === 'CR' ? 'masuk' : 'keluar';
  db.prepare('INSERT INTO bank_mutations (id,organization_id,bank_account_id,moota_mutation_id,type,amount,description,balance,mutation_at,raw,status,note,received_at,dilihat_at,nomor_rekening) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, org, bank?.id || null, m.mutationId, m.type, m.amount, m.description, m.balance, m.mutationAt,
         JSON.stringify(m.raw), status, bank ? null : 'Rekening belum terdaftar di aplikasi', now(),
         // Uang keluar tidak perlu diberitahukan, jadi langsung dianggap sudah dilihat.
         status === 'keluar' ? now() : null,
         // Nomor rekening dari Moota — tampil di penanda "rekening belum terdaftar".
         String(m.accountNumber || '').slice(0, 40) || null);
  audit(org, 'mutation', id, status, { mutasi: m.mutationId, nominal: m.amount });
  return { outcome: status, mutationId: id, bank };
}

/* ---------- antrean notifikasi ---------- */

/** Jeda percobaan ulang, dalam menit, per nomor percobaan yang sudah gagal. */
const BACKOFF_MINUTES = [1, 5, 30, 120];
export const MAX_ATTEMPTS = 5;

/**
 * Berapa lama pengingat untuk invoice yang sama tidak boleh diulang.
 *
 * Tanpa jendela ini, `queueReminders` yang dipanggil scheduler harian akan mengantrekan
 * pengingat baru untuk SETIAP invoice belum lunas, setiap hari — pelanggan dibanjiri dan
 * nomor WhatsApp pengirim berisiko diblokir.
 */
const reminderCooldownHours = () => Number(process.env.REMINDER_COOLDOWN_HOURS || 72) || 72;

const jamLalu = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();

export type JobChannel = 'email' | 'whatsapp';
/** 'berulang' = invoice berulang yang terbit otomatis (WhatsApp memakai template WA otomatis perusahaan). */
export type JobType = 'invoice' | 'reminder' | 'berulang';

/**
 * Mengantrekan satu pesan. Idempoten: bila pekerjaan yang sama masih menunggu kirim,
 * yang lama dikembalikan alih-alih menumpuk duplikat.
 */
export function queueJob(invoiceId: string, channel: JobChannel, type: JobType) {
  const pending = db.prepare(
    "SELECT id FROM notification_jobs WHERE invoice_id=? AND channel=? AND type=? AND status='queued'"
  ).get(invoiceId, channel, type) as any;
  if (pending) return pending.id as string;

  const id = uid('job');
  const stamp = now();
  db.prepare('INSERT INTO notification_jobs (id,invoice_id,channel,type,scheduled_at,status,next_attempt_at,max_attempts) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, invoiceId, channel, type, stamp, 'queued', stamp, MAX_ATTEMPTS);
  return id;
}

/** True bila pengingat untuk invoice+kanal ini sudah dikirim dalam jendela pendinginan. */
export function reminderSentRecently(invoiceId: string, channel: JobChannel) {
  const row = db.prepare(
    `SELECT 1 FROM notification_jobs
     WHERE invoice_id=? AND channel=? AND type='reminder'
       AND status IN ('sent','mock') AND sent_at IS NOT NULL AND sent_at > ?`
  ).get(invoiceId, channel, jamLalu(reminderCooldownHours()));
  return Boolean(row);
}

/**
 * Menutup satu pekerjaan. Kegagalan tidak langsung menyerah: selama jatah percobaan
 * masih ada, pekerjaan dikembalikan ke antrean dengan jeda yang makin panjang.
 */
export function markJob(id: string, status: 'sent' | 'mock' | 'failed' | 'skipped' | 'cancelled', detail: string) {
  const job = db.prepare('SELECT attempt_count, max_attempts FROM notification_jobs WHERE id=?').get(id) as any;
  const attempts = (job?.attempt_count || 0) + 1;
  const batas = job?.max_attempts || MAX_ATTEMPTS;

  if (status === 'failed' && attempts < batas) {
    const jeda = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)]!;
    db.prepare("UPDATE notification_jobs SET status='queued',detail=?,attempt_count=?,next_attempt_at=? WHERE id=?")
      .run(`${detail} · percobaan ${attempts}/${batas}, diulang dalam ${jeda} menit`, attempts, new Date(Date.now() + jeda * 60_000).toISOString(), id);
    return 'retry' as const;
  }

  db.prepare('UPDATE notification_jobs SET status=?,detail=?,sent_at=?,attempt_count=?,next_attempt_at=NULL WHERE id=?')
    .run(status, detail, status === 'sent' || status === 'mock' ? now() : null, attempts, id);
  return status;
}

/** Pekerjaan yang benar-benar boleh dikirim sekarang (jeda percobaan ulang dihormati). */
export const listQueuedJobs = (org: string) => db.prepare(
  `SELECT n.*,i.number invoice_number,i.total,i.balance,i.due_date,c.name customer_name,c.email customer_email,c.phone customer_phone,c.portal_token,o.name org_name
   FROM notification_jobs n JOIN invoices i ON i.id=n.invoice_id JOIN customers c ON c.id=i.customer_id
   JOIN organizations o ON o.id=i.organization_id
   WHERE i.organization_id=? AND n.status='queued' AND (n.next_attempt_at IS NULL OR n.next_attempt_at<=?)
     AND ${TERHITUNG('i')}
   ORDER BY n.scheduled_at`
).all(org, now()) as any[];

/**
 * Mengantrekan pengingat untuk seluruh invoice yang masih terbuka.
 *
 * Invoice yang baru saja diingatkan dilewati (lihat REMINDER_COOLDOWN_HOURS), sehingga
 * scheduler harian tidak menagih pelanggan yang sama berulang kali setiap hari.
 */
export function queueReminders(org: string, actorId?: string) {
  const rows = db.prepare(
    `SELECT i.id, i.customer_id, c.email, c.phone FROM invoices i JOIN customers c ON c.id=i.customer_id
     WHERE i.organization_id=? AND ${AKTIF('i')} AND i.status IN ('sent','partial','overdue') AND i.balance>0`
  ).all(org) as any[];

  let queued = 0;
  let skipped = 0;
  for (const row of rows) {
    let adaYangDiantre = false;
    if (row.email && !reminderSentRecently(row.id, 'email')) {
      queueJob(row.id, 'email', 'reminder');
      adaYangDiantre = true;
    }
    if (row.phone && !reminderSentRecently(row.id, 'whatsapp')) {
      queueJob(row.id, 'whatsapp', 'reminder');
      adaYangDiantre = true;
    }
    if (adaYangDiantre) queued += 1;
    else skipped += 1;
  }
  audit(org, 'automation', 'reminder', 'queued', { invoices: queued, dilewati: skipped, cooldownJam: reminderCooldownHours() }, actorId);
  return queued;
}

/** Ringkasan antrean untuk halaman otomasi. */
export function queueSummary(org: string) {
  const rows = db.prepare(
    `SELECT n.status, count(*) c FROM notification_jobs n JOIN invoices i ON i.id=n.invoice_id
     WHERE i.organization_id=? GROUP BY n.status`
  ).all(org) as any[];
  const byStatus = Object.fromEntries(rows.map((r) => [r.status, r.c])) as Record<string, number>;
  const due = (db.prepare(
    `SELECT count(*) c FROM notification_jobs n JOIN invoices i ON i.id=n.invoice_id
     WHERE i.organization_id=? AND n.status='queued' AND (n.next_attempt_at IS NULL OR n.next_attempt_at<=?)`
  ).get(org, now()) as any).c as number;
  return { byStatus, due, waiting: (byStatus.queued || 0) - due, cooldownHours: reminderCooldownHours() };
}

/* ---------- recurring ---------- */
export const FREQUENCY_DAYS: Record<string, number> = { weekly: 7, monthly: 30, quarterly: 90, yearly: 365 };

export function createRecurring(input: { organizationId: string; customerId: string; name: string; frequency: string; nextRunAt: string; dueDays: number; autoSend: boolean; notes?: string; items: LineInput[]; ppn?: PpnInput; actorId?: string }) {
  if (!input.items.length) throw new Error('Template harus memiliki minimal satu item');
  if (!FREQUENCY_DAYS[input.frequency]) throw new Error('Frekuensi tidak dikenal');
  const id = uid('rec');
  writeTx(() => {
    db.prepare('INSERT INTO recurring_templates (id,organization_id,customer_id,name,frequency,next_run_at,due_days,auto_send,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, input.organizationId, input.customerId, input.name, input.frequency, input.nextRunAt, input.dueDays, input.autoSend ? 1 : 0, input.notes || null, now());
    const stmt = db.prepare('INSERT INTO recurring_items (id,template_id,description,quantity,unit_price,tax_rate,category,unit,grup,urutan) VALUES (?,?,?,?,?,?,?,?,?,?)');
    input.items.forEach((item, urutan) => stmt.run(uid('ritem'), id, item.description, item.quantity, item.unitPrice, 0, kategoriValid(item.category), item.unit || null, item.grup || null, urutan));
  });
  audit(input.organizationId, 'recurring', id, 'created', { name: input.name, frequency: input.frequency }, input.actorId);
  return id;
}

export const listRecurring = (org: string) => db.prepare(`
  SELECT r.*, c.name customer_name,
         (SELECT COALESCE(SUM(ROUND(quantity*unit_price)+ROUND(quantity*unit_price*tax_rate/100)),0) FROM recurring_items WHERE template_id=r.id) total,
         (SELECT count(*) FROM recurring_items WHERE template_id=r.id) item_count
  FROM recurring_templates r JOIN customers c ON c.id=r.customer_id WHERE r.organization_id=? AND ${AKTIF('r')} ORDER BY r.active DESC, r.next_run_at`).all(org) as any[];
export const getRecurringItems = (id: string) => db.prepare(`SELECT * FROM recurring_items WHERE template_id=? ORDER BY urutan IS NULL, urutan, rowid`).all(id) as any[];

export function setRecurringActive(id: string, org: string, active: boolean, actorId?: string) {
  const row = db.prepare('SELECT * FROM recurring_templates WHERE id=? AND organization_id=? AND deleted_at IS NULL').get(id, org) as any;
  if (!row) throw new Error('Template tidak ditemukan');
  db.prepare('UPDATE recurring_templates SET active=? WHERE id=?').run(active ? 1 : 0, id);
  audit(org, 'recurring', id, active ? 'activated' : 'paused', null, actorId);
  return row;
}

/**
 * Menghapus template berulang. Hapus LUNAK: barisnya tetap ada supaya invoice yang
 * sudah pernah diterbitkan darinya masih punya asal-usul yang bisa ditelusuri, dan
 * supaya template yang terhapus karena salah klik bisa dipulihkan.
 */
export function deleteRecurring(id: string, org: string, actorId?: string) {
  const row = db.prepare('SELECT * FROM recurring_templates WHERE id=? AND organization_id=? AND deleted_at IS NULL').get(id, org) as any;
  if (!row) throw new Error('Template tidak ditemukan');
  deleteRecord('recurring', id, org, actorId);
  return row;
}

/* ---------- scheduler ---------- */
export function runAutomation(org: string, actorId?: string) {
  const today = isoDay();
  const overdue = db.prepare("UPDATE invoices SET status='overdue' WHERE organization_id=? AND deleted_at IS NULL AND status IN ('sent','partial') AND balance>0 AND due_date<?").run(org, today).changes;
  const templates = db.prepare('SELECT * FROM recurring_templates WHERE organization_id=? AND deleted_at IS NULL AND archived_at IS NULL AND active=1 AND next_run_at<=?').all(org, today) as any[];
  const created: string[] = [];
  for (const template of templates) {
    const items = getRecurringItems(template.id).map((i) => ({ description: i.description, quantity: i.quantity, unitPrice: i.unit_price, category: kategoriValid(i.category), unit: i.unit, grup: i.grup }));
    if (!items.length) continue;
    const invoice = createInvoice({
      organizationId: org, customerId: template.customer_id, items,
      dueDate: addDays(new Date(), template.due_days), notes: template.notes || `Dibuat otomatis dari template "${template.name}"`,
      status: template.auto_send ? 'sent' : 'draft', actorId,
    });
    if (template.auto_send) {
      queueJob(invoice.id, 'email', 'invoice');
      // WhatsApp ke pelanggan memakai template "Invoice berulang terbit" (bisa dimatikan Owner).
      const waAktif = (db.prepare("SELECT aktif FROM wa_template_otomatis WHERE organization_id=? AND jenis='invoice_berulang'").get(org) as { aktif: number } | undefined)?.aktif ?? 1;
      const hp = (db.prepare('SELECT phone FROM customers WHERE id=?').get(template.customer_id) as { phone: string | null } | undefined)?.phone;
      if (waAktif && hp) queueJob(invoice.id, 'whatsapp', 'berulang');
    }
    created.push(invoice.number);
    // Majukan jadwal sampai melewati hari ini agar template yang lama tidak aktif tidak membuat invoice bertumpuk.
    let next = template.next_run_at;
    const step = FREQUENCY_DAYS[template.frequency] || 30;
    do { next = addDays(new Date(next), step); } while (next <= today);
    db.prepare('UPDATE recurring_templates SET next_run_at=?,last_run_at=? WHERE id=?').run(next, now(), template.id);
    audit(org, 'recurring', template.id, 'generated', { invoice: invoice.number }, actorId);
  }
  audit(org, 'automation', 'scheduler', 'run', { overdue, recurringCreated: created.length }, actorId);
  return { overdue, recurringCreated: created.length, created };
}

/* ---------- daftar ---------- */
/** Daftar hanya menampilkan yang aktif. `includeArchived` dipakai halaman arsip. */
/**
 * Daftar invoice dengan penyaringan status, pelunasan, dan pencarian.
 *
 * `bayar` memisahkan yang LUNAS dari yang BELUM — pertanyaan paling sering saat menagih,
 * dan tidak terjawab oleh status dokumen saja: "terkirim", "sebagian", dan "terlambat"
 * sama-sama berarti belum lunas. Invoice yang dibatalkan tidak dihitung sebagai tagihan.
 *
 * `cari` mencocokkan nomor invoice atau nama pelanggan, tanpa membedakan huruf besar-kecil.
 */
/**
 * Kolom yang boleh dipakai mengurutkan daftar invoice. Nama dari URL dipetakan ke ekspresi
 * SQL lewat daftar ini — tidak pernah disisipkan mentah ke query.
 */
export const URUTAN_INVOICE = {
  terbit: 'i.issue_date',
  jatuh_tempo: 'i.due_date',
  total: 'i.total',
  sisa: 'i.balance',
} as const;
export type KolomUrutInvoice = keyof typeof URUTAN_INVOICE;

export const listInvoices = (
  org: string,
  status?: string,
  opts: {
    includeArchived?: boolean; bayar?: 'lunas' | 'belum'; cari?: string;
    jatuhTempo?: 'terlambat' | 'segera';
    /** Rentang tanggal terbit (YYYY-MM-DD), kedua ujung ikut. Salah satunya boleh kosong. */
    periode?: { dari?: string; sampai?: string };
    urut?: { kolom: KolomUrutInvoice; arah: 'asc' | 'desc' };
  } = {},
) => {
  const syarat: string[] = ['i.organization_id=?'];
  const nilai: any[] = [org];
  syarat.push(opts.includeArchived ? TERHITUNG('i') : AKTIF('i'));
  if (status) { syarat.push('i.status=?'); nilai.push(status); }
  if (opts.bayar === 'lunas') syarat.push("i.balance<=0 AND i.status<>'cancelled'");
  if (opts.bayar === 'belum') syarat.push("i.balance>0 AND i.status<>'cancelled'");
  // Sama persis dengan kartu beranda (getDashboardView), supaya angkanya cocok saat diklik.
  if (opts.jatuhTempo === 'terlambat') syarat.push("i.balance>0 AND i.status<>'cancelled' AND i.due_date<date('now','localtime')");
  if (opts.jatuhTempo === 'segera') syarat.push("i.balance>0 AND i.status<>'cancelled' AND i.due_date BETWEEN date('now','localtime') AND date('now','localtime','+7 days')");
  if (opts.periode?.dari) { syarat.push('i.issue_date>=?'); nilai.push(opts.periode.dari); }
  if (opts.periode?.sampai) { syarat.push('i.issue_date<=?'); nilai.push(opts.periode.sampai); }
  const cari = opts.cari?.trim();
  if (cari) {
    syarat.push('(i.number LIKE ? COLLATE NOCASE OR c.name LIKE ? COLLATE NOCASE)');
    nilai.push(`%${cari}%`, `%${cari}%`);
  }
  return db.prepare(
    `SELECT i.*,c.name customer_name FROM invoices i JOIN customers c ON c.id=i.customer_id
     WHERE ${syarat.join(' AND ')}
     ORDER BY ${opts.urut && URUTAN_INVOICE[opts.urut.kolom]
       ? `${URUTAN_INVOICE[opts.urut.kolom]} ${opts.urut.arah === 'asc' ? 'ASC' : 'DESC'}, `
       : ''}i.created_at DESC`
  ).all(...nilai) as any[];
};

/** Berapa invoice yang lunas dan berapa yang belum, untuk angka pada tombol penyaring. */
export const countInvoicesByPayment = (org: string) => {
  const baris = db.prepare(
    `SELECT CASE WHEN balance<=0 THEN 'lunas' ELSE 'belum' END k, count(*) c
     FROM invoices i WHERE organization_id=? AND ${AKTIF('i')} AND status<>'cancelled' GROUP BY k`
  ).all(org) as any[];
  return { lunas: baris.find((b) => b.k === 'lunas')?.c || 0, belum: baris.find((b) => b.k === 'belum')?.c || 0 };
};
export const countInvoicesByStatus = (org: string) => {
  const rows = db.prepare(`SELECT status,count(*) c FROM invoices i WHERE organization_id=? AND ${AKTIF('i')} GROUP BY status`).all(org) as any[];
  return Object.fromEntries(rows.map((r) => [r.status, r.c])) as Record<string, number>;
};
/** Daftar pelanggan, bisa disaring dengan kata kunci nama, email, atau telepon. */
export const listCustomers = (org: string, cari?: string) => {
  const kata = cari?.trim();
  const filter = kata ? ' AND (c.name LIKE ? COLLATE NOCASE OR c.email LIKE ? COLLATE NOCASE OR c.phone LIKE ? COLLATE NOCASE)' : '';
  return db.prepare(
    `SELECT c.*,COUNT(i.id) invoice_count,COALESCE(SUM(CASE WHEN i.balance>0 AND i.status<>'cancelled' THEN i.balance ELSE 0 END),0) outstanding
     FROM customers c LEFT JOIN invoices i ON i.customer_id=c.id AND ${TERHITUNG('i')}
     WHERE c.organization_id=? AND ${AKTIF('c')}${filter}
     GROUP BY c.id ORDER BY c.created_at DESC`
  ).all(...(kata ? [org, `%${kata}%`, `%${kata}%`, `%${kata}%`] : [org])) as any[];
};
export const listProducts = (org: string) => db.prepare(`SELECT * FROM products p WHERE organization_id=? AND active=1 AND ${AKTIF('p')} ORDER BY name`).all(org) as any[];
export const listQuotes = (org: string) => db.prepare(`SELECT q.*,c.name customer_name FROM quotes q JOIN customers c ON c.id=q.customer_id WHERE q.organization_id=? AND ${AKTIF('q')} ORDER BY q.created_at DESC`).all(org) as any[];
export const listPayments = (org: string) => db.prepare(`SELECT p.*,c.name customer_name,(SELECT i.number FROM payment_allocations a JOIN invoices i ON i.id=a.invoice_id WHERE a.payment_id=p.id LIMIT 1) invoice_number FROM payments p JOIN customers c ON c.id=p.customer_id WHERE p.organization_id=? AND ${AKTIF('p')} ORDER BY p.paid_at DESC`).all(org) as any[];
export const listJobs = (org: string) => db.prepare('SELECT n.*,i.number invoice_number,c.name customer_name FROM notification_jobs n JOIN invoices i ON i.id=n.invoice_id JOIN customers c ON c.id=i.customer_id WHERE i.organization_id=? ORDER BY n.scheduled_at DESC LIMIT 50').all(org) as any[];
export const listAudit = (org: string, entityType?: string, entityId?: string, limit = 40) => db.prepare(
  `SELECT a.*,u.name actor_name FROM audit_events a LEFT JOIN users u ON u.id=a.actor_id WHERE a.organization_id=?${entityType ? ' AND a.entity_type=?' : ''}${entityId ? ' AND a.entity_id=?' : ''} ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?`
).all(...[org, ...(entityType ? [entityType] : []), ...(entityId ? [entityId] : []), limit]) as any[];

/* ---------- dashboard & laporan ---------- */
export function getDashboard(org: string) {
  // Angka keuangan menghitung invoice yang diarsip (dokumennya tetap sah), sedangkan
  // daftar yang ditampilkan hanya yang aktif.
  const dihitung = listInvoices(org, undefined, { includeArchived: true });
  const invoices = dihitung.filter((i) => !i.archived_at);
  const active = dihitung.filter((i) => i.status !== 'cancelled');
  const received = (db.prepare(`SELECT COALESCE(SUM(amount),0) total FROM payments p WHERE organization_id=? AND ${TERHITUNG('p')} AND p.status='terverifikasi' AND strftime('%Y-%m',paid_at,'localtime')=strftime('%Y-%m','now','localtime')`).get(org) as any).total;
  return {
    invoices,
    received,
    outstanding: active.filter((i) => i.balance > 0).reduce((s, i) => s + i.balance, 0),
    overdue: active.filter((i) => i.status === 'overdue').reduce((s, i) => s + i.balance, 0),
    due: active.filter((i) => !i.archived_at && ['sent', 'partial', 'overdue'].includes(i.status) && i.balance > 0).slice(0, 5),
  };
}

/**
 * Data untuk beranda: angka utama, tren bulanan, umur piutang, dan dua daftar pendek.
 *
 * Terpisah dari getDashboard() yang masih dipakai halaman Otomasi, supaya perubahan di
 * sini tidak merembet ke sana.
 */
/**
 * Omset tahun berjalan (1 Januari s/d hari ini), khusus untuk beranda.
 *
 *   ditagihkan  nilai invoice yang TERBIT tahun ini, lunas maupun belum (tanpa yang batal)
 *   diterima    pembayaran yang benar-benar masuk tahun ini
 *   lunas/belum JUMLAH invoice terbit tahun ini menurut status bayarnya
 *
 * Nominal ikut menghitung dokumen yang diarsip (sama seperti Laporan). Hitungan lunas/belum
 * memakai syarat yang sama dengan daftar invoice, supaya angka di beranda cocok dengan isi
 * daftar saat diklik. Tahun diambil dari jam server, jadi otomatis mulai dari nol lagi tiap
 * 1 Januari.
 */
export function omsetTahunBerjalan(org: string) {
  const hariIni = isoDay();
  const tahun = hariIni.slice(0, 4);
  const awal = `${tahun}-01-01`;
  const v = (sql: string, ...args: any[]) => Number((db.prepare(sql).get(org, ...args) as any).v || 0);
  return {
    tahun: Number(tahun),
    dari: awal,
    sampai: hariIni,
    ditagihkan: v("SELECT COALESCE(SUM(total),0) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND issue_date BETWEEN ? AND ?", awal, hariIni),
    diterima: v("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE organization_id=? AND deleted_at IS NULL AND status='terverifikasi' AND date(paid_at,'localtime') BETWEEN ? AND ?", awal, hariIni),
    lunas: v(`SELECT count(*) v FROM invoices i WHERE i.organization_id=? AND ${AKTIF('i')} AND i.status<>'cancelled' AND i.balance<=0 AND i.issue_date BETWEEN ? AND ?`, awal, hariIni),
    belum: v(`SELECT count(*) v FROM invoices i WHERE i.organization_id=? AND ${AKTIF('i')} AND i.status<>'cancelled' AND i.balance>0 AND i.issue_date BETWEEN ? AND ?`, awal, hariIni),
  };
}

export function getDashboardView(org: string, bulan = 6) {
  const awal = new Date();
  awal.setDate(1);
  awal.setMonth(awal.getMonth() - (bulan - 1));
  const sejak = isoDay(awal);

  // Rangka periode dibuat lebih dulu agar bulan tanpa transaksi tetap muncul di grafik
  // sebagai nol — bukan menghilang dan membuat garisnya berbohong soal jarak waktu.
  const periode: string[] = [];
  for (let i = 0; i < bulan; i += 1) {
    const d = new Date(awal.getFullYear(), awal.getMonth() + i, 1);
    periode.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  const diterima = new Map<string, number>(
    (db.prepare(
      `SELECT strftime('%Y-%m',paid_at,'localtime') period, COALESCE(SUM(amount),0) v
       FROM payments WHERE organization_id=? AND deleted_at IS NULL AND status='terverifikasi' AND date(paid_at,'localtime')>=?
       GROUP BY period`
    ).all(org, sejak) as any[]).map((r) => [r.period, r.v])
  );
  const ditagihkan = new Map<string, number>(
    (db.prepare(
      `SELECT substr(issue_date,1,7) period, COALESCE(SUM(total),0) v
       FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND issue_date>=?
       GROUP BY period`
    ).all(org, sejak) as any[]).map((r) => [r.period, r.v])
  );

  const series = periode.map((p) => ({
    period: p,
    invoiced: ditagihkan.get(p) || 0,
    received: diterima.get(p) || 0,
  }));

  const aging = { current: 0, d30: 0, d60: 0, d90: 0 };
  for (const row of db.prepare(
    `SELECT balance, CAST(julianday('now','localtime')-julianday(due_date) AS INTEGER) late
     FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND balance>0`
  ).all(org) as any[]) {
    if (row.late <= 0) aging.current += row.balance;
    else if (row.late <= 30) aging.d30 += row.balance;
    else if (row.late <= 60) aging.d60 += row.balance;
    else aging.d90 += row.balance;
  }

  const bulanIni = isoDay().slice(0, 7);
  const q = (sql: string, ...args: any[]) => (db.prepare(sql).get(org, ...args) as any).v as number;

  return {
    kpi: {
      outstanding: q(`SELECT COALESCE(SUM(balance),0) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND balance>0`),
      overdue: q(`SELECT COALESCE(SUM(balance),0) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status='overdue' AND balance>0`),
      receivedThisMonth: diterima.get(bulanIni) || 0,
      invoicedThisMonth: ditagihkan.get(bulanIni) || 0,
      openCount: q(`SELECT count(*) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status IN ('sent','partial','overdue') AND balance>0`),
      // Dihitung dari tanggal, bukan dari status 'overdue': status itu baru dipasang saat
      // scheduler berjalan, sedangkan kartu beranda harus benar sejak tengah malam.
      overdueCount: q(`SELECT count(*) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND balance>0 AND due_date<date('now','localtime')`),
      dueSoonCount: q(`SELECT count(*) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND balance>0 AND due_date BETWEEN date('now','localtime') AND date('now','localtime','+7 days')`),
    },
    tahunIni: omsetTahunBerjalan(org),
    series,
    aging,
    perluDitagih: db.prepare(
      `SELECT i.id,i.number,i.due_date,i.balance,i.status,c.name customer_name,
              CAST(julianday('now','localtime')-julianday(i.due_date) AS INTEGER) days_late
       FROM invoices i JOIN customers c ON c.id=i.customer_id
       WHERE i.organization_id=? AND ${AKTIF('i')} AND i.status IN ('sent','partial','overdue') AND i.balance>0
       ORDER BY i.due_date LIMIT 6`
    ).all(org) as any[],
    pembayaranTerbaru: db.prepare(
      `SELECT p.id,p.number,p.amount,p.method,p.paid_at,p.status,c.name customer_name
       FROM payments p JOIN customers c ON c.id=p.customer_id
       WHERE p.organization_id=? AND ${AKTIF('p')} ORDER BY p.paid_at DESC LIMIT 5`
    ).all(org) as any[],
  };
}

export function getReports(org: string, from: string, to: string) {
  const q = (sql: string, ...args: any[]) => db.prepare(sql).get(org, ...args) as any;
  // Semua angka di bawah menghitung dokumen yang diarsip, tetapi tidak yang dihapus.
  const received = q("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE organization_id=? AND deleted_at IS NULL AND status='terverifikasi' AND date(paid_at,'localtime') BETWEEN ? AND ?", from, to).v;
  const invoiced = q("SELECT COALESCE(SUM(total),0) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND issue_date BETWEEN ? AND ?", from, to).v;
  const invoiceCount = q("SELECT count(*) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND issue_date BETWEEN ? AND ?", from, to).v;
  const paymentCount = q("SELECT count(*) v FROM payments WHERE organization_id=? AND deleted_at IS NULL AND status='terverifikasi' AND date(paid_at,'localtime') BETWEEN ? AND ?", from, to).v;
  const outstanding = q("SELECT COALESCE(SUM(balance),0) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND balance>0").v;
  const overdue = q("SELECT COALESCE(SUM(balance),0) v FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status='overdue' AND balance>0").v;
  const monthly = db.prepare(`
    SELECT strftime('%Y-%m',paid_at,'localtime') period, COALESCE(SUM(amount),0) received, count(*) count
    FROM payments WHERE organization_id=? AND deleted_at IS NULL AND status='terverifikasi' AND date(paid_at,'localtime') BETWEEN ? AND ? GROUP BY period ORDER BY period`).all(org, from, to) as any[];
  const invoicedMonthly = db.prepare(`
    SELECT substr(issue_date,1,7) period, COALESCE(SUM(total),0) invoiced
    FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND issue_date BETWEEN ? AND ? GROUP BY period ORDER BY period`).all(org, from, to) as any[];
  const byMethod = db.prepare(`
    SELECT method, COALESCE(SUM(amount),0) amount, count(*) count
    FROM payments WHERE organization_id=? AND deleted_at IS NULL AND status='terverifikasi' AND date(paid_at,'localtime') BETWEEN ? AND ? GROUP BY method ORDER BY amount DESC`).all(org, from, to) as any[];
  const topCustomers = db.prepare(`
    SELECT c.id,c.name, COALESCE(SUM(i.balance),0) outstanding, count(i.id) invoices
    FROM customers c JOIN invoices i ON i.customer_id=c.id AND i.status<>'cancelled' AND i.balance>0 AND ${TERHITUNG('i')}
    WHERE c.organization_id=? AND ${TERHITUNG('c')} GROUP BY c.id ORDER BY outstanding DESC LIMIT 5`).all(org) as any[];
  const overdueList = db.prepare(`
    SELECT i.id,i.number,i.due_date,i.balance,c.name customer_name, CAST(julianday('now','localtime')-julianday(i.due_date) AS INTEGER) days_late
    FROM invoices i JOIN customers c ON c.id=i.customer_id
    WHERE i.organization_id=? AND ${TERHITUNG('i')} AND i.status<>'cancelled' AND i.balance>0 AND i.due_date<date('now','localtime') ORDER BY i.due_date`).all(org) as any[];
  const aging = { current: 0, d30: 0, d60: 0, d90: 0 };
  for (const row of db.prepare("SELECT balance, CAST(julianday('now','localtime')-julianday(due_date) AS INTEGER) late FROM invoices WHERE organization_id=? AND deleted_at IS NULL AND status<>'cancelled' AND balance>0").all(org) as any[]) {
    if (row.late <= 0) aging.current += row.balance;
    else if (row.late <= 30) aging.d30 += row.balance;
    else if (row.late <= 60) aging.d60 += row.balance;
    else aging.d90 += row.balance;
  }
  const periods = [...new Set([...monthly.map((m) => m.period), ...invoicedMonthly.map((m) => m.period)])].sort();
  const series = periods.map((p) => ({
    period: p,
    received: monthly.find((m) => m.period === p)?.received || 0,
    invoiced: invoicedMonthly.find((m) => m.period === p)?.invoiced || 0,
  }));
  return { from, to, received, invoiced, invoiceCount, paymentCount, outstanding, overdue, series, byMethod, topCustomers, overdueList, aging, collectionRate: invoiced ? Math.round((received / invoiced) * 100) : 0 };
}

/* ---------- pelanggan & portal ---------- */
export const getCustomer = (id: string, org: string) => db.prepare('SELECT * FROM customers WHERE id=? AND organization_id=?').get(id, org) as any;
export const listContacts = (customerId: string) => db.prepare('SELECT * FROM contacts WHERE customer_id=? AND deleted_at IS NULL AND archived_at IS NULL ORDER BY created_at').all(customerId) as any[];

export function getCustomerDetail(id: string, org: string) {
  const customer = getCustomer(id, org);
  if (!customer) return null;
  const invoices = db.prepare(`SELECT * FROM invoices i WHERE customer_id=? AND ${TERHITUNG('i')} ORDER BY created_at DESC`).all(id) as any[];
  return {
    customer,
    contacts: listContacts(id),
    invoices: invoices.filter((i) => !i.archived_at),
    quotes: db.prepare(`SELECT * FROM quotes q WHERE customer_id=? AND ${AKTIF('q')} ORDER BY created_at DESC`).all(id) as any[],
    payments: db.prepare(`SELECT * FROM payments p WHERE customer_id=? AND ${AKTIF('p')} ORDER BY paid_at DESC`).all(id) as any[],
    activity: listAudit(org, 'customer', id, 10),
    outstanding: invoices.filter((i) => i.status !== 'cancelled').reduce((s, i) => s + i.balance, 0),
    paidTotal: (db.prepare("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE customer_id=? AND deleted_at IS NULL AND status='terverifikasi'").get(id) as any).v,
  };
}

export function createCustomer(input: { organizationId: string; name: string; email?: string; phone?: string; address?: string; npwp?: string; notes?: string; type?: CustomerType; source?: CustomerSource; actorId?: string }) {
  const id = uid('cus');
  db.prepare('INSERT INTO customers (id,organization_id,name,email,phone,address,npwp,notes,type,source,portal_token,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, input.organizationId, input.name, input.email || null, input.phone || null, input.address || null, input.npwp || null, input.notes || null, input.type === 'person' ? 'person' : 'company', CUSTOMER_SOURCES.includes(input.source as CustomerSource) ? input.source! : 'manual', uid('portal'), now());
  if (input.email) addContact({ customerId: id, name: input.name, email: input.email, phone: input.phone });
  audit(input.organizationId, 'customer', id, 'created', { name: input.name, source: input.source || 'manual' }, input.actorId);
  return db.prepare('SELECT * FROM customers WHERE id=?').get(id) as any;
}

/** NPWP pelanggan; kosong menghapusnya. */
export function setCustomerNpwp(id: string, org: string, npwp: string, actorId?: string) {
  const nilai = npwp.trim();
  if (nilai.length > 40) throw new Error('NPWP terlalu panjang');
  const hasil = db.prepare('UPDATE customers SET npwp=? WHERE id=? AND organization_id=?').run(nilai || null, id, org);
  if (!hasil.changes) throw new Error('Pelanggan tidak ditemukan');
  audit(org, 'customer', id, 'updated', { npwp: nilai ? 'diisi' : 'dihapus' }, actorId);
  return getCustomer(id, org);
}

/**
 * Mengubah data pelanggan (nama, jenis, email, telepon, alamat, NPWP, catatan) — mis. email
 * yang lupa diisi saat dibuat. Input sudah lolos customerSchema. Invoice yang sudah terbit
 * tidak berubah; email baru dipakai untuk pengiriman berikutnya.
 */
export function updateCustomer(id: string, org: string, input: { name: string; type?: CustomerType; email?: string; phone?: string; address?: string; npwp?: string; notes?: string }, actorId?: string) {
  const lama = getCustomer(id, org) as any;
  if (!lama) throw new Error('Pelanggan tidak ditemukan');
  const baru = {
    name: input.name.trim(),
    type: input.type === 'person' ? 'person' : 'company',
    email: input.email?.trim() || null,
    phone: input.phone?.trim() || null,
    address: input.address?.trim() || null,
    npwp: input.npwp?.trim() || null,
    notes: input.notes?.trim() || null,
  };
  db.prepare('UPDATE customers SET name=?, type=?, email=?, phone=?, address=?, npwp=?, notes=? WHERE id=? AND organization_id=?')
    .run(baru.name, baru.type, baru.email, baru.phone, baru.address, baru.npwp, baru.notes, id, org);
  const diubah = (Object.keys(baru) as (keyof typeof baru)[]).filter((k) => (lama[k] ?? null) !== baru[k]);
  audit(org, 'customer', id, 'updated', { diubah }, actorId);
  return getCustomer(id, org);
}

/**
 * Mengubah jenis pelanggan (perusahaan atau perorangan).
 *
 * Migrasi memberi semua baris lama nilai 'company' karena jenis tidak bisa ditebak dari
 * nama tanpa risiko keliru. Fungsi ini jalan koreksinya — tanpa itu, surat ke pelanggan
 * perorangan lama akan selamanya dibuka dengan "Bapak/Ibu Pimpinan".
 */
export function setCustomerType(id: string, org: string, type: CustomerType, actorId?: string) {
  const hasil = db.prepare('UPDATE customers SET type=? WHERE id=? AND organization_id=?').run(type, id, org);
  if (!hasil.changes) throw new Error('Pelanggan tidak ditemukan');
  audit(org, 'customer', id, 'updated', { type }, actorId);
  return getCustomer(id, org);
}

export function addContact(input: { customerId: string; name: string; email: string; phone?: string }) {
  const id = uid('con');
  db.prepare('INSERT INTO contacts (id,customer_id,name,email,phone,portal_token,created_at) VALUES (?,?,?,?,?,?,?)').run(id, input.customerId, input.name, input.email, input.phone || null, uid('contact'), now());
  return id;
}

export function getPortalData(token: string) {
  // Portal hanya boleh menampilkan yang aktif: pelanggan tidak perlu melihat dokumen
  // yang sudah diarsip, apalagi yang dihapus.
  const customer = db.prepare(`SELECT * FROM customers c WHERE portal_token=? AND active=1 AND ${AKTIF('c')}`).get(token) as any;
  if (!customer) return null;
  const invoices = db.prepare(`SELECT * FROM invoices i WHERE customer_id=? AND ${AKTIF('i')} AND status NOT IN ('draft','cancelled') ORDER BY created_at DESC`).all(customer.id) as any[];
  return {
    customer,
    organization: db.prepare('SELECT * FROM organizations WHERE id=?').get(customer.organization_id) as any,
    invoices,
    payments: db.prepare(`SELECT * FROM payments p WHERE customer_id=? AND ${AKTIF('p')} AND p.status='terverifikasi' ORDER BY paid_at DESC`).all(customer.id) as any[],
  };
}

/* ---------- autentikasi ---------- */
export const getUserByEmail = (email: string) => db.prepare('SELECT * FROM users WHERE lower(email)=lower(?)').get(email) as any;
export const getUser = (id: string) => db.prepare('SELECT id,organization_id,name,email,role,customer_id FROM users WHERE id=?').get(id) as any;
export function createSession(userId: string) {
  const days = Number(process.env.SESSION_DAYS || 14) || 14;
  const id = uid('ses');
  const expires = new Date(Date.now() + days * 86400000).toISOString();
  db.prepare('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)').run(id, userId, expires, now());
  db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now());
  return { id, expires };
}
/**
 * Pengguna sesi, perusahaan yang AKTIF pada sesi itu, dan role-nya DI perusahaan tersebut.
 *
 * Perusahaan aktif melekat pada sesi, bukan pada pengguna, sehingga dua peramban milik
 * orang yang sama bisa membuka dua perusahaan berbeda.
 *
 * Keanggotaan diperiksa ulang pada SETIAP permintaan, bukan hanya saat berpindah
 * perusahaan. Tanpa itu, akun yang dikeluarkan dari sebuah perusahaan tetap melihat
 * seluruh datanya selama sesinya belum kedaluwarsa — karena seluruh query aplikasi
 * mempercayai organization_id yang dikembalikan fungsi ini. Bila perusahaan pada sesi
 * tidak lagi sah, sesi jatuh ke keanggotaan lain milik akun itu; bila tidak ada sama
 * sekali, sesinya dianggap tidak berlaku.
 *
 * `role` di sini adalah role keanggotaan ('master' | 'owner' | 'admin'), bukan kolom
 * users.role lama. Master utama bertindak sebagai 'master' di perusahaan mana pun.
 */
export function getSessionUser(id: string) {
  const baris = db.prepare(
    `SELECT u.id, u.name, u.email, u.job_title, u.customer_id, u.is_master_utama,
            s.organization_id sesi_org, s.oleh_super_admin, u.organization_id bawaan_org
     FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?`
  ).get(id, now()) as any;
  if (!baris) return null;

  // Perusahaan yang dinonaktifkan super admin (organizations.nonaktif_at) tidak bisa dibuka
  // siapa pun dari aplikasi perusahaan; perusahaan aktif tidak terpengaruh.
  const peranDi = db.prepare('SELECT m.role FROM user_organizations m JOIN organizations o ON o.id=m.organization_id WHERE m.user_id=? AND m.organization_id=? AND o.nonaktif_at IS NULL');
  const organisasiAda = db.prepare('SELECT 1 FROM organizations WHERE id=? AND nonaktif_at IS NULL');
  const utama = Boolean(baris.is_master_utama);

  for (const calon of [baris.sesi_org, baris.bawaan_org]) {
    if (!calon) continue;
    const anggota = peranDi.get(baris.id, calon) as { role: string } | undefined;
    if (anggota) return sesiDengan(baris, calon, anggota.role);
    if (utama && organisasiAda.get(calon)) return sesiDengan(baris, calon, 'master');
  }

  const lain = db.prepare('SELECT m.organization_id, m.role FROM user_organizations m JOIN organizations o ON o.id=m.organization_id WHERE m.user_id=? AND o.nonaktif_at IS NULL ORDER BY m.created_at LIMIT 1')
    .get(baris.id) as { organization_id: string; role: string } | undefined;
  if (lain) return sesiDengan(baris, lain.organization_id, lain.role);
  if (utama) {
    const pertama = db.prepare('SELECT id FROM organizations WHERE nonaktif_at IS NULL ORDER BY created_at LIMIT 1').get() as any;
    if (pertama) return sesiDengan(baris, pertama.id, 'master');
  }
  return null;
}

const sesiDengan = (baris: any, organizationId: string, role: string) => ({
  id: baris.id as string,
  organization_id: organizationId,
  name: baris.name as string,
  email: baris.email as string,
  role,
  job_title: baris.job_title as string | null,
  customer_id: baris.customer_id as string | null,
  is_master_utama: baris.is_master_utama ? 1 : 0,
  /** Id super admin bila sesi ini dibuat lewat "masuk sebagai perusahaan" di portal /admin. */
  oleh_super_admin: (baris.oleh_super_admin as string | null) || null,
});
export const deleteSession = (id: string) => db.prepare('DELETE FROM sessions WHERE id=?').run(id);
export const getOrganization = (id: string) => db.prepare('SELECT * FROM organizations WHERE id=?').get(id) as any;

/**
 * Apakah masih ada akun yang memakai kata sandi bawaan dari data contoh?
 *
 * Data contoh selalu membuat admin@invoiceku.test dengan kata sandi "admin123", dan
 * aplikasi belum punya halaman ganti kata sandi. Tanpa peringatan yang terlihat, sangat
 * mungkin aplikasi ini dipasang ke domain publik dengan kredensial yang diketahui umum.
 *
 * Hasilnya di-cache sebentar karena bcrypt sengaja lambat — terlalu mahal bila dihitung
 * ulang pada setiap permintaan halaman.
 */
const DEFAULT_PASSWORD_TTL_MS = 60_000;
let sandiBawaanCache: { nilai: string[]; sampai: number } | null = null;

export function akunBerSandiBawaan(): string[] {
  if (sandiBawaanCache && Date.now() < sandiBawaanCache.sampai) return sandiBawaanCache.nilai;
  let nilai: string[] = [];
  try {
    const rows = db.prepare('SELECT email,password_hash FROM users').all() as any[];
    nilai = rows.filter((u) => bcrypt.compareSync('admin123', u.password_hash)).map((u) => u.email);
  } catch {
    nilai = [];
  }
  sandiBawaanCache = { nilai, sampai: Date.now() + DEFAULT_PASSWORD_TTL_MS };
  return nilai;
}
export const listOrganizations = () => db.prepare('SELECT * FROM organizations ORDER BY created_at').all() as any[];

/* ---------- banyak organisasi (multi-company) ---------- */

const RINGKAS_ORGANISASI = `
          (SELECT count(*) FROM invoices i WHERE i.organization_id=o.id AND i.deleted_at IS NULL) invoice_count,
          (SELECT count(*) FROM customers c WHERE c.organization_id=o.id AND c.deleted_at IS NULL) customer_count,
          (SELECT count(*) FROM user_organizations x WHERE x.organization_id=o.id) member_count`;

const isMasterUtama = (userId: string) =>
  Boolean((db.prepare('SELECT is_master_utama v FROM users WHERE id=?').get(userId) as any)?.v);

/**
 * Perusahaan yang boleh dibuka seorang pengguna, berikut ringkasan isinya.
 * Master utama melihat seluruh perusahaan; pengguna lain hanya keanggotaannya.
 */
export function listUserOrganizations(userId: string) {
  if (isMasterUtama(userId)) {
    return db.prepare(
      `SELECT o.*, COALESCE((SELECT m.role FROM user_organizations m WHERE m.user_id=? AND m.organization_id=o.id),'master') role,
              ${RINGKAS_ORGANISASI}
       FROM organizations o ORDER BY o.created_at`
    ).all(userId) as any[];
  }
  return db.prepare(
    `SELECT o.*, m.role, ${RINGKAS_ORGANISASI}
     FROM user_organizations m JOIN organizations o ON o.id=m.organization_id
     WHERE m.user_id=? ORDER BY o.created_at`
  ).all(userId) as any[];
}

/** Apakah pengguna ini benar-benar anggota organisasi tersebut. */
export const isMember = (userId: string, org: string) =>
  Boolean(db.prepare('SELECT 1 FROM user_organizations WHERE user_id=? AND organization_id=?').get(userId, org));

/** Boleh membuka perusahaan ini: anggotanya, atau master utama. */
const bolehMembuka = (userId: string, org: string) =>
  !getOrganization(org)?.nonaktif_at && (isMember(userId, org) || (isMasterUtama(userId) && Boolean(getOrganization(org))));

/**
 * Memindahkan organisasi aktif sebuah sesi.
 *
 * Keanggotaan WAJIB diperiksa di sini. Tanpa pemeriksaan ini, siapa pun yang sudah masuk
 * bisa menebak id organisasi lain lalu melihat seluruh invoice dan pelanggannya — karena
 * setiap query di aplikasi ini mempercayai organization_id yang dikembalikan sesi.
 */
export function switchOrganization(sessionId: string, userId: string, org: string) {
  if (!bolehMembuka(userId, org)) throw new Error('Anda tidak punya akses ke bisnis itu');
  db.prepare('UPDATE sessions SET organization_id=? WHERE id=? AND user_id=?').run(org, sessionId, userId);
  return getOrganization(org);
}

/**
 * Identitas perusahaan terbagi dua menurut siapa yang boleh mengubahnya:
 *
 *   KOP          yang tercetak di kepala dokumen — nama, logo, alamat, kontak, kota surat,
 *                NIB, NPWP, status PKP. Hanya admin master.
 *   OPERASIONAL  penomoran dokumen, tempo pembayaran, penanda tangan bawaan. Admin master
 *                dan pemilik.
 *
 * Status PKP masuk kop, bukan operasional: ia menentukan boleh tidaknya perusahaan
 * memungut PPN, dan salah menyetelnya adalah pelanggaran pajak, bukan salah ketik.
 */
export type KopInput = {
  name: string; email?: string; phone?: string; address?: string;
  letterCity?: string; nib?: string; npwp?: string; taxStatus?: string;
  /** Opsional; undefined = tidak diubah. Singkatan untuk tempat sempit, zona untuk dokumen. */
  singkatan?: string; zona?: string;
};
export type OperasionalInput = {
  invoicePrefix?: string; quotePrefix?: string; paymentPrefix?: string; paymentTerms?: number;
  signerName?: string; signerTitle?: string; lokasiBawaan?: string;
};
export type OrganizationInput = KopInput & OperasionalInput;

const PREFIX_POLA = /^[A-Z][A-Z0-9]{1,7}$/;

function bersihkanKop(input: KopInput) {
  const name = String(input.name || '').trim();
  if (name.length < 2) throw new Error('Nama perusahaan minimal 2 karakter');
  return {
    name,
    email: input.email?.trim() || null,
    phone: input.phone?.trim() || null,
    address: input.address?.trim() || null,
    letterCity: input.letterCity?.trim().slice(0, 80) || null,
    nib: input.nib?.trim().slice(0, 40) || null,
    npwp: input.npwp?.trim().slice(0, 40) || null,
    taxStatus: input.taxStatus === 'non_pkp' ? 'non_pkp' : 'pkp',
  };
}

function bersihkanOperasional(input: OperasionalInput) {
  const prefiks = (nilai: string | undefined, bawaan: string, label: string) => {
    const v = String(nilai || bawaan).trim().toUpperCase();
    if (!PREFIX_POLA.test(v)) throw new Error(`Awalan ${label} harus 2–8 huruf/angka dan diawali huruf (contoh: ${bawaan})`);
    return v;
  };

  const terms = Number(input.paymentTerms ?? 14);
  if (!Number.isInteger(terms) || terms < 0 || terms > 365) throw new Error('Tempo pembayaran harus 0–365 hari');

  return {
    invoicePrefix: prefiks(input.invoicePrefix, 'INV', 'invoice'),
    quotePrefix: prefiks(input.quotePrefix, 'QTE', 'penawaran'),
    paymentPrefix: prefiks(input.paymentPrefix, 'PAY', 'pembayaran'),
    paymentTerms: terms,
    signerName: input.signerName?.trim().slice(0, 120) || null,
    signerTitle: input.signerTitle?.trim().slice(0, 120) || null,
  };
}

/**
 * Awalan nomor wajib berbeda antar bisnis.
 *
 * Kolom `number` pada invoices/quotes/payments unik secara GLOBAL, bukan per organisasi.
 * Kalau dua bisnis sama-sama memakai "INV", keduanya akan memperebutkan INV/2026/00001
 * dan urutan mereka saling menyela. Mewajibkan awalan yang berbeda menyelesaikan itu
 * tanpa membongkar constraint pada tabel yang sudah berisi data — dan sebagai bonus,
 * nomor dokumen langsung menunjukkan berasal dari bisnis mana.
 */
function pastikanPrefiksUnik(v: ReturnType<typeof bersihkanOperasional>, kecualiOrgId?: string) {
  const pemeriksaan: [string, string, string][] = [
    ['invoice_prefix', v.invoicePrefix, 'invoice'],
    ['quote_prefix', v.quotePrefix, 'penawaran'],
    ['payment_prefix', v.paymentPrefix, 'pembayaran'],
  ];
  for (const [kolom, nilai, label] of pemeriksaan) {
    const bentrok = db.prepare(`SELECT name FROM organizations WHERE ${kolom}=? AND id IS NOT ?`)
      .get(nilai, kecualiOrgId ?? null) as any;
    if (bentrok) {
      throw new Error(`Awalan ${label} "${nilai}" sudah dipakai bisnis "${bentrok.name}". Pilih awalan lain agar nomor dokumen tiap bisnis tetap terpisah.`);
    }
  }
}

/**
 * Membuat perusahaan baru. Isinya kosong, bukan data contoh.
 *
 * Pembuatnya (master utama) TIDAK dijadikan anggota: master utama sudah bisa membuka
 * perusahaan mana pun, dan menambahkannya sebagai anggota hanya membuatnya ikut terhitung
 * sebagai pengguna perusahaan itu. Admin master pertamanya dibuat lewat buatPerusahaan().
 */
export function createOrganization(input: OrganizationInput, userId: string) {
  const kop = bersihkanKop(input);
  const op = bersihkanOperasional(input);
  pastikanPrefiksUnik(op);
  const id = uid('org');
  db.prepare('INSERT INTO organizations (id,name,email,phone,address,currency,invoice_prefix,quote_prefix,payment_prefix,payment_terms,letter_city,nib,npwp,tax_status,signer_name,signer_title,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, kop.name, kop.email, kop.phone, kop.address, 'IDR', op.invoicePrefix, op.quotePrefix, op.paymentPrefix, op.paymentTerms, kop.letterCity, kop.nib, kop.npwp, kop.taxStatus, op.signerName, op.signerTitle, now());
  audit(id, 'organization', id, 'created', { name: kop.name }, userId);
  return getOrganization(id);
}

/**
 * Perusahaan baru beserta admin master pertamanya, dalam satu transaksi.
 *
 * Satu transaksi supaya tidak pernah ada perusahaan tanpa pengelola: bila akun admin
 * master gagal dibuat (mis. email sudah terpakai), perusahaannya ikut batal.
 */
export function buatPerusahaan(input: OrganizationInput, admin: { name: string; email: string; password: string; jobTitle?: string }, actorId: string) {
  return writeTx(() => {
    const org = createOrganization(input, actorId);
    const akun = buatPengguna({ organizationId: org.id, name: admin.name, email: admin.email, password: admin.password, role: 'master', jobTitle: admin.jobTitle, actorId });
    return { org, akun };
  });
}

/** Kop perusahaan: yang tercetak di kepala dokumen. Pemanggil wajib memeriksa izin kop.ubah. */
export function updateKop(id: string, input: KopInput, userId: string) {
  if (!bolehMembuka(userId, id)) throw new Error('Anda tidak punya akses ke perusahaan itu');
  const v = bersihkanKop(input);
  db.prepare('UPDATE organizations SET name=?,email=?,phone=?,address=?,letter_city=?,nib=?,npwp=?,tax_status=? WHERE id=?')
    .run(v.name, v.email, v.phone, v.address, v.letterCity, v.nib, v.npwp, v.taxStatus, id);
  if (input.singkatan !== undefined) {
    const singkatan = String(input.singkatan).replace(/\s+/g, ' ').trim();
    if (singkatan.length > 12) throw new Error('Singkatan perusahaan maksimal 12 karakter');
    db.prepare('UPDATE organizations SET singkatan=? WHERE id=?').run(singkatan || null, id);
  }
  if (input.zona !== undefined) db.prepare('UPDATE organizations SET zona=? WHERE id=?').run(zonaSah(input.zona), id);
  audit(id, 'organization', id, 'kop_updated', { name: v.name }, userId);
  return getOrganization(id);
}

/** Penomoran, tempo, penanda tangan bawaan. Pemanggil wajib memeriksa pengaturan.operasional. */
export function updateOperasional(id: string, input: OperasionalInput, userId: string) {
  if (!bolehMembuka(userId, id)) throw new Error('Anda tidak punya akses ke perusahaan itu');
  const v = bersihkanOperasional(input);
  pastikanPrefiksUnik(v, id);
  db.prepare('UPDATE organizations SET invoice_prefix=?,quote_prefix=?,payment_prefix=?,payment_terms=?,signer_name=?,signer_title=? WHERE id=?')
    .run(v.invoicePrefix, v.quotePrefix, v.paymentPrefix, v.paymentTerms, v.signerName, v.signerTitle, id);
  // Lokasi bawaan invoice baru (opsional, ≤ 60 karakter); undefined = form tidak memuatnya.
  if (input.lokasiBawaan !== undefined) db.prepare('UPDATE organizations SET lokasi_bawaan=? WHERE id=?').run(String(input.lokasiBawaan).trim().slice(0, 60) || null, id);
  audit(id, 'organization', id, 'operasional_updated', null, userId);
  return getOrganization(id);
}

/**
 * Logo kop surat, disimpan terpisah dari penyimpanan identitas bisnis.
 *
 * Sengaja tidak ikut di updateOrganization: form pengaturan dikirim tanpa berkas setiap
 * kali pengguna hanya mengubah alamat atau telepon. Kalau logo ikut ditulis di sana,
 * setiap penyimpanan biasa akan menghapusnya diam-diam. Menghapus logo harus berupa
 * tindakan yang disengaja — itulah arti nilai null di sini.
 */
export function setOrganizationLogo(id: string, dataUri: string | null, userId: string) {
  if (!bolehMembuka(userId, id)) throw new Error('Anda tidak punya akses ke perusahaan itu');
  db.prepare('UPDATE organizations SET logo=? WHERE id=?').run(dataUri, id);
  audit(id, 'organization', id, dataUri ? 'logo_diganti' : 'logo_dihapus', undefined, userId);
  return getOrganization(id);
}

/* ---------- kunci tugas terjadwal ---------- */

/**
 * Mencoba mengambil kunci bernama untuk jangka waktu tertentu.
 * Mengembalikan false bila kunci sedang dipegang pihak lain dan belum kedaluwarsa.
 */
export function acquireLock(name: string, leaseMs: number) {
  const sekarang = now();
  const sampai = new Date(Date.now() + leaseMs).toISOString();
  const result = db.prepare(
    `INSERT INTO scheduler_runs (name, locked_until) VALUES (?,?)
     ON CONFLICT(name) DO UPDATE SET locked_until=excluded.locked_until
     WHERE scheduler_runs.locked_until IS NULL OR scheduler_runs.locked_until < ?`
  ).run(name, sampai, sekarang);
  return result.changes > 0;
}

export function releaseLock(name: string, result: unknown) {
  db.prepare('UPDATE scheduler_runs SET locked_until=NULL, last_run_at=?, last_result=? WHERE name=?')
    .run(now(), typeof result === 'string' ? result : JSON.stringify(result), name);
}

export const listSchedulerRuns = () => db.prepare('SELECT * FROM scheduler_runs ORDER BY name').all() as any[];
export const getSchedulerRun = (name: string) => db.prepare('SELECT * FROM scheduler_runs WHERE name=?').get(name) as any;

/** True bila tugas bernama ini terakhir berjalan kurang dari `intervalMs` yang lalu. */
export function ranRecently(name: string, intervalMs: number) {
  const row = getSchedulerRun(name);
  if (!row?.last_run_at) return false;
  return Date.now() - Date.parse(row.last_run_at) < intervalMs;
}

/* ---------- data contoh ---------- */

/**
 * Data demo TIDAK diisi di sini. Seluruh data contoh (fiktif) ada di lib/seed.ts dan diisi lewat
 * "npm run seed", atau otomatis oleh middleware saat mode pengembangan menemukan basis data kosong
 * (lib/seed.ts → pastikanDataDemo). Di produksi basis data kosong tidak pernah diisi akun contoh.
 */


export { db };

/* ---------- profil pengguna ---------- */

/**
 * Peringatan "kata sandi bawaan masih aktif" dibaca dari cache 60 detik. Setelah kata
 * sandi benar-benar diganti, peringatan itu harus langsung hilang — menunggu satu menit
 * membuat pengguna mengira gantinya gagal dan mencoba lagi.
 */
const lupakanCacheSandiBawaan = () => { sandiBawaanCache = null; };

export const getUserById = (id: string) =>
  db.prepare('SELECT id,organization_id,name,email,role,created_at,phone,job_title FROM users WHERE id=?').get(id) as any;

/**
 * Mengubah nama dan email login.
 *
 * Email adalah identitas untuk masuk dan UNIQUE di basis data. Tabrakan ditangkap di sini
 * agar pengguna melihat kalimat yang bisa dipahami, bukan pesan constraint SQLite.
 */
export function updateProfile(input: { userId: string; name: string; email: string; jobTitle?: string; actorId?: string }) {
  const sekarang = getUserById(input.userId);
  if (!sekarang) throw new Error('Pengguna tidak ditemukan');

  const bentrok = db.prepare('SELECT id FROM users WHERE email=? AND id<>?').get(input.email, input.userId) as any;
  if (bentrok) throw new Error(`Email ${input.email} sudah dipakai pengguna lain`);

  writeTx(() => {
    db.prepare('UPDATE users SET name=?, email=?, job_title=? WHERE id=?').run(input.name, input.email, input.jobTitle?.trim().slice(0, 120) || null, input.userId);
    audit(sekarang.organization_id, 'user', input.userId, 'profile_updated',
      { dari: { nama: sekarang.name, email: sekarang.email }, ke: { nama: input.name, email: input.email } },
      input.actorId || input.userId);
  });
  lupakanCacheSandiBawaan();
  return getUserById(input.userId);
}

/**
 * Mengganti kata sandi sendiri.
 *
 * Kata sandi lama tetap diminta walau pengguna sudah masuk: sesi yang dicuri tidak boleh
 * cukup untuk mengunci pemilik aslinya keluar dari akunnya sendiri.
 *
 * Seluruh sesi lain dihapus, kecuali sesi yang sedang dipakai. Mengganti kata sandi karena
 * curiga ada yang membobol tidak ada gunanya bila sesi si pembobol tetap hidup.
 */
export function changePassword(input: { userId: string; current: string; next: string; keepSessionId?: string }) {
  const baris = db.prepare('SELECT id,organization_id,password_hash FROM users WHERE id=?').get(input.userId) as any;
  if (!baris) throw new Error('Pengguna tidak ditemukan');
  if (!bcrypt.compareSync(input.current, baris.password_hash)) throw new Error('Kata sandi saat ini salah');

  const hash = bcrypt.hashSync(input.next, 10);
  const terhapus = writeTx(() => {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hash, input.userId);
    const hasil = input.keepSessionId
      ? db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(input.userId, input.keepSessionId)
      : db.prepare('DELETE FROM sessions WHERE user_id=?').run(input.userId);
    audit(baris.organization_id, 'user', input.userId, 'password_changed', { sesi_lain_dihapus: hasil.changes }, input.userId);
    return hasil.changes;
  });
  lupakanCacheSandiBawaan();
  return { sesiLainDihapus: terhapus };
}

/* ---------- pengguna per perusahaan ---------- */

const PERAN_PENGGUNA = ['master', 'owner', 'admin', 'staf', 'noc', 'teknisi'] as const;
type PeranPengguna = (typeof PERAN_PENGGUNA)[number];

/**
 * Nilai untuk kolom users.role lama, yang masih dibatasi CHECK('owner','admin','staff',
 * 'customer') di skema awal. Kolom itu tidak lagi dipakai untuk hak akses — role yang
 * berlaku ada di user_organizations — tetapi tetap harus berisi nilai yang sah.
 */
const peranLama = (role: PeranPengguna) => (role === 'admin' ? 'admin' : role === 'noc' || role === 'teknisi' || role === 'staf' ? 'staff' : 'owner');

const POLA_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function bersihkanAkun(input: { name: string; email: string; password?: string; jobTitle?: string }, wajibSandi: boolean) {
  const name = String(input.name || '').trim().slice(0, 120);
  const email = String(input.email || '').trim().toLowerCase();
  if (name.length < 2) throw new Error('Nama minimal 2 karakter');
  if (!POLA_EMAIL.test(email)) throw new Error('Email tidak valid');
  const password = String(input.password || '');
  if ((wajibSandi || password) && password.length < 8) throw new Error('Kata sandi minimal 8 karakter');
  return { name, email, password, jobTitle: input.jobTitle?.trim().slice(0, 120) || null };
}

/** Anggota sebuah perusahaan, berikut role-nya di sana. */
export const listAnggota = (org: string) => db.prepare(
  `SELECT u.id, u.name, u.email, u.job_title, u.is_master_utama, u.created_at, m.role
   FROM user_organizations m JOIN users u ON u.id=m.user_id
   WHERE m.organization_id=? ORDER BY CASE m.role WHEN 'master' THEN 0 WHEN 'owner' THEN 1 ELSE 2 END, u.name`
).all(org) as any[];

export const listMasterUtama = () => db.prepare(
  'SELECT id, name, email, job_title, created_at FROM users WHERE is_master_utama=1 ORDER BY created_at'
).all() as any[];

export const jumlahPengguna = () => (db.prepare('SELECT count(*) c FROM users').get() as { c: number }).c;

/**
 * Membuat akun baru dan mendaftarkannya ke satu perusahaan.
 *
 * Satu akun = satu perusahaan (kecuali master utama). Email yang sudah terdaftar ditolak,
 * bukan diam-diam ditambahkan ke perusahaan kedua: pemilik perusahaan A tidak boleh bisa
 * "mengundang" akun milik perusahaan B lalu melihatnya muncul di daftarnya.
 *
 * Pemanggil WAJIB sudah memastikan aktornya boleh memberikan role ini (akses.ts).
 */
export function buatPengguna(input: {
  organizationId: string; name: string; email: string; password: string; role: PeranPengguna;
  jobTitle?: string; masterUtama?: boolean; actorId?: string;
}) {
  if (!PERAN_PENGGUNA.includes(input.role)) throw new Error('Role tidak dikenal');
  if (!getOrganization(input.organizationId)) throw new Error('Perusahaan tidak ditemukan');
  const v = bersihkanAkun(input, true);
  if (getUserByEmail(v.email)) throw new Error(`Email ${v.email} sudah terdaftar`);

  const id = uid('usr');
  writeTx(() => {
    db.prepare('INSERT INTO users (id,organization_id,name,email,password_hash,role,job_title,is_master_utama,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, input.organizationId, v.name, v.email, bcrypt.hashSync(v.password, 10), peranLama(input.role), v.jobTitle, input.masterUtama ? 1 : 0, now());
    db.prepare('INSERT INTO user_organizations (user_id,organization_id,role,created_at) VALUES (?,?,?,?)')
      .run(id, input.organizationId, input.role, now());
  });
  audit(input.organizationId, 'user', id, 'created', { email: v.email, role: input.role, masterUtama: Boolean(input.masterUtama) }, input.actorId);
  lupakanCacheSandiBawaan();
  return getUserById(id);
}

/** Satu anggota perusahaan; undefined bila akun itu bukan anggota perusahaan tersebut. */
export const getAnggota = (userId: string, org: string) => db.prepare(
  `SELECT u.id, u.name, u.email, u.job_title, u.is_master_utama, m.role, COALESCE(m.dari_owner,0) dari_owner
   FROM user_organizations m JOIN users u ON u.id=m.user_id WHERE m.user_id=? AND m.organization_id=?`
).get(userId, org) as any;

/** Jumlah Pemilik asli perusahaan (keanggotaan Owner dashboard admin tidak dihitung). */
export const jumlahPemilik = (org: string) => (db.prepare(
  "SELECT count(*) c FROM user_organizations WHERE organization_id=? AND role='owner' AND COALESCE(dari_owner,0)=0"
).get(org) as { c: number }).c;

export type PelakuPeran = { oleh: string | null; nama: string | null; sumber: 'admin' | 'invoiceku' | 'skrip' };

/**
 * Ganti peran satu anggota perusahaan + catat ke peran_log. Pemanggil WAJIB sudah memastikan
 * aktornya berhak (super admin platform, atau Pemilik perusahaan itu). Perusahaan tidak boleh
 * kehilangan Pemilik terakhirnya. Mengembalikan null bila perannya tidak berubah.
 */
export function gantiPeranAnggota(input: { userId: string; organizationId: string; peran: string; pelaku: PelakuPeran }) {
  if (!PERAN_PENGGUNA.includes(input.peran as PeranPengguna)) throw new Error('Peran tidak dikenal');
  const anggota = getAnggota(input.userId, input.organizationId);
  if (!anggota) throw new Error('Pengguna tidak ditemukan di perusahaan ini');
  if (anggota.role === input.peran) return null;
  writeTx(() => {
    if (anggota.role === 'owner' && !anggota.dari_owner && jumlahPemilik(input.organizationId) <= 1) {
      throw new Error('Perusahaan harus punya minimal satu Pemilik — jadikan pengguna lain Pemilik dulu');
    }
    db.prepare('UPDATE users SET role=? WHERE id=?').run(peranLama(input.peran as PeranPengguna), input.userId);
    db.prepare('UPDATE user_organizations SET role=? WHERE user_id=? AND organization_id=?').run(input.peran, input.userId, input.organizationId);
    db.prepare('INSERT INTO peran_log (id,organization_id,user_id,user_nama,user_email,oleh,oleh_nama,sumber,peran_lama,peran_baru,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(uid('prl'), input.organizationId, input.userId, anggota.name, anggota.email, input.pelaku.oleh, input.pelaku.nama, input.pelaku.sumber, anggota.role, input.peran, now());
  });
  audit(input.organizationId, 'user', input.userId, 'peran', { dari: anggota.role, ke: input.peran, sumber: input.pelaku.sumber }, input.pelaku.oleh || undefined);
  return { ...anggota, peran_lama: anggota.role as string, role: input.peran };
}

/** Riwayat perubahan peran satu perusahaan (terbaru dulu). */
export const riwayatPeran = (org: string, limit = 20) => db.prepare(
  'SELECT * FROM peran_log WHERE organization_id=? ORDER BY created_at DESC LIMIT ?'
).all(org, limit) as { id: string; user_nama: string | null; user_email: string | null; oleh_nama: string | null; sumber: string; peran_lama: string | null; peran_baru: string; created_at: string }[];

/**
 * Mengubah anggota perusahaan: nama, jabatan, role, dan (opsional) kata sandi baru.
 *
 * `bolehDikelola` adalah daftar role yang boleh disentuh aktor. Role LAMA dan role BARU
 * sama-sama harus ada di daftar itu — pemilik tidak boleh menurunkan admin master, dan
 * tidak boleh menaikkan admin menjadi pemilik.
 */
export function ubahPengguna(input: {
  userId: string; organizationId: string; name: string; email: string; role: PeranPengguna;
  jobTitle?: string; password?: string; bolehDikelola: readonly string[]; aktorMasterUtama: boolean; actorId: string;
  /** Aktor boleh mengubah PERAN (Pemilik / master utama); selain itu peran wajib tetap. */
  bolehUbahPeran?: boolean; namaAktor?: string;
}) {
  const anggota = getAnggota(input.userId, input.organizationId);
  if (!anggota) throw new Error('Pengguna tidak ditemukan di perusahaan ini');
  if (anggota.is_master_utama && !input.aktorMasterUtama) throw new Error('Akun master utama hanya bisa diubah oleh master utama');
  if (!input.bolehDikelola.includes(anggota.role) || !input.bolehDikelola.includes(input.role)) {
    throw new Error('Anda tidak punya hak untuk mengelola role itu');
  }
  if (input.userId === input.actorId && input.role !== anggota.role) throw new Error('Role akun sendiri tidak bisa diubah');
  if (input.role !== anggota.role && input.bolehUbahPeran === false) throw new Error('Hanya Pemilik perusahaan yang bisa mengubah peran pengguna');

  const v = bersihkanAkun(input, false);
  const bentrok = db.prepare('SELECT id FROM users WHERE lower(email)=? AND id<>?').get(v.email, input.userId);
  if (bentrok) throw new Error(`Email ${v.email} sudah dipakai pengguna lain`);

  writeTx(() => {
    db.prepare('UPDATE users SET name=?, email=?, job_title=? WHERE id=?').run(v.name, v.email, v.jobTitle, input.userId);
    gantiPeranAnggota({ userId: input.userId, organizationId: input.organizationId, peran: input.role, pelaku: { oleh: input.actorId, nama: input.namaAktor ?? null, sumber: 'invoiceku' } });
    if (v.password) {
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(v.password, 10), input.userId);
      // Kata sandi yang direset pengelola mengakhiri semua sesi akun itu.
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(input.userId);
    }
  });
  audit(input.organizationId, 'user', input.userId, 'updated', { dari: anggota.role, ke: input.role, sandiDireset: Boolean(v.password) }, input.actorId);
  lupakanCacheSandiBawaan();
  return getAnggota(input.userId, input.organizationId);
}

/**
 * Mengeluarkan akun dari perusahaan.
 *
 * Akun yang setelah ini tidak lagi menjadi anggota perusahaan mana pun ikut dihapus
 * seluruhnya (sesinya hilang lewat ON DELETE CASCADE). Riwayat audit tetap ada:
 * actor_id tidak berelasi, jadi jejak "siapa membuat invoice ini" tidak ikut lenyap.
 */
export function hapusPengguna(input: { userId: string; organizationId: string; bolehDikelola: readonly string[]; aktorMasterUtama: boolean; actorId: string }) {
  if (input.userId === input.actorId) throw new Error('Akun sendiri tidak bisa dihapus');
  const anggota = getAnggota(input.userId, input.organizationId);
  if (!anggota) throw new Error('Pengguna tidak ditemukan di perusahaan ini');
  if (anggota.is_master_utama && !input.aktorMasterUtama) throw new Error('Akun master utama hanya bisa dihapus oleh master utama');
  if (!input.bolehDikelola.includes(anggota.role)) throw new Error('Anda tidak punya hak untuk menghapus akun ini');
  if (anggota.role === 'owner' && !anggota.dari_owner && jumlahPemilik(input.organizationId) <= 1) throw new Error('Pemilik terakhir perusahaan tidak bisa dihapus');

  writeTx(() => {
    db.prepare('DELETE FROM user_organizations WHERE user_id=? AND organization_id=?').run(input.userId, input.organizationId);
    db.prepare('UPDATE sessions SET organization_id=NULL WHERE user_id=? AND organization_id=?').run(input.userId, input.organizationId);
    const sisa = db.prepare('SELECT organization_id FROM user_organizations WHERE user_id=? LIMIT 1').get(input.userId) as any;
    if (sisa) {
      db.prepare('UPDATE users SET organization_id=? WHERE id=? AND organization_id=?').run(sisa.organization_id, input.userId, input.organizationId);
    } else if (db.prepare('SELECT 1 FROM karyawan WHERE user_id=?').get(input.userId)) {
      // Masih karyawan: akunnya tetap untuk staff.invoiceku.test.
      db.prepare("UPDATE users SET role='staff' WHERE id=?").run(input.userId);
    } else if (!anggota.is_master_utama) {
      db.prepare('DELETE FROM users WHERE id=?').run(input.userId);
    }
    db.prepare('UPDATE karyawan SET akses_invoiceku=0, updated_at=? WHERE user_id=? AND organization_id=?').run(now(), input.userId, input.organizationId);
  });
  audit(input.organizationId, 'user', input.userId, 'deleted', { email: anggota.email, role: anggota.role }, input.actorId);
  return anggota;
}

/**
 * Akun master utama tambahan, supaya akun pertama tidak menjadi satu-satunya kunci.
 * Ia terdaftar sebagai admin master di perusahaan tempat ia dibuat, dan bisa membuka
 * perusahaan lain mana pun.
 */
export const buatMasterUtama = (input: { organizationId: string; name: string; email: string; password: string; jobTitle?: string; actorId: string }) =>
  buatPengguna({ ...input, role: 'master', masterUtama: true });

/**
 * Akun pertama di sistem, dari portal setup.
 *
 * Pemeriksaan "belum ada akun sama sekali" dan pembuatannya terjadi dalam SATU transaksi
 * immediate: dua permintaan setup yang datang bersamaan tidak bisa sama-sama lolos — yang
 * kedua menunggu kunci tulis, lalu mendapati sudah ada akun.
 */
export function setupAwal(input: { companyName: string; name: string; email: string; password: string; jobTitle?: string }) {
  return writeTx(() => {
    if (jumlahPengguna() > 0) throw new Error('Setup awal sudah pernah dilakukan');
    const ada = db.prepare('SELECT id FROM organizations ORDER BY created_at LIMIT 1').get() as any;
    const org = ada ? getOrganization(ada.id) : createOrganization({ name: input.companyName }, 'setup');
    const akun = buatPengguna({ organizationId: org.id, name: input.name, email: input.email, password: input.password, role: 'master', jobTitle: input.jobTitle, masterUtama: true, actorId: 'setup' });
    return { org, akun };
  });
}
