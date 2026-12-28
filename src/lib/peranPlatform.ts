import './env';
import { db } from './sqlite';
import { uid, now } from './db';

/**
 * Peran platform TERBATAS (v52), mis. "Pengelola API". Definisinya DATA di tabel platform_peran,
 * bukan kode: rute yang boleh dibuka, satu-satunya butir menu, halaman setelah login, dan apakah
 * kunci API-nya dibatasi cakupan perusahaan. Tidak mewarisi izin peran lain sama sekali:
 * middleware menolak (403) SEMUA rute /admin di luar `rute`, termasuk yang belum ada hari ini.
 *
 * Super admin utama (dari email) tidak pernah dianggap terbatas.
 */

export type PeranTerbatas = {
  kode: string; label: string; keterangan: string | null;
  rute: string[]; menu: { key: string; ikon: string; label: string; href: string }[];
  beranda: string; pakaiCakupan: boolean;
};

type AkunPlatform = { id: string; utama: number; peran: string } | null | undefined;

const baca = (b: any): PeranTerbatas => ({
  kode: b.kode, label: b.label, keterangan: b.keterangan ?? null,
  rute: JSON.parse(b.rute_izin || '[]'), menu: JSON.parse(b.menu || '[]'),
  beranda: b.beranda, pakaiCakupan: Boolean(b.pakai_cakupan),
});

/** Semua peran terbatas (untuk pilihan di halaman Super admin). Kosong sebelum migrasi v52. */
export function daftarPeranTerbatas(): PeranTerbatas[] {
  try {
    return (db.prepare('SELECT * FROM platform_peran WHERE terbatas=1 ORDER BY label').all() as any[]).map(baca);
  } catch { return []; }
}

export function peranTerbatas(kode: string | null | undefined): PeranTerbatas | null {
  if (!kode) return null;
  try {
    const b = db.prepare('SELECT * FROM platform_peran WHERE kode=? AND terbatas=1').get(kode) as any;
    return b ? baca(b) : null;
  } catch { return null; }
}

/** Definisi peran terbatas milik akun ini, atau null (akun biasa / super admin utama). */
export const akunTerbatas = (a: AkunPlatform) => (a && !a.utama ? peranTerbatas(a.peran) : null);

/** Rute yang cocok persis, atau turunannya bila entri berakhiran '/*'. */
export const ruteDiizinkan = (p: PeranTerbatas, jalur: string) =>
  p.rute.some((r) => (r.endsWith('/*') ? jalur === r.slice(0, -2) || jalur.startsWith(r.slice(0, -1)) : jalur === r));

/* ---------- cakupan perusahaan ---------- */

export const cakupanAkun = (adminId: string): string[] =>
  db.prepare('SELECT organization_id FROM platform_admin_cakupan WHERE admin_id=?').pluck().all(adminId) as string[];

export const cakupanBernama = (adminId: string) => db.prepare(
  `SELECT o.id, o.name FROM platform_admin_cakupan c JOIN organizations o ON o.id=c.organization_id
   WHERE c.admin_id=? ORDER BY o.name COLLATE NOCASE`
).all(adminId) as { id: string; name: string }[];

/**
 * Cakupan yang membatasi aktor ini saat mengelola kunci API: daftar id perusahaan, atau null bila
 * aktor tidak dibatasi cakupan (super admin biasa / utama — perilaku lama).
 */
export function batasCakupan(a: AkunPlatform): string[] | null {
  const p = akunTerbatas(a);
  return p?.pakaiCakupan ? cakupanAkun(a!.id) : null;
}

/* ---------- pencatatan ---------- */

function audit(adminId: string | null, action: string, target: string | null, payload: unknown) {
  db.prepare('INSERT INTO platform_audit (id,admin_id,action,target,payload,created_at) VALUES (?,?,?,?,?,?)')
    .run(uid('pla'), adminId, action, target, JSON.stringify(payload), now());
}

/** Percobaan membuka rute terlarang (akun terbatas). Rute tanpa query string — tidak ada data sensitif. */
export function catatAksesDitolak(adminId: string, metode: string, jalur: string, alasan: string) {
  try { audit(adminId, 'akses.ditolak', null, { metode, rute: jalur.slice(0, 300), alasan }); } catch { /* jangan gagalkan respons */ }
}

export const catatPlatform = audit;
