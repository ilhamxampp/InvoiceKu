import './env';
import { db } from './sqlite';
import { uid, now, audit } from './db';
import { GalatKolom } from './formPintar';
import type { Karyawan } from './karyawan';
import { buatCicilan, hapusCicilanBelumLunas, lunaskanSisaCicilan, ubahMetodeBayar, metodeSah, type Pelaku } from './cicilan';

/**
 * Pinjaman / kasbon karyawan. Karyawan mengajukan (wajib PIN verifikasi), superuser
 * perusahaan atau super admin memutuskan, lalu menandai lunas.
 *
 *   diajukan → disetujui → lunas
 *            ↘ ditolak   ↘ ditolak (persetujuan dibatalkan: cicilan yang belum lunas dihapus)
 *
 * Disetujui → jadwal cicilan dibuat otomatis (lib/cicilan.ts). Metode bayar (potong gaji bawaan /
 * transfer manual) dipilih saat disetujui dan bisa diubah selama cicilan belum berjalan.
 */

export type Pinjaman = {
  id: string; organization_id: string; karyawan_id: string; jenis: 'pinjaman' | 'kasbon'; nominal: number; tenor_bulan: number;
  keterangan: string | null; status: 'diajukan' | 'disetujui' | 'ditolak' | 'lunas'; catatan_putusan: string | null; metode_bayar: 'potong_gaji' | 'transfer';
  diputus_oleh: string | null; diputus_at: string | null; lunas_at: string | null; created_at: string;
  nama_lengkap?: string; nama_perusahaan?: string; divisi_nama?: string | null;
};

export const LABEL_JENIS_PINJAMAN: Record<string, string> = { pinjaman: 'Pinjaman', kasbon: 'Kasbon' };
export const LABEL_STATUS_PINJAMAN: Record<string, string> = { diajukan: 'Diajukan', disetujui: 'Disetujui', ditolak: 'Ditolak', lunas: 'Lunas' };

const KOLOM = `p.*, k.nama_lengkap, o.name nama_perusahaan, (SELECT nama FROM divisi d WHERE d.id=k.divisi_id) divisi_nama`;
const DARI = 'FROM pinjaman p JOIN karyawan k ON k.id=p.karyawan_id JOIN organizations o ON o.id=p.organization_id';

export const getPinjaman = (id: string, org?: string | null) => db.prepare(
  `SELECT ${KOLOM} ${DARI} WHERE p.id=? AND (? IS NULL OR p.organization_id=?)`
).get(id, org ?? null, org ?? null) as Pinjaman | undefined;

export const pinjamanSaya = (k: Karyawan) => db.prepare(
  `SELECT ${KOLOM} ${DARI} WHERE p.karyawan_id=? ORDER BY p.created_at DESC LIMIT 100`
).all(k.id) as Pinjaman[];

/** Semua pengajuan satu perusahaan (atau semua bila org null); yang diajukan di atas. */
export function daftarPinjaman(org: string | null, status?: string | null) {
  const s = status && LABEL_STATUS_PINJAMAN[status] ? status : null;
  return db.prepare(
    `SELECT ${KOLOM} ${DARI} WHERE (? IS NULL OR p.organization_id=?) AND (? IS NULL OR p.status=?)
     ORDER BY p.status<>'diajukan', p.status<>'disetujui', p.created_at DESC LIMIT 300`
  ).all(org, org, s, s) as Pinjaman[];
}

/** Total yang masih berjalan (disetujui, belum lunas) milik karyawan. */
export const pinjamanBerjalan = (karyawanId: string) =>
  Number((db.prepare("SELECT coalesce(sum(nominal),0) n FROM pinjaman WHERE karyawan_id=? AND status='disetujui'").get(karyawanId) as any).n);

/** Karyawan mengajukan. PIN diperiksa pemanggil (lihat cekPin di akunStaff). */
export function ajukanPinjaman(k: Karyawan, input: { jenis: unknown; nominal: unknown; tenor: unknown; keterangan: unknown }) {
  const jenis = String(input.jenis || 'pinjaman');
  if (!LABEL_JENIS_PINJAMAN[jenis]) throw new GalatKolom('jenis', 'Pilih jenis: Pinjaman atau Kasbon');
  const nominal = Number(String(input.nominal ?? '').replace(/[^\d]/g, '') || 0);
  if (!Number.isSafeInteger(nominal) || nominal < 10_000) throw new GalatKolom('nominal', 'Nominal minimal Rp 10.000');
  if (nominal > 1_000_000_000) throw new GalatKolom('nominal', 'Nominal terlalu besar');
  const tenor = jenis === 'kasbon' ? 1 : Number(String(input.tenor ?? '1').trim() || 1);
  if (!Number.isInteger(tenor) || tenor < 1 || tenor > 60) throw new GalatKolom('tenor', 'Tenor 1–60 bulan');
  const keterangan = String(input.keterangan ?? '').trim().slice(0, 500) || null;
  if (!keterangan || keterangan.length < 3) throw new GalatKolom('keterangan', 'Keperluan wajib diisi');
  if (db.prepare("SELECT 1 FROM pinjaman WHERE karyawan_id=? AND status='diajukan'").get(k.id)) {
    throw new GalatKolom('nominal', 'Masih ada pengajuan yang menunggu keputusan — tunggu diputus dulu');
  }
  const id = uid('pjm');
  db.prepare('INSERT INTO pinjaman (id,organization_id,karyawan_id,jenis,nominal,tenor_bulan,keterangan,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, k.organization_id, k.id, jenis, nominal, tenor, keterangan, 'diajukan', now());
  audit(k.organization_id, 'pinjaman', id, 'diajukan', { jenis, nominal, tenor }, k.user_id);
  return getPinjaman(id, k.organization_id)!;
}

/** Karyawan membatalkan pengajuannya selama belum diputus. */
export function batalkanPinjaman(k: Karyawan, id: string) {
  const p = getPinjaman(id, k.organization_id);
  if (!p || p.karyawan_id !== k.id) throw new Error('Pengajuan tidak ditemukan');
  if (p.status !== 'diajukan') throw new Error('Pengajuan yang sudah diputus tidak bisa dibatalkan');
  db.prepare('DELETE FROM pinjaman WHERE id=?').run(id);
  audit(k.organization_id, 'pinjaman', id, 'dibatalkan', { nominal: p.nominal }, k.user_id);
}

/**
 * Pengelola: setujui / tolak (yang diajukan) atau tandai lunas (yang disetujui).
 * `org` null = super admin, perusahaan diambil dari pengajuannya.
 */
export function putuskanPinjaman(aktor: { id: string; nama?: string | null }, org: string | null, id: string, aksi: string, catatan: unknown, metode?: unknown) {
  const p = getPinjaman(id, org);
  if (!p) throw new Error('Pengajuan tidak ditemukan');
  const pelaku: Pelaku = { oleh: aktor.id, nama: aktor.nama ?? null };
  if (aksi === 'metode') {
    // Metode bayar bisa diubah selama cicilan belum berjalan (lib/cicilan.ts).
    ubahMetodeBayar(p, metode, pelaku);
    return { ...p, metode_bayar: metodeSah(metode) };
  }
  const waktu = now();
  const isi = String(catatan ?? '').trim().slice(0, 300) || null;
  if (aksi === 'tolak' && p.status === 'disetujui') {
    // Persetujuan dibatalkan: cicilan yang belum lunas dihapus, yang sudah lunas dibiarkan.
    let dihapus = 0;
    db.transaction(() => {
      db.prepare("UPDATE pinjaman SET status='ditolak', catatan_putusan=COALESCE(?, catatan_putusan), diputus_oleh=?, diputus_at=? WHERE id=?").run(isi, aktor.id, waktu, id);
      dihapus = hapusCicilanBelumLunas(id, pelaku);
    })();
    audit(p.organization_id, 'pinjaman', id, 'dibatalkan', { karyawan: p.nama_lengkap, nominal: p.nominal, cicilanDihapus: dihapus }, aktor.id);
    return { ...p, status: 'ditolak' as const };
  }
  if (aksi === 'setujui' || aksi === 'tolak') {
    if (p.status !== 'diajukan') throw new Error(`Pengajuan ini sudah ${LABEL_STATUS_PINJAMAN[p.status]!.toLowerCase()}`);
    const status = aksi === 'setujui' ? 'disetujui' : 'ditolak';
    db.transaction(() => {
      db.prepare('UPDATE pinjaman SET status=?, catatan_putusan=?, diputus_oleh=?, diputus_at=?, metode_bayar=? WHERE id=?').run(status, isi, aktor.id, waktu, metodeSah(metode), id);
      // Metode bayar disimpan dulu: cicilan potong gaji langsung disinkronkan ke gaji bulanan.
      if (status === 'disetujui') buatCicilan({ ...p, diputus_at: waktu }, pelaku);
    })();
    audit(p.organization_id, 'pinjaman', id, status, { karyawan: p.nama_lengkap, nominal: p.nominal }, aktor.id);
    return { ...p, status };
  }
  if (aksi === 'buat-cicilan') {
    // Pinjaman yang disetujui sebelum ada fitur cicilan. Idempoten.
    if (p.status !== 'disetujui') throw new Error('Jadwal cicilan hanya untuk pinjaman yang disetujui');
    const n = db.transaction(() => buatCicilan(p, pelaku))();
    if (!n) throw new Error('Pinjaman ini sudah punya jadwal cicilan');
    audit(p.organization_id, 'pinjaman', id, 'cicilan', { jumlah: n }, aktor.id);
    return p;
  }
  if (aksi === 'lunas') {
    if (p.status !== 'disetujui') throw new Error('Hanya pinjaman yang disetujui yang bisa ditandai lunas');
    db.transaction(() => {
      db.prepare("UPDATE pinjaman SET status='lunas', lunas_at=? WHERE id=?").run(waktu, id);
      // Sisa cicilan ikut lunas — tidak lagi dipotong dari gaji.
      lunaskanSisaCicilan(id, pelaku);
    })();
    audit(p.organization_id, 'pinjaman', id, 'lunas', { karyawan: p.nama_lengkap, nominal: p.nominal }, aktor.id);
    return { ...p, status: 'lunas' as const };
  }
  throw new Error('Aksi tidak dikenal');
}
