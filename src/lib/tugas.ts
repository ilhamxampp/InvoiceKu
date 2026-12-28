import './env';
import { db } from './sqlite';
import { uid, now, audit } from './db';
import { GalatKolom } from './formPintar';
import { hariIniDi, zonaKaryawan, type Karyawan } from './karyawan';
import { catatAktivitasTugas } from './bonusAktivitas';
import { tiketUntukTugas, prosesTiketDariTugas } from './tiket';

/**
 * Penugasan: superuser perusahaan / super admin membuat tugas (opsional untuk satu divisi,
 * atau langsung ditugaskan ke satu karyawan). Karyawan mengambil tugas yang tersedia untuk
 * divisinya, lalu melaporkan progres (0–100 %) beserta catatan; 100 % = selesai.
 *
 *   tersedia   belum ada yang mengambil
 *   dikerjakan sedang dipegang karyawan_id
 *   selesai    progres 100 %
 *   batal      dibatalkan pembuat
 *
 * Tugas LINTAS PERUSAHAAN (lintas=1) hanya dibuat/diubah super admin platform di mode "Semua
 * perusahaan" (staff.invoiceku.test, mode pantau). Tugas itu tampil di daftar kelola setiap perusahaan
 * (hanya-baca bagi pengelola perusahaan) dan boleh ditugaskan ke karyawan perusahaan mana pun;
 * karyawan yang ditugaskan melihat & memperbaruinya di "Tugas saya".
 */

export type Tugas = {
  id: string; organization_id: string; divisi_id: string | null; judul: string; deskripsi: string | null;
  prioritas: 'rendah' | 'sedang' | 'tinggi'; deadline: string | null; status: 'tersedia' | 'dikerjakan' | 'selesai' | 'batal';
  karyawan_id: string | null; progres: number; dibuat_oleh: string | null; diambil_at: string | null; selesai_at: string | null; lintas: number;
  created_at: string; updated_at: string | null;
  tiket_id?: string | null; tiket_nomor?: string | null; tiket_judul?: string | null;
  divisi_nama?: string | null; nama_karyawan?: string | null; nama_perusahaan?: string; perusahaan_karyawan?: string | null;
};
export type UpdateTugas = { id: string; tugas_id: string; karyawan_id: string | null; progres: number; catatan: string | null; created_at: string; nama?: string | null };

export const LABEL_PRIORITAS: Record<string, string> = { rendah: 'Rendah', sedang: 'Sedang', tinggi: 'Tinggi' };
export const LABEL_STATUS_TUGAS: Record<string, string> = { tersedia: 'Tersedia', dikerjakan: 'Dikerjakan', selesai: 'Selesai', batal: 'Batal' };

const KOLOM = `t.*, (SELECT nama FROM divisi d WHERE d.id=t.divisi_id) divisi_nama,
  (SELECT nama_lengkap FROM karyawan k WHERE k.id=t.karyawan_id) nama_karyawan,
  (SELECT COALESCE(NULLIF(trim(o2.singkatan),''), o2.name) FROM karyawan k2 JOIN organizations o2 ON o2.id=k2.organization_id WHERE k2.id=t.karyawan_id) perusahaan_karyawan,
  (SELECT name FROM organizations o WHERE o.id=t.organization_id) nama_perusahaan,
  (SELECT x.nomor FROM tiket x WHERE x.id=t.tiket_id AND x.organization_id=t.organization_id) tiket_nomor,
  (SELECT x.judul FROM tiket x WHERE x.id=t.tiket_id AND x.organization_id=t.organization_id) tiket_judul`;

export const getTugas = (id: string, org?: string | null) => db.prepare(
  `SELECT ${KOLOM} FROM tugas t WHERE t.id=? AND (? IS NULL OR t.organization_id=?)`
).get(id, org ?? null, org ?? null) as Tugas | undefined;

/** Riwayat update satu tugas, terbaru di atas. */
export const riwayatTugas = (tugasId: string) => db.prepare(
  `SELECT u.*, (SELECT nama_lengkap FROM karyawan k WHERE k.id=u.karyawan_id) nama FROM tugas_update u WHERE u.tugas_id=? ORDER BY u.created_at DESC`
).all(tugasId) as UpdateTugas[];

/** Tugas yang sedang/pernah dipegang karyawan (aktif dulu, lalu yang selesai 30 hari terakhir). */
export const tugasSaya = (k: Karyawan) => db.prepare(
  `SELECT ${KOLOM} FROM tugas t WHERE t.karyawan_id=? AND t.status IN ('dikerjakan','selesai')
   ORDER BY t.status='selesai', t.deadline IS NULL, t.deadline, t.created_at DESC LIMIT 50`
).all(k.id) as Tugas[];

/**
 * Tugas tersedia untuk karyawan: untuk divisinya atau untuk semua divisi. Tugas LINTAS perusahaan
 * tanpa pemegang terbuka untuk karyawan semua perusahaan; bila diberi divisi, untuk karyawan yang
 * NAMA divisinya sama (divisi dibuat per perusahaan, mis. "Teknisi" di tiap perusahaan).
 */
const SYARAT_TERSEDIA = `t.status='tersedia' AND (
    (t.organization_id=? AND (t.divisi_id IS NULL OR t.divisi_id=?))
    OR (t.lintas=1 AND (t.divisi_id IS NULL OR t.divisi_id=? OR lower(trim((SELECT nama FROM divisi d WHERE d.id=t.divisi_id))) = lower(trim(?)))))`;
const namaDivisi = (k: Karyawan) => (k.divisi_id ? (db.prepare('SELECT nama FROM divisi WHERE id=?').pluck().get(k.divisi_id) as string | undefined) : undefined) ?? null; // tanpa divisi: NULL tidak cocok dengan nama apa pun
export const tugasTersedia = (k: Karyawan) => db.prepare(
  `SELECT ${KOLOM} FROM tugas t WHERE ${SYARAT_TERSEDIA}
   ORDER BY CASE t.prioritas WHEN 'tinggi' THEN 0 WHEN 'sedang' THEN 1 ELSE 2 END, t.deadline IS NULL, t.deadline, t.created_at`
).all(k.organization_id, k.divisi_id ?? '', k.divisi_id ?? '', namaDivisi(k)) as Tugas[];

export const hitungTugas = (k: Karyawan) => ({
  tersedia: tugasTersedia(k).length,
  saya: (db.prepare("SELECT count(*) c FROM tugas WHERE karyawan_id=? AND status='dikerjakan'").get(k.id) as any).c as number,
});

/**
 * Semua tugas satu perusahaan — termasuk tugas lintas perusahaan — atau semua perusahaan bila org
 * null (mode gabungan). `urut: 'deadline'` = deadline terdekat dulu, lalu prioritas tertinggi.
 */
export function daftarTugas(org: string | null, saring: { status?: string | null; divisi?: string | null; urut?: 'deadline' } = {}) {
  const status = saring.status && LABEL_STATUS_TUGAS[saring.status] ? saring.status : null;
  const urut = saring.urut === 'deadline'
    ? `t.deadline IS NULL, t.deadline, CASE t.prioritas WHEN 'tinggi' THEN 0 WHEN 'sedang' THEN 1 ELSE 2 END, t.created_at DESC`
    : `CASE t.status WHEN 'dikerjakan' THEN 0 WHEN 'tersedia' THEN 1 WHEN 'selesai' THEN 2 ELSE 3 END, t.deadline IS NULL, t.deadline, t.created_at DESC`;
  return db.prepare(
    `SELECT ${KOLOM} FROM tugas t WHERE (? IS NULL OR t.organization_id=? OR t.lintas=1) AND (? IS NULL OR t.status=?) AND (? IS NULL OR t.divisi_id=?)
     ORDER BY ${urut} LIMIT 300`
  ).all(org, org, status, status, saring.divisi || null, saring.divisi || null) as Tugas[];
}

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

function bersihkan(org: string, input: { judul: unknown; deskripsi?: unknown; prioritas?: unknown; deadline?: unknown; divisiId?: unknown; karyawanId?: unknown; tiketId?: unknown }, tiketLama: string | null = null, lintas = false) {
  const judul = String(input.judul ?? '').trim().slice(0, 150);
  if (judul.length < 3) throw new GalatKolom('judul', 'Judul tugas minimal 3 karakter');
  const deskripsi = String(input.deskripsi ?? '').trim().slice(0, 3000) || null;
  const prioritas = String(input.prioritas || 'sedang');
  if (!LABEL_PRIORITAS[prioritas]) throw new GalatKolom('prioritas', 'Pilih prioritas');
  const deadline = String(input.deadline ?? '').trim() || null;
  if (deadline && (!POLA_TANGGAL.test(deadline) || Number.isNaN(Date.parse(deadline)))) throw new GalatKolom('deadline', 'Deadline tidak valid');
  const divisiId = String(input.divisiId ?? '').trim() || null;
  if (divisiId && !db.prepare('SELECT 1 FROM divisi WHERE id=? AND organization_id=?').get(divisiId, org)) throw new GalatKolom('divisiId', 'Pilih divisi dari daftar');
  const karyawanId = String(input.karyawanId ?? '').trim() || null;
  // Tugas lintas perusahaan boleh ditugaskan ke karyawan aktif perusahaan mana pun.
  if (karyawanId && !(lintas
    ? db.prepare('SELECT 1 FROM karyawan k JOIN organizations o ON o.id=k.organization_id WHERE k.id=? AND k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL').get(karyawanId)
    : db.prepare('SELECT 1 FROM karyawan WHERE id=? AND organization_id=? AND nonaktif_at IS NULL').get(karyawanId, org))) throw new GalatKolom('karyawanId', 'Pilih karyawan aktif dari daftar');
  // Form tanpa isian tiket (mis. form lama) = tiket tidak diubah.
  const tiketId = input.tiketId === undefined || input.tiketId === null ? tiketLama : tiketUntukTugas(org, input.tiketId, tiketLama);
  return { judul, deskripsi, prioritas, deadline, divisiId, karyawanId, tiketId };
}

/**
 * Buat (id kosong) atau ubah tugas. Dengan karyawanId tugas langsung "dikerjakan" oleh
 * karyawan itu; tanpa itu "tersedia" untuk diambil. Tugas yang sudah selesai/batal tidak diubah.
 */
export function simpanTugas(aktor: { id: string }, org: string, id: string | null, input: Parameters<typeof bersihkan>[1],
  opsi: { platform?: boolean; lintas?: boolean } = {}) {
  const lamaAda = id ? getTugas(id, org) : undefined;
  // Tugas lintas perusahaan hanya diubah dari mode "Semua perusahaan" (super admin platform).
  if (lamaAda?.lintas && !opsi.platform) throw new Error('Tugas lintas perusahaan hanya bisa diubah super admin dari mode Semua perusahaan');
  const lintas = opsi.platform ? Boolean(opsi.lintas) : Boolean(lamaAda?.lintas);
  const lamaTiket = lamaAda?.tiket_id ?? null;
  const v = bersihkan(org, input, lamaTiket, lintas);
  // Deadline tidak boleh tanggal yang sudah lewat (tanggal kantor perusahaan). Tugas lama yang
  // deadlinenya sudah lewat tetap boleh diubah selama deadline-nya tidak diganti.
  if (v.deadline && v.deadline !== (lamaAda?.deadline ?? null)) {
    const zonaOrg = (db.prepare('SELECT zona FROM organizations WHERE id=?').pluck().get(org) as string | null) ?? null;
    if (v.deadline < hariIniDi(zonaOrg)) throw new GalatKolom('deadline', 'Deadline tidak boleh tanggal yang sudah lewat');
  }
  const waktu = now();
  if (id) {
    const lama = lamaAda;
    if (!lama) throw new Error('Tugas tidak ditemukan');
    if (lama.status === 'selesai' || lama.status === 'batal') throw new Error(`Tugas yang sudah ${LABEL_STATUS_TUGAS[lama.status]!.toLowerCase()} tidak bisa diubah`);
    // Pemegang dari form (kosong = kembali tersedia). Ganti pemegang = progres mulai dari 0.
    const pemegang = v.karyawanId;
    db.prepare(`UPDATE tugas SET judul=?, deskripsi=?, prioritas=?, deadline=?, divisi_id=?, status=?,
                progres=CASE WHEN karyawan_id IS ? THEN progres ELSE 0 END,
                diambil_at=CASE WHEN ? IS NULL THEN NULL WHEN karyawan_id IS ? THEN diambil_at ELSE ? END,
                karyawan_id=?, tiket_id=?, lintas=?, updated_at=? WHERE id=?`)
      .run(v.judul, v.deskripsi, v.prioritas, v.deadline, v.divisiId, pemegang ? 'dikerjakan' : 'tersedia',
        pemegang, pemegang, pemegang, waktu, pemegang, v.tiketId, lintas ? 1 : 0, waktu, id);
    if (v.tiketId !== lama.tiket_id) prosesTiketDariTugas(org, v.tiketId, aktor.id);
    audit(org, 'tugas', id, 'diubah', { judul: v.judul }, aktor.id);
    return getTugas(id, org)!;
  }
  const baru = uid('tgs');
  db.transaction(() => {
    db.prepare(`INSERT INTO tugas (id,organization_id,divisi_id,judul,deskripsi,prioritas,deadline,status,karyawan_id,progres,dibuat_oleh,diambil_at,created_at,tiket_id,lintas)
                VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)`)
      .run(baru, org, v.divisiId, v.judul, v.deskripsi, v.prioritas, v.deadline, v.karyawanId ? 'dikerjakan' : 'tersedia', v.karyawanId, aktor.id, v.karyawanId ? waktu : null, waktu, v.tiketId, lintas ? 1 : 0);
    // Tugas pertama untuk tiket yang masih Terbuka → tiket otomatis Diproses.
    prosesTiketDariTugas(org, v.tiketId, aktor.id);
  })();
  audit(org, 'tugas', baru, 'dibuat', { judul: v.judul, ditugaskan: Boolean(v.karyawanId) }, aktor.id);
  return getTugas(baru, org)!;
}

/** Batalkan tugas yang belum selesai. */
export function batalkanTugas(aktor: { id: string }, org: string, id: string, platform = false) {
  const t = getTugas(id, org);
  if (!t) throw new Error('Tugas tidak ditemukan');
  if (t.lintas && !platform) throw new Error('Tugas lintas perusahaan hanya bisa diubah super admin dari mode Semua perusahaan');
  if (t.status === 'selesai') throw new Error('Tugas yang sudah selesai tidak bisa dibatalkan');
  db.prepare("UPDATE tugas SET status='batal', updated_at=? WHERE id=?").run(now(), id);
  audit(org, 'tugas', id, 'dibatalkan', { judul: t.judul }, aktor.id);
  return t;
}

/** Hapus tugas permanen beserta riwayatnya. */
export function hapusTugas(aktor: { id: string }, org: string, id: string, platform = false) {
  const t = getTugas(id, org);
  if (!t) throw new Error('Tugas tidak ditemukan');
  if (t.lintas && !platform) throw new Error('Tugas lintas perusahaan hanya bisa diubah super admin dari mode Semua perusahaan');
  db.transaction(() => {
    db.prepare('DELETE FROM tugas_update WHERE tugas_id=?').run(id);
    db.prepare('DELETE FROM tugas WHERE id=?').run(id);
  })();
  audit(org, 'tugas', id, 'dihapus', { judul: t.judul }, aktor.id);
  return t;
}

/** Karyawan mengambil tugas yang tersedia untuk divisinya. */
export function ambilTugas(k: Karyawan, id: string) {
  // Tugas lintas perusahaan boleh diambil karyawan perusahaan lain (lihat tugasTersedia).
  const t = getTugas(id, null);
  if (!t || (t.organization_id !== k.organization_id && !t.lintas)) throw new Error('Tugas tidak ditemukan');
  if (t.status !== 'tersedia') throw new Error('Tugas ini sudah diambil orang lain');
  const boleh = db.prepare(`SELECT 1 FROM tugas t WHERE t.id=? AND ${SYARAT_TERSEDIA}`).get(id, k.organization_id, k.divisi_id ?? '', k.divisi_id ?? '', namaDivisi(k));
  if (!boleh) throw new Error(`Tugas ini untuk divisi ${t.divisi_nama}`);
  // Ambil hanya bila masih tersedia — dua orang yang menekan bersamaan tidak sama-sama dapat.
  const r = db.prepare("UPDATE tugas SET status='dikerjakan', karyawan_id=?, diambil_at=?, updated_at=? WHERE id=? AND status='tersedia'").run(k.id, now(), now(), id);
  if (!r.changes) throw new Error('Tugas ini sudah diambil orang lain');
  audit(k.organization_id, 'tugas', id, 'diambil', { judul: t.judul }, k.user_id);
  // Tugas yang diambil langsung tercatat sebagai aktivitas hari itu (penanda "dari tugas").
  catatAktivitasTugas(k, id, 'ambil', hariIniDi(zonaKaryawan(k)));
  return t;
}

/** Karyawan melaporkan progres tugasnya. 100 % = selesai. */
export function laporProgres(k: Karyawan, id: string, progres: unknown, catatan: unknown) {
  // Tanpa saring perusahaan: tugas lintas perusahaan bisa milik perusahaan lain; yang menentukan
  // adalah pemegangnya (karyawan_id) — karyawan lain tetap ditolak.
  const t = getTugas(id, null);
  if (!t || t.karyawan_id !== k.id) throw new Error('Tugas tidak ditemukan');
  if (t.status !== 'dikerjakan') throw new Error(`Tugas ini sudah ${LABEL_STATUS_TUGAS[t.status]!.toLowerCase()}`);
  const n = Number(String(progres ?? '').trim());
  if (!Number.isInteger(n) || n < 0 || n > 100) throw new GalatKolom('progres', 'Progres 0–100 %');
  const isi = String(catatan ?? '').trim().slice(0, 500) || null;
  const waktu = now();
  db.transaction(() => {
    db.prepare('INSERT INTO tugas_update (id,organization_id,tugas_id,karyawan_id,progres,catatan,created_at) VALUES (?,?,?,?,?,?,?)').run(uid('tgu'), t.organization_id, id, k.id, n, isi, waktu);
    db.prepare("UPDATE tugas SET progres=?, status=CASE WHEN ?=100 THEN 'selesai' ELSE status END, selesai_at=CASE WHEN ?=100 THEN ? ELSE selesai_at END, updated_at=? WHERE id=?").run(n, n, n, waktu, waktu, id);
  })();
  return { ...t, progres: n, selesai: n === 100 };
}

/** Karyawan melepas tugas yang belum selesai: kembali tersedia untuk orang lain. */
export function lepasTugas(k: Karyawan, id: string) {
  const t = getTugas(id, null);
  if (!t || t.karyawan_id !== k.id || t.status !== 'dikerjakan') throw new Error('Tugas tidak ditemukan');
  db.prepare("UPDATE tugas SET status='tersedia', karyawan_id=NULL, progres=0, diambil_at=NULL, updated_at=? WHERE id=?").run(now(), id);
  audit(k.organization_id, 'tugas', id, 'dilepas', { judul: t.judul }, k.user_id);
  return t;
}

/**
 * Tugas yang belum selesai/batal dan deadline-nya sudah lewat (tanggal kantor perusahaannya).
 * Hanya untuk tampilan lencana "Terlambat"; tidak mengubah status tugas.
 */
const zonaOrgTugas = new Map<string, { zona: string | null; sampai: number }>();
export function tugasTerlambat(t: { deadline: string | null; status: string; organization_id: string }) {
  if (!t.deadline || t.status === 'selesai' || t.status === 'batal') return false;
  let z = zonaOrgTugas.get(t.organization_id);
  if (!z || z.sampai < Date.now()) {
    z = { zona: (db.prepare('SELECT zona FROM organizations WHERE id=?').pluck().get(t.organization_id) as string | null) ?? null, sampai: Date.now() + 60_000 };
    zonaOrgTugas.set(t.organization_id, z);
  }
  return t.deadline < hariIniDi(z.zona);
}
