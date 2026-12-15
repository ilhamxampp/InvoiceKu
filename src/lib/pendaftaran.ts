import './env';
import { randomBytes } from 'node:crypto';
import { db, writeTx } from './sqlite';
import {
  now, audit, getOrganization, createOrganization, updateKop, updateOperasional, createBankAccount,
  type KopInput, type OperasionalInput,
} from './db';
import { simpanIntegrasi, type IntegrasiInput } from './integrasi';
import { GalatKolom } from './formPintar';
import { boleh, type PemegangAkses } from './akses';

/**
 * Pendaftaran mandiri perusahaan.
 *
 * Super admin hanya mengisi NAMA perusahaan di /admin. Perusahaan dibuat KOSONG bertanda
 * `perlu_dilengkapi_at`, dengan awalan nomor sementara. Admin master (atau super admin yang
 * masuk sebagai Admin master) diarahkan ke /mulai dan melengkapi: identitas & kop, penomoran
 * & rekening. Selama belum selesai, dokumen bernomor
 * (invoice, penawaran, kwitansi, ...) tidak bisa dibuat — nomornya butuh awalan yang sah.
 */

const HURUF = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const acak = (n: number) => Array.from(randomBytes(n), (b) => HURUF[b % HURUF.length]).join('');

/** Awalan sementara yang pasti unik, mis. ZK7Q4 / ZK7Q4Q / ZK7Q4P. Diganti saat dilengkapi. */
function awalanSementara() {
  for (let i = 0; i < 20; i += 1) {
    const dasar = `Z${acak(4)}`;
    const calon = { invoicePrefix: dasar, quotePrefix: `${dasar}Q`, paymentPrefix: `${dasar}P` };
    const bentrok = db.prepare('SELECT 1 FROM organizations WHERE invoice_prefix IN (?,?,?) OR quote_prefix IN (?,?,?) OR payment_prefix IN (?,?,?)')
      .get(...Object.values(calon), ...Object.values(calon), ...Object.values(calon));
    if (!bentrok) return calon;
  }
  throw new Error('Gagal menyiapkan awalan sementara, coba lagi');
}

export const NAMA_SEMENTARA = 'Perusahaan baru';

/** Perusahaan kosong bernama (dari /admin), belum punya akun; ditandai perlu dilengkapi. */
export function buatPerusahaanKosong(nama: string, actorId: string) {
  const bersih = String(nama || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (bersih.length < 2) throw new GalatKolom('name', 'Nama perusahaan minimal 2 huruf');
  if (db.prepare('SELECT 1 FROM organizations WHERE lower(name)=lower(?)').get(bersih)) throw new GalatKolom('name', `Perusahaan "${bersih}" sudah ada`);
  return writeTx(() => {
    const org = createOrganization({ name: bersih, taxStatus: 'non_pkp', paymentTerms: 14, ...awalanSementara() }, actorId);
    db.prepare('UPDATE organizations SET perlu_dilengkapi_at=? WHERE id=?').run(now(), org.id);
    return getOrganization(org.id)!;
  });
}

export const perluDilengkapi = (orgId: string | null | undefined) =>
  Boolean(orgId && (db.prepare('SELECT perlu_dilengkapi_at v FROM organizations WHERE id=?').get(orgId) as any)?.v);

/** Awalan yang diusulkan sudah dipakai perusahaan lain? '' bila aman. */
export function cekAwalan(orgId: string, awalan: { invoicePrefix: string; quotePrefix: string; paymentPrefix: string }) {
  const daftar: [string, string, string][] = [
    ['invoice_prefix', awalan.invoicePrefix, 'invoice'],
    ['quote_prefix', awalan.quotePrefix, 'penawaran'],
    ['payment_prefix', awalan.paymentPrefix, 'kwitansi'],
  ];
  const pola = /^[A-Z][A-Z0-9]{1,7}$/;
  for (const [, nilai, label] of daftar) if (!pola.test(nilai)) return `Awalan ${label} harus 2–8 huruf/angka, diawali huruf`;
  if (new Set(daftar.map((d) => d[1])).size !== 3) return 'Ketiga awalan harus berbeda satu sama lain';
  for (const [kolom, nilai, label] of daftar) {
    const lain = db.prepare(`SELECT 1 FROM organizations WHERE ${kolom}=? AND id<>?`).get(nilai, orgId);
    if (lain) return `Awalan ${label} "${nilai}" sudah dipakai perusahaan lain. Pilih awalan lain.`;
  }
  return '';
}

/**
 * Menyelesaikan pendaftaran: semua isian disimpan dalam SATU transaksi, lalu tanda
 * "perlu dilengkapi" dilepas. Bila satu bagian ditolak (mis. awalan bentrok), tidak ada
 * yang tersimpan setengah jadi. Pemanggil wajib memastikan aktornya admin master di sana.
 */
export function selesaikanPendaftaran(orgId: string, userId: string, isi: {
  kop: KopInput;
  operasional: OperasionalInput;
  rekening?: { bankName: string; accountNumber: string; accountHolder: string } | null;
  integrasi?: IntegrasiInput;
}) {
  if (!perluDilengkapi(orgId)) throw new Error('Perusahaan ini sudah dilengkapi');
  const salahAwalan = cekAwalan(orgId, {
    invoicePrefix: String(isi.operasional.invoicePrefix || '').toUpperCase(),
    quotePrefix: String(isi.operasional.quotePrefix || '').toUpperCase(),
    paymentPrefix: String(isi.operasional.paymentPrefix || '').toUpperCase(),
  });
  if (salahAwalan) throw new Error(salahAwalan);
  if (String(isi.kop.name || '').trim().startsWith(NAMA_SEMENTARA)) throw new Error('Isi nama perusahaan yang sebenarnya');
  return writeTx(() => {
    updateKop(orgId, isi.kop, userId);
    updateOperasional(orgId, isi.operasional, userId);
    if (isi.rekening && (isi.rekening.bankName || isi.rekening.accountNumber || isi.rekening.accountHolder)) {
      createBankAccount({ organizationId: orgId, ...isi.rekening, actorId: userId });
    }
    if (isi.integrasi) simpanIntegrasi(orgId, isi.integrasi, userId);
    db.prepare('UPDATE organizations SET perlu_dilengkapi_at=NULL, dilengkapi_at=?, pendaftaran_draf=NULL WHERE id=?').run(now(), orgId);
    audit(orgId, 'organization', orgId, 'pendaftaran_selesai', null, userId);
    return getOrganization(orgId);
  });
}

/* ---------- melengkapi bertahap ---------- */

/**
 * Siapa boleh melengkapi data perusahaan di /mulai: Super admin perusahaan (master), master
 * utama (termasuk super admin utama yang masuk dari /admin), dan PEMILIK (owner). Dicek di server.
 */
export const bolehLengkapi = (user: PemegangAkses | null | undefined) => Boolean(user && (boleh(user, 'kop.ubah') || user.role === 'owner'));

export const KOLOM_DRAF = ['name', 'email', 'phone', 'address', 'letterCity', 'taxStatus', 'nib', 'npwp', 'invoicePrefix', 'quotePrefix', 'paymentPrefix',
  'paymentTerms', 'signerName', 'signerTitle', 'bankName', 'accountNumber', 'accountHolder'] as const;
export type DrafPendaftaran = Partial<Record<(typeof KOLOM_DRAF)[number], string>>;

export const drafPendaftaran = (orgId: string): DrafPendaftaran => {
  try { return JSON.parse((db.prepare('SELECT pendaftaran_draf v FROM organizations WHERE id=?').get(orgId) as any)?.v || '{}'); } catch { return {}; }
};

/** Isian wajib yang belum ada di draf (label untuk pesan). */
export function kurangWajib(d: DrafPendaftaran) {
  const kurang: string[] = [];
  const nama = String(d.name || '').trim();
  if (nama.length < 2 || nama.startsWith(NAMA_SEMENTARA)) kurang.push('nama perusahaan');
  if (!d.invoicePrefix) kurang.push('awalan invoice');
  if (!d.quotePrefix) kurang.push('awalan penawaran');
  if (!d.paymentPrefix) kurang.push('awalan kwitansi');
  return kurang;
}

/**
 * Simpan isian /mulai BERTAHAP: isian baru digabung ke draf yang tersimpan. Begitu semua isian
 * wajib terisi (nama + tiga awalan yang sah), pendaftaran langsung diselesaikan dan tanda
 * "belum dilengkapi" hilang. Awalan yang bentrok ditolak dengan pesan di kolomnya; draf tetap tersimpan.
 */
export function simpanBertahap(orgId: string, userId: string, isian: Record<string, unknown>) {
  if (!perluDilengkapi(orgId)) throw new Error('Perusahaan ini sudah dilengkapi');
  const lama = drafPendaftaran(orgId);
  const baru: DrafPendaftaran = { ...lama };
  for (const k of KOLOM_DRAF) {
    if (!(k in isian)) continue;
    let v = String(isian[k] ?? '').trim().slice(0, 300);
    if (k.endsWith('Prefix')) v = v.toUpperCase();
    baru[k] = v;
  }
  db.prepare('UPDATE organizations SET pendaftaran_draf=? WHERE id=?').run(JSON.stringify(baru), orgId);
  const kurang = kurangWajib(baru);
  if (kurang.length) return { selesai: false as const, kurang };
  const salah = cekAwalan(orgId, { invoicePrefix: baru.invoicePrefix!, quotePrefix: baru.quotePrefix!, paymentPrefix: baru.paymentPrefix! });
  if (salah) throw new GalatKolom('invoicePrefix', salah);
  const org = selesaikanPendaftaran(orgId, userId, {
    kop: { name: baru.name!, email: baru.email || '', phone: baru.phone || '', address: baru.address || '', letterCity: baru.letterCity || '', nib: baru.nib || '', npwp: baru.npwp || '', taxStatus: baru.taxStatus || 'non_pkp' },
    operasional: { invoicePrefix: baru.invoicePrefix!, quotePrefix: baru.quotePrefix!, paymentPrefix: baru.paymentPrefix!, paymentTerms: Number(baru.paymentTerms || 14), signerName: baru.signerName || '', signerTitle: baru.signerTitle || '' },
    rekening: { bankName: baru.bankName || '', accountNumber: baru.accountNumber || '', accountHolder: baru.accountHolder || '' },
  });
  return { selesai: true as const, org: org! };
}
