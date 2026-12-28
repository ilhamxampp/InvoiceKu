import { db } from './sqlite';
import { uid, now, audit, getBankAccount } from './db';
import { GalatKolom } from './formPintar';

/**
 * Ubah rekening tujuan transfer (v53).
 *
 * Invoice TIDAK menyimpan salinan nomor rekening: invoices.bank_account_id merujuk baris
 * bank_accounts, dan invoice lama tanpa rujukan (bank_account_id NULL) menampilkan rekening aktif
 * pertama perusahaannya (db.invoiceBankAccount). Cetak, portal pelanggan, kwitansi, dan PDF dibuat
 * saat dibuka dari baris itu — tidak ada berkas tersimpan. Karena itu dua pilihan penerapan:
 *
 *  - 'semua' : baris rekening diubah di tempat → SEMUA invoice (lama & baru) ikut menampilkan
 *              nilai baru. Untuk koreksi salah ketik.
 *  - 'baru'  : baris lama dinonaktifkan dan dibekukan apa adanya, nilai baru menjadi baris rekening
 *              baru. Invoice lama tetap menampilkan nilai lama (invoice tanpa rujukan yang selama
 *              ini jatuh ke rekening ini dikunci ke baris lama supaya tidak ikut berpindah);
 *              invoice baru & rekening penerima cicilan memakai baris baru.
 *
 * Semua perubahan satu transaksi. Setiap percobaan dicatat di rekening_log; percobaan yang gagal
 * dicatat SETELAH transaksinya dibatalkan, jadi catatannya tetap ada. Nomor rekening tidak pernah
 * ditulis ke log aplikasi (console) — hanya ke tabel rekening_log.
 */

export const NOMOR_MIN = 8;
export const NOMOR_MAKS = 18;
export type Terapkan = 'semua' | 'baru';
export type Aktor = { id: string | null; nama: string; peran: string | null; sumber?: string };

/** Nomor rekening: spasi & tanda hubung dibuang, sisanya wajib angka 8–18 digit. */
export function normalisasiNomor(v: unknown): string {
  const t = String(v ?? '').replace(/[\s-]+/g, '');
  if (!t) throw new GalatKolom('accountNumber', 'Nomor rekening wajib diisi');
  if (!/^\d+$/.test(t)) throw new GalatKolom('accountNumber', 'Nomor rekening hanya boleh berisi angka (spasi dan tanda hubung boleh)');
  if (t.length < NOMOR_MIN || t.length > NOMOR_MAKS) throw new GalatKolom('accountNumber', `Nomor rekening harus ${NOMOR_MIN}–${NOMOR_MAKS} digit (sekarang ${t.length} digit)`);
  return t;
}
const digit = (v: unknown) => String(v ?? '').replace(/\D+/g, '');

type Baris = { id: string; organization_id: string; bank_name: string; account_number: string; account_holder: string; active: number; moota_bank_id: string | null; created_at: string; deleted_at: string | null; archived_at: string | null };

/** Rekening aktif pertama perusahaan — tujuan invoice yang tidak menyimpan rujukan rekening. */
const rekeningBawaan = (org: string) =>
  db.prepare('SELECT id FROM bank_accounts WHERE organization_id=? AND deleted_at IS NULL AND archived_at IS NULL AND active=1 ORDER BY created_at LIMIT 1').pluck().get(org) as string | undefined;

/** Syarat SQL invoice yang MENAMPILKAN rekening ini (rujukan langsung + yang jatuh ke rekening bawaan). */
function syaratInvoice(r: Baris): { sql: string; args: unknown[] } {
  const bawaan = rekeningBawaan(r.organization_id) === r.id;
  return bawaan
    ? { sql: '(i.bank_account_id=? OR (i.bank_account_id IS NULL AND i.organization_id=?))', args: [r.id, r.organization_id] }
    : { sql: 'i.bank_account_id=?', args: [r.id] };
}

/**
 * Berapa invoice yang menampilkan rekening ini, berapa yang belum lunas, dan rentang tanggal terbitnya.
 * SATU-SATUNYA dasar hitung "dipakai N invoice" (tabel rekening & dialog ubah memakai angka yang sama):
 * invoice yang tidak dihapus. Invoice yang sudah dihapus lunak tetap merujuk rekening ini dan ikut
 * berubah bila diterapkan ke invoice lama — jumlahnya dilaporkan terpisah di `dihapus`.
 */
export function pemakaianRekening(id: string) {
  const r = db.prepare('SELECT * FROM bank_accounts WHERE id=?').get(id) as Baris | undefined;
  if (!r) return { total: 0, belumLunas: 0, draf: 0, dihapus: 0, dari: null as string | null, sampai: null as string | null, tanpaRujukan: 0 };
  const s = syaratInvoice(r);
  const x = db.prepare(`SELECT count(*) total,
      sum(CASE WHEN i.status NOT IN ('paid','cancelled','draft') AND i.balance>0 THEN 1 ELSE 0 END) belum,
      sum(CASE WHEN i.status='draft' THEN 1 ELSE 0 END) draf,
      sum(CASE WHEN i.bank_account_id IS NULL THEN 1 ELSE 0 END) tanpa,
      min(i.issue_date) dari, max(i.issue_date) sampai
    FROM invoices i WHERE i.deleted_at IS NULL AND ${s.sql}`).get(...s.args) as any;
  const dihapus = db.prepare(`SELECT count(*) FROM invoices i WHERE i.deleted_at IS NOT NULL AND ${s.sql}`).pluck().get(...s.args) as number;
  return { total: x.total ?? 0, belumLunas: x.belum ?? 0, draf: x.draf ?? 0, dihapus, tanpaRujukan: x.tanpa ?? 0, dari: x.dari ?? null, sampai: x.sampai ?? null };
}

const KOLOM: [keyof Baris, string][] = [['bank_name', 'bank'], ['account_number', 'nomor'], ['account_holder', 'atas_nama']];

function catat(e: {
  org: string; id: string; baruId?: string | null; aktor: Aktor; kolom: string[]; sebelum: object; sesudah: object;
  terapkan: string | null; jumlah: number; keterangan: string | null; status: 'berhasil' | 'gagal'; galat?: string | null;
}) {
  db.prepare(`INSERT INTO rekening_log (id,organization_id,bank_account_id,bank_account_baru_id,aktor_id,aktor_nama,aktor_peran,sumber,kolom,sebelum,sesudah,terapkan,jumlah_invoice,keterangan,status,galat,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    uid('rkl'), e.org, e.id, e.baruId ?? null, e.aktor.id, e.aktor.nama, e.aktor.peran, e.aktor.sumber || 'pengaturan',
    JSON.stringify(e.kolom), JSON.stringify(e.sebelum), JSON.stringify(e.sesudah), e.terapkan, e.jumlah, e.keterangan, e.status, e.galat ?? null, now(),
  );
}

/**
 * Mengubah satu rekening milik `org`. Melempar GalatKolom untuk isian salah; rekening perusahaan
 * lain diperlakukan tidak ditemukan (pemanggil web sudah menolak 403 lebih dulu).
 */
export function ubahRekening(input: {
  id: string; org: string; aktor: Aktor; bankName: unknown; accountNumber: unknown; accountHolder: unknown;
  terapkan: unknown; keterangan?: unknown;
}) {
  const r = db.prepare('SELECT * FROM bank_accounts WHERE id=? AND organization_id=?').get(input.id, input.org) as Baris | undefined;
  if (!r || r.deleted_at) throw new Error('Rekening tidak ditemukan');
  const sebelum = { bank: r.bank_name, nomor: r.account_number, atas_nama: r.account_holder };
  const mentah = { bank: String(input.bankName ?? '').trim().replace(/\s+/g, ' ').slice(0, 80), nomor: String(input.accountNumber ?? '').trim(), atas_nama: String(input.accountHolder ?? '').trim().replace(/\s+/g, ' ').slice(0, 120) };
  const keterangan = String(input.keterangan ?? '').trim().slice(0, 300) || null;
  const terapkan = input.terapkan === 'semua' || input.terapkan === 'baru' ? (input.terapkan as Terapkan) : null;
  let kolom: string[] = [];
  let sesudah: Record<string, string> = mentah;
  let jumlah = 0;
  try {
    if (!mentah.bank) throw new GalatKolom('bankName', 'Nama bank wajib diisi');
    const nomor = normalisasiNomor(mentah.nomor);
    if (!mentah.atas_nama) throw new GalatKolom('accountHolder', 'Atas nama wajib diisi');
    sesudah = { bank: mentah.bank, nomor, atas_nama: mentah.atas_nama };
    kolom = KOLOM.filter(([k, n]) => String(r[k]) !== sesudah[n]).map(([, n]) => n);
    if (!kolom.length) throw new Error('Tidak ada yang berubah');
    if (!terapkan) throw new GalatKolom('terapkan', 'Pilih penerapan: hanya invoice baru, atau juga seluruh invoice lama');
    const kembar = (db.prepare(`SELECT id, account_number FROM bank_accounts WHERE organization_id=? AND id<>? AND active=1
      AND deleted_at IS NULL AND archived_at IS NULL`).all(input.org, r.id) as { id: string; account_number: string }[]).find((b) => digit(b.account_number) === nomor);
    if (kembar) throw new GalatKolom('accountNumber', 'Nomor rekening ini sudah dipakai rekening aktif lain di perusahaan ini');

    jumlah = pemakaianRekening(r.id).total;
    let baruId: string | null = null;
    db.transaction(() => {
      if (terapkan === 'semua') {
        db.prepare('UPDATE bank_accounts SET bank_name=?, account_number=?, account_holder=? WHERE id=? AND organization_id=?')
          .run(sesudah.bank, sesudah.nomor, sesudah.atas_nama, r.id, input.org);
      } else {
        // Kunci invoice tanpa rujukan yang selama ini menampilkan rekening ini ke baris lama.
        if (rekeningBawaan(input.org) === r.id) {
          db.prepare('UPDATE invoices SET bank_account_id=? WHERE organization_id=? AND bank_account_id IS NULL').run(r.id, input.org);
        }
        baruId = uid('bank');
        // created_at baris baru = milik baris lama: urutan rekening tidak bergeser, jadi rekening
        // bawaan (invoice baru tanpa pilihan, rekening penerima cicilan "bawaan") pindah ke baris
        // baru ini — bukan diam-diam ke rekening aktif lain.
        db.prepare('INSERT INTO bank_accounts (id,organization_id,moota_bank_id,bank_name,account_number,account_holder,active,created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(baruId, input.org, r.moota_bank_id, sesudah.bank, sesudah.nomor, sesudah.atas_nama, r.active, r.created_at);
        db.prepare('UPDATE bank_accounts SET active=0, moota_bank_id=NULL WHERE id=?').run(r.id);
        db.prepare('UPDATE organizations SET rekening_cicilan_id=? WHERE id=? AND rekening_cicilan_id=?').run(baruId, input.org, r.id);
      }
      audit(input.org, 'bank_account', r.id, 'updated', { kolom, terapkan, rekening_baru: baruId }, input.aktor.id ?? undefined);
      catat({ org: input.org, id: r.id, baruId, aktor: input.aktor, kolom, sebelum, sesudah, terapkan, jumlah, keterangan, status: 'berhasil' });
    })();
    return { rekening: getBankAccount(baruId ?? r.id), kolom, terapkan, jumlah, baruId };
  } catch (e) {
    // Transaksi (bila sudah mulai) sudah dibatalkan; catatan gagal ditulis terpisah supaya tetap ada.
    try {
      catat({ org: input.org, id: r.id, aktor: input.aktor, kolom, sebelum, sesudah, terapkan, jumlah, keterangan, status: 'gagal', galat: e instanceof Error ? e.message.slice(0, 300) : 'galat' });
    } catch { /* pencatatan gagal tidak boleh menutupi galat aslinya */ }
    throw e;
  }
}

export type BarisLog = {
  id: string; bank_account_id: string; bank_account_baru_id: string | null; aktor_nama: string; aktor_peran: string | null; sumber: string;
  kolom: string[]; sebelum: Record<string, string>; sesudah: Record<string, string>; terapkan: string | null; jumlah_invoice: number;
  keterangan: string | null; status: string; galat: string | null; created_at: string;
};
/** Riwayat perubahan rekening satu perusahaan, terbaru dulu. */
export function riwayatRekening(org: string, limit = 50): BarisLog[] {
  return (db.prepare('SELECT * FROM rekening_log WHERE organization_id=? ORDER BY created_at DESC LIMIT ?').all(org, limit) as any[])
    .map((x) => ({ ...x, kolom: JSON.parse(x.kolom || '[]'), sebelum: JSON.parse(x.sebelum || '{}'), sesudah: JSON.parse(x.sesudah || '{}') }));
}
export const LABEL_KOLOM: Record<string, string> = { bank: 'Nama bank', nomor: 'Nomor rekening', atas_nama: 'Atas nama' };
