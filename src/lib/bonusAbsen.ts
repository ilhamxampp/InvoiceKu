import './env';
import { db } from './sqlite';
import { uid, now, audit } from './db';
import { GalatKolom } from './formPintar';

/**
 * Bonus absen (v51): dicatat HARIAN, dibayarkan BERSAMA gaji bulanan.
 *
 * Setiap hari yang punya absen masuk mendapat SATU transaksi di bonus_absen sebesar
 * organizations.bonus_absen_nominal (0 = fitur mati, tidak ada transaksi). Nominal dibekukan saat
 * tercatat: mengubah pengaturan tidak menghitung ulang hari yang sudah tercatat. Transaksi diikat
 * ke periode gaji `bulan` = bulan dari tanggal absen (tanggal sudah dalam zona kantor).
 *
 * Status:
 *   tercatat    menunggu gajian (ikut dijumlah di baris "Bonus absen" gaji periode itu)
 *   dibayar     baris gaji periode itu ditandai Sudah dibayar (otomatis, lihat gajiBulanan.ts)
 *   dibatalkan  absen hari itu dihapus / jam masuknya dikosongkan
 * Bonus TIDAK dijumlahkan ke gaji pokok maupun tunjangan — kolom/barisnya berdiri sendiri.
 *
 * Satu absen = tepat satu transaksi: UNIQUE (karyawan_id, tanggal) + INSERT OR IGNORE, jadi
 * refresh halaman / kiriman ganda tidak pernah membuat baris kedua.
 *
 * Modul ini tidak mengimpor karyawan.ts / staff.ts (keduanya memanggil ke sini).
 */

export type TransaksiBonus = {
  id: string; organization_id: string; karyawan_id: string; absensi_id: string | null; tanggal: string; waktu: string;
  nominal: number; sumber: 'absensi'; bulan: string; status: 'tercatat' | 'dibayar' | 'dibatalkan'; gaji_id: string | null;
  created_at: string; updated_at: string | null;
};

/** Nominal bonus per absen perusahaan (Rp). 0 = tidak ada bonus absen. */
export const nominalBonusAbsen = (org: string) =>
  Number((db.prepare('SELECT bonus_absen_nominal n FROM organizations WHERE id=?').get(org) as { n: number } | undefined)?.n || 0);

/** Akumulasi bonus absen satu karyawan di satu periode (tercatat + dibayar). */
export function akumulasiBonusAbsen(karyawanId: string, bulan: string) {
  const r = db.prepare(
    "SELECT coalesce(sum(nominal),0) total, count(*) hari FROM bonus_absen WHERE karyawan_id=? AND bulan=? AND status IN ('tercatat','dibayar')"
  ).get(karyawanId, bulan) as { total: number; hari: number };
  return { total: Number(r.total), hari: Number(r.hari) };
}

export const transaksiBonusAbsen = (karyawanId: string, bulan: string) => db.prepare(
  'SELECT * FROM bonus_absen WHERE karyawan_id=? AND bulan=? ORDER BY tanggal'
).all(karyawanId, bulan) as TransaksiBonus[];

/**
 * Selaraskan transaksi bonus satu karyawan pada satu tanggal dengan absensinya. Dipanggil setiap
 * kali absensi hari itu berubah (absen masuk, persetujuan absen tanpa lokasi, koreksi / hapus admin).
 *
 *   ada absen masuk, belum ada transaksi  → transaksi baru (bila nominal perusahaan > 0)
 *   ada absen masuk, transaksi dibatalkan → kembali tercatat dengan nominal lamanya
 *   absen masuk hilang, transaksi tercatat → dibatalkan
 * Transaksi yang sudah DIBAYAR tidak pernah diubah dari sini.
 * Mengembalikan transaksi yang BARU tercatat (null bila tidak ada yang baru).
 */
/**
 * Keputusan pemilik (19/12/2026): bonus HANYA untuk absen yang dilakukan karyawan sendiri
 * (absen GPS, atau absen tanpa lokasi yang disetujui). Input/koreksi admin memanggil dengan
 * buatBaru=false: tidak pernah membuat transaksi baru, tetapi tetap boleh membatalkan transaksi
 * tercatat bila jam masuknya dihapus, dan memulihkan transaksi (milik absen sendiri) yang dibatalkan.
 */
export function sinkronBonusAbsen(k: { id: string; organization_id: string }, tanggal: string, opsi: { buatBaru?: boolean } = {}): TransaksiBonus | null {
  const a = db.prepare('SELECT id, masuk_at FROM absensi WHERE karyawan_id=? AND tanggal=?').get(k.id, tanggal) as { id: string; masuk_at: string | null } | undefined;
  const t = db.prepare('SELECT * FROM bonus_absen WHERE karyawan_id=? AND tanggal=?').get(k.id, tanggal) as TransaksiBonus | undefined;
  const waktu = now();
  if (a?.masuk_at) {
    if (!t) {
      if (opsi.buatBaru === false) return null;
      const nominal = nominalBonusAbsen(k.organization_id);
      if (nominal <= 0) return null;
      const id = uid('bab');
      const r = db.prepare(`INSERT OR IGNORE INTO bonus_absen (id,organization_id,karyawan_id,absensi_id,tanggal,waktu,nominal,sumber,bulan,status,created_at)
        VALUES (?,?,?,?,?,?,?,'absensi',?,'tercatat',?)`).run(id, k.organization_id, k.id, a.id, tanggal, a.masuk_at, nominal, tanggal.slice(0, 7), waktu);
      return r.changes ? (db.prepare('SELECT * FROM bonus_absen WHERE id=?').get(id) as TransaksiBonus) : null;
    }
    if (t.status === 'dibatalkan') {
      db.prepare("UPDATE bonus_absen SET status='tercatat', absensi_id=?, waktu=?, updated_at=? WHERE id=?").run(a.id, a.masuk_at, waktu, t.id);
    } else if (t.status === 'tercatat' && (t.absensi_id !== a.id || t.waktu !== a.masuk_at)) {
      db.prepare('UPDATE bonus_absen SET absensi_id=?, waktu=?, updated_at=? WHERE id=?').run(a.id, a.masuk_at, waktu, t.id);
    }
    return null;
  }
  if (t?.status === 'tercatat') db.prepare("UPDATE bonus_absen SET status='dibatalkan', updated_at=? WHERE id=?").run(waktu, t.id);
  return null;
}

/** Baris gaji ditandai Sudah dibayar → seluruh bonus tercatat periode itu ikut dibayar. */
export function bayarBonusAbsen(gaji: { id: string; karyawan_id: string; bulan: string }) {
  return db.prepare("UPDATE bonus_absen SET status='dibayar', gaji_id=?, updated_at=? WHERE karyawan_id=? AND bulan=? AND status='tercatat'")
    .run(gaji.id, now(), gaji.karyawan_id, gaji.bulan).changes;
}

/** Status gaji dikembalikan ke Belum dibayar → bonus periode itu kembali tercatat. */
export function batalBayarBonusAbsen(gaji: { id: string; karyawan_id: string; bulan: string }) {
  return db.prepare("UPDATE bonus_absen SET status='tercatat', gaji_id=NULL, updated_at=? WHERE karyawan_id=? AND bulan=? AND status='dibayar'")
    .run(now(), gaji.karyawan_id, gaji.bulan).changes;
}

/** Ubah nominal bonus per absen. Pemanggil WAJIB sudah memeriksa izin 'bonus.absen'. */
export function simpanNominalBonusAbsen(pelaku: { id: string; nama: string | null }, org: string, nilai: unknown) {
  const teks = String(nilai ?? '').replace(/[^\d]/g, '');
  if (String(nilai ?? '').trim() === '') throw new GalatKolom('bonusAbsen', 'Isi nominal bonus per absen (0 untuk menonaktifkan)');
  if (teks.length > 9) throw new GalatKolom('bonusAbsen', 'Nominal terlalu besar');
  const baru = Number(teks || 0);
  const lama = nominalBonusAbsen(org);
  if (baru === lama) return { lama, baru, berubah: false };
  db.transaction(() => {
    db.prepare('UPDATE organizations SET bonus_absen_nominal=? WHERE id=?').run(baru, org);
    db.prepare('INSERT INTO bonus_absen_log (id,organization_id,oleh,oleh_nama,nilai_lama,nilai_baru,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(uid('bal'), org, pelaku.id, pelaku.nama, lama, baru, now());
  })();
  audit(org, 'organization', org, 'bonus_absen', { lama, baru }, pelaku.id);
  return { lama, baru, berubah: true };
}

export const riwayatNominalBonusAbsen = (org: string, limit = 5) => db.prepare(
  'SELECT * FROM bonus_absen_log WHERE organization_id=? ORDER BY created_at DESC LIMIT ?'
).all(org, limit) as { oleh_nama: string | null; nilai_lama: number; nilai_baru: number; created_at: string }[];
