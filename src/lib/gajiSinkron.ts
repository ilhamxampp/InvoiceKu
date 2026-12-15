import { db } from './sqlite';
import { uid, now } from './db';
import { hariIni } from './waktu';

/**
 * Sinkron gaji pokok & tunjangan antara data karyawan (karyawan.gaji / .tunjangan) dan gaji bulanan BULAN BERJALAN yang
 * belum dibayar. Bulan sebelumnya tidak pernah ikut berubah — hanya bisa dikoreksi manual satu per
 * satu di Gaji bulanan. Modul kecil tanpa ketergantungan ke platform/karyawan supaya bisa dipakai
 * dari dua arah (karyawan.ts dan gajiBulanan.ts).
 *
 * WAJIB dipanggil di dalam transaksi pemanggil — kalau salah satu langkah gagal, semuanya batal.
 * Komponen bonus/lembur/potongan/cicilan tidak pernah disentuh; baris yang sudah dibayar juga tidak.
 */

/** Komponen yang ikut disinkronkan dari data karyawan. */
export type KomponenSinkron = 'gaji' | 'tunjangan';
const KOLOM: Record<KomponenSinkron, string> = { gaji: 'gaji', tunjangan: 'tunjangan' };

export type PelakuGaji = { oleh: string | null; nama: string | null; sumber: 'admin' | 'invoiceku' | 'staff' };

/** Bulan berjalan (WIB), YYYY-MM. */
export const bulanBerjalan = () => hariIni('Asia/Jakarta').slice(0, 7);

/** Periode bulan berjalan karyawan yang belum dibayar (selain baris `kecuali`) — 0 atau 1 periode. */
export const periodeBelumDibayar = (karyawanId: string, kecuali: string | null = null) =>
  db.prepare("SELECT bulan FROM gaji_bulanan WHERE karyawan_id=? AND bulan=? AND status<>'dibayar' AND (? IS NULL OR id<>?)").pluck()
    .all(karyawanId, bulanBerjalan(), kecuali, kecuali) as string[];

/** Catat perubahan gaji pokok / tunjangan ke gaji_log. */
export function catatGajiPokok(k: { id: string; organization_id: string; nama: string }, lama: number | null, baru: number, pelaku: PelakuGaji, periode: string[], komponen: KomponenSinkron = 'gaji') {
  db.prepare('INSERT INTO gaji_log (id,organization_id,karyawan_id,nama,oleh,oleh_nama,sumber,gaji_lama,gaji_baru,periode,komponen,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(uid('gjl'), k.organization_id, k.id, k.nama, pelaku.oleh, pelaku.nama, pelaku.sumber, lama, baru, JSON.stringify([...new Set(periode)].sort()), komponen, now());
}

/**
 * Terapkan gaji pokok baru ke gaji bulanan BULAN BERJALAN yang belum dibayar (selain `kecuali`)
 * dan catat ke gaji_log. `periodeTambahan` = periode yang diubah langsung oleh pemanggil.
 */
export function terapkanGajiPokok(k: { id: string; organization_id: string; nama: string }, lama: number | null, baru: number,
  pelaku: PelakuGaji, opsi: { kecuali?: string | null; periodeTambahan?: string[] } = {}, komponen: KomponenSinkron = 'gaji') {
  const periode = periodeBelumDibayar(k.id, opsi.kecuali ?? null);
  if (periode.length) {
    db.prepare(`UPDATE gaji_bulanan SET ${KOLOM[komponen]}=?, updated_at=? WHERE karyawan_id=? AND bulan=? AND status<>'dibayar' AND (? IS NULL OR id<>?)`)
      .run(baru, now(), k.id, bulanBerjalan(), opsi.kecuali ?? null, opsi.kecuali ?? null);
  }
  const semua = [...new Set([...(opsi.periodeTambahan || []), ...periode])].sort();
  catatGajiPokok(k, lama, baru, pelaku, semua, komponen);
  return semua;
}
