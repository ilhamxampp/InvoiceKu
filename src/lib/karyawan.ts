import './env';
import { ZONA_BAWAAN, LABEL_ZONA, zonaSah, hariIni, formatJam, formatHariTanggal } from './waktu';
import bcrypt from 'bcryptjs';
import { db, writeTx } from './sqlite';
import { uid, now, audit, getOrganization, getUserByEmail, deleteSession, gantiPeranAnggota, jumlahPemilik } from './db';
import { normalizePhone } from './notify';
import { peranYangBisaDikelola, bolehUbahPeran, masterUtama, LABEL_PERAN, type PemegangAkses } from './akses';
import { GalatKolom } from './formPintar';
import { hapusBerkasDokumen } from './dokumenKaryawan';
import { terapkanGajiPokok, type PelakuGaji } from './gajiSinkron';
import { hitungBonusHari } from './bonusAktivitas';
import { sinkronBonusAbsen } from './bonusAbsen';

/**
 * Modul KARYAWAN dan ABSENSI (keduanya di staff.invoiceku.test).
 *
 * Akun login karyawan adalah baris `users` biasa (email + hash kata sandi) — satu akun
 * untuk staff.invoiceku.test, dan juga invoiceku.test bila "Bisa akses invoiceku.test"
 * dicentang. Centang itu diwujudkan sebagai keanggotaan (user_organizations): tanpa
 * keanggotaan, getSessionUser() menolak akun ini di aplikasi utama, jadi aturan aksesnya
 * dijaga di satu tempat yang sudah dipakai seluruh aplikasi.
 *
 * Field sensitif (gaji, bonus absensi, NPWP/KTP) hanya dibaca & diubah lewat fungsi admin
 * di sini; fungsi untuk karyawan sendiri (profilSaya, ubahProfilSaya) tidak menyentuhnya.
 *
 * Zona waktu absensi mengikuti KANTOR (kantor_lokasi.zona: WIB/WITA/WIT): saat absen dipakai
 * zona kantor terdekat, dan zona itu disimpan di absensi.zona supaya jam & tanggalnya selalu
 * ditampilkan dalam zona yang sama. Data lama tanpa zona = WIB. Tidak bergantung zona server.
 */

export type Karyawan = {
  id: string; organization_id: string; user_id: string; email: string;
  nama_lengkap: string; nama_panggilan: string | null; no_hp: string | null;
  tanggal_lahir: string | null; tanggal_mulai: string | null; jabatan: string | null;
  npwp_ktp: string | null; bank_nama: string | null; bank_nomor: string | null;
  gaji: number; tunjangan: number; bonus_absensi: number; akses_invoiceku: number;
  nonaktif_at: string | null; created_at: string; updated_at: string | null; peran_invoiceku: string | null;
  /** 'L' / 'P' / null (belum diisi) — menentukan kategori cuti yang tersedia. */
  jenis_kelamin?: string | null;
  divisi_id: string | null; divisi_nama: string | null; kantor_id?: string | null; kantor_nama?: string | null; kode: string | null; status_kerja: string;
  bonus_aktivitas: number; pin_hash: string | null; foto_berkas: string | null;
  notif_absen: number; notif_persetujuan: number; diingatkan_at: string | null;
};

/** Status kepegawaian. */
export const STATUS_KERJA: Record<string, string> = { tetap: 'Karyawan tetap', kontrak: 'Kontrak', magang: 'Magang', harian: 'Harian lepas' };

/* ---------- waktu & zona ---------- */

/** Zona bawaan (WIB) untuk data lama dan perusahaan tanpa kantor terdaftar. */
export { ZONA_BAWAAN, LABEL_ZONA, zonaSah };
const OFFSET_ZONA: Record<string, string> = { 'Asia/Jakarta': '+07:00', 'Asia/Makassar': '+08:00', 'Asia/Jayapura': '+09:00' };
const ZONA = ZONA_BAWAAN;
const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;
const POLA_JAM = /^([01]\d|2[0-3]):[0-5]\d$/;
const POLA_BULAN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Tanggal hari ini, "YYYY-MM-DD", dalam zona `zona` (bawaan: zona permintaan — perusahaan pengguna). */
export const hariIniWib = (d = new Date(), zona?: string | null) => hariIni(zona, d);
/** Tanggal hari ini dalam zona tertentu. */
export const hariIniDi = (zona: string | null | undefined) => hariIniWib(new Date(), zonaSah(zona));
/** "08:05" dari cap waktu ISO, dalam zona `zona` (bawaan WIB). */
export const jamWib = (iso: string | null | undefined, zona: string | null = ZONA) => formatJam(iso, zonaSah(zona));
/** "08:05 WITA" — jam beserta label zonanya. */
export const jamZona = (iso: string | null | undefined, zona: string | null | undefined) => formatJam(iso, zonaSah(zona), true);
/** "Senin, 27/10/2026" untuk tanggal kalender "YYYY-MM-DD". */
export const tanggalPanjang = (tanggal: string) => formatHariTanggal(tanggal);
export const bulanIniWib = () => hariIniWib().slice(0, 7);
export const bulanValid = (b: unknown) => (typeof b === 'string' && POLA_BULAN.test(b) ? b : bulanIniWib());
export const namaBulan = (bulan: string) => new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${bulan}-01T00:00:00Z`));
/** Tanggal + jam dalam zona `zona` menjadi ISO UTC. */
const keIso = (tanggal: string, jam: string, zona: string | null = ZONA) => new Date(`${tanggal}T${jam}:00${OFFSET_ZONA[zonaSah(zona)]}`).toISOString();

/**
 * Zona perusahaan = zona kantor pertamanya (WIB bila belum ada kantor). Dipakai untuk "hari
 * ini" di papan superuser.
 */
/** Zona waktu perusahaan (profil perusahaan; acuan dokumen & cadangan bila kantor belum diisi). */
export const zonaPerusahaan = (org: string) => zonaSah((db.prepare('SELECT zona FROM organizations WHERE id=?').get(org) as any)?.zona);

/**
 * Zona seorang karyawan untuk tampilan "hari ini" & koreksi admin: zona absen terakhirnya
 * (kantor tempat ia biasa absen), atau zona kantor penempatannya, atau zona perusahaannya.
 */
export function zonaKaryawan(k: { id: string; organization_id: string }) {
  const akhir = db.prepare('SELECT zona FROM absensi WHERE karyawan_id=? AND zona IS NOT NULL ORDER BY tanggal DESC LIMIT 1').get(k.id) as any;
  if (akhir?.zona) return zonaSah(akhir.zona);
  // Belum pernah absen: zona kantor penempatan, lalu zona perusahaan.
  const tempat = db.prepare('SELECT kl.zona FROM karyawan k JOIN kantor_lokasi kl ON kl.id=k.kantor_id WHERE k.id=?').get(k.id) as any;
  return tempat?.zona ? zonaSah(tempat.zona) : zonaPerusahaan(k.organization_id);
}

/* ---------- validasi ---------- */

/** Pilihan jabatan karyawan (dipilih, bukan diketik). Jabatan lama di luar daftar tetap dihormati. */
export const JABATAN = ['Pemilik', 'Direktur', 'Admin', 'Teknisi', 'NOC'] as const;

const POLA_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const teks = (v: unknown, maks = 120) => String(v ?? '').trim().slice(0, maks) || null;
const tanggalOpsional = (v: unknown, label: string, kolom: string) => {
  const t = String(v ?? '').trim();
  if (!t) return null;
  if (!POLA_TANGGAL.test(t) || Number.isNaN(Date.parse(t))) throw new GalatKolom(kolom, `${label} tidak valid`);
  return t;
};
/** "5.000.000" / "Rp 5.000.000" → 5000000. */
const rupiah = (v: unknown, label: string, kolom: string) => {
  const t = String(v ?? '').replace(/[^\d]/g, '');
  const n = t ? Number(t) : 0;
  if (!Number.isSafeInteger(n) || n < 0 || n > 10_000_000_000) throw new GalatKolom(kolom, `${label} tidak valid`);
  return n;
};
const hp = (v: unknown, wajib = false) => {
  const t = String(v ?? '').trim();
  if (!t) { if (wajib) throw new GalatKolom('noHp', 'No. HP (WhatsApp) wajib diisi — info login dikirim ke nomor ini'); return null; }
  const n = normalizePhone(t);
  if (!n) throw new GalatKolom('noHp', 'No. HP (WhatsApp) tidak valid');
  return n;
};

/** Nomor rekening: hanya angka (spasi, titik, tanda hubung dibuang), 5–30 digit. */
const nomorRekening = (v: unknown) => {
  const t = String(v ?? '').replace(/[\s.\-]/g, '');
  if (!t) return null;
  if (!/^\d{5,30}$/.test(t)) throw new GalatKolom('bankNomor', 'Nomor rekening hanya angka, 5–30 digit');
  return t;
};

export type InputKaryawan = {
  namaLengkap: string; namaPanggilan?: string; email: string; password?: string; noHp?: string;
  tanggalLahir?: string; tanggalMulai?: string; jabatan?: string; npwpKtp?: string;
  bankNama?: string; bankNomor?: string;
  gaji?: string | number; tunjangan?: string | number; bonusAbsensi?: string | number; aksesInvoiceKU: boolean; peranInvoiceKU?: string;
  divisiId?: string; statusKerja?: string; bonusAktivitas?: string | number; hapusPin?: boolean;
  /** Kantor penempatan; undefined = form tidak memuat isian ini (tidak diubah). */
  kantorId?: string;
  /** 'L' / 'P' / '' (kosong); undefined = form tidak memuat isian ini (tidak diubah). */
  jenisKelamin?: string;
};

/** Jenis kelamin dari form: 'L' / 'P', kosong = belum diisi (null). */
export function jenisKelaminSah(v: unknown): 'L' | 'P' | null {
  const t = String(v ?? '').trim().toUpperCase();
  if (!t) return null;
  if (t !== 'L' && t !== 'P') throw new GalatKolom('jenisKelamin', 'Pilih Laki-laki atau Perempuan');
  return t;
}

/** Isian form karyawan (dipakai juga oleh /api/karyawan/[id]). */
export const isiKaryawan = (form: FormData): InputKaryawan => {
  const t = (n: string) => String(form.get(n) || '');
  return {
    namaLengkap: t('namaLengkap'), namaPanggilan: t('namaPanggilan'), email: t('email'), password: t('password'),
    noHp: t('noHp'), tanggalLahir: t('tanggalLahir'), tanggalMulai: t('tanggalMulai'), jabatan: t('jabatan'),
    npwpKtp: t('npwpKtp'), bankNama: t('bankNama'), bankNomor: t('bankNomor'), gaji: t('gaji'), tunjangan: form.has('tunjangan') ? t('tunjangan') : undefined, bonusAbsensi: t('bonusAbsensi'),
    aksesInvoiceKU: form.getAll('aksesInvoiceKU').includes('yes'), peranInvoiceKU: t('peranInvoiceKU'),
    divisiId: t('divisiId'), statusKerja: t('statusKerja'), bonusAktivitas: t('bonusAktivitas'),
    hapusPin: form.getAll('hapusPin').includes('yes'),
    kantorId: form.has('kantorId') ? t('kantorId') : undefined,
    jenisKelamin: form.has('jenisKelamin') ? t('jenisKelamin') : undefined,
  };
};

/** Divisi milik perusahaan, atau null bila kosong. Divisi perusahaan lain ditolak. */
const divisiSah = (v: unknown, org: string) => {
  const id = String(v ?? '').trim();
  if (!id) return null;
  if (!db.prepare('SELECT 1 FROM divisi WHERE id=? AND organization_id=?').get(id, org)) throw new GalatKolom('divisiId', 'Pilih divisi dari daftar');
  return id;
};
/** Kantor penempatan milik perusahaan, atau null bila kosong. Kantor perusahaan lain ditolak. */
const kantorSah = (v: unknown, org: string) => {
  const id = String(v ?? '').trim();
  if (!id) return null;
  if (!db.prepare('SELECT 1 FROM kantor_lokasi WHERE id=? AND organization_id=?').get(id, org)) throw new GalatKolom('kantorId', 'Pilih kantor penempatan dari daftar');
  return id;
};
const statusKerjaSah = (v: unknown) => {
  const t = String(v ?? '').trim() || 'tetap';
  if (!STATUS_KERJA[t]) throw new GalatKolom('statusKerja', 'Pilih status karyawan dari daftar');
  return t;
};
/** ID karyawan berikutnya di perusahaan: KRY-0001, KRY-0002, … */
export function kodeKaryawanBaru(org: string) {
  const akhir = db.prepare("SELECT max(CAST(substr(kode,5) AS INTEGER)) n FROM karyawan WHERE organization_id=? AND kode LIKE 'KRY-%'").get(org) as any;
  return `KRY-${String((akhir?.n || 0) + 1).padStart(4, '0')}`;
}

function bersihkan(input: InputKaryawan) {
  const namaLengkap = teks(input.namaLengkap);
  if (!namaLengkap || namaLengkap.length < 2) throw new GalatKolom('namaLengkap', 'Nama lengkap minimal 2 karakter');
  const email = String(input.email || '').trim().toLowerCase();
  if (!POLA_EMAIL.test(email)) throw new GalatKolom('email', 'Email tidak valid');
  return {
    namaLengkap, email,
    namaPanggilan: teks(input.namaPanggilan, 60),
    noHp: hp(input.noHp, true) as string,
    tanggalLahir: tanggalOpsional(input.tanggalLahir, 'Tanggal lahir', 'tanggalLahir'),
    tanggalMulai: tanggalOpsional(input.tanggalMulai, 'Tanggal mulai kerja', 'tanggalMulai'),
    jabatan: teks(input.jabatan),
    npwpKtp: teks(input.npwpKtp, 40),
    bankNama: teks(input.bankNama, 60),
    bankNomor: nomorRekening(input.bankNomor),
    gaji: rupiah(input.gaji, 'Gaji', 'gaji'),
    tunjangan: input.tunjangan === undefined ? null : rupiah(input.tunjangan, 'Tunjangan', 'tunjangan'),
    bonusAbsensi: rupiah(input.bonusAbsensi, 'Bonus absensi', 'bonusAbsensi'),
    bonusAktivitas: rupiah(input.bonusAktivitas, 'Bonus aktivitas', 'bonusAktivitas'),
    statusKerja: statusKerjaSah(input.statusKerja),
  };
}

/** Kata sandi karyawan: minimal 8 karakter (sama dengan akun invoiceku.test). */
function cekSandi(password: string, aksesInvoiceKU: boolean) {
  void aksesInvoiceKU;
  if (password.length < 8) throw new GalatKolom('password', 'Kata sandi minimal 8 karakter');
}

/**
 * Nilai gaji (gaji pokok & tunjangan) hanya boleh diubah super admin — Super admin perusahaan,
 * master utama, atau dashboard admin (aktornya ber-role master). Pemilik hanya MELIHAT.
 */
export const bolehUbahGaji = (aktor: PemegangAkses | null | undefined) => Boolean(aktor && (masterUtama(aktor) || aktor.role === 'master'));
const kunciGaji = (aktor: PemegangAkses, lama: { gaji: number; tunjangan: number }, v: { gaji: number; tunjangan: number }) => {
  if (bolehUbahGaji(aktor)) return;
  if (Number(lama.gaji || 0) !== Number(v.gaji || 0)) throw new GalatKolom('gaji', 'Gaji pokok hanya bisa diubah super admin');
  if (Number(lama.tunjangan || 0) !== Number(v.tunjangan || 0)) throw new GalatKolom('tunjangan', 'Tunjangan hanya bisa diubah super admin');
};

/** Role invoiceku.test yang boleh diberikan aktor lewat modul karyawan (admin master diatur di menu Pengguna). */
export const peranKaryawanYangBisaDiberi = (aktor: PemegangAkses) => peranYangBisaDikelola(aktor).filter((r) => r !== 'master');

/* ---------- baca ---------- */

const KOLOM = `k.*, u.email, (SELECT d.nama FROM divisi d WHERE d.id=k.divisi_id) divisi_nama, (SELECT kl.nama FROM kantor_lokasi kl WHERE kl.id=k.kantor_id) kantor_nama,
  (SELECT m.role FROM user_organizations m WHERE m.user_id=k.user_id AND m.organization_id=k.organization_id) peran_invoiceku`;

/** Urutan daftar karyawan: yang paling lama bekerja di atas, yang terbaru di bawah
 *  (tanggal mulai kerja; bila kosong, tanggal datanya dibuat). */
const URUT_MASA_KERJA = `COALESCE(k.tanggal_mulai, substr(k.created_at,1,10)), k.created_at, k.nama_lengkap COLLATE NOCASE`;

/**
 * PENCARIAN KARYAWAN — substring di posisi mana pun, tanpa membedakan huruf besar/kecil, mulai dari
 * SATU huruf, ke beberapa kolom sekaligus: nama (lengkap & panggilan), jabatan, email, No. HP,
 * ID karyawan (kode), dan nama perusahaan. Selalu di server atas SELURUH data (bukan baris yang
 * sedang tampil). No. HP tersimpan 62…: ketikan "08…" juga dicocokkan sebagai "628…".
 * `%` dan `_` dari ketikan diperlakukan sebagai huruf biasa.
 */
export function polaCariKaryawan(cari: unknown) {
  const q = String(cari ?? '').trim().toLowerCase().slice(0, 80);
  if (!q) return null;
  const lolos = (t: string) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const hp = /^0\d+$/.test(q.replace(/[\s-]/g, '')) ? lolos(`62${q.replace(/[\s-]/g, '').slice(1)}`) : lolos(q);
  return { q, pola: lolos(q), hp };
}
const SARING_CARI = `(@pola IS NULL OR lower(k.nama_lengkap || ' ' || COALESCE(k.nama_panggilan,'') || ' ' || COALESCE(k.jabatan,'') || ' ' || u.email || ' '
    || COALESCE(k.no_hp,'') || ' ' || COALESCE(k.kode,'') || ' ' || o.name) LIKE @pola ESCAPE '\\' OR COALESCE(k.no_hp,'') LIKE @hp ESCAPE '\\')`;

/** Karyawan satu perusahaan; `cari` opsional (lihat polaCariKaryawan). */
export function listKaryawan(org: string, cari?: string | null) {
  const c = polaCariKaryawan(cari);
  return db.prepare(
    `SELECT ${KOLOM} FROM karyawan k JOIN users u ON u.id=k.user_id JOIN organizations o ON o.id=k.organization_id
     WHERE k.organization_id=@org AND ${SARING_CARI}
     ORDER BY k.nonaktif_at IS NOT NULL, ${URUT_MASA_KERJA}`
  ).all({ org, pola: c?.pola ?? null, hp: c?.hp ?? null }) as Karyawan[];
}

export const getKaryawan = (id: string, org: string) => db.prepare(
  `SELECT ${KOLOM} FROM karyawan k JOIN users u ON u.id=k.user_id WHERE k.id=? AND k.organization_id=?`
).get(id, org) as Karyawan | undefined;

export const karyawanMilikAkun = (userId: string) => db.prepare(
  `SELECT ${KOLOM} FROM karyawan k JOIN users u ON u.id=k.user_id WHERE k.user_id=?`
).get(userId) as Karyawan | undefined;

/**
 * Status email untuk form karyawan (validasi saat mengetik):
 *   bebas     belum dipakai
 *   tautkan   akun invoiceku.test anggota perusahaan ini → akan ditautkan sebagai karyawan
 *   terdaftar sudah dipakai (karyawan lain atau akun perusahaan lain)
 * `kecualiKaryawan` = karyawan yang sedang diubah (emailnya sendiri dianggap bebas).
 */
export function statusEmailKaryawan(email: string, org: string, kecualiKaryawan?: string | null): { status: 'bebas' | 'tautkan' | 'terdaftar' | 'tidak-valid'; pesan: string } {
  const e = String(email || '').trim().toLowerCase();
  if (!POLA_EMAIL.test(e)) return { status: 'tidak-valid', pesan: 'Email tidak valid' };
  const u = getUserByEmail(e) as any;
  if (!u) return { status: 'bebas', pesan: 'Email tersedia' };
  const milik = db.prepare('SELECT id FROM karyawan WHERE user_id=?').get(u.id) as { id: string } | undefined;
  if (kecualiKaryawan && milik?.id === kecualiKaryawan) return { status: 'bebas', pesan: 'Email karyawan ini' };
  if (kecualiKaryawan || milik) return { status: 'terdaftar', pesan: 'Email sudah terdaftar' };
  if (org && anggota(u.id, org)) return { status: 'tautkan', pesan: 'Akun invoiceku.test perusahaan ini — akan ditautkan, kata sandinya tidak diubah' };
  return { status: 'terdaftar', pesan: 'Email sudah terdaftar' };
}

/* ---------- kelola (Admin perusahaan) ---------- */

const anggota = (userId: string, org: string) => db.prepare('SELECT role FROM user_organizations WHERE user_id=? AND organization_id=?').get(userId, org) as { role: string } | undefined;

/**
 * Menambah karyawan. Email baru → akun login baru. Email milik anggota perusahaan INI
 * (mis. admin yang juga perlu absen) → akun itu ditautkan, kata sandinya tidak diubah.
 * Email milik akun lain ditolak, sama seperti menu Pengguna.
 */
export function tambahKaryawan(aktor: PemegangAkses & { id: string; organization_id: string }, input: InputKaryawan) {
  const org = aktor.organization_id;
  const v = bersihkan(input);
  if (v.jabatan && !(JABATAN as readonly string[]).includes(v.jabatan)) throw new GalatKolom('jabatan', 'Pilih jabatan dari daftar');
  const divisiId = divisiSah(input.divisiId, org);
  const tunjangan = v.tunjangan ?? 0;
  kunciGaji(aktor, { gaji: 0, tunjangan: 0 }, { gaji: v.gaji, tunjangan });
  const peran = String(input.peranInvoiceKU || 'admin');
  if (input.aksesInvoiceKU && !peranKaryawanYangBisaDiberi(aktor).includes(peran as any)) throw new GalatKolom('peranInvoiceKU', 'Anda tidak punya hak memberikan peran itu di invoiceku.test');
  const ada = getUserByEmail(v.email) as any;
  let tertaut = false;
  if (ada) {
    if (db.prepare('SELECT 1 FROM karyawan WHERE user_id=?').get(ada.id)) throw new GalatKolom('email', 'Email sudah terdaftar sebagai karyawan');
    if (!anggota(ada.id, org)) throw new GalatKolom('email', 'Email sudah terdaftar');
    tertaut = true;
  } else {
    cekSandi(String(input.password || ''), input.aksesInvoiceKU);
  }

  const id = uid('kry');
  writeTx(() => {
    let userId = ada?.id as string | undefined;
    if (!userId) {
      userId = uid('usr');
      db.prepare('INSERT INTO users (id,organization_id,name,email,password_hash,role,job_title,phone,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(userId, org, v.namaLengkap, v.email, bcrypt.hashSync(String(input.password), 10), input.aksesInvoiceKU ? (peran === 'admin' ? 'admin' : peran === 'noc' || peran === 'teknisi' ? 'staff' : 'owner') : 'staff', v.jabatan, v.noHp, now());
      if (input.aksesInvoiceKU) db.prepare('INSERT INTO user_organizations (user_id,organization_id,role,created_at) VALUES (?,?,?,?)').run(userId, org, peran, now());
    }
    db.prepare(`INSERT INTO karyawan (id,organization_id,user_id,nama_lengkap,nama_panggilan,no_hp,tanggal_lahir,tanggal_mulai,jabatan,npwp_ktp,bank_nama,bank_nomor,gaji,tunjangan,bonus_absensi,akses_invoiceku,created_at,
                  kode,divisi_id,status_kerja,bonus_aktivitas)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, org, userId, v.namaLengkap, v.namaPanggilan, v.noHp, v.tanggalLahir, v.tanggalMulai, v.jabatan, v.npwpKtp, v.bankNama, v.bankNomor, v.gaji, tunjangan, v.bonusAbsensi, tertaut || input.aksesInvoiceKU ? 1 : 0, now(),
        kodeKaryawanBaru(org), divisiId, v.statusKerja, v.bonusAktivitas);
  });
  if (input.kantorId !== undefined) db.prepare('UPDATE karyawan SET kantor_id=? WHERE id=?').run(kantorSah(input.kantorId, org), id);
  if (input.jenisKelamin !== undefined) db.prepare('UPDATE karyawan SET jenis_kelamin=? WHERE id=?').run(jenisKelaminSah(input.jenisKelamin), id);
  audit(org, 'karyawan', id, 'created', { email: v.email, aksesInvoiceKU: tertaut || input.aksesInvoiceKU, tertaut }, aktor.id);
  // Kata sandi dikembalikan (hanya untuk akun BARU) supaya pemanggil bisa mengirim info login lewat WhatsApp.
  return { karyawan: getKaryawan(id, org)!, tertaut, sandi: tertaut ? null : String(input.password) };
}

const JABATAN_DARI_PERAN: Record<string, string> = { admin: 'Admin', noc: 'NOC', teknisi: 'Teknisi' };

/**
 * Semua akun invoiceku.test bisa masuk staff.invoiceku.test: akun yang belum punya data karyawan dibuatkan
 * otomatis saat login pertama di sana (nama, email, No. HP dari akunnya; jabatan dari perannya)
 * di perusahaan aktifnya. Tidak dibuat bila akun itu PERNAH jadi karyawan (mis. dinonaktifkan
 * admin), bukan anggota perusahaan mana pun, perusahaannya nonaktif, atau akun itu milik akun
 * dashboard admin (Owner/super admin masuk staff lewat mode pantau). True = dibuat.
 */
export function karyawanOtomatis(userId: string): boolean {
  if (db.prepare('SELECT 1 FROM karyawan WHERE user_id=?').get(userId)) return false;
  const m = db.prepare(
    `SELECT u.name, u.phone, m.organization_id org, m.role FROM users u
     JOIN user_organizations m ON m.user_id=u.id JOIN organizations o ON o.id=m.organization_id
     WHERE u.id=? AND o.nonaktif_at IS NULL AND COALESCE(m.dari_owner,0)=0
       AND NOT EXISTS (SELECT 1 FROM platform_admins a WHERE a.user_id=u.id OR lower(a.email)=lower(u.email))
     ORDER BY m.organization_id=u.organization_id DESC, m.created_at LIMIT 1`
  ).get(userId) as { name: string; phone: string | null; org: string; role: string } | undefined;
  if (!m) return false;
  const id = uid('kry');
  writeTx(() => {
    db.prepare(`INSERT INTO karyawan (id,organization_id,user_id,nama_lengkap,no_hp,jabatan,akses_invoiceku,created_at,kode,status_kerja)
                VALUES (?,?,?,?,?,?,1,?,?,'tetap')`)
      .run(id, m.org, userId, (m.name || '').trim() || 'Karyawan', normalizePhone(String(m.phone || '')), JABATAN_DARI_PERAN[m.role] || null, now(), kodeKaryawanBaru(m.org));
  });
  audit(m.org, 'karyawan', id, 'created', { otomatis: 'login staff', peran: m.role }, userId);
  return true;
}

/** Mengubah data karyawan, termasuk centang akses invoiceku.test dan reset kata sandi (opsional). */
/**
 * `pelaku` = siapa yang dicatat di riwayat gaji bila gaji pokok berubah (bawaan: aktor, sumber invoiceku).
 * Gaji pokok berubah → gaji bulanan BULAN BERJALAN karyawan ini yang belum dibayar ikut disesuaikan (satu transaksi).
 */
export function ubahKaryawan(aktor: PemegangAkses & { id: string; organization_id: string }, id: string, input: InputKaryawan, pelaku?: PelakuGaji) {
  const org = aktor.organization_id;
  const lama = getKaryawan(id, org);
  if (!lama) throw new Error('Karyawan tidak ditemukan');
  const v = bersihkan(input);
  if (v.jabatan && !(JABATAN as readonly string[]).includes(v.jabatan) && v.jabatan !== lama.jabatan) throw new GalatKolom('jabatan', 'Pilih jabatan dari daftar');
  const divisiId = divisiSah(input.divisiId, org);
  const kantorId = input.kantorId === undefined ? undefined : kantorSah(input.kantorId, org);
  const jenisKelamin = input.jenisKelamin === undefined ? undefined : jenisKelaminSah(input.jenisKelamin);
  const bentrok = db.prepare('SELECT id FROM users WHERE lower(email)=? AND id<>?').get(v.email, lama.user_id);
  if (bentrok) throw new GalatKolom('email', 'Email sudah terdaftar');
  // Form tanpa isian tunjangan (mis. form lama) = tunjangan tidak diubah.
  const tunjangan = v.tunjangan ?? Number(lama.tunjangan || 0);
  kunciGaji(aktor, lama, { gaji: v.gaji, tunjangan });
  const password = String(input.password || '');
  if (password) cekSandi(password, input.aksesInvoiceKU);

  const bisaDiberi = peranKaryawanYangBisaDiberi(aktor) as string[];
  const keanggotaan = anggota(lama.user_id, org);
  const utama = Boolean((db.prepare('SELECT is_master_utama FROM users WHERE id=?').get(lama.user_id) as any)?.is_master_utama);
  const peran = String(input.peranInvoiceKU || keanggotaan?.role || 'admin');
  // Aksi pada keanggotaan invoiceku.test: tambah, ubah role, cabut, atau biarkan.
  let aksi: 'tambah' | 'ubah' | 'cabut' | null = null;
  if (input.aksesInvoiceKU && !keanggotaan) {
    if (!bisaDiberi.includes(peran)) throw new Error('Anda tidak punya hak memberikan peran itu di invoiceku.test');
    aksi = 'tambah';
  } else if (input.aksesInvoiceKU && keanggotaan && keanggotaan.role !== peran && keanggotaan.role !== 'master') {
    if (!bisaDiberi.includes(keanggotaan.role) || !bisaDiberi.includes(peran)) throw new Error('Anda tidak punya hak mengubah peran itu di invoiceku.test');
    if (!bolehUbahPeran(aktor)) throw new Error('Hanya Pemilik perusahaan yang bisa mengubah peran pengguna');
    aksi = 'ubah';
  } else if (!input.aksesInvoiceKU && keanggotaan) {
    if (keanggotaan.role === 'master' || utama) throw new Error('Akses invoiceku.test Super admin tidak bisa dicabut dari sini — ubah lewat menu Pengguna');
    if (lama.user_id === aktor.id) throw new Error('Akses invoiceku.test akun sendiri tidak bisa dicabut');
    if (!bisaDiberi.includes(keanggotaan.role)) throw new Error('Anda tidak punya hak mencabut akses akun itu');
    if (keanggotaan.role === 'owner' && jumlahPemilik(org) <= 1) throw new Error('Perusahaan harus punya minimal satu Pemilik — akses invoiceku.test Pemilik terakhir tidak bisa dicabut');
    aksi = 'cabut';
  }

  writeTx(() => {
    db.prepare(`UPDATE karyawan SET nama_lengkap=?,nama_panggilan=?,no_hp=?,tanggal_lahir=?,tanggal_mulai=?,jabatan=?,npwp_ktp=?,bank_nama=?,bank_nomor=?,gaji=?,tunjangan=?,bonus_absensi=?,akses_invoiceku=?,updated_at=?,
                  divisi_id=?,status_kerja=? WHERE id=?`)
      .run(v.namaLengkap, v.namaPanggilan, v.noHp, v.tanggalLahir, v.tanggalMulai, v.jabatan, v.npwpKtp, v.bankNama, v.bankNomor, v.gaji, tunjangan, v.bonusAbsensi, input.aksesInvoiceKU ? 1 : 0, now(),
        divisiId, v.statusKerja, id);
    if (input.hapusPin) db.prepare('UPDATE karyawan SET pin_hash=NULL WHERE id=?').run(id);
    if (kantorId !== undefined) db.prepare('UPDATE karyawan SET kantor_id=? WHERE id=?').run(kantorId, id);
    if (jenisKelamin !== undefined) db.prepare('UPDATE karyawan SET jenis_kelamin=? WHERE id=?').run(jenisKelamin, id);
    db.prepare('UPDATE users SET name=?, email=?, job_title=?, phone=? WHERE id=?').run(v.namaLengkap, v.email, v.jabatan, v.noHp, lama.user_id);
    if (aksi === 'tambah') db.prepare('INSERT INTO user_organizations (user_id,organization_id,role,created_at) VALUES (?,?,?,?)').run(lama.user_id, org, peran, now());
    if (aksi === 'ubah') gantiPeranAnggota({ userId: lama.user_id, organizationId: org, peran, pelaku: { oleh: aktor.id, nama: (db.prepare('SELECT name FROM users WHERE id=?').pluck().get(aktor.id) as string) || null, sumber: String(aktor.id).startsWith('platform:') ? 'admin' : 'invoiceku' } });
    if (aksi === 'cabut') db.prepare('DELETE FROM user_organizations WHERE user_id=? AND organization_id=?').run(lama.user_id, org);
    if (aksi && aksi !== 'ubah') db.prepare('UPDATE users SET role=? WHERE id=?').run(aksi === 'cabut' ? 'staff' : peran === 'admin' ? 'admin' : peran === 'noc' || peran === 'teknisi' ? 'staff' : 'owner', lama.user_id);
    if (password) {
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(password, 10), lama.user_id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(lama.user_id);
    }
    const p = pelaku ?? { oleh: aktor.id, nama: (db.prepare('SELECT name FROM users WHERE id=?').pluck().get(aktor.id) as string) || null, sumber: 'invoiceku' as const };
    if (Number(lama.gaji || 0) !== Number(v.gaji || 0)) {
      terapkanGajiPokok({ id, organization_id: org, nama: v.namaLengkap }, lama.gaji ?? null, Number(v.gaji || 0), p);
    }
    if (Number(lama.tunjangan || 0) !== tunjangan) {
      terapkanGajiPokok({ id, organization_id: org, nama: v.namaLengkap }, Number(lama.tunjangan || 0), tunjangan, p, {}, 'tunjangan');
    }
  });
  audit(org, 'karyawan', id, 'updated', {
    gajiBerubah: lama.gaji !== v.gaji, tunjanganBerubah: Number(lama.tunjangan || 0) !== tunjangan, bonusBerubah: lama.bonus_absensi !== v.bonusAbsensi,
    aksesInvoiceKU: aksi ? `${aksi}${aksi === 'cabut' ? '' : `:${LABEL_PERAN[peran] || peran}`}` : undefined, sandiDireset: Boolean(password),
    pinDireset: input.hapusPin ? true : undefined,
  }, aktor.id);
  return getKaryawan(id, org)!;
}

/**
 * Nonaktif: tidak bisa masuk staff.invoiceku.test, dan akses invoiceku.test-nya ikut
 * dicabut (kecuali Admin master — itu diatur di menu Pengguna). Data & riwayat absensi tetap.
 */
export function setKaryawanAktif(aktor: PemegangAkses & { id: string; organization_id: string }, id: string, aktif: boolean) {
  const org = aktor.organization_id;
  const k = getKaryawan(id, org);
  if (!k) throw new Error('Karyawan tidak ditemukan');
  if (!aktif) {
    if (k.user_id === aktor.id) throw new Error('Akun sendiri tidak bisa dinonaktifkan');
    if (k.peran_invoiceku === 'master') throw new Error('Karyawan ini Super admin invoiceku.test — ubah perannya dulu di menu Pengguna');
    if (k.peran_invoiceku && !(peranKaryawanYangBisaDiberi(aktor) as string[]).includes(k.peran_invoiceku)) throw new Error('Anda tidak punya hak menonaktifkan akun itu');
  }
  writeTx(() => {
    db.prepare('UPDATE karyawan SET nonaktif_at=?, akses_invoiceku=CASE WHEN ? THEN akses_invoiceku ELSE 0 END, updated_at=? WHERE id=?').run(aktif ? null : now(), aktif ? 1 : 0, now(), id);
    if (!aktif) {
      db.prepare('DELETE FROM user_organizations WHERE user_id=? AND organization_id=?').run(k.user_id, org);
      db.prepare("UPDATE users SET role='staff' WHERE id=?").run(k.user_id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(k.user_id);
    }
  });
  audit(org, 'karyawan', id, aktif ? 'aktifkan' : 'nonaktifkan', { email: k.email }, aktor.id);
  return getKaryawan(id, org)!;
}

/* ---------- portal karyawan (staff & absen) ---------- */

/**
 * Menghapus karyawan PERMANEN beserta seluruh riwayat absensinya.
 *
 * Akun login ikut dihapus hanya bila akun itu murni akun karyawan (bukan anggota perusahaan
 * mana pun dan bukan master utama). Akun yang juga dipakai di invoiceku.test — mis. admin yang
 * ditautkan sebagai karyawan — tetap ada; hanya data kepegawaiannya yang hilang.
 * `konfirmasi` wajib sama dengan nama lengkap, supaya tidak terhapus karena salah klik.
 */
export function hapusKaryawan(aktor: { id: string; organization_id: string }, id: string, konfirmasi: string) {
  const k = getKaryawan(id, aktor.organization_id);
  if (!k) throw new Error('Karyawan tidak ditemukan');
  if (String(konfirmasi || '').trim().toLowerCase() !== k.nama_lengkap.trim().toLowerCase()) {
    throw new Error(`Ketik nama lengkap "${k.nama_lengkap}" persis untuk menghapus`);
  }
  const hasil = writeTx(() => {
    const absensi = db.prepare('DELETE FROM absensi WHERE karyawan_id=?').run(k.id).changes;
    // Data anak lain ikut dihapus (foreign key); tugas yang sedang dipegangnya kembali tersedia.
    db.prepare('DELETE FROM aktivitas WHERE karyawan_id=?').run(k.id);
    for (const t of ['aktivitas_tugas', 'bonus_aktivitas_hari', 'bonus_absen', 'absen_pengajuan']) db.prepare(`DELETE FROM ${t} WHERE karyawan_id=?`).run(k.id);
    db.prepare('DELETE FROM izin WHERE karyawan_id=?').run(k.id);
    db.prepare('DELETE FROM pinjaman WHERE karyawan_id=?').run(k.id);
    db.prepare('UPDATE tugas_update SET karyawan_id=NULL WHERE karyawan_id=?').run(k.id);
    db.prepare("UPDATE tugas SET status=CASE WHEN status='dikerjakan' THEN 'tersedia' ELSE status END, progres=CASE WHEN status='dikerjakan' THEN 0 ELSE progres END, karyawan_id=NULL WHERE karyawan_id=?").run(k.id);
    db.prepare('DELETE FROM karyawan WHERE id=?').run(k.id);
    const anggota = db.prepare('SELECT 1 FROM user_organizations WHERE user_id=? LIMIT 1').get(k.user_id);
    const utama = (db.prepare('SELECT is_master_utama FROM users WHERE id=?').get(k.user_id) as any)?.is_master_utama;
    const akunDihapus = !anggota && !utama;
    if (akunDihapus) {
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(k.user_id);
      db.prepare('DELETE FROM users WHERE id=?').run(k.user_id);
    }
    return { absensi, akunDihapus };
  });
  hapusBerkasDokumen([(k as any).ktp_berkas, (k as any).npwp_berkas]);
  audit(aktor.organization_id, 'karyawan', k.id, 'dihapus', { nama: k.nama_lengkap, email: k.email, absensi: hasil.absensi, akunDihapus: hasil.akunDihapus }, aktor.id);
  return { k, ...hasil };
}

/** Karyawan pemilik sesi ini — hanya bila karyawan dan perusahaannya aktif. */
export function karyawanDariSesi(sessionId: string | null | undefined): Karyawan | null {
  if (!sessionId) return null;
  const baris = db.prepare(
    `SELECT ${KOLOM}, o.name nama_perusahaan, o.singkatan singkatan_perusahaan FROM sessions s
     JOIN karyawan k ON k.user_id=s.user_id JOIN users u ON u.id=k.user_id JOIN organizations o ON o.id=k.organization_id
     WHERE s.id=? AND s.expires_at>? AND k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL`
  ).get(sessionId, now()) as any;
  return baris || null;
}

/** Akun karyawan tanpa akses invoiceku.test — untuk pesan login yang jelas di invoiceku.test. */
export const hanyaPortalKaryawan = (userId: string) => Boolean(db.prepare(
  'SELECT 1 FROM karyawan k WHERE k.user_id=? AND NOT EXISTS (SELECT 1 FROM user_organizations m WHERE m.user_id=k.user_id)'
).get(userId));

/**
 * Data yang boleh dilihat karyawan tentang DIRINYA: data diri, NPWP/KTP, dan rekening miliknya.
 * Gaji dan bonus absensi tidak termasuk (hanya superuser).
 */
export const profilSaya = (k: Karyawan) => ({
  nama_lengkap: k.nama_lengkap, nama_panggilan: k.nama_panggilan, email: k.email, no_hp: k.no_hp,
  tanggal_lahir: k.tanggal_lahir, tanggal_mulai: k.tanggal_mulai, jabatan: k.jabatan,
  npwp_ktp: k.npwp_ktp, bank_nama: k.bank_nama, bank_nomor: k.bank_nomor,
});

/**
 * Karyawan mengubah datanya sendiri. Email (username), jabatan, tanggal mulai kerja, gaji, dan
 * bonus TIDAK diterima dari sini — diatur superuser.
 */
export function ubahProfilSaya(k: Karyawan, input: { namaLengkap: string; namaPanggilan?: string; noHp?: string; tanggalLahir?: string; npwpKtp?: string; bankNama?: string; bankNomor?: string }) {
  const namaLengkap = teks(input.namaLengkap);
  if (!namaLengkap || namaLengkap.length < 2) throw new GalatKolom('namaLengkap', 'Nama lengkap minimal 2 karakter');
  const namaPanggilan = teks(input.namaPanggilan, 60);
  const noHp = hp(input.noHp, true);
  const tanggalLahir = tanggalOpsional(input.tanggalLahir, 'Tanggal lahir', 'tanggalLahir');
  const npwpKtp = teks(input.npwpKtp, 40);
  const bankNama = teks(input.bankNama, 60);
  const bankNomor = nomorRekening(input.bankNomor);
  writeTx(() => {
    db.prepare('UPDATE karyawan SET nama_lengkap=?, nama_panggilan=?, no_hp=?, tanggal_lahir=?, npwp_ktp=?, bank_nama=?, bank_nomor=?, updated_at=? WHERE id=?')
      .run(namaLengkap, namaPanggilan, noHp, tanggalLahir, npwpKtp, bankNama, bankNomor, now(), k.id);
    db.prepare('UPDATE users SET name=?, phone=? WHERE id=?').run(namaLengkap, noHp, k.user_id);
  });
  audit(k.organization_id, 'karyawan', k.id, 'profil_diubah_sendiri', null, k.user_id);
}

/** Karyawan mengganti kata sandinya sendiri; sesi lain miliknya ditutup. */
export function gantiSandiSaya(k: Karyawan, sesiSekarang: string, lama: string, baru: string, ulang: string) {
  const u = db.prepare('SELECT password_hash FROM users WHERE id=?').get(k.user_id) as any;
  if (!u || !bcrypt.compareSync(String(lama), u.password_hash)) throw new GalatKolom('lama', 'Kata sandi lama salah');
  if (baru !== ulang) throw new GalatKolom('ulang', 'Ulangi kata sandi baru dengan sama persis');
  try { cekSandi(String(baru), Boolean(k.akses_invoiceku)); } catch (e) { throw new GalatKolom('baru', (e as Error).message); }
  writeTx(() => {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(baru), 10), k.user_id);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND id<>?').run(k.user_id, sesiSekarang);
  });
  audit(k.organization_id, 'karyawan', k.id, 'sandi_diganti_sendiri', null, k.user_id);
}

/* ---------- absensi ---------- */

export type Absensi = {
  id: string; karyawan_id: string; tanggal: string; masuk_at: string | null; pulang_at: string | null; catatan: string | null; sumber: string; updated_at: string | null;
  masuk_lokasi?: string | null; pulang_lokasi?: string | null; masuk_kantor?: string | null; pulang_kantor?: string | null; masuk_lat?: number | null; masuk_lng?: number | null; masuk_jarak?: number | null; pulang_jarak?: number | null;
  zona?: string | null;
  masuk_akurasi?: number | null; pulang_akurasi?: number | null; masuk_akurasi_rendah?: number; pulang_akurasi_rendah?: number;
};

export const absensiHari = (karyawanId: string, tanggal = hariIniWib()) =>
  db.prepare('SELECT * FROM absensi WHERE karyawan_id=? AND tanggal=?').get(karyawanId, tanggal) as Absensi | undefined;

export const riwayatAbsensi = (karyawanId: string, bulan: string) =>
  db.prepare('SELECT * FROM absensi WHERE karyawan_id=? AND substr(tanggal,1,7)=? ORDER BY tanggal DESC').all(karyawanId, bulan) as Absensi[];

/** Tanggal pertama & terakhir sebuah bulan "YYYY-MM". */
const batasBulan = (bulan: string) => {
  const [y, m] = bulan.split('-').map(Number);
  return { awal: `${bulan}-01`, akhir: new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10) };
};

/**
 * Rekap per bulan untuk seluruh karyawan perusahaan: hari hadir (ada absen masuk) dan
 * hari lengkap (masuk & pulang), dan hari izin/cuti yang disetujui (tidak dihitung tidak
 * hadir). Estimasi bonus = bonus absensi per hari × hari hadir.
 */
export const rekapBulan = (org: string, bulan: string) => db.prepare(
  `SELECT k.id, k.nama_lengkap, k.nama_panggilan, k.jabatan, k.bonus_absensi, k.nonaktif_at,
     (SELECT count(*) FROM absensi a WHERE a.karyawan_id=k.id AND substr(a.tanggal,1,7)=@bulan AND a.masuk_at IS NOT NULL) hadir,
     (SELECT count(*) FROM absensi a WHERE a.karyawan_id=k.id AND substr(a.tanggal,1,7)=@bulan AND a.masuk_at IS NOT NULL AND a.pulang_at IS NOT NULL) lengkap,
     (SELECT COALESCE(SUM(julianday(MIN(i.selesai, @akhir)) - julianday(MAX(i.mulai, @awal)) + 1), 0) FROM izin i
        WHERE i.karyawan_id=k.id AND i.status='disetujui' AND i.mulai<=@akhir AND i.selesai>=@awal) izin
   FROM karyawan k WHERE k.organization_id=@org ORDER BY k.nonaktif_at IS NOT NULL, k.nama_lengkap COLLATE NOCASE`
).all({ bulan, org, ...batasBulan(bulan) }).map((r: any) => ({ ...r, estimasi_bonus: Number(r.bonus_absensi || 0) * Number(r.hadir || 0) })) as any[];

/** Admin menambah atau mengoreksi absensi satu hari. Jam kosong = tidak ada. */
export function simpanAbsensiAdmin(aktor: { id: string; organization_id: string }, karyawanId: string, input: { tanggal: string; masuk?: string; pulang?: string; catatan?: string }) {
  const org = aktor.organization_id;
  const k = getKaryawan(karyawanId, org);
  if (!k) throw new Error('Karyawan tidak ditemukan');
  const tanggal = String(input.tanggal || '').trim();
  if (!POLA_TANGGAL.test(tanggal)) throw new Error('Tanggal tidak valid');
  const zonaK = zonaKaryawan(k);
  if (tanggal > hariIniDi(zonaK)) throw new Error('Absensi untuk tanggal yang akan datang tidak bisa diisi');
  const masuk = String(input.masuk || '').trim();
  const pulang = String(input.pulang || '').trim();
  if (masuk && !POLA_JAM.test(masuk)) throw new Error('Jam masuk tidak valid (format JJ:MM)');
  if (pulang && !POLA_JAM.test(pulang)) throw new Error('Jam pulang tidak valid (format JJ:MM)');
  if (pulang && !masuk) throw new Error('Jam pulang butuh jam masuk');
  if (masuk && pulang && pulang < masuk) throw new Error('Jam pulang lebih awal dari jam masuk');
  const catatan = teks(input.catatan, 200);
  const lama = absensiHari(k.id, tanggal);
  const waktu = now();
  // Jam yang diketik admin = jam di zona catatan itu (atau zona karyawan untuk catatan baru).
  const zona = lama?.zona ? zonaSah(lama.zona) : zonaK;
  const nilai = [masuk ? keIso(tanggal, masuk, zona) : null, pulang ? keIso(tanggal, pulang, zona) : null, catatan];
  if (lama) db.prepare("UPDATE absensi SET masuk_at=?, pulang_at=?, catatan=?, zona=?, sumber='admin', diubah_oleh=?, updated_at=? WHERE id=?").run(...nilai, zona, aktor.id, waktu, lama.id);
  else db.prepare("INSERT INTO absensi (id,organization_id,karyawan_id,tanggal,masuk_at,pulang_at,catatan,zona,sumber,diubah_oleh,created_at) VALUES (?,?,?,?,?,?,?,?,'admin',?,?)").run(uid('abs'), org, k.id, tanggal, ...nilai, zona, aktor.id, waktu);
  hitungBonusHari(k, tanggal);
  sinkronBonusAbsen(k, tanggal, { buatBaru: false }); // absen oleh admin tidak mendapat bonus
  audit(org, 'absensi', k.id, lama ? 'dikoreksi' : 'ditambah', { tanggal, zona: LABEL_ZONA[zona], masuk: masuk || null, pulang: pulang || null, lama: lama ? { masuk: jamWib(lama.masuk_at, lama.zona ?? null), pulang: jamWib(lama.pulang_at, lama.zona ?? null) } : null }, aktor.id);
}

/** Admin menghapus absensi satu hari (mis. salah input). */
export function hapusAbsensiAdmin(aktor: { id: string; organization_id: string }, karyawanId: string, tanggal: string) {
  const k = getKaryawan(karyawanId, aktor.organization_id);
  if (!k) throw new Error('Karyawan tidak ditemukan');
  const lama = absensiHari(k.id, tanggal);
  if (!lama) throw new Error('Tidak ada absensi pada tanggal itu');
  db.prepare('DELETE FROM absensi WHERE id=?').run(lama.id);
  hitungBonusHari(k, tanggal);
  sinkronBonusAbsen(k, tanggal, { buatBaru: false }); // absen oleh admin tidak mendapat bonus
  audit(aktor.organization_id, 'absensi', k.id, 'dihapus', { tanggal, masuk: jamZona(lama.masuk_at, lama.zona), pulang: jamZona(lama.pulang_at, lama.zona) }, aktor.id);
}

export const namaPerusahaan = (org: string) => getOrganization(org)?.name || '';

/* ---------- lintas perusahaan (portal super admin utama) ---------- */

/**
 * Karyawan seluruh perusahaan (atau satu perusahaan bila `org` diisi), dengan nama
 * perusahaannya. `cari` mencocokkan nama, nama panggilan, email, jabatan, No. HP, dan nama
 * perusahaan (tanpa membedakan huruf besar/kecil).
 */
export function listKaryawanSemua(org?: string | null, cari?: string | null) {
  const c = polaCariKaryawan(cari);
  return db.prepare(
    `SELECT ${KOLOM}, o.name nama_perusahaan FROM karyawan k JOIN users u ON u.id=k.user_id JOIN organizations o ON o.id=k.organization_id
     WHERE (@org IS NULL OR k.organization_id=@org) AND ${SARING_CARI}
     ORDER BY o.name COLLATE NOCASE, k.nonaktif_at IS NOT NULL, ${URUT_MASA_KERJA}`
  ).all({ org: org || null, pola: c?.pola ?? null, hp: c?.hp ?? null }) as (Karyawan & { nama_perusahaan: string })[];
}

/** Satu karyawan tanpa batas perusahaan — pemanggil wajib super admin utama. */
export const getKaryawanLintas = (id: string) => db.prepare(
  `SELECT ${KOLOM}, o.name nama_perusahaan FROM karyawan k JOIN users u ON u.id=k.user_id JOIN organizations o ON o.id=k.organization_id WHERE k.id=?`
).get(id) as (Karyawan & { nama_perusahaan: string }) | undefined;

/** Rekap bulanan seluruh perusahaan (atau satu), dengan nama perusahaannya. */
export const rekapBulanSemua = (bulan: string, org?: string | null) => db.prepare(
  `SELECT k.id, k.organization_id, o.name nama_perusahaan, k.nama_lengkap, k.jabatan, k.bonus_absensi, k.nonaktif_at,
     (SELECT count(*) FROM absensi a WHERE a.karyawan_id=k.id AND substr(a.tanggal,1,7)=@bulan AND a.masuk_at IS NOT NULL) hadir,
     (SELECT count(*) FROM absensi a WHERE a.karyawan_id=k.id AND substr(a.tanggal,1,7)=@bulan AND a.masuk_at IS NOT NULL AND a.pulang_at IS NOT NULL) lengkap,
     (SELECT COALESCE(SUM(julianday(MIN(i.selesai, @akhir)) - julianday(MAX(i.mulai, @awal)) + 1), 0) FROM izin i
        WHERE i.karyawan_id=k.id AND i.status='disetujui' AND i.mulai<=@akhir AND i.selesai>=@awal) izin
   FROM karyawan k JOIN organizations o ON o.id=k.organization_id
   WHERE (@org IS NULL OR k.organization_id=@org)
   ORDER BY o.name COLLATE NOCASE, k.nonaktif_at IS NOT NULL, k.nama_lengkap COLLATE NOCASE`
).all({ bulan, org: org || null, ...batasBulan(bulan) }).map((r: any) => ({ ...r, estimasi_bonus: Number(r.bonus_absensi || 0) * Number(r.hadir || 0) })) as any[];

/**
 * Papan absensi satu tanggal untuk seluruh karyawan AKTIF (mode pantau super admin utama):
 * status 'belum' (belum absen), 'masuk' (sudah masuk, belum pulang), 'lengkap'.
 */
export const papanAbsensi = (tanggal: string, org?: string | null) => (db.prepare(
  `SELECT k.id, k.organization_id, o.name nama_perusahaan, k.nama_lengkap, k.nama_panggilan, k.jabatan,
          a.masuk_at, a.pulang_at, a.sumber, a.catatan, a.zona, a.masuk_lokasi, a.masuk_kantor, a.pulang_lokasi, a.pulang_kantor, a.masuk_lat, a.masuk_lng, a.masuk_akurasi, a.masuk_akurasi_rendah
   FROM karyawan k JOIN organizations o ON o.id=k.organization_id
   LEFT JOIN absensi a ON a.karyawan_id=k.id AND a.tanggal=?
   WHERE k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL AND (? IS NULL OR k.organization_id=?)
   ORDER BY o.name COLLATE NOCASE, k.nama_lengkap COLLATE NOCASE`
).all(tanggal, org || null, org || null) as any[]).map((r) => ({ ...r, status: !r.masuk_at ? 'belum' : r.pulang_at ? 'lengkap' : 'masuk' }));

export const tanggalValid = (t: unknown) => (typeof t === 'string' && POLA_TANGGAL.test(t) && t <= hariIniWib() ? t : hariIniWib());

/** Karyawan aktif seluruh perusahaan aktif (pilihan "Tugaskan langsung ke" di mode gabungan). */
export const karyawanSemuaPerusahaan = () => db.prepare(
  `SELECT k.id, k.nama_lengkap, k.nonaktif_at, k.organization_id, k.jabatan, k.divisi_id, (SELECT d.nama FROM divisi d WHERE d.id=k.divisi_id) divisi_nama, COALESCE(NULLIF(trim(o.singkatan),''), o.name) perusahaan
   FROM karyawan k JOIN organizations o ON o.id=k.organization_id
   WHERE k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL ORDER BY o.name COLLATE NOCASE, k.nama_lengkap COLLATE NOCASE`
).all() as { id: string; nama_lengkap: string; nonaktif_at: string | null; organization_id: string; jabatan: string | null; divisi_id: string | null; divisi_nama: string | null; perusahaan: string }[];
