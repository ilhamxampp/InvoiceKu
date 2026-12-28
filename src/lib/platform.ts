import './env';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { db, writeTx, databasePath } from './sqlite';
import { uid, now, isoDay, getOrganization, audit, buatPengguna, gantiPeranAnggota, getAnggota } from './db';
import { buatPerusahaanKosong } from './pendaftaran';
import { GalatKolom } from './formPintar';
import { hapusBerkasDokumen } from './dokumenKaryawan';
import { kirimInfoLogin, normalizePhone } from './notify';
import { PERAN_PILIHAN } from './akses';
import { tambahKaryawan, JABATAN } from './karyawan';
import { peranTerbatas, akunTerbatas, daftarPeranTerbatas, catatPlatform } from './peranPlatform';

/**
 * Portal super admin (/admin) — lapisan PLATFORM di atas seluruh perusahaan.
 *
 * Sengaja tidak memakai tabel `users`/`sessions` aplikasi perusahaan:
 *   - akun perusahaan (admin master, pemilik, admin, master utama lama) tidak bisa masuk
 *     ke /admin, sekalipun sedang login di aplikasi perusahaan;
 *   - akun super admin tidak bisa masuk ke aplikasi perusahaan dengan kredensial ini;
 *   - perilaku peran lama tidak berubah sama sekali.
 *
 * Angka monitoring memakai SYARAT YANG SAMA dengan beranda dan halaman Mutasi perusahaan
 * (lihat getDashboardView / saldo rekening), supaya angka di sini cocok dengan angka yang
 * dilihat perusahaan itu sendiri. Tes e2e membandingkan keduanya.
 */

const SESI_JAM = 12;
const POLA_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** Hash pengganti untuk email yang tidak terdaftar; dibuat sekali saat pertama dibutuhkan. */
let hashPalsu = '';
const hashPengganti = () => (hashPalsu ||= bcrypt.hashSync(randomBytes(16).toString('hex'), 10));

export type SuperAdmin = {
  id: string; name: string; email: string; utama: number; active: number; created_at: string; last_login_at: string | null;
  /** 'owner' | 'admin'. Super admin UTAMA tetap ditentukan dari email (lihat tandaiUtama). */
  peran: string;
  /** No. HP (WhatsApp) untuk lupa kata sandi di /admin/login. */
  phone?: string | null;
  /** Akun invoiceku.test milik Owner (dipakai saat masuk ke perusahaan sebagai dirinya sendiri). */
  user_id: string | null;
  /** v52: nama pengguna untuk login tanpa email (akun peran terbatas, mis. Pengelola API). */
  nama_pengguna?: string | null;
  /** v52: 1 = hanya halaman ganti kata sandi yang terbuka sampai kata sandi diganti. */
  wajib_ganti_sandi?: number;
};

/**
 * TINGKATAN DI DASHBOARD ADMIN (keputusan pengguna 2026-10-29)
 *   super admin utama  superadmin@invoiceku.test (dari email) — penuh di /admin, invoiceku.test, dan
 *                      staff.invoiceku.test; satu-satunya yang mengelola akun super admin/Owner,
 *                      integrasi, dan angka keuangan rinci
 *   super admin        mengubah semua data perusahaan & karyawan di /admin (tanpa integrasi
 *                      dan tanpa kelola super admin)
 *   owner              pemilik semua perusahaan, TAMPILAN BERSIH: melihat semua perusahaan
 *                      & laporan, menambah perusahaan (cukup nama) dan karyawan, menyetujui
 *                      cuti/pinjaman — tidak mengubah/menghapus data lain. Masuk ke perusahaan
 *                      memakai AKUNNYA SENDIRI (sebagai Pemilik di perusahaan itu)
 * Perusahaan yang dibuat dari /admin hanya bernama (tanpa akun). Utama & super admin masuk
 * memakai akun Admin master-nya, atau akun sendiri sebagai Admin master bila belum ada.
 */
export const LABEL_PERAN_PLATFORM: Record<string, string> = { owner: 'Owner', admin: 'Super admin' };
/** Label peran apa pun, termasuk peran terbatas yang didefinisikan di tabel platform_peran (v52). */
export const labelPeranPlatform = (a: { utama?: number; peran: string }) =>
  a.utama ? 'Super admin utama' : LABEL_PERAN_PLATFORM[a.peran] || peranTerbatas(a.peran)?.label || 'Super admin';
export const adalahOwner = (a: SuperAdmin | null | undefined) => Boolean(a && !a.utama && a.peran === 'owner');
/**
 * Kartu ringkasan uang (saldo, omset, invoice bulan ini) di /admin: super admin utama, Owner, dan
 * Super admin (keputusan pengguna 2026-12-22). Peran terbatas (mis. Pengelola API) TIDAK.
 */
export const bolehLihatRingkasanUang = (a: SuperAdmin | null | undefined) => Boolean(a && (a.utama || a.peran === 'owner' || a.peran === 'admin'));
/** Boleh menambah super admin & mengubah peran: HANYA super admin utama. */
export const bolehKelolaAdmin = (a: SuperAdmin | null | undefined) => Boolean(a?.utama);
/** Boleh mengubah/menghapus data (perusahaan, karyawan, divisi, tugas): utama & super admin, bukan Owner. */
export const bolehUbahData = (a: SuperAdmin | null | undefined) => Boolean(a && (a.utama || a.peran !== 'owner'));
export function wajibUbahData(a: SuperAdmin | null | undefined) {
  if (!bolehUbahData(a)) throw new Error('Owner hanya bisa melihat data ini — perubahan dilakukan super admin');
}

/**
 * SUPER ADMIN UTAMA ditentukan dari EMAIL (SUPER_ADMIN_UTAMA_EMAIL), bukan dari kolom
 * platform_admins.utama. Hanya dia yang melihat angka keuangan lintas perusahaan dan
 * mengelola super admin lain.
 *
 * Pengaman: bila belum ada super admin AKTIF dengan email itu (mis. email salah ketik di
 * .env), kolom `utama` lama yang berlaku — supaya platform tidak terkunci tanpa pengelola.
 */
export const emailSuperAdminUtama = () => (process.env.SUPER_ADMIN_UTAMA_EMAIL || 'superadmin@invoiceku.test').trim().toLowerCase();

function tandaiUtama<T extends { email: string; utama: number } | undefined | null>(a: T): T {
  if (!a) return a;
  const email = emailSuperAdminUtama();
  const ada = db.prepare('SELECT 1 FROM platform_admins WHERE lower(email)=? AND active=1').get(email);
  return { ...a, utama: (ada ? a.email.toLowerCase() === email : Boolean(a.utama)) ? 1 : 0 };
}

/** Penjaga sisi server untuk data keuangan lintas perusahaan. */
export function wajibUtama(aktor: SuperAdmin | null | undefined) {
  if (!aktor?.utama) throw new Error('Data keuangan lintas perusahaan hanya untuk super admin utama');
}

function bersihkanAdmin(input: { name: string; email: string; password: string }) {
  const name = String(input.name || '').trim().slice(0, 120);
  const email = String(input.email || '').trim().toLowerCase();
  const password = String(input.password || '');
  if (name.length < 2) throw new Error('Nama minimal 2 karakter');
  if (!POLA_EMAIL.test(email)) throw new Error('Email tidak valid');
  if (password.length < 8) throw new Error('Kata sandi minimal 8 karakter');
  return { name, email, password };
}

export function auditPlatform(adminId: string | null, action: string, target?: string | null, payload?: unknown) {
  db.prepare('INSERT INTO platform_audit (id,admin_id,action,target,payload,created_at) VALUES (?,?,?,?,?,?)')
    .run(uid('pla'), adminId, action, target ?? null, payload === undefined ? null : JSON.stringify(payload), now());
}

/* ---------- akun & sesi super admin ---------- */

export const jumlahSuperAdmin = () => (db.prepare('SELECT count(*) c FROM platform_admins').get() as { c: number }).c;

export const listSuperAdmin = () => (db.prepare(
  'SELECT id,name,email,utama,active,created_at,last_login_at,peran,user_id,phone,nama_pengguna,wajib_ganti_sandi FROM platform_admins ORDER BY created_at'
).all() as SuperAdmin[]).map((a) => tandaiUtama(a)).sort((a, b) => b.utama - a.utama);

const getSuperAdmin = (id: string) => tandaiUtama(db.prepare(
  'SELECT id,name,email,utama,active,created_at,last_login_at,peran,user_id,phone,nama_pengguna,wajib_ganti_sandi FROM platform_admins WHERE id=?'
).get(id) as SuperAdmin | undefined);

/**
 * Super admin pertama (utama). Pemeriksaan "belum ada super admin" diulang di dalam
 * transaksi tulis, jadi dua permintaan setup bersamaan tidak bisa sama-sama lolos.
 */
export function setupSuperAdmin(input: { name: string; email: string; password: string }, olehUser: string) {
  const v = bersihkanAdmin(input);
  return writeTx(() => {
    if (jumlahSuperAdmin() > 0) throw new Error('Super admin pertama sudah ada');
    const id = uid('sa');
    db.prepare('INSERT INTO platform_admins (id,name,email,password_hash,utama,active,created_by,created_at) VALUES (?,?,?,?,1,1,?,?)')
      .run(id, v.name, v.email, bcrypt.hashSync(v.password, 10), `user:${olehUser}`, now());
    auditPlatform(id, 'setup', id, { email: v.email, olehUser });
    return getSuperAdmin(id)!;
  });
}

const peranSah = (p: unknown) => (p === 'owner' ? 'owner' : 'admin');

/** Super admin tambahan (Owner / Super admin). Hanya oleh super admin utama. */
export function tambahSuperAdmin(aktor: SuperAdmin, input: { name: string; email: string; password: string; peran?: string; phone?: string }) {
  if (!bolehKelolaAdmin(aktor)) throw new Error('Hanya super admin utama yang bisa menambah super admin');
  const v = bersihkanAdmin(input);
  if (db.prepare('SELECT 1 FROM platform_admins WHERE lower(email)=?').get(v.email)) throw new GalatKolom('email', `Email ${v.email} sudah terdaftar sebagai super admin`);
  const peran = peranSah(input.peran);
  const phone = hpAdmin(input.phone);
  const id = uid('sa');
  db.prepare('INSERT INTO platform_admins (id,name,email,password_hash,utama,active,peran,created_by,created_at,phone) VALUES (?,?,?,?,0,1,?,?,?,?)')
    .run(id, v.name, v.email, bcrypt.hashSync(v.password, 10), peran, aktor.id, now(), phone);
  auditPlatform(aktor.id, 'admin.tambah', id, { email: v.email, peran: LABEL_PERAN_PLATFORM[peran] });
  return getSuperAdmin(id)!;
}

/** No. HP opsional; bila diisi harus valid (disimpan dalam format 62…). */
function hpAdmin(v: unknown): string | null {
  const mentah = String(v ?? '').trim();
  if (!mentah) return null;
  const nomor = normalizePhone(mentah);
  if (!nomor) throw new GalatKolom('phone', 'No. HP tidak valid');
  return nomor;
}

/** Mengubah No. HP akun super admin (termasuk milik sendiri) — hanya super admin utama. */
export function setHpSuperAdmin(aktor: SuperAdmin, id: string, phone: unknown) {
  if (!bolehKelolaAdmin(aktor)) throw new Error('Hanya super admin utama yang bisa mengubah No. HP super admin');
  const target = getSuperAdmin(id);
  if (!target) throw new Error('Super admin tidak ditemukan');
  const nomor = hpAdmin(phone);
  db.prepare('UPDATE platform_admins SET phone=? WHERE id=?').run(nomor, id);
  auditPlatform(aktor.id, 'admin.hp', id, { email: target.email, ada: Boolean(nomor) });
  return getSuperAdmin(id)!;
}

/**
 * Mengubah peran super admin lain (Owner ⇄ Super admin). Oleh super admin utama atau Owner;
 * super admin utama sendiri tidak bisa diubah. Turun dari Owner = keanggotaan perusahaan yang
 * dibuat otomatis untuknya (dari_owner) dicabut, dan sesi masuk-perusahaannya ditutup.
 */
export function setPeranSuperAdmin(aktor: SuperAdmin, id: string, peranBaru: unknown) {
  if (!bolehKelolaAdmin(aktor)) throw new Error('Hanya super admin utama yang bisa mengubah peran');
  const target = getSuperAdmin(id);
  if (!target) throw new Error('Super admin tidak ditemukan');
  if (target.utama) throw new Error('Peran super admin utama tidak bisa diubah');
  // Akun peran terbatas (v52) tidak bisa dinaikkan menjadi Owner/Super admin — buat akun baru bila perlu.
  if (akunTerbatas(target)) throw new Error(`Peran akun ${labelPeranPlatform(target)} tidak bisa diubah`);
  const peran = peranSah(peranBaru);
  if (peran === target.peran) return target;
  writeTx(() => {
    db.prepare('UPDATE platform_admins SET peran=? WHERE id=?').run(peran, id);
    // Keanggotaan dari dashboard (Pemilik / Admin master) dibuat ulang sesuai peran baru saat masuk lagi.
    if (target.user_id) {
      db.prepare('DELETE FROM user_organizations WHERE user_id=? AND dari_owner=1').run(target.user_id);
      db.prepare('DELETE FROM sessions WHERE user_id=? AND oleh_super_admin=?').run(target.user_id, id);
    }
  });
  auditPlatform(aktor.id, 'admin.peran', id, { email: target.email, dari: LABEL_PERAN_PLATFORM[target.peran], ke: LABEL_PERAN_PLATFORM[peran] });
  return getSuperAdmin(id)!;
}

/**
 * Akun invoiceku.test milik seorang Owner: akun dengan email yang sama bila sudah ada, atau dibuat
 * baru (kata sandinya acak — Owner masuk ke perusahaan lewat dashboard admin, bukan login
 * invoiceku.test). Ditautkan ke platform_admins.user_id.
 */
function pastikanAkunOwner(aktor: SuperAdmin): string {
  const ada = aktor.user_id ? db.prepare('SELECT id FROM users WHERE id=?').get(aktor.user_id) as any : null;
  if (ada) return ada.id;
  const sama = db.prepare('SELECT id FROM users WHERE lower(email)=lower(?)').get(aktor.email) as any;
  let userId = sama?.id as string | undefined;
  if (!userId) {
    const orgPertama = db.prepare('SELECT id FROM organizations ORDER BY created_at LIMIT 1').get() as any;
    if (!orgPertama) throw new Error('Belum ada perusahaan');
    userId = uid('usr');
    db.prepare('INSERT INTO users (id,organization_id,name,email,password_hash,role,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(userId, orgPertama.id, aktor.name, aktor.email.toLowerCase(), bcrypt.hashSync(randomBytes(24).toString('hex'), 10), 'owner', now());
  }
  db.prepare('UPDATE platform_admins SET user_id=? WHERE id=?').run(userId, aktor.id);
  return userId;
}

/** Menonaktifkan/mengaktifkan super admin lain. Super admin utama tidak bisa dinonaktifkan. */
export function setSuperAdminAktif(aktor: SuperAdmin, id: string, aktif: boolean) {
  if (!bolehKelolaAdmin(aktor)) throw new Error('Hanya super admin utama yang bisa mengubah status super admin');
  const target = getSuperAdmin(id);
  if (!target) throw new Error('Super admin tidak ditemukan');
  if (target.utama) throw new Error('Super admin utama tidak bisa dinonaktifkan');
  if (target.id === aktor.id) throw new Error('Akun sendiri tidak bisa dinonaktifkan');
  let dicabut = 0;
  writeTx(() => {
    db.prepare('UPDATE platform_admins SET active=? WHERE id=?').run(aktif ? 1 : 0, id);
    if (!aktif) db.prepare('DELETE FROM platform_sessions WHERE admin_id=?').run(id);
    // Akun peran terbatas (mis. Pengelola API) dinonaktifkan: seluruh kunci API buatannya ikut dicabut.
    if (!aktif && akunTerbatas(target)) dicabut = cabutKunciBuatan(id, aktor.id, `sistem:nonaktif:${aktor.id}`);
  });
  auditPlatform(aktor.id, aktif ? 'admin.aktifkan' : 'admin.nonaktifkan', id, dicabut ? { email: target.email, kunci_dicabut: dicabut } : { email: target.email });
  return getSuperAdmin(id)!;
}

/** Memeriksa kredensial. Mengembalikan admin aktif, atau null (tanpa membedakan alasannya). */
export function cekLoginSuperAdmin(email: string, password: string): SuperAdmin | null {
  // Email, atau nama pengguna (v52) untuk akun tanpa email. Nama pengguna tidak pernah berisi '@'.
  const masukan = String(email).trim();
  const baris = db.prepare(masukan.includes('@')
    ? 'SELECT * FROM platform_admins WHERE lower(email)=lower(?)'
    : 'SELECT * FROM platform_admins WHERE lower(nama_pengguna)=lower(?)').get(masukan) as any;
  // bcrypt tetap dijalankan walau email tidak ada, supaya waktu jawab tidak membocorkan email terdaftar.
  const cocok = bcrypt.compareSync(String(password), baris?.password_hash || hashPengganti());
  if (!baris || !cocok || !baris.active) return null;
  return getSuperAdmin(baris.id)!;
}

/** Sesi baru. Token dikembalikan untuk cookie; database hanya menyimpan hash-nya. */
export function buatSesiSuperAdmin(adminId: string) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESI_JAM * 3600_000).toISOString();
  writeTx(() => {
    db.prepare('INSERT INTO platform_sessions (id,admin_id,expires_at,created_at) VALUES (?,?,?,?)').run(hashToken(token), adminId, expires, now());
    db.prepare('UPDATE platform_admins SET last_login_at=? WHERE id=?').run(now(), adminId);
    db.prepare('DELETE FROM platform_sessions WHERE expires_at<?').run(now());
  });
  auditPlatform(adminId, 'login');
  return { token, expires };
}

/** Admin pemilik token sesi ini — hanya bila sesinya belum kedaluwarsa dan akunnya aktif. */
export function superAdminDariToken(token: string | null | undefined): SuperAdmin | null {
  if (!token) return null;
  const baris = db.prepare(
    `SELECT a.id,a.name,a.email,a.utama,a.active,a.created_at,a.last_login_at,a.peran,a.user_id,a.nama_pengguna,a.wajib_ganti_sandi
     FROM platform_sessions s JOIN platform_admins a ON a.id=s.admin_id
     WHERE s.id=? AND s.expires_at>? AND a.active=1`
  ).get(hashToken(token), now()) as SuperAdmin | undefined;
  return tandaiUtama(baris) || null;
}

export const hapusSesiSuperAdmin = (token: string | null | undefined) => {
  if (token) db.prepare('DELETE FROM platform_sessions WHERE id=?').run(hashToken(token));
};

/* ---------- perusahaan ---------- */

/**
 * Perusahaan baru dari /admin: CUKUP NAMA, tanpa akun. Perusahaannya kosong dan bertanda
 * "belum dilengkapi" (awalan nomor sementara) sampai kop & penomoran diisi lewat /mulai oleh
 * yang masuk ke sana sebagai Admin master. Karyawan bisa langsung ditambahkan dari /admin.
 * Semua tingkatan (utama, super admin, Owner) boleh menambah perusahaan.
 */
export function tambahPerusahaan(aktor: SuperAdmin, nama: unknown) {
  const org = buatPerusahaanKosong(String(nama || ''), `platform:${aktor.id}`);
  auditPlatform(aktor.id, 'perusahaan.tambah', org.id, { nama: org.name });
  return org;
}

/* ---------- akun pemilik perusahaan ---------- */

export const MIN_SANDI_PEMILIK = 12;
const POLA_EMAIL_PEMILIK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type IsianPemilik = {
  ownerName: unknown; ownerEmail: unknown; ownerPhone: unknown; ownerPassword: unknown;
  ownerPanggilan?: unknown; ownerJabatan?: unknown; ownerGaji?: unknown; ownerTunjangan?: unknown;
};
/**
 * Ambil isian "Pemilik perusahaan" dari form (dipakai form tambah perusahaan & tambah akun pemilik
 * di portal platform). Gaji pokok & tunjangan SENGAJA tidak dibaca: portal platform tidak mengatur
 * nominal gaji — diisi Super admin perusahaan di invoiceku.test.
 */
export const isianPemilikDariForm = (form: FormData): IsianPemilik => ({
  ownerName: form.get('ownerName'), ownerEmail: form.get('ownerEmail'), ownerPhone: form.get('ownerPhone'), ownerPassword: form.get('ownerPassword'),
  ownerPanggilan: form.get('ownerPanggilan'), ownerJabatan: form.get('ownerJabatan'),
});

/** Periksa isian akun pemilik (kolom form: ownerName, ownerEmail, ownerPhone, ownerPassword, …). */
function isianPemilik(input: { name: unknown; email: unknown; phone: unknown; password: unknown; panggilan?: unknown; jabatan?: unknown; gaji?: unknown; tunjangan?: unknown }) {
  const name = String(input.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const email = String(input.email ?? '').trim().toLowerCase();
  const password = String(input.password ?? '');
  if (name.length < 2) throw new GalatKolom('ownerName', 'Nama lengkap pemilik minimal 2 huruf');
  if (!POLA_EMAIL_PEMILIK.test(email)) throw new GalatKolom('ownerEmail', 'Email tidak valid');
  if (db.prepare('SELECT 1 FROM users WHERE lower(email)=?').get(email)) throw new GalatKolom('ownerEmail', `Email ${email} sudah terdaftar — pakai email lain`);
  const phone = normalizePhone(String(input.phone ?? ''));
  if (!phone) throw new GalatKolom('ownerPhone', 'Nomor WhatsApp tidak valid (contoh 0812xxxxxxx)');
  if (password.length < MIN_SANDI_PEMILIK) throw new GalatKolom('ownerPassword', `Kata sandi minimal ${MIN_SANDI_PEMILIK} karakter`);
  const panggilan = String(input.panggilan ?? '').trim().slice(0, 60);
  const jabatan = String(input.jabatan ?? '').trim() || 'Pemilik';
  if (!(JABATAN as readonly string[]).includes(jabatan)) throw new GalatKolom('ownerJabatan', 'Pilih jabatan dari daftar');
  const uang = (v: unknown, kolom: string, label: string) => {
    const t = String(v ?? '').replace(/[^\d]/g, '');
    const n = t ? Number(t) : 0;
    if (!Number.isSafeInteger(n) || n > 10_000_000_000) throw new GalatKolom(kolom, `${label} tidak valid`);
    return n;
  };
  return { name, email, phone, password, panggilan, jabatan, gaji: uang(input.gaji, 'ownerGaji', 'Gaji pokok'), tunjangan: uang(input.tunjangan, 'ownerTunjangan', 'Tunjangan') };
}

const isianPemilikDari = (i: IsianPemilik) => isianPemilik({
  name: i.ownerName, email: i.ownerEmail, phone: i.ownerPhone, password: i.ownerPassword,
  panggilan: i.ownerPanggilan, jabatan: i.ownerJabatan, gaji: i.ownerGaji, tunjangan: i.ownerTunjangan,
});

/**
 * Kata sandi pemilik yang baru dibuat disimpan SEBENTAR di memori (bukan di database — di
 * database hanya hash bcrypt) supaya tombol "Kirim info login ke WhatsApp" bisa mengirim
 * kata sandi yang sama. Setelah kedaluwarsa / server dinyalakan ulang, tombol itu membuat
 * kata sandi baru.
 */
const SANDI_SEMENTARA = new Map<string, { userId: string; sandi: string; sampai: number }>();
const SIMPAN_SANDI_MS = 30 * 60_000;

/**
 * Akun login Pemilik + DATA KARYAWAN yang tertaut ke akun itu. Pemanggil membungkusnya dalam
 * satu transaksi: bila salah satu gagal, semuanya batal. Kata sandi disimpan sebagai hash bcrypt.
 */
function buatAkunPemilik(orgId: string, v: ReturnType<typeof isianPemilik>, aktor: SuperAdmin) {
  const akun = buatPengguna({ organizationId: orgId, name: v.name, email: v.email, password: v.password, role: 'owner', jobTitle: v.jabatan, actorId: `platform:${aktor.id}` });
  db.prepare('UPDATE users SET phone=? WHERE id=?').run(v.phone, akun!.id);
  // Email = akun Pemilik barusan (anggota perusahaan ini) → ditautkan, kata sandinya tidak diubah.
  const { karyawan } = tambahKaryawan(aktorKaryawanPlatform(aktor, orgId), {
    namaLengkap: v.name, namaPanggilan: v.panggilan, email: v.email, noHp: v.phone, jabatan: v.jabatan,
    gaji: v.gaji, tunjangan: v.tunjangan, aksesInvoiceKU: false,
  });
  return { ...akun!, karyawanId: karyawan.id };
}

/**
 * Perusahaan baru BESERTA akun pemiliknya (peran owner, tidak bisa dipilih) dalam SATU
 * transaksi: bila akun gagal dibuat, perusahaannya juga tidak tersimpan.
 */
export function tambahPerusahaanDenganPemilik(aktor: SuperAdmin, input: { name: unknown } & IsianPemilik) {
  const v = isianPemilikDari(input);
  const { org, akun } = writeTx(() => {
    const o = buatPerusahaanKosong(String(input.name || ''), `platform:${aktor.id}`);
    return { org: o, akun: buatAkunPemilik(o.id, v, aktor) };
  });
  SANDI_SEMENTARA.set(org.id, { userId: akun.id, sandi: v.password, sampai: Date.now() + SIMPAN_SANDI_MS });
  auditPlatform(aktor.id, 'perusahaan.tambah', org.id, { nama: org.name, pemilik: akun.email });
  return { org, akun };
}

/** "Tambah akun pemilik" untuk perusahaan lama yang belum punya pemilik. */
export function tambahPemilikPerusahaan(aktor: SuperAdmin, orgId: string, input: IsianPemilik) {
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  if (pemilikPerusahaan(orgId)) throw new Error('Perusahaan ini sudah punya akun pemilik');
  const v = isianPemilikDari(input);
  const akun = writeTx(() => buatAkunPemilik(orgId, v, aktor));
  SANDI_SEMENTARA.set(orgId, { userId: akun.id, sandi: v.password, sampai: Date.now() + SIMPAN_SANDI_MS });
  auditPlatform(aktor.id, 'perusahaan.pemilik', orgId, { nama: org.name, pemilik: akun.email });
  return { org, akun };
}

/**
 * "Ubah peran" di detail perusahaan: HANYA super admin platform (utama & super admin, bukan Owner).
 * Pemilik perusahaan mengubah peran dari menu Pengguna di invoiceku.test. Akun master utama lama tidak
 * bisa diubah dari sini; perusahaan tidak boleh kehilangan Pemilik terakhirnya (lib/db.ts).
 */
export function ubahPeranOlehPlatform(aktor: SuperAdmin, orgId: string, userId: unknown, peran: unknown) {
  wajibUbahData(aktor);
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  const p = String(peran ?? '');
  if (!(PERAN_PILIHAN as readonly string[]).includes(p) && !['noc', 'teknisi'].includes(p)) throw new Error('Pilih peran dari daftar');
  const anggota = getAnggota(String(userId ?? ''), orgId);
  if (!anggota) throw new Error('Pengguna tidak ditemukan di perusahaan ini');
  if (anggota.is_master_utama) throw new Error('Peran akun master utama tidak bisa diubah dari sini');
  if (anggota.dari_owner) throw new Error('Akun ini milik Owner dashboard admin — perannya tidak bisa diubah');
  const hasil = gantiPeranAnggota({ userId: anggota.id, organizationId: orgId, peran: p, pelaku: { oleh: `platform:${aktor.id}`, nama: aktor.name, sumber: 'admin' } });
  if (hasil) {
    auditPlatform(aktor.id, 'perusahaan.peran', orgId, { pengguna: anggota.email, dari: hasil.peran_lama, ke: p });
  }
  return { org, anggota, peranLama: anggota.role as string, peranBaru: p, berubah: Boolean(hasil) };
}

/** Akun pemilik (owner) pertama perusahaan, bila ada. */
export const pemilikPerusahaan = (orgId: string) => db.prepare(
  `SELECT u.id, u.name, u.email, u.phone FROM user_organizations m JOIN users u ON u.id=m.user_id
   WHERE m.organization_id=? AND m.role='owner' AND COALESCE(m.dari_owner,0)=0 ORDER BY m.created_at LIMIT 1`
).get(orgId) as { id: string; name: string; email: string; phone: string | null } | undefined;

/** Kata sandi pemilik masih tersimpan sementara (tombol kirim memakai sandi yang sama)? */
export const sandiPemilikTersedia = (orgId: string) => (SANDI_SEMENTARA.get(orgId)?.sampai ?? 0) > Date.now();

/**
 * Kirim info login pemilik ke WhatsApp-nya lewat gateway server. Memakai kata sandi yang baru
 * dibuat bila masih tersimpan sementara; selain itu kata sandi BARU dibuat (yang lama tidak berlaku).
 */
export async function kirimLoginPemilik(aktor: SuperAdmin, orgId: string) {
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  const p = pemilikPerusahaan(orgId);
  if (!p) throw new Error('Perusahaan ini belum punya akun pemilik');
  if (!p.phone) throw new Error('Akun pemilik belum punya nomor WhatsApp');
  const simpan = SANDI_SEMENTARA.get(orgId);
  const pakaiLama = Boolean(simpan && simpan.sampai > Date.now() && simpan.userId === p.id);
  const sandi = pakaiLama ? simpan!.sandi : randomBytes(9).toString('base64url');
  const hasil = await kirimInfoLogin({ nomor: p.phone, nama: p.name, email: p.email, password: sandi });
  if (hasil.ok && !pakaiLama) {
    writeTx(() => {
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(sandi, 10), p.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(p.id);
    });
  }
  if (hasil.ok) SANDI_SEMENTARA.delete(orgId);
  auditPlatform(aktor.id, 'perusahaan.info-login', orgId, { pemilik: p.email, ok: hasil.ok, sandiBaru: !pakaiLama, hasil: hasil.pesan.slice(0, 200) });
  if (!hasil.ok) throw new Error(`Info login gagal dikirim: ${hasil.pesan}`);
  return { nomor: p.phone, sandiBaru: !pakaiLama, pesan: hasil.pesan };
}

/**
 * Akun Admin master untuk perusahaan yang sudah ada (tombol "Tambah admin perusahaan").
 * Info login dikirim ke nomor HP-nya lewat WhatsApp server. Bukan untuk Owner.
 */
export async function tambahAdminPerusahaan(aktor: SuperAdmin, orgId: string, input: { name: string; email: string; password: string; phone: string }) {
  wajibUbahData(aktor);
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  const telepon = normalizePhone(String(input.phone || ''));
  if (!telepon) throw new GalatKolom('adminPhone', 'Nomor HP tidak valid (contoh 0812xxxxxxx)');
  const akun = writeTx(() => {
    const a = buatPengguna({ organizationId: orgId, name: input.name, email: input.email, password: input.password, role: 'master', actorId: `platform:${aktor.id}` });
    db.prepare('UPDATE users SET phone=? WHERE id=?').run(telepon, a.id);
    return { ...a, phone: telepon };
  });
  auditPlatform(aktor.id, 'perusahaan.admin', orgId, { nama: org.name, admin: akun.email, hp: telepon });
  const kirim = await kirimInfoLogin({ nomor: telepon, nama: akun.name, email: akun.email, password: input.password });
  auditPlatform(aktor.id, 'perusahaan.info-login', orgId, { ok: kirim.ok, hasil: kirim.pesan.slice(0, 200) });
  return { org, akun, kirim };
}

/**
 * "Masuk sebagai perusahaan": sesi aplikasi perusahaan atas nama Admin master pertamanya,
 * ditandai sessions.oleh_super_admin supaya aplikasi menampilkan pita "Kembali ke portal
 * admin" dan sesi ini bisa dibedakan dari login biasa. Sesinya pendek (SESI_JAM).
 * Dicatat di audit platform DAN audit perusahaan itu (siapa, perusahaan mana, kapan).
 */
export function masukSebagaiPerusahaan(aktor: SuperAdmin, orgId: string) {
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  if (org.nonaktif_at) throw new Error(`${org.name} sedang nonaktif — aktifkan dulu untuk bisa masuk`);
  if (adalahOwner(aktor)) return masukDenganAkunSendiri(aktor, org, 'owner');
  const master = db.prepare(
    `SELECT u.id, u.email FROM user_organizations m JOIN users u ON u.id=m.user_id
     WHERE m.organization_id=? AND m.role='master' ORDER BY m.created_at LIMIT 1`
  ).get(orgId) as { id: string; email: string } | undefined;
  if (!master) return masukDenganAkunSendiri(aktor, org, 'master');
  const id = uid('ses');
  const expires = new Date(Date.now() + SESI_JAM * 3600_000).toISOString();
  writeTx(() => {
    db.prepare('INSERT INTO sessions (id,user_id,organization_id,oleh_super_admin,expires_at,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, master.id, orgId, aktor.id, expires, now());
    auditPlatform(aktor.id, 'perusahaan.masuk', orgId, { nama: org.name, sebagai: master.email });
    audit(orgId, 'organization', orgId, 'masuk_super_admin', { superAdmin: aktor.email, sebagai: master.email });
  });
  return { sessionId: id, expires: new Date(expires) };
}

/**
 * Masuk memakai akun invoiceku.test milik super admin itu sendiri:
 *   - Owner → Pemilik ('owner') di perusahaan itu;
 *   - utama / super admin di perusahaan TANPA Admin master → Admin master ('master'), supaya
 *     bisa melengkapi kop & penomoran dan menambah pengguna.
 * Keanggotaannya ditandai dari_owner (dicabut bila peran Owner dilepas); keanggotaan yang
 * sudah ada tidak diubah. Master utama aplikasi tidak perlu keanggotaan.
 */
function masukDenganAkunSendiri(aktor: SuperAdmin, org: any, peran: 'owner' | 'master') {
  const id = uid('ses');
  const expires = new Date(Date.now() + SESI_JAM * 3600_000).toISOString();
  const userId = writeTx(() => {
    const u = pastikanAkunOwner(aktor);
    const masterUtama = (db.prepare('SELECT is_master_utama v FROM users WHERE id=?').get(u) as any)?.v;
    if (!masterUtama && !db.prepare('SELECT 1 FROM user_organizations WHERE user_id=? AND organization_id=?').get(u, org.id)) {
      db.prepare('INSERT INTO user_organizations (user_id,organization_id,role,dari_owner,created_at) VALUES (?,?,?,1,?)').run(u, org.id, peran, now());
    }
    db.prepare('INSERT INTO sessions (id,user_id,organization_id,oleh_super_admin,expires_at,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, u, org.id, aktor.id, expires, now());
    const label = peran === 'owner' ? 'Owner' : 'Admin master';
    auditPlatform(aktor.id, 'perusahaan.masuk', org.id, { nama: org.name, sebagai: `${aktor.email} (${label})` });
    audit(org.id, 'organization', org.id, 'masuk_super_admin', { superAdmin: aktor.email, sebagai: `${label} (akun sendiri)` });
    return u;
  });
  void userId;
  return { sessionId: id, expires: new Date(expires) };
}

/** Dicatat saat super admin menekan "Kembali ke portal admin". */
export function keluarDariPerusahaan(adminId: string, orgId: string) {
  auditPlatform(adminId, 'perusahaan.keluar', orgId, { nama: getOrganization(orgId)?.name });
}

/** Daftar perusahaan TANPA angka keuangan, untuk super admin yang bukan utama. */
export const daftarPerusahaanDasar = () => db.prepare(
  `SELECT o.id, o.name, o.singkatan, o.created_at, o.nonaktif_at, o.perlu_dilengkapi_at, o.dilengkapi_at,
     (SELECT u.name||' · '||u.email||COALESCE(' · '||u.phone,'') FROM user_organizations m JOIN users u ON u.id=m.user_id
        WHERE m.organization_id=o.id AND m.role='master' ORDER BY m.created_at LIMIT 1) admin_utama,
     (SELECT count(*) FROM user_organizations m WHERE m.organization_id=o.id) jumlah_pengguna
   FROM organizations o ORDER BY o.created_at`
).all() as any[];

/** Perusahaan nonaktif tidak bisa dibuka penggunanya; datanya tetap utuh. */
export function setPerusahaanAktif(aktor: SuperAdmin, orgId: string, aktif: boolean) {
  wajibUbahData(aktor);
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  db.prepare('UPDATE organizations SET nonaktif_at=? WHERE id=?').run(aktif ? null : now(), orgId);
  auditPlatform(aktor.id, aktif ? 'perusahaan.aktifkan' : 'perusahaan.nonaktifkan', orgId, { nama: org.name });
  return getOrganization(orgId);
}

/* ---------- monitoring ---------- */

const bulanIni = () => isoDay().slice(0, 7);

/**
 * Satu baris per perusahaan. Syarat tiap angka sama dengan aplikasi perusahaan:
 *   piutang          = kartu "Total invoice" beranda (sisa invoice belum lunas, bukan batal)
 *   invoice_terbuka  = "N invoice masih terbuka" di beranda
 *   diterima_bulan   = kartu "Diterima bulan ini" beranda
 *   jumlah_invoice   = invoice tidak terhapus dan tidak batal (arsip ikut dihitung, seperti Laporan)
 *   saldo            = saldo terakhir tiap rekening menurut mutasi Moota, dijumlahkan
 */
export function monitoringPerusahaan(aktor: SuperAdmin) {
  wajibUtama(aktor);
  return hitungMonitoring();
}

function hitungMonitoring() {
  const bulan = bulanIni();
  return db.prepare(
    `SELECT o.id, o.name, o.singkatan, o.created_at, o.nonaktif_at, o.invoice_prefix, o.perlu_dilengkapi_at, o.dilengkapi_at,
       (SELECT u.name||' · '||u.email||COALESCE(' · '||u.phone,'') FROM user_organizations m JOIN users u ON u.id=m.user_id
          WHERE m.organization_id=o.id AND m.role='master' ORDER BY m.created_at LIMIT 1) admin_utama,
       (SELECT count(*) FROM user_organizations m WHERE m.organization_id=o.id) jumlah_pengguna,
       (SELECT count(*) FROM invoices i WHERE i.organization_id=o.id AND i.deleted_at IS NULL AND i.status<>'cancelled') jumlah_invoice,
       (SELECT COALESCE(SUM(total),0) FROM invoices i WHERE i.organization_id=o.id AND i.deleted_at IS NULL AND i.status<>'cancelled') nilai_invoice,
       (SELECT COALESCE(SUM(balance),0) FROM invoices i WHERE i.organization_id=o.id AND i.deleted_at IS NULL AND i.status<>'cancelled' AND i.balance>0) piutang,
       (SELECT count(*) FROM invoices i WHERE i.organization_id=o.id AND i.deleted_at IS NULL AND i.status IN ('sent','partial','overdue') AND i.balance>0) invoice_terbuka,
       (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.organization_id=o.id AND p.deleted_at IS NULL AND p.status='terverifikasi' AND strftime('%Y-%m',p.paid_at,'localtime')=?) diterima_bulan,
       (SELECT count(*) FROM bank_accounts b WHERE b.organization_id=o.id AND b.deleted_at IS NULL) jumlah_rekening,
       (SELECT COALESCE(SUM(x.saldo),0) FROM (
          SELECT (SELECT m.balance FROM bank_mutations m WHERE m.bank_account_id=b.id AND m.balance IS NOT NULL
                  ORDER BY m.received_at DESC, COALESCE(m.mutation_at,m.received_at) DESC LIMIT 1) saldo
          FROM bank_accounts b WHERE b.organization_id=o.id AND b.deleted_at IS NULL) x) saldo,
       (SELECT count(*) FROM bank_accounts b WHERE b.organization_id=o.id AND b.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM bank_mutations m WHERE m.bank_account_id=b.id AND m.balance IS NOT NULL)) rekening_bersaldo
     FROM organizations o ORDER BY o.created_at`
  ).all(bulan) as any[];
}

/**
 * Hanya TOTAL seluruh platform (tanpa rincian per perusahaan) — boleh dilihat semua super
 * admin di kartu beranda. Rincian per perusahaan tetap lewat monitoringPerusahaan (utama).
 */
export function totalPlatform() {
  const baris = hitungMonitoring();
  const jumlah = (k: string) => baris.reduce((n, r) => n + Number(r[k] || 0), 0);
  return {
    jumlahPerusahaan: baris.length,
    perusahaanAktif: baris.filter((r) => !r.nonaktif_at).length,
    jumlahInvoice: jumlah('jumlah_invoice'),
    nilaiInvoice: jumlah('nilai_invoice'),
    piutang: jumlah('piutang'),
    invoiceTerbuka: jumlah('invoice_terbuka'),
    diterimaBulan: jumlah('diterima_bulan'),
    saldo: jumlah('saldo'),
    jumlahRekening: jumlah('jumlah_rekening'),
    jumlahPengguna: jumlah('jumlah_pengguna'),
  };
}

/** Agregat untuk beranda /admin: penjumlahan baris monitoring, jadi selalu konsisten dengannya. */
export function ringkasanPlatform(aktor: SuperAdmin) {
  const baris = monitoringPerusahaan(aktor);
  const jumlah = (k: string) => baris.reduce((n, r) => n + Number(r[k] || 0), 0);
  return {
    jumlahPerusahaan: baris.length,
    perusahaanAktif: baris.filter((r) => !r.nonaktif_at).length,
    jumlahInvoice: jumlah('jumlah_invoice'),
    nilaiInvoice: jumlah('nilai_invoice'),
    piutang: jumlah('piutang'),
    invoiceTerbuka: jumlah('invoice_terbuka'),
    diterimaBulan: jumlah('diterima_bulan'),
    saldo: jumlah('saldo'),
    jumlahPengguna: jumlah('jumlah_pengguna'),
    baris,
  };
}

/** Semua rekening dari seluruh perusahaan beserta saldo dan mutasi terakhirnya (semua super admin). */
/** Semua rekening. Rekening NONAKTIF hanya terlihat oleh super admin utama. */
export const semuaRekening = (aktor: SuperAdmin) => (db.prepare(
  `SELECT b.id, b.bank_name, b.account_number, b.account_holder, b.active, b.moota_bank_id,
          o.id org_id, o.name org_name, o.nonaktif_at,
          (SELECT m.balance FROM bank_mutations m WHERE m.bank_account_id=b.id AND m.balance IS NOT NULL
             ORDER BY m.received_at DESC, COALESCE(m.mutation_at,m.received_at) DESC LIMIT 1) saldo,
          (SELECT COALESCE(m.mutation_at,m.received_at) FROM bank_mutations m WHERE m.bank_account_id=b.id
             ORDER BY m.received_at DESC LIMIT 1) mutasi_terakhir,
          (SELECT count(*) FROM bank_mutations m WHERE m.bank_account_id=b.id) jumlah_mutasi
   FROM bank_accounts b JOIN organizations o ON o.id=b.organization_id
   WHERE b.deleted_at IS NULL AND (? = 1 OR b.active = 1) ORDER BY o.created_at, b.created_at`
).all(aktor.utama ? 1 : 0) as any[]);

/** Mutasi terbaru gabungan semua perusahaan (semua super admin, halaman Semua rekening). */
export const mutasiTerbaruSemua = (aktor: SuperAdmin, limit = 50, org: string | null = null) => (db.prepare(
  `SELECT m.id, m.type, m.amount, m.balance, m.description, m.mutation_at, m.received_at, m.nomor_rekening,
          o.name org_name, b.bank_name, b.account_number
   FROM bank_mutations m JOIN organizations o ON o.id=m.organization_id
   LEFT JOIN bank_accounts b ON b.id=m.bank_account_id
   WHERE (? IS NULL OR m.organization_id=?) AND (? = 1 OR b.id IS NULL OR b.active = 1)
   ORDER BY m.received_at DESC LIMIT ?`
).all(org, org, aktor.utama ? 1 : 0, limit) as any[]);

/**
 * Mutasi SATU perusahaan pada rentang tanggal [dari, sampai] (YYYY-MM-DD, inklusif) — disaring
 * di SQL dengan id perusahaan. Tanggal = tanggal mutasi dari bank, atau waktu diterima bila kosong.
 * Mengembalikan baris (terbaru dulu, maks. `limit`) + ringkasan periode dari SELURUH baris
 * periode itu (tidak terpotong limit).
 */
export function mutasiPerusahaanPeriode(aktor: SuperAdmin, org: string, dari: string, sampai: string, limit = 1000) {
  const syarat = `m.organization_id=@org AND substr(COALESCE(m.mutation_at, m.received_at),1,10) BETWEEN @dari AND @sampai
    AND (@utama = 1 OR b.id IS NULL OR b.active = 1)`;
  const p = { org, dari, sampai, utama: aktor.utama ? 1 : 0 };
  const baris = db.prepare(
    `SELECT m.id, m.type, m.amount, m.balance, m.description, m.mutation_at, m.received_at, m.nomor_rekening, b.bank_name, b.account_number
     FROM bank_mutations m LEFT JOIN bank_accounts b ON b.id=m.bank_account_id
     WHERE ${syarat} ORDER BY COALESCE(m.mutation_at, m.received_at) DESC, m.received_at DESC LIMIT @limit`
  ).all({ ...p, limit }) as any[];
  const r = db.prepare(
    `SELECT count(*) jumlah, COALESCE(SUM(CASE WHEN m.type='CR' THEN m.amount END),0) masuk,
            COALESCE(SUM(CASE WHEN m.type<>'CR' THEN m.amount END),0) keluar
     FROM bank_mutations m LEFT JOIN bank_accounts b ON b.id=m.bank_account_id WHERE ${syarat}`
  ).get(p) as { jumlah: number; masuk: number; keluar: number };
  return { baris, ringkasan: r };
}

/**
 * Detail satu perusahaan. Angka keuangan (ringkasan, saldo rekening) hanya diisi untuk
 * super admin utama; yang lain menerima null dan daftar rekening tanpa saldo.
 */
export function detailPerusahaan(orgId: string, aktor: SuperAdmin) {
  const org = getOrganization(orgId);
  if (!org) return null;
  const keuangan = Boolean(aktor.utama);
  const ringkas = keuangan ? monitoringPerusahaan(aktor).find((r) => r.id === orgId) : null;
  const pengguna = db.prepare(
    `SELECT u.id, u.name, u.email, u.phone, u.job_title, u.is_master_utama, m.role, m.created_at, COALESCE(m.dari_owner,0) dari_owner
     FROM user_organizations m JOIN users u ON u.id=m.user_id WHERE m.organization_id=?
     ORDER BY CASE m.role WHEN 'master' THEN 0 WHEN 'owner' THEN 1 ELSE 2 END, u.name`
  ).all(orgId) as any[];
  const rekening = keuangan
    ? semuaRekening(aktor).filter((r) => r.org_id === orgId)
    : db.prepare('SELECT id, bank_name, account_number, account_holder, active FROM bank_accounts WHERE organization_id=? AND deleted_at IS NULL AND active=1 ORDER BY created_at').all(orgId) as any[];
  const jumlahPelanggan = (db.prepare('SELECT count(*) c FROM customers WHERE organization_id=? AND deleted_at IS NULL').get(orgId) as any).c;
  return { org, ringkas, pengguna, rekening, jumlahPelanggan, keuangan };
}

export const auditPlatformTerbaru = (limit = 20) => db.prepare(
  `SELECT l.*, a.name admin_name FROM platform_audit l LEFT JOIN platform_admins a ON a.id=l.admin_id
   ORDER BY l.created_at DESC LIMIT ?`
).all(limit) as any[];

/* ---------- karyawan & absensi seluruh perusahaan ---------- */

/**
 * Aktor untuk modul karyawan (src/lib/karyawan.ts) atas nama SUPER ADMIN mana pun di satu
 * perusahaan: berhak seperti master utama di perusahaan itu (boleh memberi peran Pemilik /
 * Admin invoiceku.test). Jejaknya tercatat sebagai `platform:<id super admin>` di audit perusahaan,
 * dan pemanggil juga mencatat auditPlatform.
 */
export function aktorKaryawanPlatform(aktor: SuperAdmin, orgId: string) {
  if (!aktor?.active) throw new Error('Sesi super admin tidak berlaku');
  if (!orgId) throw new GalatKolom('org', 'Pilih perusahaan');
  const org = getOrganization(orgId);
  if (!org) throw new GalatKolom('org', 'Perusahaan tidak ditemukan');
  return { id: `platform:${aktor.id}`, organization_id: orgId, role: 'master', is_master_utama: 1, namaPerusahaan: org.name as string };
}

/** Daftar perusahaan (id, nama) untuk pilihan di form portal. */
/** `pendek` = singkatan perusahaan bila diisi (untuk dropdown yang sempit), selain itu nama lengkap. */
export const pilihanPerusahaan = () => db.prepare("SELECT id, name, COALESCE(NULLIF(trim(singkatan),''), name) pendek, nonaktif_at FROM organizations ORDER BY name COLLATE NOCASE").all() as { id: string; name: string; pendek: string; nonaktif_at: string | null }[];

/* ---------- hapus data dari dashboard admin ---------- */

/** Invoice sebuah perusahaan untuk daftar hapus di dashboard admin (terbaru dulu). */
export const invoicePerusahaan = (orgId: string, cari = '', limit = 50) => db.prepare(
  `SELECT i.id, i.number, i.status, i.total, i.issue_date, i.deleted_at, c.name customer_name
   FROM invoices i JOIN customers c ON c.id=i.customer_id
   WHERE i.organization_id=? AND (? = '' OR lower(i.number || ' ' || c.name) LIKE ?)
   ORDER BY i.created_at DESC LIMIT ?`
).all(orgId, cari, `%${cari.toLowerCase()}%`, limit) as any[];

/** Pelanggan sebuah perusahaan + jumlah dokumennya (pelanggan berdokumen tidak bisa dihapus). */
export const pelangganPerusahaan = (orgId: string, cari = '', limit = 50) => db.prepare(
  `SELECT c.id, c.name, c.email, c.phone,
     (SELECT count(*) FROM invoices i WHERE i.customer_id=c.id) + (SELECT count(*) FROM quotes q WHERE q.customer_id=c.id)
     + (SELECT count(*) FROM payments p WHERE p.customer_id=c.id) dokumen
   FROM customers c WHERE c.organization_id=? AND (? = '' OR lower(c.name) LIKE ?)
   ORDER BY c.name COLLATE NOCASE LIMIT ?`
).all(orgId, cari, `%${cari.toLowerCase()}%`, limit) as any[];

/**
 * Menghapus PERMANEN satu perusahaan beserta SELURUH datanya (invoice, kwitansi, pelanggan,
 * karyawan, absensi, izin, mutasi, rekening, audit). Semua super admin boleh; konfirmasinya
 * nama perusahaan diketik persis.
 *
 * Sebelum menghapus, salinan database utuh disimpan di data/arsip/ (seperti snapshot
 * pra-migrasi) — satu-satunya jalan pulang bila salah hapus. Akun pengguna yang hanya
 * terdaftar di perusahaan ini ikut dihapus; akun yang juga dipakai di perusahaan lain
 * (atau master utama / Owner) dipindahkan ke perusahaan lain. Perusahaan terakhir tidak
 * bisa dihapus.
 */
export function hapusPerusahaanPermanen(aktor: SuperAdmin, orgId: string, konfirmasi: string) {
  wajibUbahData(aktor);
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  if (String(konfirmasi || '').trim() !== String(org.name).trim()) {
    throw new GalatKolom('konfirmasi', 'Nama perusahaan yang diketik tidak sama persis — tidak dihapus');
  }
  const lain = db.prepare('SELECT id FROM organizations WHERE id<>? ORDER BY created_at LIMIT 1').get(orgId) as any;
  if (!lain) throw new Error('Perusahaan terakhir tidak bisa dihapus');

  // Salinan pengaman.
  const folder = join(dirname(databasePath), 'arsip');
  mkdirSync(folder, { recursive: true });
  const salinan = join(folder, `sebelum-hapus-perusahaan-${orgId}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  writeFileSync(salinan, db.serialize());

  const lampiran: string[] = [];
  const dokumen: (string | null)[] = [];
  const ringkas = writeTx(() => {
    const hitung = (t: string) => (db.prepare(`SELECT count(*) c FROM ${t} WHERE organization_id=?`).get(orgId) as any).c;
    const jumlah = { invoice: hitung('invoices'), pelanggan: hitung('customers'), karyawan: hitung('karyawan') };
    const run = (sql: string, ...a: unknown[]) => db.prepare(sql).run(...a);
    const dari = (t: string) => `(SELECT id FROM ${t} WHERE organization_id=?)`;
    run(`DELETE FROM credit_applications WHERE invoice_id IN ${dari('invoices')} OR credit_id IN ${dari('credits')}`, orgId, orgId);
    run(`DELETE FROM payment_allocations WHERE payment_id IN ${dari('payments')} OR invoice_id IN ${dari('invoices')}`, orgId, orgId);
    run(`DELETE FROM notification_jobs WHERE invoice_id IN ${dari('invoices')}`, orgId);
    run(`DELETE FROM invoice_items WHERE invoice_id IN ${dari('invoices')}`, orgId);
    run(`DELETE FROM quote_items WHERE quote_id IN ${dari('quotes')}`, orgId);
    run(`DELETE FROM recurring_items WHERE template_id IN ${dari('recurring_templates')}`, orgId);
    run(`DELETE FROM contacts WHERE customer_id IN ${dari('customers')}`, orgId);
    for (const r of db.prepare('SELECT lampiran_berkas f FROM izin WHERE organization_id=? AND lampiran_berkas IS NOT NULL').all(orgId) as any[]) lampiran.push(r.f);
    for (const r of db.prepare('SELECT ktp_berkas, npwp_berkas FROM karyawan WHERE organization_id=?').all(orgId) as any[]) dokumen.push(r.ktp_berkas, r.npwp_berkas);
    // Tabel ber-organization_id, anak dulu baru induk.
    for (const t of ['payment_intents', 'bank_mutations', 'credits', 'payments', 'invoices', 'quotes', 'recurring_templates', 'products', 'customers',
      'tugas_update', 'tugas', 'pinjaman', 'izin', 'aktivitas_tugas', 'bonus_aktivitas_hari', 'bonus_aktivitas_log', 'aktivitas', 'absen_pengajuan', 'absensi', 'pengumuman', 'kantor_lokasi', 'karyawan', 'divisi', 'document_counters', 'bank_accounts', 'audit_events']) {
      run(`DELETE FROM ${t} WHERE organization_id=?`, orgId);
    }
    // Tabel lain yang punya organization_id (bila ada tambahan di masa depan).
    const sudah = new Set(['organizations', 'users', 'sessions', 'user_organizations']);
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]) {
      if (sudah.has(name)) continue;
      const kolom = (db.prepare(`PRAGMA table_info(${name})`).all() as any[]).some((c) => c.name === 'organization_id');
      if (kolom) run(`DELETE FROM ${name} WHERE organization_id=?`, orgId);
    }
    // Akun pengguna.
    run('DELETE FROM user_organizations WHERE organization_id=?', orgId);
    run('UPDATE sessions SET organization_id=NULL WHERE organization_id=?', orgId);
    let akunDihapus = 0;
    for (const u of db.prepare('SELECT id, is_master_utama FROM users WHERE organization_id=?').all(orgId) as any[]) {
      const pindah = (db.prepare('SELECT organization_id o FROM user_organizations WHERE user_id=? LIMIT 1').get(u.id) as any)?.o
        || (db.prepare('SELECT organization_id o FROM karyawan WHERE user_id=? LIMIT 1').get(u.id) as any)?.o
        || (u.is_master_utama || db.prepare('SELECT 1 FROM platform_admins WHERE user_id=?').get(u.id) ? lain.id : null);
      if (pindah) run('UPDATE users SET organization_id=? WHERE id=?', pindah, u.id);
      else { run('DELETE FROM sessions WHERE user_id=?', u.id); run('DELETE FROM users WHERE id=?', u.id); akunDihapus++; }
    }
    run('DELETE FROM organizations WHERE id=?', orgId);
    return { ...jumlah, akunDihapus };
  });
  for (const f of lampiran) { try { unlinkSync(join(dirname(databasePath), 'lampiran', f)); } catch { /* sudah tidak ada */ } }
  hapusBerkasDokumen(dokumen);
  auditPlatform(aktor.id, 'perusahaan.hapus', orgId, { nama: org.name, ...ringkas, salinan: salinan.split(/[\/]/).pop() });
  return { nama: org.name as string, ...ringkas };
}

/* ---------- peran terbatas (v52): Pengelola API ---------- */

/** Cabut semua kunci API aktif buatan akun ini (opsional: hanya yang di luar `sisakan`). Mengembalikan jumlahnya. */
function cabutKunciBuatan(adminId: string, aktorId: string, oleh: string, sisakan?: string[]) {
  const aktif = db.prepare(`SELECT k.id, k.nama, k.organization_id, COALESCE(o.name, 'Semua perusahaan') perusahaan FROM api_key k
    LEFT JOIN organizations o ON o.id=k.organization_id WHERE k.dibuat_oleh=? AND k.dicabut_at IS NULL`).all(adminId) as { id: string; nama: string; organization_id: string | null; perusahaan: string }[];
  const kena = aktif.filter((k) => !sisakan || !k.organization_id || !sisakan.includes(k.organization_id));
  const cabut = db.prepare('UPDATE api_key SET dicabut_at=?, dicabut_oleh=? WHERE id=?');
  for (const k of kena) {
    cabut.run(now(), oleh, k.id);
    catatPlatform(aktorId, 'api_key.cabut', k.organization_id, { nama: k.nama, cakupan: k.perusahaan, otomatis: true, alasan: sisakan ? 'di luar cakupan baru akun pembuatnya' : 'akun pembuatnya dinonaktifkan' });
  }
  return kena.length;
}

const POLA_NAMA_PENGGUNA = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export const MIN_SANDI_TERBATAS = 10;

/** Aturan kata sandi akun peran terbatas: min. 10 karakter, ada huruf dan angka. */
function cekSandiTerbatas(sandi: string, kolom = 'password') {
  if (sandi.length < MIN_SANDI_TERBATAS) throw new GalatKolom(kolom, `Kata sandi minimal ${MIN_SANDI_TERBATAS} karakter`);
  if (!/[A-Za-z]/.test(sandi) || !/\d/.test(sandi)) throw new GalatKolom(kolom, 'Kata sandi harus memuat huruf dan angka');
}

/**
 * Akun peran terbatas (mis. Pengelola API) — HANYA super admin utama. Login memakai nama pengguna;
 * email opsional (bila kosong, kolom email diisi nama pengguna — tanpa '@', jadi tidak bisa
 * bertabrakan dengan email sungguhan). Selalu wajib ganti kata sandi saat login pertama.
 * Cakupan perusahaan dimulai KOSONG; ditetapkan terpisah lewat setCakupanAkun.
 */
export function tambahAkunTerbatas(aktor: SuperAdmin, input: { name: unknown; namaPengguna: unknown; email?: unknown; password: unknown; peran: unknown }) {
  if (!bolehKelolaAdmin(aktor)) throw new Error('Hanya super admin utama yang bisa menambah akun');
  const peran = peranTerbatas(String(input.peran ?? ''));
  if (!peran) throw new GalatKolom('peran', 'Pilih peran dari daftar');
  const name = String(input.name ?? '').trim().slice(0, 120);
  if (name.length < 2) throw new GalatKolom('name', 'Nama minimal 2 karakter');
  const namaPengguna = String(input.namaPengguna ?? '').trim().toLowerCase();
  if (!POLA_NAMA_PENGGUNA.test(namaPengguna)) throw new GalatKolom('nama_pengguna', 'Nama pengguna 3–32 karakter: huruf kecil, angka, titik, garis bawah, atau tanda hubung');
  const emailIsi = String(input.email ?? '').trim().toLowerCase();
  if (emailIsi && !POLA_EMAIL.test(emailIsi)) throw new GalatKolom('email', 'Email tidak valid');
  const password = String(input.password ?? '');
  cekSandiTerbatas(password);
  const email = emailIsi || namaPengguna;
  if (db.prepare('SELECT 1 FROM platform_admins WHERE lower(nama_pengguna)=? OR lower(email)=?').get(namaPengguna, namaPengguna)) throw new GalatKolom('nama_pengguna', `Nama pengguna ${namaPengguna} sudah dipakai`);
  if (db.prepare('SELECT 1 FROM platform_admins WHERE lower(email)=?').get(email)) throw new GalatKolom('email', `Email ${email} sudah terdaftar`);
  const id = uid('sa');
  db.prepare(`INSERT INTO platform_admins (id,name,email,password_hash,utama,active,peran,created_by,created_at,nama_pengguna,wajib_ganti_sandi)
    VALUES (?,?,?,?,0,1,?,?,?,?,1)`).run(id, name, email, bcrypt.hashSync(password, 10), peran.kode, aktor.id, now(), namaPengguna);
  auditPlatform(aktor.id, 'admin.tambah', id, { nama_pengguna: namaPengguna, peran: peran.label });
  return getSuperAdmin(id)!;
}

/**
 * Menetapkan cakupan perusahaan akun ber-cakupan — HANYA super admin utama, tidak untuk akun sendiri.
 * Dipersempit: kunci API buatan akun itu yang berada di luar cakupan baru langsung dicabut.
 */
export function setCakupanAkun(aktor: SuperAdmin, id: string, orgIds: unknown[]) {
  if (!bolehKelolaAdmin(aktor)) throw new Error('Hanya super admin utama yang bisa mengubah cakupan');
  if (id === aktor.id) throw new Error('Cakupan akun sendiri tidak bisa diubah');
  const target = getSuperAdmin(id);
  if (!target) throw new Error('Akun tidak ditemukan');
  if (!akunTerbatas(target)?.pakaiCakupan) throw new Error('Akun ini tidak memakai cakupan perusahaan');
  const sah = new Set((db.prepare('SELECT id FROM organizations').pluck().all() as string[]));
  const baru = [...new Set(orgIds.map((v) => String(v ?? '').trim()).filter(Boolean))];
  for (const o of baru) if (!sah.has(o)) throw new Error('Perusahaan tidak ditemukan');
  let dicabut = 0;
  const lama = db.prepare('SELECT organization_id FROM platform_admin_cakupan WHERE admin_id=?').pluck().all(id) as string[];
  writeTx(() => {
    db.prepare('DELETE FROM platform_admin_cakupan WHERE admin_id=?').run(id);
    const isi = db.prepare('INSERT INTO platform_admin_cakupan (admin_id,organization_id,ditetapkan_oleh,created_at) VALUES (?,?,?,?)');
    for (const o of baru) isi.run(id, o, aktor.id, now());
    dicabut = cabutKunciBuatan(id, aktor.id, `sistem:cakupan:${aktor.id}`, baru);
  });
  auditPlatform(aktor.id, 'admin.cakupan', id, { akun: target.nama_pengguna || target.email, dari: lama, ke: baru, kunci_dicabut: dicabut });
  return { target, jumlah: baru.length, dicabut };
}

/** Mengganti kata sandi sendiri (semua akun platform). Menghapus tanda wajib ganti & sesi lain. */
export function gantiSandiSendiri(aktor: SuperAdmin, input: { lama: unknown; baru: unknown; ulang: unknown }, sesiTokenSekarang: string | null) {
  const baris = db.prepare('SELECT password_hash FROM platform_admins WHERE id=? AND active=1').get(aktor.id) as any;
  if (!baris) throw new Error('Akun tidak ditemukan');
  const lama = String(input.lama ?? ''), baru = String(input.baru ?? ''), ulang = String(input.ulang ?? '');
  if (!bcrypt.compareSync(lama, baris.password_hash)) throw new GalatKolom('lama', 'Kata sandi saat ini salah');
  if (akunTerbatas(aktor)) cekSandiTerbatas(baru, 'baru');
  else if (baru.length < 8) throw new GalatKolom('baru', 'Kata sandi minimal 8 karakter');
  if (baru !== ulang) throw new GalatKolom('ulang', 'Ulangi kata sandi baru dengan sama persis');
  if (bcrypt.compareSync(baru, baris.password_hash)) throw new GalatKolom('baru', 'Kata sandi baru tidak boleh sama dengan yang lama');
  writeTx(() => {
    db.prepare('UPDATE platform_admins SET password_hash=?, wajib_ganti_sandi=0, sandi_diganti_at=? WHERE id=?').run(bcrypt.hashSync(baru, 10), now(), aktor.id);
    db.prepare('DELETE FROM platform_sessions WHERE admin_id=? AND id<>?').run(aktor.id, sesiTokenSekarang ? hashToken(sesiTokenSekarang) : '');
  });
  auditPlatform(aktor.id, 'sandi.ganti', aktor.id, {});
}

/** Pilihan peran terbatas untuk halaman Super admin (dari tabel platform_peran). */
export const pilihanPeranTerbatas = () => daftarPeranTerbatas().map((p) => ({ kode: p.kode, label: p.label, keterangan: p.keterangan }));
