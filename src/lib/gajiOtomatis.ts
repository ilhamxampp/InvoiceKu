import './env';
import { db } from './sqlite';
import { uid, now } from './db';
import { zonaSah, LABEL_ZONA } from './waktu';
import { sinkronCicilanGaji } from './cicilan';

/**
 * GAJI BULANAN OTOMATIS — satu rutin, dipanggil dari tiga tempat:
 *   1. penjadwal in-process (lib/scheduler.ts, dicek tiap menit)      pemicu 'jadwal'
 *   2. endpoint /api/cron/run (cadangan dari luar)                     pemicu 'cron'
 *   3. jaring pengaman saat halaman gaji dibuka                        pemicu 'halaman'
 *
 * Aturan:
 *   - per perusahaan AKTIF; periode = bulan berjalan MENURUT ZONA KANTOR perusahaan itu
 *     (organizations.zona: WIB/WITA/WIT), bukan UTC dan bukan zona server;
 *   - baru boleh berjalan mulai tanggal 1 pukul 00.05 waktu kantor itu. Sebelum itu periode
 *     berjalan masih bulan lalu — dan bulan lalu TIDAK PERNAH dibuat (hanya bulan berjalan);
 *   - satu baris per karyawan aktif (sudah mulai kerja sebelum akhir bulan), memakai gaji pokok &
 *     tunjangan terakhir di data karyawan;
 *   - HANYA menambah. Baris karyawan+periode yang sudah ada dilewati — tidak pernah diperbarui,
 *     jadi baris yang diubah manual atau sudah dibayar tidak tersentuh (UNIQUE(karyawan_id, bulan)
 *     + INSERT OR IGNORE);
 *   - sekali berhasil untuk perusahaan+periode, tidak dijalankan lagi: karyawan baru setelah itu
 *     ikut periode berikutnya. Dipanggil berulang/serentak tetap aman (idempoten, satu transaksi);
 *   - setiap eksekusi dicatat di gaji_otomatis_log (tanpa nominal gaji).
 */

export const JAM_JALAN = '00:05';
export type Pemicu = 'jadwal' | 'halaman' | 'cron' | 'uji';

/** Tanggal & jam dinding di zona itu: { tanggal: 'YYYY-MM-DD', jam: 'HH:MM' }. */
export function waktuDi(zona: string, kini = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zonaSah(zona), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(kini).map((x) => [x.type, x.value]));
  return { tanggal: `${p.year}-${p.month}-${p.day}`, jam: `${p.hour}:${p.minute}` };
}

/** Periode berjalan perusahaan pada saat `kini`, dan apakah jadwal 1 tgl 00.05 sudah lewat. */
export function periodeDi(zona: string, kini = new Date()) {
  const w = waktuDi(zona, kini);
  return { bulan: w.tanggal.slice(0, 7), sudahWaktunya: !(w.tanggal.endsWith('-01') && w.jam < JAM_JALAN), ...w };
}

const akhirBulan = (bulan: string) => {
  const [y, m] = bulan.split('-').map(Number);
  return `${bulan}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, '0')}`;
};

type Org = { id: string; name: string; zona: string };
const orgAktif = () => db.prepare('SELECT id, name, zona FROM organizations WHERE nonaktif_at IS NULL ORDER BY name COLLATE NOCASE').all() as Org[];
const getOrg = (id: string) => db.prepare('SELECT id, name, zona FROM organizations WHERE id=? AND nonaktif_at IS NULL').get(id) as Org | undefined;

/** Sudah ada eksekusi BERHASIL untuk perusahaan+periode ini? */
export const sudahDibuat = (org: string, bulan: string) =>
  Boolean(db.prepare('SELECT 1 FROM gaji_otomatis_log WHERE organization_id=? AND bulan=? AND galat IS NULL AND selesai_at IS NOT NULL LIMIT 1').get(org, bulan));

export type HasilGaji = { org: string; nama: string; bulan: string; zona: string; status: 'dibuat' | 'sudah' | 'belum_waktunya' | 'gagal'; dibuat: number; dilewati: number; galat?: string };

/**
 * Buat baris gaji periode berjalan satu perusahaan (rutin inti). `kini` bisa diisi untuk simulasi.
 * Tidak berbuat apa pun bila belum waktunya atau periode ini sudah berhasil dibuat.
 */
export function buatGajiPeriode(orgId: string, opsi: { pemicu: Pemicu; kini?: Date }): HasilGaji {
  const o = getOrg(orgId);
  if (!o) throw new Error('Perusahaan tidak ditemukan atau nonaktif');
  const zona = zonaSah(o.zona);
  const per = periodeDi(zona, opsi.kini);
  const dasar = { org: o.id, nama: o.name, bulan: per.bulan, zona };
  if (!per.sudahWaktunya) return { ...dasar, status: 'belum_waktunya', dibuat: 0, dilewati: 0 };
  const mulai = now();
  try {
    const hasil = db.transaction(() => {
      // Dicek di DALAM transaksi: dua pemanggil serentak tidak bisa sama-sama lolos.
      if (sudahDibuat(o.id, per.bulan)) return null;
      const karyawan = db.prepare(`SELECT k.id, k.nama_lengkap, k.jabatan, k.bank_nama, k.bank_nomor, COALESCE(k.gaji,0) gaji, COALESCE(k.tunjangan,0) tunjangan
        FROM karyawan k WHERE k.organization_id=? AND k.nonaktif_at IS NULL AND (k.tanggal_mulai IS NULL OR k.tanggal_mulai <= ?)`)
        .all(o.id, akhirBulan(per.bulan)) as any[];
      const tambah = db.prepare(`INSERT OR IGNORE INTO gaji_bulanan (id,organization_id,karyawan_id,bulan,nama,jabatan,bank_nama,bank_nomor,gaji,tunjangan,created_at,updated_at)
        VALUES (@id,@org,@kid,@bulan,@nama,@jabatan,@bank_nama,@bank_nomor,@gaji,@tunjangan,@t,@t)`);
      let dibuat = 0, dilewati = 0;
      const t = now();
      for (const k of karyawan) {
        const n = tambah.run({ id: uid('gaj'), org: o.id, kid: k.id, bulan: per.bulan, nama: k.nama_lengkap, jabatan: k.jabatan, bank_nama: k.bank_nama, bank_nomor: k.bank_nomor, gaji: k.gaji, tunjangan: k.tunjangan, t }).changes;
        if (n) {
          dibuat += 1;
          // Cicilan pinjaman potong gaji periode ini — hanya untuk baris yang BARU dibuat.
          sinkronCicilanGaji({ bulan: per.bulan, org: o.id, karyawanId: k.id });
        } else dilewati += 1;
      }
      db.prepare('INSERT INTO gaji_otomatis_log (id,organization_id,bulan,zona,pemicu,dibuat,dilewati,mulai_at,selesai_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(uid('gol'), o.id, per.bulan, zona, opsi.pemicu, dibuat, dilewati, mulai, now());
      return { dibuat, dilewati };
    })();
    if (!hasil) return { ...dasar, status: 'sudah', dibuat: 0, dilewati: 0 };
    console.log(`[gaji-otomatis] ${o.name} · ${per.bulan} (${LABEL_ZONA[zona]}) · ${opsi.pemicu}: ${hasil.dibuat} dibuat, ${hasil.dilewati} dilewati`);
    return { ...dasar, status: 'dibuat', ...hasil };
  } catch (e) {
    const galat = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    try {
      db.prepare('INSERT INTO gaji_otomatis_log (id,organization_id,bulan,zona,pemicu,galat,mulai_at,selesai_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(uid('gol'), o.id, per.bulan, zona, opsi.pemicu, galat, mulai, now());
    } catch { /* log pun gagal: tetap tampil di konsol */ }
    console.error(`[gaji-otomatis] ${o.name} · ${per.bulan} · ${opsi.pemicu} GAGAL: ${galat}`);
    return { ...dasar, status: 'gagal', dibuat: 0, dilewati: 0, galat };
  }
}

/** Penjadwal / cron: semua perusahaan aktif yang periodenya sudah waktunya dan belum dibuat. */
export function jalankanGajiOtomatis(opsi: { pemicu: Pemicu; kini?: Date }) {
  const hasil: HasilGaji[] = [];
  for (const o of orgAktif()) {
    const per = periodeDi(o.zona, opsi.kini);
    if (!per.sudahWaktunya || sudahDibuat(o.id, per.bulan)) continue;
    hasil.push(buatGajiPeriode(o.id, opsi));
  }
  return { dijalankan: hasil.length, dibuat: hasil.reduce((n, h) => n + h.dibuat, 0), gagal: hasil.filter((h) => h.status === 'gagal').length, hasil };
}

/**
 * Jaring pengaman halaman gaji: bila penjadwal belum sempat (server mati / restart saat 00.05),
 * periode berjalan dibuat saat halaman dibuka. Rutin yang sama, jadi aman bila penjadwal ikut jalan.
 */
export function pastikanGajiPeriode(orgId: string, kini?: Date) {
  const o = getOrg(orgId);
  if (!o) return null;
  const per = periodeDi(o.zona, kini);
  if (!per.sudahWaktunya || sudahDibuat(o.id, per.bulan)) return null;
  return buatGajiPeriode(o.id, { pemicu: 'halaman', kini });
}

/** Untuk tampilan: periode berjalan perusahaan + eksekusi berhasil terakhir untuk periode yang dilihat. */
export function infoGajiOtomatis(orgId: string, bulan: string) {
  const o = getOrg(orgId);
  const zona = zonaSah(o?.zona);
  const terakhir = db.prepare(`SELECT pemicu, dibuat, dilewati, selesai_at FROM gaji_otomatis_log
    WHERE organization_id=? AND bulan=? AND galat IS NULL ORDER BY mulai_at DESC LIMIT 1`).get(orgId, bulan) as { pemicu: Pemicu; dibuat: number; dilewati: number; selesai_at: string } | undefined;
  const gagal = db.prepare(`SELECT galat, mulai_at FROM gaji_otomatis_log WHERE organization_id=? AND bulan=? AND galat IS NOT NULL
    AND mulai_at > COALESCE((SELECT max(mulai_at) FROM gaji_otomatis_log WHERE organization_id=? AND bulan=? AND galat IS NULL),'') ORDER BY mulai_at DESC LIMIT 1`)
    .get(orgId, bulan, orgId, bulan) as { galat: string; mulai_at: string } | undefined;
  return { zona, bulanBerjalan: periodeDi(zona).bulan, terakhir: terakhir ?? null, gagal: gagal ?? null };
}

export const LABEL_PEMICU: Record<string, string> = { jadwal: 'otomatis terjadwal', halaman: 'otomatis saat halaman dibuka', cron: 'pemicu cron', uji: 'uji' };
