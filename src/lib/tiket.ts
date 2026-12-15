import './env';
import { db, writeTx } from './sqlite';
import { uid, now, audit } from './db';
import { GalatKolom } from './formPintar';
import { hariIni, zonaSah } from './waktu';

/**
 * Tiket sederhana per perusahaan — penghubung tugas dengan permintaan/keluhan pelanggan.
 *
 *   nomor     TKT-YYYYMM-0001, berurut per bulan per perusahaan (bulan menurut zona perusahaan)
 *   status    terbuka → diproses → selesai, atau dibatalkan
 *
 * Tugas pertama dibuat untuk tiket "Terbuka" → tiket otomatis "Diproses". Saat semua tugasnya
 * selesai status TIDAK diubah otomatis; halaman detail hanya menyarankan "Tandai tiket selesai".
 * Semua fungsi menerima `org` dan menyaring dengannya — tiket perusahaan lain tidak pernah terbaca.
 */

export type Tiket = {
  id: string; organization_id: string; nomor: string; judul: string; customer_id: string | null; deskripsi: string | null;
  prioritas: 'rendah' | 'sedang' | 'tinggi'; status: 'terbuka' | 'diproses' | 'selesai' | 'dibatalkan';
  dibuat_oleh: string | null; dibuat_nama: string | null; created_at: string; updated_at: string | null; selesai_at: string | null;
  nama_pelanggan?: string | null; jumlah_tugas?: number; tugas_selesai?: number;
};

export const LABEL_PRIORITAS_TIKET: Record<string, string> = { rendah: 'Rendah', sedang: 'Sedang', tinggi: 'Tinggi' };
export const LABEL_STATUS_TIKET: Record<string, string> = { terbuka: 'Terbuka', diproses: 'Diproses', selesai: 'Selesai', dibatalkan: 'Dibatalkan' };

const KOLOM = `t.*, (SELECT c.name FROM customers c WHERE c.id=t.customer_id) nama_pelanggan,
  (SELECT count(*) FROM tugas g WHERE g.tiket_id=t.id) jumlah_tugas,
  (SELECT count(*) FROM tugas g WHERE g.tiket_id=t.id AND g.status='selesai') tugas_selesai`;

export const getTiket = (id: string, org: string) => db.prepare(
  `SELECT ${KOLOM} FROM tiket t WHERE t.id=? AND t.organization_id=?`
).get(id, org) as Tiket | undefined;

/** Daftar tiket perusahaan, saring status & cari nomor / judul / nama pelanggan. Terbaru dulu. */
export function daftarTiket(org: string, saring: { status?: string | null; cari?: string | null; karyawanId?: string | null } = {}) {
  const status = saring.status && LABEL_STATUS_TIKET[saring.status] ? saring.status : null;
  const cari = String(saring.cari ?? '').trim().slice(0, 80);
  const pola = cari ? `%${cari.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
  return db.prepare(
    `SELECT ${KOLOM} FROM tiket t WHERE t.organization_id=@org AND (@status IS NULL OR t.status=@status)
       AND (@kid IS NULL OR EXISTS (SELECT 1 FROM tugas g WHERE g.tiket_id=t.id AND g.karyawan_id=@kid))
       AND (@pola IS NULL OR t.nomor LIKE @pola ESCAPE '\\' OR t.judul LIKE @pola ESCAPE '\\'
            OR EXISTS (SELECT 1 FROM customers c WHERE c.id=t.customer_id AND c.name LIKE @pola ESCAPE '\\'))
     ORDER BY t.created_at DESC LIMIT 300`
  ).all({ org, status, pola, kid: saring.karyawanId ?? null }) as Tiket[];
}

/** Teknisi boleh melihat tiket hanya bila ia memegang tugas yang terkait tiket itu. */
export const tiketTerkaitKaryawan = (tiketId: string, karyawanId: string) =>
  Boolean(db.prepare('SELECT 1 FROM tugas WHERE tiket_id=? AND karyawan_id=? LIMIT 1').get(tiketId, karyawanId));

/** Pilihan di form "Buat tugas": tiket Terbuka / Diproses. */
export const tiketAktif = (org: string) => db.prepare(
  "SELECT id, nomor, judul, status FROM tiket WHERE organization_id=? AND status IN ('terbuka','diproses') ORDER BY created_at DESC LIMIT 300"
).all(org) as { id: string; nomor: string; judul: string; status: string }[];

/** Pelanggan perusahaan untuk pilihan di form tiket. */
export const pelangganTiket = (org: string) => db.prepare(
  'SELECT id, name FROM customers WHERE organization_id=? AND deleted_at IS NULL AND archived_at IS NULL ORDER BY name COLLATE NOCASE LIMIT 1000'
).all(org) as { id: string; name: string }[];

/** Tugas yang terhubung ke satu tiket. */
export const tugasTiket = (tiketId: string, org: string) => db.prepare(
  `SELECT g.id, g.judul, g.status, g.progres, g.deadline, (SELECT nama_lengkap FROM karyawan k WHERE k.id=g.karyawan_id) nama_karyawan
   FROM tugas g WHERE g.tiket_id=? AND g.organization_id=? ORDER BY g.created_at`
).all(tiketId, org) as { id: string; judul: string; status: string; progres: number; deadline: string | null; nama_karyawan: string | null }[];

const zonaOrg = (org: string) => zonaSah((db.prepare('SELECT zona FROM organizations WHERE id=?').get(org) as any)?.zona);

/** Nomor berikutnya TKT-YYYYMM-0001 untuk perusahaan & bulan berjalan (zona perusahaan). */
export function nomorTiketBaru(org: string) {
  const ym = hariIni(zonaOrg(org)).slice(0, 7).replace('-', '');
  const awalan = `TKT-${ym}-`;
  const akhir = db.prepare('SELECT max(CAST(substr(nomor, ?) AS INTEGER)) n FROM tiket WHERE organization_id=? AND nomor LIKE ?')
    .get(awalan.length + 1, org, `${awalan}%`) as { n: number | null };
  return `${awalan}${String((akhir?.n || 0) + 1).padStart(4, '0')}`;
}

function bersihkan(org: string, input: { judul: unknown; customerId?: unknown; deskripsi?: unknown; prioritas?: unknown }) {
  const judul = String(input.judul ?? '').trim().replace(/\s+/g, ' ').slice(0, 150);
  if (judul.length < 3) throw new GalatKolom('judul', 'Judul tiket minimal 3 karakter');
  const deskripsi = String(input.deskripsi ?? '').trim().slice(0, 3000) || null;
  const prioritas = String(input.prioritas || 'sedang');
  if (!LABEL_PRIORITAS_TIKET[prioritas]) throw new GalatKolom('prioritas', 'Pilih prioritas');
  const customerId = String(input.customerId ?? '').trim() || null;
  if (customerId && !db.prepare('SELECT 1 FROM customers WHERE id=? AND organization_id=? AND deleted_at IS NULL').get(customerId, org)) {
    throw new GalatKolom('customerId', 'Pilih pelanggan dari daftar');
  }
  return { judul, deskripsi, prioritas, customerId };
}

/** Buat (id kosong) atau ubah tiket. Nomor dibuat otomatis dan tidak pernah berubah. */
export function simpanTiket(aktor: { id: string; nama: string | null }, org: string, id: string | null, input: Parameters<typeof bersihkan>[1]) {
  const v = bersihkan(org, input);
  if (id) {
    const lama = getTiket(id, org);
    if (!lama) throw new Error('Tiket tidak ditemukan');
    db.prepare('UPDATE tiket SET judul=?, customer_id=?, deskripsi=?, prioritas=?, updated_at=? WHERE id=? AND organization_id=?')
      .run(v.judul, v.customerId, v.deskripsi, v.prioritas, now(), id, org);
    audit(org, 'tiket', id, 'diubah', { nomor: lama.nomor, judul: v.judul }, aktor.id);
    return getTiket(id, org)!;
  }
  const baru = uid('tkt');
  const nomor = writeTx(() => {
    const n = nomorTiketBaru(org);
    db.prepare(`INSERT INTO tiket (id,organization_id,nomor,judul,customer_id,deskripsi,prioritas,status,dibuat_oleh,dibuat_nama,created_at)
                VALUES (?,?,?,?,?,?,?,'terbuka',?,?,?)`)
      .run(baru, org, n, v.judul, v.customerId, v.deskripsi, v.prioritas, aktor.id, aktor.nama, now());
    return n;
  });
  audit(org, 'tiket', baru, 'dibuat', { nomor, judul: v.judul }, aktor.id);
  return getTiket(baru, org)!;
}

/** Ubah status manual (termasuk "Tandai tiket selesai"). Selesai → tanggal selesai dicatat. */
export function ubahStatusTiket(aktor: { id: string }, org: string, id: string, status: unknown) {
  const s = String(status ?? '');
  if (!LABEL_STATUS_TIKET[s]) throw new Error('Status tiket tidak dikenal');
  const t = getTiket(id, org);
  if (!t) throw new Error('Tiket tidak ditemukan');
  db.prepare('UPDATE tiket SET status=?, selesai_at=?, updated_at=? WHERE id=? AND organization_id=?')
    .run(s, s === 'selesai' ? (t.selesai_at || now()) : null, now(), id, org);
  audit(org, 'tiket', id, 'status', { nomor: t.nomor, dari: t.status, ke: s }, aktor.id);
  return { ...t, status: s as Tiket['status'] };
}

/**
 * Tiket untuk tugas: kosong = tanpa tiket. Tiket baru dipilih harus milik perusahaan ini dan
 * berstatus Terbuka/Diproses; tiket yang sudah tertaut ke tugas boleh dipertahankan apa pun statusnya.
 */
export function tiketUntukTugas(org: string, nilai: unknown, tiketLama: string | null = null) {
  const id = String(nilai ?? '').trim() || null;
  if (!id) return null;
  const t = db.prepare('SELECT id, status FROM tiket WHERE id=? AND organization_id=?').get(id, org) as { id: string; status: string } | undefined;
  if (!t) throw new GalatKolom('tiketId', 'Pilih tiket dari daftar');
  if (id !== tiketLama && t.status !== 'terbuka' && t.status !== 'diproses') throw new GalatKolom('tiketId', 'Tiket itu sudah selesai/dibatalkan');
  return id;
}

/** Tugas dibuat/ditautkan ke tiket Terbuka → tiket otomatis Diproses. */
export function prosesTiketDariTugas(org: string, tiketId: string | null, aktorId: string) {
  if (!tiketId) return;
  const n = db.prepare("UPDATE tiket SET status='diproses', updated_at=? WHERE id=? AND organization_id=? AND status='terbuka'").run(now(), tiketId, org).changes;
  if (n) audit(org, 'tiket', tiketId, 'status', { dari: 'terbuka', ke: 'diproses', otomatis: 'tugas pertama' }, aktorId);
}

/** Tiket Terbuka/Diproses seluruh perusahaan (mode gabungan), dengan perusahaannya. */
export const tiketAktifSemua = () => db.prepare(
  "SELECT id, nomor, judul, status, organization_id FROM tiket WHERE status IN ('terbuka','diproses') ORDER BY created_at DESC LIMIT 1000"
).all() as { id: string; nomor: string; judul: string; status: string; organization_id: string }[];
