import './env';
import { createHash, randomBytes } from 'node:crypto';
import { db, writeTx } from './sqlite';
import { akunTerbatas } from './peranPlatform';
import { now, createSession } from './db';
import { buatSesiSuperAdmin, auditPlatform } from './platform';
import { alamatPortal } from './portal';
import { hanyaPortalKaryawan } from './karyawan';
import { sessionCookie } from './auth';
import { cookieSesiAdmin } from './adminAuth';

/**
 * PINDAH PERMUKAAN tanpa keluar: invoiceku.test ⇄ staff.invoiceku.test ⇄ invoiceku.test/admin.
 *
 * Hak pindah adalah DATA (tabel akses_permukaan, diatur di /admin/akses), bukan email di kode.
 * Satu baris menautkan akun invoiceku.test (user_id) dengan akun portal platform (platform_admin_id)
 * dan menyebut permukaan mana saja yang boleh dibuka. Pemindah TIDAK memberi hak baru: di tiap
 * permukaan berlaku hak akun itu sendiri (peran di perusahaan / peran di /admin).
 *
 * Sesi tetap per host (cookie host-only): pindah antar-host memakai token sekali-pakai 60 detik
 * yang hanya disimpan sebagai hash SHA-256. Host tujuan menukar token itu dengan sesi barunya.
 */
export type Permukaan = 'invoiceku' | 'staff' | 'admin';
export const LABEL_PERMUKAAN: Record<Permukaan, string> = { invoiceku: 'InvoiceKU (aplikasi perusahaan)', staff: 'Staff (portal karyawan)', admin: 'Admin platform' };

export type AksesPermukaan = {
  user_id: string; platform_admin_id: string | null;
  boleh_invoiceku: number; boleh_staff: number; boleh_admin: number;
};

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export const aksesDariUser = (userId: string | null | undefined) =>
  userId ? (db.prepare('SELECT * FROM akses_permukaan WHERE user_id=?').get(userId) as AksesPermukaan | undefined) : undefined;
export const aksesDariAdmin = (adminId: string | null | undefined) =>
  adminId ? (db.prepare('SELECT * FROM akses_permukaan WHERE platform_admin_id=?').get(adminId) as AksesPermukaan | undefined) : undefined;

const adminAktif = (id: string | null) =>
  Boolean(id && db.prepare('SELECT 1 FROM platform_admins WHERE id=? AND active=1').get(id));

/** Permukaan yang boleh dituju (selain yang sedang dibuka). */
export function tujuanTersedia(a: AksesPermukaan | undefined, kecuali?: Permukaan): Permukaan[] {
  if (!a) return [];
  const hasil: Permukaan[] = [];
  // Akun yang hanya boleh memakai portal karyawan memang tidak bisa memakai invoiceku.test — tidak ditawarkan.
  if (a.boleh_invoiceku && !hanyaPortalKaryawan(a.user_id)) hasil.push('invoiceku');
  if (a.boleh_staff) hasil.push('staff');
  if (a.boleh_admin && adminAktif(a.platform_admin_id)) hasil.push('admin');
  return hasil.filter((p) => p !== kecuali);
}

export const tujuanSah = (v: unknown): v is Permukaan => v === 'invoiceku' || v === 'staff' || v === 'admin';

/** Alamat penukar token di host tujuan. */
export function alamatTerima(tujuan: Permukaan, token: string) {
  const t = encodeURIComponent(token);
  if (tujuan === 'staff') return `${alamatPortal('staff').replace(/\/$/, '')}/api/permukaan/terima?t=${t}`;
  const asal = alamatPortal(null).replace(/\/$/, '');
  return tujuan === 'admin' ? `${asal}/admin/api/permukaan/terima?t=${t}` : `${asal}/api/permukaan/terima?t=${t}`;
}

/** Buat token pindah untuk akses ini. Melempar galat bila tujuan tidak diizinkan. */
export function buatTokenPindah(a: AksesPermukaan | undefined, tujuan: unknown, dari: Permukaan): string {
  if (!tujuanSah(tujuan) || !tujuanTersedia(a, dari).includes(tujuan)) throw new AksesPermukaanDitolak('Akun ini tidak diizinkan membuka permukaan itu');
  const token = randomBytes(32).toString('base64url');
  const waktu = now();
  writeTx(() => {
    db.prepare('DELETE FROM permukaan_token WHERE expires_at<? OR dipakai_at IS NOT NULL').run(waktu);
    db.prepare('INSERT INTO permukaan_token (token_hash,user_id,tujuan,expires_at,created_at) VALUES (?,?,?,?,?)')
      .run(hash(token), a!.user_id, tujuan, new Date(Date.now() + 60_000).toISOString(), waktu);
  });
  return token;
}

/**
 * Tukar token di host tujuan: sekali pakai (ditandai atomik), belum kedaluwarsa, tujuannya cocok,
 * dan hak aksesnya masih berlaku SAAT INI (bisa saja dicabut dalam 60 detik itu).
 */
export function pakaiToken(token: string | null, tujuan: Permukaan): AksesPermukaan | null {
  if (!token || token.length > 100) return null;
  const h = hash(token);
  const waktu = now();
  const baris = writeTx(() => {
    const r = db.prepare('SELECT user_id FROM permukaan_token WHERE token_hash=? AND tujuan=? AND dipakai_at IS NULL AND expires_at>?').get(h, tujuan, waktu) as { user_id: string } | undefined;
    if (!r) return null;
    db.prepare('UPDATE permukaan_token SET dipakai_at=? WHERE token_hash=?').run(waktu, h);
    return r;
  });
  if (!baris) return null;
  const a = aksesDariUser(baris.user_id);
  return a && tujuanTersedia(a).includes(tujuan) ? a : null;
}

/** Sesi baru di host tujuan. invoiceku/staff → sesi aplikasi (invoiceku_session); admin → sesi platform. */
export function sesiTujuan(a: AksesPermukaan, tujuan: Permukaan) {
  if (tujuan === 'admin') {
    const s = buatSesiSuperAdmin(a.platform_admin_id!);
    auditPlatform(a.platform_admin_id!, 'pindah_permukaan', null, { dari: 'invoiceku/staff' });
    return { jenis: 'admin' as const, token: s.token, expires: s.expires };
  }
  const s = createSession(a.user_id);
  return { jenis: 'app' as const, token: s.id, expires: s.expires };
}

export class AksesPermukaanDitolak extends Error {}

/* ---------- pengaturan (portal platform) ---------- */

export type BarisAkses = AksesPermukaan & { nama: string; email: string; admin_nama: string | null; admin_email: string | null; diubah_at: string | null };
export const daftarAkses = () => db.prepare(
  `SELECT a.*, u.name nama, u.email, p.name admin_nama, p.email admin_email FROM akses_permukaan a
   JOIN users u ON u.id=a.user_id LEFT JOIN platform_admins p ON p.id=a.platform_admin_id ORDER BY u.name COLLATE NOCASE`
).all() as BarisAkses[];

/** Simpan akses: akun invoiceku.test (email) + akun portal platform (email, opsional) + permukaan. */
export function simpanAkses(oleh: string, input: { email: unknown; adminEmail: unknown; invoiceku: unknown; staff: unknown; admin: unknown }) {
  const email = String(input.email ?? '').trim().toLowerCase();
  const u = db.prepare('SELECT id, name FROM users WHERE lower(email)=?').get(email) as { id: string; name: string } | undefined;
  if (!u) throw new Error(`Tidak ada akun invoiceku.test dengan email ${email || '(kosong)'}`);
  const adminEmail = String(input.adminEmail ?? '').trim().toLowerCase();
  let adminId: string | null = null;
  if (adminEmail) {
    const pa = db.prepare('SELECT id, utama, peran FROM platform_admins WHERE lower(email)=? AND active=1').get(adminEmail) as { id: string; utama: number; peran: string } | undefined;
    if (!pa) throw new Error(`Tidak ada akun portal platform aktif dengan email ${adminEmail}`);
    // Akun peran terbatas (mis. Pengelola API) tidak boleh ditautkan untuk pindah permukaan.
    if (akunTerbatas(pa)) throw new Error('Akun peran terbatas tidak bisa ditautkan ke akun invoiceku.test');
    adminId = pa.id;
  }
  const on = (v: unknown) => (v === 'on' || v === '1' || v === true ? 1 : 0);
  if (on(input.admin) && !adminId) throw new Error('Akses Admin platform butuh akun portal platform yang ditautkan');
  db.prepare(`INSERT INTO akses_permukaan (user_id,platform_admin_id,boleh_invoiceku,boleh_staff,boleh_admin,diubah_oleh,diubah_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET platform_admin_id=excluded.platform_admin_id, boleh_invoiceku=excluded.boleh_invoiceku,
      boleh_staff=excluded.boleh_staff, boleh_admin=excluded.boleh_admin, diubah_oleh=excluded.diubah_oleh, diubah_at=excluded.diubah_at`)
    .run(u.id, adminId, on(input.invoiceku), on(input.staff), on(input.admin), oleh, now());
  return u.name;
}

export function hapusAkses(userId: string) {
  const r = db.prepare('DELETE FROM akses_permukaan WHERE user_id=?').run(String(userId));
  if (!r.changes) throw new Error('Baris tidak ditemukan');
}

/* ---------- penangan endpoint (dipakai di tiga host) ---------- */

const teks403 = (pesan: string) => new Response(pesan, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/** POST pindah: dari permukaan `dari` ke form.tujuan. `a` = akses akun yang sedang masuk. */
export async function mulaiPindah(request: Request, a: AksesPermukaan | undefined, dari: Permukaan) {
  const form = await request.formData().catch(() => new FormData());
  try {
    const tujuan = form.get('tujuan');
    const token = buatTokenPindah(a, tujuan, dari);
    return new Response(null, { status: 303, headers: { Location: alamatTerima(tujuan as Permukaan, token), 'Cache-Control': 'no-store' } });
  } catch (e) {
    return teks403(e instanceof Error ? e.message : 'Tidak diizinkan');
  }
}

/** GET terima di host tujuan: token sah → sesi baru di host ini → beranda permukaan itu. */
export function terimaPindah(request: Request, url: URL, tujuan: Permukaan) {
  const a = pakaiToken(url.searchParams.get('t'), tujuan);
  if (!a) return teks403('Tautan pindah tidak berlaku (kedaluwarsa, sudah dipakai, atau akses dicabut). Silakan masuk.');
  const s = sesiTujuan(a, tujuan);
  const cookie = s.jenis === 'admin' ? cookieSesiAdmin(s.token, s.expires, request) : sessionCookie(s.token, new Date(s.expires), request);
  return new Response(null, {
    status: 303,
    headers: { Location: tujuan === 'admin' ? '/admin' : '/', 'Set-Cookie': cookie, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

/**
 * Pemilik sesi aplikasi (invoiceku_session) — juga untuk akun karyawan-saja yang tidak punya
 * akses invoiceku.test (currentUser() mengembalikan null untuk mereka).
 */
export function userDariSesi(sesiId: string | null | undefined): string | null {
  if (!sesiId) return null;
  const r = db.prepare('SELECT user_id FROM sessions WHERE id=? AND expires_at>?').get(sesiId, now()) as { user_id: string } | undefined;
  return r?.user_id ?? null;
}
