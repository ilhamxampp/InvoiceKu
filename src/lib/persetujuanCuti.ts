import './env';
import { db } from './sqlite';
import { uid, now, getSessionUser } from './db';
import { boleh } from './akses';
import { getIzin, izinBeberapaPerusahaan, orgIzin, putuskanIzin, type Pemutus } from './staff';
import type { SuperAdmin } from './platform';

/**
 * SIAPA BOLEH MENYETUJUI CUTI — satu tempat, ditegakkan di server.
 *
 * Penyetuju sebuah pengajuan (perusahaan X) adalah salah satu dari:
 *   1. pengguna yang dipetakan di tabel penyetuju_cuti untuk X — baris organization_id '*' berarti
 *      semua perusahaan, baris mode 'kecualikan' mengecualikan satu perusahaan dari '*'.
 *      Pemetaan diatur super admin platform di /admin/akses (tidak ada email di kode);
 *   2. pengelola lama: Super admin perusahaan / Pemilik perusahaan X (izin 'karyawan.kelola');
 *   3. akun portal platform (/admin) — seperti sebelumnya.
 * Siapa pun tidak boleh memutus pengajuan cutinya sendiri (dicek di putuskanIzin).
 */

type Baris = { organization_id: string; mode: 'izinkan' | 'kecualikan' };

/** Cakupan pemetaan seorang pengguna: perusahaan yang boleh ia setujui cutinya (dari tabel). */
export function cakupanPemetaan(userId: string): { semua: boolean; izinkan: Set<string>; kecuali: Set<string> } {
  const baris = db.prepare('SELECT organization_id, mode FROM penyetuju_cuti WHERE user_id=?').all(userId) as Baris[];
  return {
    semua: baris.some((b) => b.organization_id === '*' && b.mode === 'izinkan'),
    izinkan: new Set(baris.filter((b) => b.mode === 'izinkan' && b.organization_id !== '*').map((b) => b.organization_id)),
    kecuali: new Set(baris.filter((b) => b.mode === 'kecualikan').map((b) => b.organization_id)),
  };
}

const semuaOrgAktif = () => db.prepare('SELECT id FROM organizations WHERE nonaktif_at IS NULL ORDER BY name COLLATE NOCASE').pluck().all() as string[];

/** Perusahaan yang boleh diputus pengguna invoiceku.test/staff ini: pemetaan ∪ perusahaan yang ia kelola. */
export function orgPenyetuju(userId: string, superuserOrg?: string | null): string[] {
  const c = cakupanPemetaan(userId);
  const hasil = new Set<string>();
  for (const o of c.semua ? semuaOrgAktif() : [...c.izinkan]) if (!c.kecuali.has(o)) hasil.add(o);
  if (superuserOrg) hasil.add(superuserOrg);
  return [...hasil];
}

/** Pengguna ini penyetuju (dari tabel) untuk minimal satu perusahaan? Dipakai menampilkan menu. */
export const adalahPenyetuju = (userId: string) => orgPenyetuju(userId).length > 0;

/** Penyetuju dari sesi invoiceku.test/staff: user + (bila ada) perusahaan yang ia kelola. */
export function pemutusDariSesi(sesiId: string | null | undefined): (Pemutus & { orgs: string[] }) | null {
  if (!sesiId) return null;
  const baris = db.prepare('SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?').get(sesiId, now()) as any;
  if (!baris) return null;
  const u = getSessionUser(sesiId);
  const suOrg = u && boleh(u, 'karyawan.kelola') ? u.organization_id : null;
  const orgs = orgPenyetuju(baris.id, suOrg);
  if (!orgs.length) return null;
  return { jenis: 'pengguna', id: baris.id, nama: baris.name, userId: baris.id, email: baris.email, orgs };
}

/** Pemutus dari akun portal platform (/admin): user tertaut & email dipakai untuk cek "cuti sendiri". */
export function pemutusPlatform(admin: SuperAdmin): Pemutus {
  return { jenis: 'platform', id: admin.id, nama: admin.name, userId: admin.user_id ?? null, email: admin.email ?? null };
}

/** Daftar pengajuan dalam cakupan pemutus pengguna (server memfilter, bukan tampilan). */
export const izinDalamCakupan = (p: { orgs: string[] }) => izinBeberapaPerusahaan(p.orgs);

/**
 * Putuskan satu pengajuan atas nama `p`. Pengajuan di luar cakupan dijawab "tidak ditemukan"
 * (tidak membocorkan keberadaannya) — dipakai endpoint staff; /admin memakai pemutusPlatform.
 */
export function putusCuti(p: Pemutus & { orgs?: string[] }, id: string, setuju: boolean, catatan: unknown) {
  const org = orgIzin(id);
  if (!org) throw new Error('Pengajuan tidak ditemukan');
  if (p.jenis === 'pengguna' && !(p.orgs || []).includes(org)) throw new AksesCutiDitolak('Pengajuan ini di luar cakupan persetujuan Anda');
  return putuskanIzin(p, org, id, setuju, catatan);
}
export class AksesCutiDitolak extends Error {}

/** Untuk lampiran & detail: boleh melihat pengajuan ini? */
export function bolehLihatIzin(p: { orgs: string[] }, id: string) {
  const org = orgIzin(id);
  return Boolean(org && p.orgs.includes(org) && getIzin(id, org));
}

/* ---------- pengaturan pemetaan (portal platform) ---------- */

export type BarisPenyetuju = { id: string; user_id: string; nama: string; email: string; organization_id: string; perusahaan: string | null; mode: string; created_at: string };

export const daftarPenyetuju = () => db.prepare(
  `SELECT p.id, p.user_id, u.name nama, u.email, p.organization_id, o.name perusahaan, p.mode, p.created_at
   FROM penyetuju_cuti p JOIN users u ON u.id=p.user_id LEFT JOIN organizations o ON o.id=p.organization_id
   ORDER BY u.name COLLATE NOCASE, p.mode, o.name COLLATE NOCASE`
).all() as BarisPenyetuju[];

/** Tambah / ubah satu baris pemetaan. `org` '*' = semua perusahaan (hanya untuk mode izinkan). */
export function simpanPenyetuju(oleh: string, input: { email: unknown; org: unknown; mode: unknown }) {
  const email = String(input.email ?? '').trim().toLowerCase();
  const org = String(input.org ?? '').trim();
  const mode = input.mode === 'kecualikan' ? 'kecualikan' : 'izinkan';
  const u = db.prepare('SELECT id, name FROM users WHERE lower(email)=?').get(email) as { id: string; name: string } | undefined;
  if (!u) throw new Error(`Tidak ada akun invoiceku.test dengan email ${email || '(kosong)'}`);
  if (org === '*') {
    if (mode === 'kecualikan') throw new Error('Pengecualian harus menyebut satu perusahaan');
  } else if (!db.prepare('SELECT 1 FROM organizations WHERE id=?').get(org)) throw new Error('Pilih perusahaan');
  db.prepare(`INSERT INTO penyetuju_cuti (id,user_id,organization_id,mode,dibuat_oleh,created_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(user_id, organization_id) DO UPDATE SET mode=excluded.mode, dibuat_oleh=excluded.dibuat_oleh, created_at=excluded.created_at`)
    .run(uid('pcu'), u.id, org, mode, oleh, now());
  return { nama: u.name, org, mode };
}

export function hapusPenyetuju(id: string) {
  const r = db.prepare('DELETE FROM penyetuju_cuti WHERE id=?').run(String(id));
  if (!r.changes) throw new Error('Baris tidak ditemukan');
}
