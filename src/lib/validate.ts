import { z } from 'zod';
import type { LineInput } from './db';
import { SATUAN, SATUAN_BAWAAN } from './satuan';
import { rapikanUraian, PANJANG_URAIAN_MAKS } from './uraian';
import { hitungPph, type Pph } from './pph';
import { rapikanJudulGrup } from './grup';

/**
 * Nominal rupiah: bebas, tidak dibatasi kelipatan apa pun.
 *
 * Harga satuan sering bukan bilangan bulat ribuan (673.500, atau 333,33 untuk barang yang
 * dibagi tiga), jadi tidak ada pembulatan ke atas yang dipaksakan di sini. Dua angka di
 * belakang koma sudah lebih dari cukup untuk harga satuan, dan membatasinya mencegah
 * pecahan hasil pembagian ikut tersimpan sebagai 333.33333333333337.
 *
 * Yang dibulatkan ke rupiah utuh adalah JUMLAH per baris dan totalnya (lihat totals() di
 * db.ts) — di situlah angka berubah menjadi uang yang benar-benar ditagih.
 */
const rupiah = z.coerce
  .number({ invalid_type_error: 'Nilai harus berupa angka' })
  .finite('Nilai tidak valid')
  .nonnegative('Nilai tidak boleh negatif')
  .max(1_000_000_000_000, 'Nilai terlalu besar')
  .transform((nilai) => Math.round(nilai * 100) / 100);

export const lineSchema = z.object({
  // Boleh beberapa baris (judul lalu detail); baris barunya disimpan apa adanya.
  description: z.preprocess(
    (v) => rapikanUraian(String(v ?? '')),
    z.string().min(1, 'Deskripsi item wajib diisi').max(PANJANG_URAIAN_MAKS, 'Deskripsi terlalu panjang'),
  ),
  quantity: z.coerce.number().positive('Jumlah harus lebih besar dari nol').max(100000, 'Jumlah terlalu besar'),
  unitPrice: rupiah,
  category: z.enum(['barang', 'jasa']).default('barang'),
  unit: z.enum(SATUAN, { message: `Satuan harus salah satu dari: ${SATUAN.join(', ')}` }).default(SATUAN_BAWAAN),
});

/**
 * PPN dokumen: satu sakelar, satu tarif.
 *
 * Tarif tetap dibaca walau sakelarnya mati, supaya angka yang pernah diketik tidak hilang
 * saat pengguna mematikan lalu menyalakan kembali centangnya.
 */
export const ppnSchema = z.object({
  enabled: z.boolean().default(false),
  rate: z.coerce.number().min(0, 'Tarif PPN tidak boleh negatif').max(100, 'Tarif PPN maksimal 100%').default(11),
});

/** Membaca pengaturan PPN dari form mana pun yang memakai ItemsEditor. */
export const parsePpn = (form: FormData) =>
  ppnSchema.parse({ enabled: checkbox(form, 'ppnEnabled'), rate: String(form.get('ppnRate') || '11') });

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Format tanggal harus YYYY-MM-DD');

export const customerSchema = z.object({
  name: z.string().trim().min(2, 'Nama pelanggan minimal 2 karakter').max(160, 'Nama terlalu panjang'),
  type: z.enum(['company', 'person']).default('company'),
  email: z.union([z.string().trim().email('Format email tidak valid'), z.literal('')]).optional(),
  phone: z.string().trim().max(40, 'Nomor telepon terlalu panjang').optional(),
  address: z.string().trim().max(400).optional(),
  npwp: z.string().trim().max(40, 'NPWP terlalu panjang').optional(),
  notes: z.string().trim().max(1000, 'Catatan terlalu panjang').optional(),
});

export const invoiceSchema = z.object({
  customerId: z.string().trim().min(1, 'Pelanggan wajib dipilih'),
  // Kontak konfirmasi pembayaran di blok "Keterangan" bawah invoice. Kosong = tidak dicetak.
  keteranganEmail: z.string().trim().max(120, 'Email terlalu panjang').refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Email konfirmasi tidak valid').optional(),
  keteranganWa: z.string().trim().max(40, 'Nomor terlalu panjang').optional(),
  // Kosong berarti "hari ini" — invoice berulang dan konversi penawaran tidak menyebut
  // tanggal terbit, dan mewajibkannya di sini akan mematikan jalur itu.
  issueDate: isoDate.optional(),
  dueDate: isoDate,
  // Lokasi pekerjaan, mis. "Muara Wahau" — opsional; kosong = baris tanggal tanpa kolom Lokasi.
  lokasi: z.string().trim().max(60, 'Lokasi maksimal 60 karakter').optional(),
  notes: z.string().trim().max(1000).optional(),
  sendNow: z.boolean().default(false),
  // Nomor ditulis manual supaya penomoran bisa dilanjutkan dari pembukuan lama. Bentuknya
  // tidak dipaksakan ke pola PREFIX/TAHUN/URUT — sistem lama milik pengguna belum tentu
  // memakai pola itu, dan menolaknya di sini berarti menolak nomor yang sah bagi mereka.
  // Kosong berarti "pakai urutan otomatis". Form selalu mengirimnya (terisi nomor usulan),
  // tetapi tidak diwajibkan di sini: invoice berulang, konversi penawaran, dan pemanggilan
  // dari skrip tidak punya nomor untuk disebut, dan menolaknya akan mematikan jalur itu.
  number: z.string().trim().max(60, 'Nomor invoice maksimal 60 karakter').optional(),
  bankAccountId: z.string().trim().optional(),
  signerName: z.string().trim().max(120, 'Nama penanda tangan terlalu panjang').optional(),
  signerTitle: z.string().trim().max(120, 'Jabatan terlalu panjang').optional(),
});

export const quoteSchema = z.object({
  customerId: z.string().trim().min(1, 'Pelanggan wajib dipilih'),
  expiryDate: isoDate,
  notes: z.string().trim().max(1000).optional(),
  subject: z.string().trim().max(200, 'Perihal terlalu panjang').optional(),
});

/** Nilai customerId yang berarti "penerima diketik langsung, belum ada di daftar". */
export const PENERIMA_BARU = 'baru';

/**
 * Penerima yang belum terdaftar, diketik langsung di form penawaran.
 *
 * Aturannya sengaja lebih longgar daripada customerSchema dalam satu hal: email dan
 * telepon boleh kosong. Penawaran sering dibuat saat baru ada nama perusahaan di kartu
 * nama — memaksa email di titik itu hanya membuat orang mengarang alamat palsu yang
 * kemudian dikirimi tagihan.
 */
export const penerimaSchema = z.object({
  type: z.enum(['company', 'person'], { errorMap: () => ({ message: 'Pilih perusahaan atau perorangan' }) }),
  name: z.string().trim().min(2, 'Nama penerima minimal 2 karakter').max(160, 'Nama terlalu panjang'),
  email: z.union([z.string().trim().email('Format email penerima tidak valid'), z.literal('')]).optional(),
  phone: z.string().trim().max(40, 'Nomor telepon terlalu panjang').optional(),
  address: z.string().trim().max(400, 'Alamat terlalu panjang').optional(),
});

/**
 * Logo kop surat: berkas gambar menjadi data URI, atau error yang bisa dibaca manusia.
 *
 * SVG ditolak walau ia gambar yang sah. SVG adalah dokumen XML yang boleh memuat
 * <script>, dan logo ini akan tampil di halaman yang memuat data penagihan. Tiga format
 * raster di bawah tidak punya pintu itu.
 *
 * Batas 512 KB bukan soal disk, melainkan karena baris ini ikut tersalin pada setiap
 * pencadangan basis data. Logo kop yang wajar jauh di bawah angka itu.
 */
const LOGO_TIPE = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAKS = 512 * 1024;

/**
 * Berkas unggahan dijelaskan lewat bentuknya, bukan lewat kelas `File`.
 *
 * Node 18 — versi yang terpasang di server — belum punya `File` sebagai global;
 * ia baru ada sejak Node 20. Menyebut kelas itu di kode yang berjalan di server
 * membuat penyimpanan pengaturan mati dengan ReferenceError, bukan pesan validasi.
 * Bentuk di bawah dipenuhi oleh File milik undici maupun File bawaan Node 20+.
 */
export type BerkasUnggahan = { type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> };

/** Benarkah nilai dari FormData ini sebuah berkas yang benar-benar berisi? */
export const adaBerkas = (nilai: unknown): nilai is BerkasUnggahan =>
  typeof nilai === 'object' && nilai !== null
  && typeof (nilai as BerkasUnggahan).arrayBuffer === 'function'
  && typeof (nilai as BerkasUnggahan).type === 'string'
  && Number((nilai as BerkasUnggahan).size) > 0;

export async function logoDataUri(file: BerkasUnggahan): Promise<string> {
  if (!LOGO_TIPE.includes(file.type)) throw new Error('Logo harus berupa berkas PNG, JPG, atau WebP');
  if (file.size > LOGO_MAKS) throw new Error(`Ukuran logo maksimal 512 KB (berkas ini ${Math.ceil(file.size / 1024)} KB)`);
  if (file.size === 0) throw new Error('Berkas logo kosong');
  const base64 = Buffer.from(await file.arrayBuffer()).toString('base64');
  return `data:${file.type};base64,${base64}`;
}

export const paymentSchema = z.object({
  invoiceId: z.string().trim().min(1, 'Invoice wajib dipilih'),
  // Kosong berarti "ikuti nomor invoice". Form invoice mengisinya dengan usulan, form
  // pembayaran umum membiarkannya kosong karena invoicenya baru dipilih saat itu juga.
  number: z.string().trim().max(60, 'Nomor kwitansi maksimal 60 karakter').optional(),
  // Nominal dibaca terpisah lewat parseNominalDanPph (form baru memakai field "nominal").
  method: z.enum(['transfer', 'cash', 'card', 'gateway_mock'], { errorMap: () => ({ message: 'Metode pembayaran tidak dikenal' }) }),
  reference: z.string().trim().max(120).optional(),
});

export const recurringSchema = z.object({
  customerId: z.string().trim().min(1, 'Pelanggan wajib dipilih'),
  name: z.string().trim().min(2, 'Nama template minimal 2 karakter').max(120),
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly'], { errorMap: () => ({ message: 'Frekuensi tidak dikenal' }) }),
  nextRunAt: isoDate,
  dueDays: z.coerce.number().int('Tempo harus bilangan bulat').min(0, 'Tempo tidak boleh negatif').max(365, 'Tempo maksimal 365 hari'),
  autoSend: z.boolean().default(false),
  notes: z.string().trim().max(1000).optional(),
});

/**
 * Nominal tagihan dan potongan PPh dari form pembayaran.
 *
 * Form baru mengirim `nominal` + `pphMode` (tidak | persen | nominal) + `pphRate`/`pphNominal`.
 * `bolehPph` false = invoice tanpa item berkategori jasa: isian PPh diabaikan. Klien lama (dan
 * pencocokan mutasi) hanya mengirim `amount` — itu dibaca sebagai nominal tagihan tanpa
 * potongan, persis seperti sebelum fitur PPh ada. Jumlah diterima TIDAK dibaca dari form:
 * selalu dihitung di server dari dua angka di atas.
 */
export function parseNominalDanPph(form: FormData, bolehPph = true): { nominal: number; pph?: Pph } {
  const mentah = form.get('nominal') ?? form.get('amount');
  const nominal = Number(String(mentah ?? '').trim());
  if (!Number.isFinite(nominal) || nominal <= 0) throw new Error('Nominal tagihan harus lebih besar dari nol');
  if (!Number.isInteger(nominal)) throw new Error('Nominal tagihan harus bilangan bulat rupiah');
  // Tanpa isian PPh, invoice tanpa item jasa (opsi tidak ditampilkan), atau "Tidak dipotong" → potongan 0.
  if (!bolehPph || !form.has('pphMode') || String(form.get('pphMode')) === 'tidak') return { nominal };
  const pph = hitungPph(nominal, {
    mode: String(form.get('pphMode') || ''),
    rate: form.get('pphRate') || 0,
    nominal: form.get('pphNominal') || 0,
  });
  return { nominal, pph };
}

/** Ambil baris item dari form multi-item (`description[]`, `quantity[]`, ...). */
export function parseItems(form: FormData): LineInput[] {
  const descriptions = form.getAll('description').map(String);
  const quantities = form.getAll('quantity').map(String);
  const prices = form.getAll('unitPrice').map(String);
  const categories = form.getAll('category').map(String);
  const units = form.getAll('unit').map(String);
  // Judul grup per baris (lihat lib/grup.ts). Klien yang tidak mengirimnya = tanpa grup.
  const grups = form.getAll('grup').map(String);
  const items: LineInput[] = [];
  descriptions.forEach((description, index) => {
    if (!description.trim() && !prices[index]?.trim()) return; // baris kosong diabaikan
    items.push({ ...lineSchema.parse({
      description,
      quantity: quantities[index] ?? '1',
      unitPrice: prices[index] ?? '0',
      category: categories[index] === 'jasa' ? 'jasa' : 'barang',
      // Satuan kosong (klien API lama yang belum mengirimnya) jatuh ke satuan bawaan;
      // satuan yang tidak ada di daftar ditolak, bukan disimpan apa adanya.
      unit: units[index]?.trim() ? units[index] : SATUAN_BAWAAN,
    }), grup: rapikanJudulGrup(grups[index]) || null });
  });
  if (!items.length) throw new z.ZodError([{ code: 'custom', path: ['items'], message: 'Minimal satu item harus diisi' }]);
  return items;
}

export const checkbox = (form: FormData, name: string) => form.get(name) === 'yes' || form.get(name) === 'on' || form.get(name) === 'true';

/** Ubah error apa pun menjadi kalimat yang bisa ditampilkan ke pengguna. */
export function messageOf(error: unknown): string {
  if (error instanceof z.ZodError) return error.issues[0]?.message || 'Data yang dikirim tidak valid';
  if (error instanceof Error) return error.message;
  return String(error);
}

export const profilSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(120, 'Nama terlalu panjang'),
  email: z.string().trim().toLowerCase().email('Format email tidak valid').max(160, 'Email terlalu panjang'),
  // Jabatan ikut tercetak di bawah nama pada dokumen yang Anda terbitkan.
  jobTitle: z.string().trim().max(120, 'Jabatan terlalu panjang').optional(),
});

/**
 * Batas 8 karakter (keputusan pemilik bisnis).
 *
 * Kata sandi di sini menjaga seluruh riwayat penagihan sebuah bisnis dan bisa dicoba
 * dari internet terbuka. Delapan karakter sudah lama tidak memadai untuk itu.
 */
export const sandiSchema = z.object({
  current: z.string().min(1, 'Kata sandi saat ini wajib diisi'),
  next: z.string().min(8, 'Kata sandi baru minimal 8 karakter').max(200, 'Kata sandi terlalu panjang'),
  confirm: z.string().min(1, 'Ulangi kata sandi baru'),
}).refine((v) => v.next === v.confirm, { message: 'Ulangan kata sandi tidak sama' })
  .refine((v) => v.next !== v.current, { message: 'Kata sandi baru harus berbeda dari yang sekarang' });
