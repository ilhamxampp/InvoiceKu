import './env';
import { db } from './sqlite';
import { uid, now } from './db';
import { hariIni } from './waktu';
import { auditPlatform, type SuperAdmin } from './platform';
import { AksesDitolak } from './akses';

/** Gaji bulanan boleh dikelola semua akun dashboard admin: utama, super admin, dan Owner. */
function wajibAdmin(a: SuperAdmin | null | undefined) {
  if (!a) throw new Error('Sesi berakhir, silakan masuk lagi');
}
import { terapkanGajiPokok, periodeBelumDibayar, catatGajiPokok } from './gajiSinkron';
import { GalatKolom } from './formPintar';
import { sinkronCicilanGaji, lunaskanCicilanGaji, batalLunasCicilanGaji, adaCicilanPinjaman } from './cicilan';
import { bayarBonusAbsen, batalBayarBonusAbsen } from './bonusAbsen';

/**
 * Gaji bulanan karyawan. Baris periode berjalan dibuat OTOMATIS tiap tanggal 1 pukul 00.05 waktu
 * kantor perusahaan (lib/gajiOtomatis.ts — tidak ada tombol Generate lagi). Gaji pokok tersinkron dua arah dengan data karyawan untuk baris
 * yang BELUM dibayar (lib/gajiSinkron.ts); baris yang sudah dibayar hanya berubah lewat edit manual.
 * Komponen bonus/lembur/potongan diisi manual per baris dan tidak pernah ditimpa otomatis. Kolom
 * cicilan terisi otomatis dari cicilan pinjaman periode itu (lib/cicilan.ts); tanpa pinjaman, manual.
 *
 * Rumus (ditampilkan apa adanya di layar & slip):
 *   Subtotal (Total gaji) = Gaji pokok + Tunjangan (+ Bonus + Lembur bila BONUS_LEMBUR_AKTIF)
 *   Bonus absen           = jumlah transaksi bonus_absen periode itu (lib/bonusAbsen.ts) — baris
 *                           terpisah, TIDAK masuk gaji pokok/tunjangan, tetapi DIBAYAR bersama gaji
 *   Total diterima        = Subtotal + Bonus absen − Potongan − Cicilan pinjaman
 * Bonus kehadiran (bonus absensi × hari hadir) DI LUAR gaji: ditampilkan terpisah, tidak dijumlahkan.
 */

/**
 * Komponen Bonus & Lembur DIMATIKAN SEMENTARA (keputusan pengguna 07/12/2026): tidak tampil di
 * halaman gaji & slip, dan tidak dijumlahkan ke Total gaji. Kolom gaji_bulanan.bonus/lembur tetap
 * ada dan isinya tidak diubah (saat dimatikan, semua baris produksi bernilai 0). Untuk
 * mengembalikan: ubah ke `true` — tampilan, slip, dan rumus ikut kembali.
 */
export const BONUS_LEMBUR_AKTIF = false;

export const BULAN_POLA = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Bulan berjalan di zona itu (bawaan WIB — dipakai halaman lintas perusahaan /admin). */
export const bulanSekarang = (zona: string = 'Asia/Jakarta') => hariIni(zona).slice(0, 7);
export const bulanSah = (b: unknown, zona?: string) => (typeof b === 'string' && BULAN_POLA.test(b) && b <= bulanSekarang(zona) ? b : bulanSekarang(zona));

export type BarisGaji = {
  id: string; organization_id: string; karyawan_id: string; bulan: string; nama: string; jabatan: string | null; bank_nama: string | null; bank_nomor: string | null;
  gaji: number; tunjangan: number; bonus: number; lembur: number; potongan: number; cicilan: number; total: number; diterima: number;
  /** Bonus kehadiran (bonus absensi × hari hadir) — DI LUAR gaji, tidak masuk total/diterima. */
  bonus_kehadiran: number; hari_hadir: number; cicilan_pinjaman: number;
  /** Bonus absen periode ini (v51) — baris terpisah, DIBAYAR bersama gaji (masuk total diterima). */
  bonus_absen: number; hari_bonus_absen: number; bonus_absen_tertunda: number;
  /** Bonus aktivitas harian yang TERCATAT (bonus_aktivitas_hari) — juga DI LUAR gaji. */
  bonus_aktivitas: number; hari_bonus_aktivitas: number;
  /** Gaji pokok + tunjangan periode ini & bulan sebelumnya (null = belum ada data bulan lalu). */
  pokok_tunjangan: number; pokok_tunjangan_lalu: number | null;
  status: string; dibayar_at: string | null; ada_karyawan: number;
  /** Pengubah status bayar terakhir (gaji_status_log). */
  status_oleh: string | null; status_at: string | null;
};

/** Total gaji = pokok + tunjangan (+ bonus + lembur bila komponennya aktif). */
const TOTAL = BONUS_LEMBUR_AKTIF ? '(g.gaji + g.tunjangan + g.bonus + g.lembur)' : '(g.gaji + g.tunjangan)';
/** Bonus absen periode itu (transaksi tercatat + dibayar) — v51, dibayar bersama gaji. */
const BONUS_ABSEN = "(SELECT coalesce(sum(x.nominal),0) FROM bonus_absen x WHERE x.karyawan_id=g.karyawan_id AND x.bulan=g.bulan AND x.status IN ('tercatat','dibayar'))";
const HARI_BONUS_ABSEN = "(SELECT count(*) FROM bonus_absen x WHERE x.karyawan_id=g.karyawan_id AND x.bulan=g.bulan AND x.status IN ('tercatat','dibayar'))";
/** Bonus absen yang masuk SETELAH baris gaji ditandai dibayar (belum ikut dibayarkan). */
const BONUS_ABSEN_TERTUNDA = "(SELECT coalesce(sum(x.nominal),0) FROM bonus_absen x WHERE x.karyawan_id=g.karyawan_id AND x.bulan=g.bulan AND x.status='tercatat' AND g.status='dibayar')";
/** Total diterima = subtotal + bonus absen − potongan − cicilan. Bonus kehadiran & aktivitas TIDAK termasuk. */
const DITERIMA = `(${TOTAL} + ${BONUS_ABSEN} - g.potongan - g.cicilan)`;
/** Hari hadir karyawan di bulan baris gaji (absen masuk tercatat). */
const HADIR = "(SELECT count(*) FROM absensi a WHERE a.karyawan_id=g.karyawan_id AND substr(a.tanggal,1,7)=g.bulan AND a.masuk_at IS NOT NULL)";
const STATUS_TERAKHIR = `(SELECT l.oleh_nama FROM gaji_status_log l WHERE l.gaji_id=g.id ORDER BY l.created_at DESC, l.rowid DESC LIMIT 1) status_oleh,
  (SELECT l.created_at FROM gaji_status_log l WHERE l.gaji_id=g.id ORDER BY l.created_at DESC, l.rowid DESC LIMIT 1) status_at`;
const KOLOM_GAJI = `g.*, ${STATUS_TERAKHIR}, ${TOTAL} total, ${DITERIMA} diterima, (k.id IS NOT NULL) ada_karyawan, ${HADIR} hari_hadir,
  ${HADIR} * COALESCE(k.bonus_absensi,0) bonus_kehadiran,
  ${BONUS_ABSEN} bonus_absen, ${HARI_BONUS_ABSEN} hari_bonus_absen, ${BONUS_ABSEN_TERTUNDA} bonus_absen_tertunda,
  (SELECT coalesce(sum(b.nominal),0) FROM bonus_aktivitas_hari b WHERE b.karyawan_id=g.karyawan_id AND substr(b.tanggal,1,7)=g.bulan AND b.status='dapat') bonus_aktivitas,
  (SELECT count(*) FROM bonus_aktivitas_hari b WHERE b.karyawan_id=g.karyawan_id AND substr(b.tanggal,1,7)=g.bulan AND b.status='dapat') hari_bonus_aktivitas,
  EXISTS (SELECT 1 FROM pinjaman_cicilan c WHERE c.karyawan_id=g.karyawan_id AND c.bulan=g.bulan) cicilan_pinjaman,
  (g.gaji + g.tunjangan) pokok_tunjangan,
  (SELECT p.gaji + p.tunjangan FROM gaji_bulanan p WHERE p.karyawan_id=g.karyawan_id AND p.bulan=substr(date(g.bulan || '-01', '-1 month'),1,7)) pokok_tunjangan_lalu`;

/**
 * Urutan bawaan daftar gaji (di server, SQL): dasar pengurutan = TOTAL DITERIMA (kolom "Total diterima"
 * = gaji pokok + tunjangan + bonus absen − potongan − cicilan; lihat DITERIMA), terbesar dulu.
 * Nilai sama → nama karyawan A–Z, lalu id, supaya urutan stabil di setiap muat.
 */
const URUT_DITERIMA = 'diterima DESC, g.nama COLLATE NOCASE ASC, g.id ASC';
/** Urutan untuk peran yang tidak boleh melihat nominal: nama saja (urutan nominal akan membocorkan peringkat gaji). */
const URUT_NAMA = 'g.nama COLLATE NOCASE ASC, g.id ASC';

/**
 * Daftar gaji satu perusahaan di satu bulan — bawaan diurutkan dari TOTAL DITERIMA terbesar.
 * `menurutNominal` false = urut nama (untuk peran tanpa hak melihat nominal).
 */
export const daftarGaji = (org: string, bulan: string, menurutNominal = true) => db.prepare(
  `SELECT ${KOLOM_GAJI}
   FROM gaji_bulanan g LEFT JOIN karyawan k ON k.id=g.karyawan_id
   WHERE g.organization_id=? AND g.bulan=?
   ORDER BY ${menurutNominal ? URUT_DITERIMA : URUT_NAMA}`
).all(org, bulan) as BarisGaji[];

/** Satu baris gaji (untuk slip). `org` diisi = baris perusahaan lain dianggap tidak ada. */
export const barisGaji = (id: string, org: string | null = null) => db.prepare(
  `SELECT ${KOLOM_GAJI}, o.name nama_perusahaan, o.zona
   FROM gaji_bulanan g LEFT JOIN karyawan k ON k.id=g.karyawan_id JOIN organizations o ON o.id=g.organization_id
   WHERE g.id=? AND (? IS NULL OR g.organization_id=?)`
).get(id, org, org) as (BarisGaji & { nama_perusahaan: string; zona: string | null }) | undefined;

/** Ringkasan per perusahaan untuk tab: jumlah karyawan, total diterima, sudah dibayar. */
export const ringkasGaji = (bulan: string) => db.prepare(
  `SELECT g.organization_id org, count(*) jumlah, COALESCE(SUM(${DITERIMA}),0) total, COALESCE(SUM(${TOTAL}),0) total_gaji,
     COALESCE(SUM(CASE WHEN g.status='dibayar' THEN ${DITERIMA} END),0) dibayar, SUM(g.status='dibayar') jumlah_dibayar
   FROM gaji_bulanan g WHERE g.bulan=? GROUP BY g.organization_id`
).all(bulan) as { org: string; jumlah: number; total: number; dibayar: number; jumlah_dibayar: number }[];

/**
 * Daftar gaji untuk PORTAL PLATFORM (/admin/gaji): hanya nama, perusahaan, dan status bayar.
 *
 * Sengaja TIDAK memilih kolom nominal (gaji pokok, tunjangan, bonus, lembur, potongan, cicilan),
 * jabatan, maupun rekening — nilainya tidak pernah meninggalkan server untuk permukaan /admin.
 * Data lengkap tetap ada di halaman gaji milik perusahaan (invoiceku.test/karyawan/gaji).
 * `org` null = semua perusahaan.
 */
export const daftarGajiPlatform = (org: string | null, bulan: string) => db.prepare(
  `SELECT g.id, g.karyawan_id, g.nama, g.status, g.dibayar_at, g.bulan, o.name perusahaan, (k.id IS NOT NULL) ada_karyawan, ${STATUS_TERAKHIR},
          g.gaji, g.tunjangan, g.potongan, g.cicilan, ${TOTAL} total, ${DITERIMA} diterima, ${BONUS_ABSEN} bonus_absen, ${HARI_BONUS_ABSEN} hari_bonus_absen
   FROM gaji_bulanan g LEFT JOIN karyawan k ON k.id=g.karyawan_id JOIN organizations o ON o.id=g.organization_id
   WHERE g.bulan=? AND (? IS NULL OR g.organization_id=?)
   ORDER BY ${URUT_DITERIMA}`
).all(bulan, org, org) as { id: string; karyawan_id: string; nama: string; status: string; dibayar_at: string | null; bulan: string; perusahaan: string; ada_karyawan: number; status_oleh: string | null; status_at: string | null;
  /** Nominal — ditampilkan untuk semua super admin di /admin/gaji. */
  gaji: number; tunjangan: number; potongan: number; cicilan: number; total: number; diterima: number; bonus_absen: number; hari_bonus_absen: number }[];

/** Ringkasan untuk portal platform: hanya JUMLAH karyawan (tanpa nominal rupiah). */
export const ringkasGajiPlatform = (bulan: string) => db.prepare(
  `SELECT g.organization_id org, count(*) jumlah, SUM(g.status='dibayar') jumlah_dibayar
   FROM gaji_bulanan g WHERE g.bulan=? GROUP BY g.organization_id`
).all(bulan) as { org: string; jumlah: number; jumlah_dibayar: number }[];

/** Bulan-bulan yang punya data (terbaru dulu), untuk pilihan bulan. */
export const bulanTersedia = () => (db.prepare('SELECT DISTINCT bulan FROM gaji_bulanan ORDER BY bulan DESC LIMIT 36').pluck().all() as string[]);

/** Siapa yang mengubah status bayar: pengguna invoiceku.test (halaman gaji perusahaan) atau akun portal platform. */
export type PengubahStatus = { jenis: 'pengguna' | 'platform'; id: string; nama: string | null };

/**
 * Ubah status bayar satu baris (Belum ⇄ Sudah dibayar), dua arah. `org` diisi untuk pengguna
 * perusahaan: baris perusahaan lain DITOLAK (AksesDitolak) — tidak pernah menyeberang perusahaan.
 * Setiap perubahan dicatat di gaji_status_log (siapa, kapan, dari → ke). Tanpa nominal.
 */
export function ubahStatusGaji(p: PengubahStatus, id: unknown, dibayar: boolean, org: string | null) {
  const g = db.prepare('SELECT id, organization_id, karyawan_id, nama, bulan, status FROM gaji_bulanan WHERE id=?').get(String(id ?? '')) as any;
  if (!g) throw new Error('Data gaji tidak ditemukan');
  if (org !== null && g.organization_id !== org) throw new AksesDitolak('Data gaji ini bukan milik perusahaan Anda');
  const ke = dibayar ? 'dibayar' : 'belum';
  if (g.status === ke) return { ...g, berubah: false } as { organization_id: string; nama: string; bulan: string; berubah: boolean };
  const pelaku = { oleh: p.jenis === 'platform' ? p.id : p.id, nama: p.nama };
  db.transaction(() => {
    // Pastikan cicilan potong gaji periode ini sudah tertaut ke baris gaji sebelum ditandai dibayar.
    if (dibayar) sinkronCicilanGaji({ karyawanId: g.karyawan_id, bulan: g.bulan }, pelaku);
    db.prepare('UPDATE gaji_bulanan SET status=?, dibayar_at=?, dibayar_oleh=?, updated_at=? WHERE id=?')
      .run(ke, dibayar ? now() : null, dibayar ? (p.jenis === 'platform' ? p.id : `pengguna:${p.id}`) : null, now(), g.id);
    catatStatus(p, g, ke);
    // Gaji dibayar → cicilan pinjaman periode itu Lunas; dibatalkan → kembali "Dipotong gaji".
    if (dibayar) lunaskanCicilanGaji(g, pelaku); else { batalLunasCicilanGaji(g.id, pelaku); sinkronCicilanGaji({ karyawanId: g.karyawan_id, bulan: g.bulan }, pelaku); }
    // Bonus absen periode itu ikut dibayar / kembali tercatat bersama gajinya (tidak ada pencairan terpisah).
    if (dibayar) bayarBonusAbsen(g); else batalBayarBonusAbsen(g);
  })();
  return { ...g, berubah: true } as { organization_id: string; nama: string; bulan: string; berubah: boolean };
}

/** Tandai semua baris satu perusahaan di satu bulan sudah dibayar (dicatat per baris). */
export function tandaiSemuaDibayar(p: PengubahStatus, org: string, bulan: string) {
  let n = 0;
  const pelaku = { oleh: p.id, nama: p.nama };
  db.transaction(() => {
    sinkronCicilanGaji({ org, bulan }, pelaku);
    const baris = db.prepare("SELECT id, organization_id, karyawan_id, bulan, status FROM gaji_bulanan WHERE organization_id=? AND bulan=? AND status<>'dibayar'").all(org, bulan) as any[];
    const ubah = db.prepare("UPDATE gaji_bulanan SET status='dibayar', dibayar_at=?, dibayar_oleh=?, updated_at=? WHERE id=?");
    for (const g of baris) {
      ubah.run(now(), p.jenis === 'platform' ? p.id : `pengguna:${p.id}`, now(), g.id);
      catatStatus(p, g, 'dibayar');
      lunaskanCicilanGaji(g, pelaku);
      bayarBonusAbsen(g);
      n++;
    }
  })();
  return n;
}

function catatStatus(p: PengubahStatus, g: { id: string; organization_id: string; status: string }, ke: string) {
  db.prepare('INSERT INTO gaji_status_log (id,gaji_id,organization_id,dari,ke,oleh_jenis,oleh_id,oleh_nama,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(uid('gsl'), g.id, g.organization_id, g.status, ke, p.jenis, p.id, p.nama, now());
}

/** Jumlah baris yang BELUM dibayar (untuk konfirmasi "Tandai semua dibayar"). */
export const jumlahBelumDibayar = (org: string, bulan: string) =>
  (db.prepare("SELECT count(*) n FROM gaji_bulanan WHERE organization_id=? AND bulan=? AND status<>'dibayar'").get(org, bulan) as { n: number }).n;

/** Portal platform: tandai satu baris dibayar / belum (semua perusahaan). */
export function tandaiGaji(admin: SuperAdmin, id: unknown, dibayar: boolean) {
  wajibAdmin(admin);
  const g = ubahStatusGaji({ jenis: 'platform', id: admin.id, nama: admin.name }, id, dibayar, null);
  auditPlatform(admin.id, dibayar ? 'gaji.dibayar' : 'gaji.batal_dibayar', (g as any).id, { nama: g.nama, bulan: g.bulan });
  return g;
}

/** Portal platform: tandai semua gaji satu perusahaan di satu bulan sudah dibayar. */
export function tandaiSemuaGaji(admin: SuperAdmin, org: string, bulan: string) {
  wajibAdmin(admin);
  const n = tandaiSemuaDibayar({ jenis: 'platform', id: admin.id, nama: admin.name }, org, bulan);
  auditPlatform(admin.id, 'gaji.dibayar_semua', org, { bulan, jumlah: n });
  return n;
}

/**
 * Edit satu baris gaji bulanan (periode mana pun, termasuk yang sudah dibayar — koreksi manual).
 * Gaji POKOK berubah:
 *   baris bulan berjalan → gaji di data karyawan ikut diperbarui (satu transaksi);
 *   baris bulan lalu     → hanya baris itu yang berubah; data karyawan & bulan lain tidak.
 * Semua perubahan gaji pokok dicatat di gaji_log. Komponen hanya berlaku untuk baris ini.
 */
export function ubahBarisGaji(admin: SuperAdmin, id: unknown, isi: Record<string, unknown>) {
  wajibAdmin(admin);
  const g = db.prepare('SELECT * FROM gaji_bulanan WHERE id=?').get(String(id ?? '')) as any;
  if (!g) throw new Error('Data gaji tidak ditemukan');
  const angka = (n: string, label: string) => {
    const t = String(isi[n] ?? '').replace(/[^\d]/g, '');
    if (t.length > 12) throw new GalatKolom(n, `${label} terlalu besar`);
    return t ? Number(t) : 0;
  };
  // Cicilan pinjaman periode ini diatur otomatis; isian cicilan dari form diabaikan.
  const cicilanOtomatis = adaCicilanPinjaman(g.karyawan_id, g.bulan);
  const v = {
    gaji: angka('gaji', 'Gaji pokok'), tunjangan: isi.tunjangan === undefined ? Number(g.tunjangan || 0) : angka('tunjangan', 'Tunjangan'),
    // Bonus & lembur dimatikan: isian diabaikan, nilai tersimpan tidak diubah.
    bonus: BONUS_LEMBUR_AKTIF ? angka('bonus', 'Bonus') : Number(g.bonus || 0),
    lembur: BONUS_LEMBUR_AKTIF ? angka('lembur', 'Lembur') : Number(g.lembur || 0),
    potongan: angka('potongan', 'Potongan'),
    cicilan: cicilanOtomatis ? Number(g.cicilan || 0) : angka('cicilan', 'Cicilan'),
  };
  if (v.gaji + v.tunjangan + (BONUS_LEMBUR_AKTIF ? v.bonus + v.lembur : 0) - v.potongan - v.cicilan < 0) throw new GalatKolom('potongan', 'Potongan & cicilan melebihi total gaji');
  const pokokBerubah = v.gaji !== g.gaji;
  const tunjanganBerubah = v.tunjangan !== Number(g.tunjangan || 0);
  let ikut: string[] = [];
  let karyawanIkut = false;
  db.transaction(() => {
    db.prepare('UPDATE gaji_bulanan SET gaji=?, tunjangan=?, bonus=?, lembur=?, potongan=?, cicilan=?, updated_at=? WHERE id=?')
      .run(v.gaji, v.tunjangan, v.bonus, v.lembur, v.potongan, v.cicilan, now(), g.id);
    if (tunjanganBerubah) {
      const siapa = { id: g.karyawan_id, organization_id: g.organization_id, nama: g.nama };
      const pelaku = { oleh: admin.id, nama: admin.name, sumber: 'admin' as const };
      if (g.bulan === bulanSekarang()) {
        const k = db.prepare('SELECT id, tunjangan FROM karyawan WHERE id=?').get(g.karyawan_id) as any;
        if (k) db.prepare('UPDATE karyawan SET tunjangan=?, updated_at=? WHERE id=?').run(v.tunjangan, now(), k.id);
        terapkanGajiPokok(siapa, k ? Number(k.tunjangan || 0) : Number(g.tunjangan || 0), v.tunjangan, pelaku, { kecuali: g.id, periodeTambahan: [g.bulan] }, 'tunjangan');
        karyawanIkut = karyawanIkut || Boolean(k);
      } else {
        catatGajiPokok(siapa, Number(g.tunjangan || 0), v.tunjangan, pelaku, [g.bulan], 'tunjangan');
      }
    }
    if (pokokBerubah) {
      const siapa = { id: g.karyawan_id, organization_id: g.organization_id, nama: g.nama };
      const pelaku = { oleh: admin.id, nama: admin.name, sumber: 'admin' as const };
      if (g.bulan === bulanSekarang()) {
        const k = db.prepare('SELECT id, gaji FROM karyawan WHERE id=?').get(g.karyawan_id) as any;
        if (k) db.prepare('UPDATE karyawan SET gaji=?, updated_at=? WHERE id=?').run(v.gaji, now(), k.id);
        ikut = terapkanGajiPokok(siapa, k ? k.gaji : g.gaji, v.gaji, pelaku, { kecuali: g.id, periodeTambahan: [g.bulan] }).filter((b) => b !== g.bulan);
        karyawanIkut = karyawanIkut || Boolean(k);
      } else {
        catatGajiPokok(siapa, g.gaji, v.gaji, pelaku, [g.bulan]);
      }
    }
  })();
  auditPlatform(admin.id, 'gaji.ubah', g.id, { nama: g.nama, bulan: g.bulan, gaji_lama: g.gaji, ...v, periode_ikut: ikut });
  return { nama: g.nama as string, organization_id: g.organization_id as string, bulan: g.bulan as string, pokokBerubah: pokokBerubah || tunjanganBerubah, ikut, karyawanIkut };
}

/** Riwayat perubahan gaji pokok satu perusahaan (terbaru dulu). */
export const riwayatGaji = (org: string, limit = 20) => db.prepare(
  'SELECT * FROM gaji_log WHERE organization_id=? ORDER BY created_at DESC LIMIT ?'
).all(org, limit) as { id: string; komponen: string; nama: string; oleh_nama: string | null; sumber: string; gaji_lama: number | null; gaji_baru: number; periode: string; created_at: string }[];

export { periodeBelumDibayar };
