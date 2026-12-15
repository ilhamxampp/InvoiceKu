import './env';
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Adaptor Moota — pemantau mutasi rekening bank.
 *
 * Moota TIDAK bisa menarik dana. Ia hanya memberi tahu bahwa ada uang masuk sejumlah
 * tertentu. Karena itu pencocokan ke invoice dilakukan di sisi kita, lewat kode unik
 * yang ditambahkan ke nominal tagihan.
 *
 * Nama field pada payload Moota pernah berubah antar versi, jadi pembacanya sengaja
 * memaklumi beberapa ejaan sekaligus. Payload mentahnya selalu disimpan apa adanya,
 * sehingga kalau ada bentuk yang belum tertangani, datanya tidak hilang dan bisa
 * dicocokkan ulang setelah pembacanya diperbaiki.
 */

export const mootaEnabled = () => process.env.MOOTA_ENABLED === 'true';
export const uniqueCodeEnabled = () => process.env.PAYMENT_UNIQUE_CODE_ENABLED !== 'false';
export const uniqueCodeMax = () => Math.min(Math.max(Number(process.env.PAYMENT_UNIQUE_CODE_MAX || 999) || 999, 1), 99999);
export const intentHours = () => Math.max(Number(process.env.PAYMENT_INTENT_HOURS || 24) || 24, 1);

export type MootaMutation = {
  mutationId: string;
  bankId: string | null;
  accountNumber: string | null;
  type: 'CR' | 'DB';
  amount: number;
  description: string;
  balance: number | null;
  mutationAt: string | null;
  raw: unknown;
};

const angka = (v: unknown): number => {
  if (typeof v === 'number') return Math.round(v);
  // Moota mengirim nominal sebagai string, kadang berformat "1.500.347" atau "1500347.00".
  const bersih = String(v ?? '').replace(/[^\d.-]/g, '');
  if (!bersih) return 0;
  const titik = bersih.lastIndexOf('.');
  // Titik yang diikuti tepat dua digit dianggap desimal; selain itu pemisah ribuan.
  if (titik >= 0 && bersih.length - titik - 1 === 2) return Math.round(Number(bersih));
  return Math.round(Number(bersih.replace(/\./g, '')));
};

const teks = (...kandidat: unknown[]): string | null => {
  for (const c of kandidat) {
    if (c === null || c === undefined) continue;
    const s = String(c).trim();
    if (s) return s;
  }
  return null;
};

/** Menyamakan bentuk satu mutasi dari berbagai ejaan field yang pernah dipakai Moota. */
export function normalizeMutation(row: any): MootaMutation | null {
  if (!row || typeof row !== 'object') return null;
  const mutationId = teks(row.mutation_id, row.id, row.mutationId);
  if (!mutationId) return null;

  const tipeMentah = String(teks(row.type, row.mutation_type) || '').toUpperCase();
  // Moota memakai CR/DB; sebagian payload memakai kata penuh.
  const type: 'CR' | 'DB' = tipeMentah.startsWith('D') ? 'DB' : 'CR';

  return {
    mutationId,
    bankId: teks(row.bank_id, row.bankId, row.bank?.bank_id, row.bank?.id),
    accountNumber: teks(row.account_number, row.accountNumber, row.bank?.account_number),
    type,
    amount: Math.abs(angka(row.amount ?? row.credit ?? row.debit)),
    description: teks(row.description, row.note, row.desc) || '',
    balance: row.balance === undefined || row.balance === null ? null : angka(row.balance),
    mutationAt: teks(row.date, row.created_at, row.mutation_date, row.datetime),
    raw: row,
  };
}

export type VerifyResult =
  | { ok: true; mutations: MootaMutation[] }
  | { ok: false; status: number; error: string };

const samaAman = (a: string, b: string) => {
  const kiri = Buffer.from(a);
  const kanan = Buffer.from(b);
  return kiri.length === kanan.length && timingSafeEqual(kiri, kanan);
};

/**
 * Memverifikasi keaslian webhook SEBELUM isinya dipercaya.
 *
 * Tanda tangan dihitung dari BODY MENTAH, bukan dari hasil JSON.parse — menghitung ulang
 * dari objek yang sudah diurai akan menghasilkan string berbeda (urutan kunci, spasi)
 * dan verifikasinya tidak akan pernah cocok.
 */
export function verifyMootaWebhook(rawBody: string, headers: Headers, secretPerusahaan?: string): VerifyResult {
  // Alamat webhook per perusahaan memakai secret perusahaan itu; alamat lama memakai .env.
  const secret = secretPerusahaan ?? (process.env.MOOTA_WEBHOOK_SECRET || '');
  if (!secret) return { ok: false, status: 503, error: secretPerusahaan === undefined ? 'MOOTA_WEBHOOK_SECRET belum diatur' : 'Secret Moota perusahaan ini belum diatur' };

  const dikirim = headers.get('signature') || headers.get('x-signature') || '';
  if (!dikirim) return { ok: false, status: 401, error: 'Header Signature tidak ada' };

  const diharapkan = createHmac('sha256', secret).update(rawBody).digest('hex');
  if (!samaAman(dikirim.trim().toLowerCase(), diharapkan)) {
    return { ok: false, status: 401, error: 'Signature Moota tidak cocok' };
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: 'Body harus berupa JSON yang valid' };
  }

  // Moota mengirim array mutasi; sebagian pemasangan membungkusnya dalam objek.
  const daftar: unknown[] = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [payload];
  const mutations = daftar
    .map((row) => normalizeMutation(row))
    .filter((m): m is MootaMutation => m !== null);
  // Kiriman bertanda tangan sah tanpa mutasi yang terbaca (mis. tombol tes di dasbor Moota)
  // dijawab 200 dengan daftar kosong: Moota baru mengizinkan webhook disimpan setelah tesnya
  // berhasil, dan tanda tangannya sudah membuktikan pengirimnya.

  return { ok: true, mutations };
}

/** Tanda tangan untuk payload uji — dipakai skrip pengujian, bukan jalur produksi. */
export const signMootaPayload = (rawBody: string, secret: string) =>
  createHmac('sha256', secret).update(rawBody).digest('hex');

/**
 * Lapis kedua di depan verifikasi tanda tangan: hanya IP pengirim Moota yang dilayani.
 *
 * Ini bukan pengganti HMAC, melainkan jaring pengaman bila secret-nya bocor. Sengaja
 * mati secara bawaan — mengisinya dengan IP yang keliru akan membuat pembayaran nyata
 * berhenti dikenali tanpa ada yang menyadarinya. Nyalakan setelah IP pengirim yang
 * sebenarnya terlihat di log.
 */
export const mootaAllowedIps = (): string[] =>
  (process.env.MOOTA_ALLOWED_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * IP pemanggil di belakang proxy PHP.
 *
 * Nilai TERAKHIR pada X-Forwarded-For yang dipakai, bukan yang pertama. Proxy menambahkan
 * miliknya di ujung, sehingga apa pun yang dikirim penyerang berada di depan dan tidak
 * pernah terbaca. Membaca yang pertama — kebiasaan yang lazim — justru membuat filter ini
 * bisa dipalsukan hanya dengan satu header.
 */
export function callerIp(headers: Headers, fallback?: string): string {
  // Di belakang Cloudflare, CF-Connecting-IP adalah satu-satunya yang menyebut pengunjung
  // asli. X-Forwarded-For bisa berisi rantai panjang yang sebagian ditulis pihak lain,
  // jadi ia hanya dipakai bila header Cloudflare tidak ada.
  const cf = (headers.get('cf-connecting-ip') || '').split(',')[0]!.trim();
  if (cf) return cf;
  const rantai = (headers.get('x-forwarded-for') || '').split(',').map((s) => s.trim()).filter(Boolean);
  return rantai[0] || fallback || '';
}

/** Mengembalikan alasan penolakan, atau null bila boleh lewat. */
export function tolakIpAsing(headers: Headers, fallback?: string): string | null {
  const daftar = mootaAllowedIps();
  if (!daftar.length) return null;
  const ip = callerIp(headers, fallback);
  return daftar.includes(ip) ? null : `IP ${ip || 'tidak dikenal'} tidak ada dalam MOOTA_ALLOWED_IPS`;
}
