import './env';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { db, databasePath } from './sqlite';
import { uid, now, audit } from './db';
import { hariIni, zonaSah, isoDariIsian } from './waktu';
import { GalatKolom } from './formPintar';

/**
 * Cicilan pinjaman karyawan.
 *
 *   pinjaman disetujui  → cicilan dibuat otomatis sebanyak tenor (idempoten: tidak pernah ganda)
 *
 * Metode bayar (per pinjaman, dipilih saat disetujui; bisa diubah selama cicilan belum berjalan):
 *   potong_gaji (bawaan) gaji bulanan periode itu (belum dibayar) → cicilan masuk potongan "cicilan",
 *                        status "Dipotong gaji"; gaji ditandai "Sudah dibayar" → "Lunas"
 *   transfer             karyawan transfer ke rekening penerima cicilan perusahaan lalu unggah bukti
 *                        → "Menunggu verifikasi"; pengelola Setujui → "Lunas", Tolak (alasan wajib)
 *                        → kembali "Belum dibayar"
 *
 *   semua cicilan Lunas → pinjaman induk otomatis Lunas
 *   pinjaman ditolak/dibatalkan setelah disetujui → cicilan yang belum lunas dihapus, yang lunas tetap
 *
 * Setiap perubahan status dicatat di cicilan_log (siapa, kapan, lama → baru, alasan).
 * Nominal per cicilan = nominal ÷ tenor, dibulatkan ke rupiah; sisa pembulatan masuk cicilan
 * terakhir. Cicilan pertama = bulan berikutnya setelah tanggal persetujuan (zona perusahaan).
 * Bukti transfer disimpan di data/bukti-cicilan/<acak>.<ext> — di luar folder publik, nama tidak
 * bisa ditebak, dan hanya disajikan lewat endpoint yang memeriksa sesi & hak akses.
 */

export type StatusCicilan = 'belum' | 'dipotong' | 'menunggu' | 'lunas';
export type Cicilan = {
  id: string; organization_id: string; pinjaman_id: string; karyawan_id: string; urutan: number; jumlah: number;
  bulan: string; nominal: number; status: StatusCicilan; gaji_id: string | null; lunas_at: string | null;
  bukti_berkas: string | null; bukti_tipe: string | null; bukti_tanggal: string | null; bukti_catatan: string | null; bukti_at: string | null;
  alasan_tolak: string | null; diverifikasi_oleh: string | null; diverifikasi_at: string | null;
};
export type Pelaku = { oleh: string | null; nama: string | null };
const OTOMATIS: Pelaku = { oleh: 'sistem', nama: 'Otomatis' };

export const LABEL_STATUS_CICILAN: Record<string, string> = { belum: 'Belum dibayar', dipotong: 'Dipotong gaji', menunggu: 'Menunggu verifikasi', lunas: 'Lunas' };
export const LABEL_METODE: Record<string, string> = { potong_gaji: 'Potong gaji', transfer: 'Transfer manual' };
export const metodeSah = (v: unknown) => (v === 'transfer' ? 'transfer' : 'potong_gaji');

/** "2026-11" + n bulan. */
export function tambahBulan(bulan: string, n: number) {
  const [y, m] = bulan.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
/** Batas waktu bayar cicilan transfer: hari terakhir bulan periodenya (YYYY-MM-DD). */
export function batasBayar(bulan: string) {
  const [y, m] = bulan.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
}

/** Pecah nominal menjadi `tenor` cicilan; sisa pembulatan di cicilan terakhir. */
export function pecahCicilan(nominal: number, tenor: number) {
  const n = Math.max(1, Math.floor(tenor));
  const dasar = Math.round(nominal / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? nominal - dasar * (n - 1) : dasar));
}

export const daftarCicilan = (pinjamanId: string) =>
  db.prepare('SELECT * FROM pinjaman_cicilan WHERE pinjaman_id=? ORDER BY urutan').all(pinjamanId) as Cicilan[];
export const getCicilan = (id: string) => db.prepare('SELECT * FROM pinjaman_cicilan WHERE id=?').get(id) as Cicilan | undefined;

/** Ringkasan kemajuan: "Terbayar 1 dari 2 cicilan, sisa Rp …". */
export function ringkasCicilan(daftar: Cicilan[]) {
  const lunas = daftar.filter((c) => c.status === 'lunas');
  return {
    jumlah: daftar.length,
    terbayar: lunas.length,
    nominalTerbayar: lunas.reduce((n, c) => n + c.nominal, 0),
    sisa: daftar.filter((c) => c.status !== 'lunas').reduce((n, c) => n + c.nominal, 0),
  };
}

/** Riwayat status cicilan satu pinjaman (terbaru dulu). */
export const logCicilan = (pinjamanId: string) => db.prepare(
  `SELECT l.*, c.urutan FROM cicilan_log l LEFT JOIN pinjaman_cicilan c ON c.id=l.cicilan_id WHERE l.pinjaman_id=? ORDER BY l.created_at DESC LIMIT 100`
).all(pinjamanId) as { id: string; urutan: number | null; oleh_nama: string | null; status_lama: string | null; status_baru: string; alasan: string | null; created_at: string }[];

/* ---------- inti: ubah status + log ---------- */

function catat(c: { id: string; organization_id: string; pinjaman_id: string }, lama: string | null, baru: string, pelaku: Pelaku, alasan: string | null = null) {
  db.prepare('INSERT INTO cicilan_log (id,organization_id,cicilan_id,pinjaman_id,oleh,oleh_nama,status_lama,status_baru,alasan,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(uid('cll'), c.organization_id, c.id, c.pinjaman_id, pelaku.oleh, pelaku.nama, lama, baru, alasan, now());
}

/** Ubah status satu cicilan (dengan kolom tambahan) dan catat ke log bila statusnya berubah. */
function ubah(c: Cicilan, baru: StatusCicilan, kolom: Record<string, unknown>, pelaku: Pelaku, alasan: string | null = null) {
  const set = { ...kolom, status: baru, updated_at: now() };
  const nama = Object.keys(set);
  db.prepare(`UPDATE pinjaman_cicilan SET ${nama.map((k) => `${k}=?`).join(', ')} WHERE id=?`).run(...nama.map((k) => (set as any)[k]), c.id);
  if (c.status !== baru) catat(c, c.status, baru, pelaku, alasan);
}

/**
 * Semua cicilan lunas → pinjaman induk otomatis Lunas. Sebaliknya, pinjaman Lunas yang ternyata
 * masih punya cicilan belum lunas (mis. tanda gaji dibayar dibatalkan) kembali Disetujui.
 */
export function cekPinjamanLunas(pinjamanId: string, pelaku: Pelaku = OTOMATIS) {
  const p = db.prepare('SELECT id, organization_id, status FROM pinjaman WHERE id=?').get(pinjamanId) as { id: string; organization_id: string; status: string } | undefined;
  if (!p) return;
  const r = db.prepare("SELECT count(*) n, SUM(status<>'lunas') sisa FROM pinjaman_cicilan WHERE pinjaman_id=?").get(pinjamanId) as { n: number; sisa: number | null };
  if (!r.n) return;
  if (!r.sisa && p.status === 'disetujui') {
    db.prepare("UPDATE pinjaman SET status='lunas', lunas_at=? WHERE id=?").run(now(), p.id);
    audit(p.organization_id, 'pinjaman', p.id, 'lunas', { otomatis: 'semua cicilan lunas' }, pelaku.oleh || undefined);
  } else if (r.sisa && p.status === 'lunas') {
    db.prepare("UPDATE pinjaman SET status='disetujui', lunas_at=NULL WHERE id=?").run(p.id);
    audit(p.organization_id, 'pinjaman', p.id, 'disetujui', { otomatis: 'cicilan belum lunas lagi' }, pelaku.oleh || undefined);
  }
}

/* ---------- pembuatan & pembatalan ---------- */

/**
 * Buat jadwal cicilan untuk pinjaman yang disetujui. Idempoten: pinjaman yang sudah punya
 * cicilan tidak dibuatkan lagi. Mengembalikan jumlah cicilan yang dibuat (0 bila sudah ada).
 * WAJIB dipanggil di dalam transaksi pemanggil.
 */
export function buatCicilan(p: { id: string; organization_id: string; karyawan_id: string; nominal: number; tenor_bulan: number; diputus_at: string | null }, pelaku: Pelaku = OTOMATIS) {
  if (db.prepare('SELECT 1 FROM pinjaman_cicilan WHERE pinjaman_id=? LIMIT 1').get(p.id)) return 0;
  const zona = zonaSah((db.prepare('SELECT zona FROM organizations WHERE id=?').get(p.organization_id) as any)?.zona);
  const disetujui = hariIni(zona, p.diputus_at ? new Date(p.diputus_at) : new Date()).slice(0, 7);
  const bagian = pecahCicilan(p.nominal, p.tenor_bulan || 1);
  const tambah = db.prepare(`INSERT OR IGNORE INTO pinjaman_cicilan (id,organization_id,pinjaman_id,karyawan_id,urutan,jumlah,bulan,nominal,status,created_at)
    VALUES (?,?,?,?,?,?,?,?,'belum',?)`);
  bagian.forEach((nominal, i) => {
    const id = uid('ccl');
    tambah.run(id, p.organization_id, p.id, p.karyawan_id, i + 1, bagian.length, tambahBulan(disetujui, i + 1), nominal, now());
    catat({ id, organization_id: p.organization_id, pinjaman_id: p.id }, null, 'belum', pelaku);
  });
  sinkronCicilanGaji({ karyawanId: p.karyawan_id }, pelaku);
  return bagian.length;
}

/** Kurangi potongan cicilan "Dipotong gaji" dari baris gaji yang belum dibayar. */
function lepasDariGaji(rows: Cicilan[]) {
  for (const c of rows) {
    if (c.status === 'dipotong' && c.gaji_id) {
      db.prepare("UPDATE gaji_bulanan SET cicilan=MAX(0, cicilan-?), updated_at=? WHERE id=? AND status<>'dibayar'").run(c.nominal, now(), c.gaji_id);
    }
  }
}
const hapusBerkasBukti = (nama: string | null) => {
  if (nama && /^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/.test(nama)) { try { unlinkSync(join(folderBukti(), nama)); } catch { /* sudah tidak ada */ } }
};

/**
 * Pinjaman ditolak/dibatalkan setelah disetujui: hapus cicilan yang belum lunas, biarkan yang lunas.
 * Potongan cicilan di gaji bulanan yang belum dibayar ikut disesuaikan. Di dalam transaksi pemanggil.
 */
export function hapusCicilanBelumLunas(pinjamanId: string, pelaku: Pelaku = OTOMATIS) {
  const rows = daftarCicilan(pinjamanId).filter((c) => c.status !== 'lunas');
  lepasDariGaji(rows);
  for (const c of rows) { catat(c, c.status, 'dihapus', pelaku, 'Persetujuan pinjaman dibatalkan'); hapusBerkasBukti(c.bukti_berkas); }
  return db.prepare("DELETE FROM pinjaman_cicilan WHERE pinjaman_id=? AND status<>'lunas'").run(pinjamanId).changes;
}

/**
 * Pinjaman ditandai lunas manual: cicilan yang tersisa ikut Lunas dan tidak lagi dipotong dari
 * gaji yang belum dibayar. Di dalam transaksi pemanggil.
 */
export function lunaskanSisaCicilan(pinjamanId: string, pelaku: Pelaku = OTOMATIS) {
  const rows = daftarCicilan(pinjamanId).filter((c) => c.status !== 'lunas');
  lepasDariGaji(rows);
  for (const c of rows) ubah(c, 'lunas', { lunas_at: now() }, pelaku, 'Pinjaman ditandai lunas');
  return rows.length;
}

/* ---------- potong gaji ---------- */

const POTONG = "pinjaman_id IN (SELECT id FROM pinjaman WHERE metode_bayar='potong_gaji' AND status IN ('disetujui','lunas'))";

/**
 * Samakan potongan cicilan di gaji bulanan yang BELUM dibayar dengan cicilan pinjaman POTONG GAJI
 * periode itu: cicilan yang belum lunas → "Dipotong gaji", tertaut ke baris gaji, dan kolom cicilan
 * baris itu = jumlahnya. Baris tanpa cicilan pinjaman tidak disentuh (isian manual tetap).
 * Di dalam transaksi pemanggil.
 */
export function sinkronCicilanGaji(saring: { bulan?: string | null; org?: string | null; karyawanId?: string | null }, pelaku: Pelaku = OTOMATIS) {
  const baris = db.prepare(`SELECT g.id, g.karyawan_id, g.bulan, g.cicilan FROM gaji_bulanan g
    WHERE g.status<>'dibayar' AND (@bulan IS NULL OR g.bulan=@bulan) AND (@org IS NULL OR g.organization_id=@org) AND (@kid IS NULL OR g.karyawan_id=@kid)
      AND EXISTS (SELECT 1 FROM pinjaman_cicilan c WHERE c.karyawan_id=g.karyawan_id AND c.bulan=g.bulan AND c.status IN ('belum','dipotong') AND c.${POTONG})`)
    .all({ bulan: saring.bulan ?? null, org: saring.org ?? null, kid: saring.karyawanId ?? null }) as { id: string; karyawan_id: string; bulan: string; cicilan: number }[];
  for (const g of baris) {
    const rows = db.prepare(`SELECT * FROM pinjaman_cicilan WHERE karyawan_id=? AND bulan=? AND status IN ('belum','dipotong') AND ${POTONG}`).all(g.karyawan_id, g.bulan) as Cicilan[];
    for (const c of rows) if (c.status !== 'dipotong' || c.gaji_id !== g.id) ubah(c, 'dipotong', { gaji_id: g.id }, pelaku);
    const n = (db.prepare("SELECT COALESCE(SUM(nominal),0) n FROM pinjaman_cicilan WHERE gaji_id=? AND status='dipotong'").get(g.id) as { n: number }).n;
    if (g.cicilan !== n) db.prepare('UPDATE gaji_bulanan SET cicilan=?, updated_at=? WHERE id=?').run(n, now(), g.id);
  }
  // "Dipotong gaji" yang baris gajinya sudah tidak ada → kembali "Belum dibayar".
  const yatim = db.prepare(`SELECT * FROM pinjaman_cicilan WHERE status='dipotong' AND NOT EXISTS (SELECT 1 FROM gaji_bulanan g WHERE g.id=pinjaman_cicilan.gaji_id)`).all() as Cicilan[];
  for (const c of yatim) ubah(c, 'belum', { gaji_id: null }, pelaku);
}

/** Ada cicilan pinjaman POTONG GAJI untuk karyawan & periode ini? (kolom cicilan di gaji dikunci). */
export const adaCicilanPinjaman = (karyawanId: string, bulan: string) =>
  Boolean(db.prepare(`SELECT 1 FROM pinjaman_cicilan WHERE karyawan_id=? AND bulan=? AND ${POTONG} LIMIT 1`).get(karyawanId, bulan));

/** Gaji ditandai dibayar → cicilan potong gaji yang tertaut ke baris itu Lunas. Di dalam transaksi pemanggil. */
export function lunaskanCicilanGaji(g: { id: string; karyawan_id: string; bulan: string }, pelaku: Pelaku = OTOMATIS) {
  const rows = db.prepare("SELECT * FROM pinjaman_cicilan WHERE gaji_id=? AND status='dipotong'").all(g.id) as Cicilan[];
  for (const c of rows) ubah(c, 'lunas', { lunas_at: now() }, pelaku, 'Gaji periode ini ditandai sudah dibayar');
  for (const id of new Set(rows.map((c) => c.pinjaman_id))) cekPinjamanLunas(id, pelaku);
  return rows.length;
}

/** Tanda dibayar dibatalkan → cicilan yang lunas lewat gaji itu kembali "Dipotong gaji". */
export function batalLunasCicilanGaji(gajiId: string, pelaku: Pelaku = OTOMATIS) {
  const rows = db.prepare(`SELECT * FROM pinjaman_cicilan WHERE gaji_id=? AND status='lunas' AND ${POTONG}`).all(gajiId) as Cicilan[];
  for (const c of rows) ubah(c, 'dipotong', { lunas_at: null }, pelaku, 'Tanda gaji dibayar dibatalkan');
  for (const id of new Set(rows.map((c) => c.pinjaman_id))) cekPinjamanLunas(id, pelaku);
  return rows.length;
}

/* ---------- metode bayar ---------- */

/** Cicilan "sudah berjalan" = ada yang lunas atau menunggu verifikasi; metode tidak bisa diubah lagi. */
export const cicilanBerjalan = (pinjamanId: string) =>
  Boolean(db.prepare("SELECT 1 FROM pinjaman_cicilan WHERE pinjaman_id=? AND status IN ('lunas','menunggu') LIMIT 1").get(pinjamanId));

/**
 * Ubah metode bayar pinjaman yang disetujui selama cicilannya belum berjalan.
 * Ke transfer: potongan di gaji yang belum dibayar dilepas. Ke potong gaji: disinkronkan ke gaji.
 */
export function ubahMetodeBayar(p: { id: string; organization_id: string; karyawan_id: string; status: string; metode_bayar?: string }, metode: unknown, pelaku: Pelaku) {
  const m = metodeSah(metode);
  if (p.status !== 'disetujui') throw new Error('Metode bayar hanya bisa diubah untuk pinjaman yang disetujui');
  if ((p.metode_bayar || 'potong_gaji') === m) return false;
  if (cicilanBerjalan(p.id)) throw new Error('Cicilan sudah berjalan (ada yang lunas / menunggu verifikasi) — metode bayar tidak bisa diubah lagi');
  db.transaction(() => {
    db.prepare('UPDATE pinjaman SET metode_bayar=? WHERE id=?').run(m, p.id);
    if (m === 'transfer') {
      const rows = daftarCicilan(p.id).filter((c) => c.status === 'dipotong');
      lepasDariGaji(rows);
      for (const c of rows) ubah(c, 'belum', { gaji_id: null }, pelaku, 'Metode bayar diubah ke transfer manual');
    } else {
      sinkronCicilanGaji({ karyawanId: p.karyawan_id }, pelaku);
    }
  })();
  audit(p.organization_id, 'pinjaman', p.id, 'metode', { ke: m }, pelaku.oleh || undefined);
  return true;
}

/* ---------- transfer manual: rekening, bukti, verifikasi ---------- */

export type RekeningTujuan = { id: string; bank_name: string; account_number: string; account_holder: string };

/** Rekening aktif perusahaan, untuk pilihan "Rekening penerima cicilan". */
export const rekeningAktif = (org: string) => db.prepare(
  'SELECT id, bank_name, account_number, account_holder FROM bank_accounts WHERE organization_id=? AND deleted_at IS NULL AND active=1 ORDER BY created_at'
).all(org) as RekeningTujuan[];

/**
 * Rekening tujuan transfer cicilan: rekening penerima cicilan yang dipilih admin di pengaturan
 * perusahaan; bila belum dipilih, rekening aktif pertama. null = perusahaan belum punya rekening.
 */
export function rekeningCicilan(org: string): RekeningTujuan | null {
  const pilih = (db.prepare('SELECT rekening_cicilan_id r FROM organizations WHERE id=?').get(org) as { r: string | null } | undefined)?.r;
  const semua = rekeningAktif(org);
  return semua.find((r) => r.id === pilih) || semua[0] || null;
}

/** Simpan pilihan rekening penerima cicilan (harus rekening aktif perusahaan itu; kosong = bawaan). */
export function setRekeningCicilan(org: string, rekeningId: unknown) {
  const id = String(rekeningId ?? '').trim() || null;
  if (id && !rekeningAktif(org).some((r) => r.id === id)) throw new GalatKolom('rekeningCicilan', 'Pilih rekening aktif perusahaan ini');
  db.prepare('UPDATE organizations SET rekening_cicilan_id=? WHERE id=?').run(id, org);
  return id;
}

export const MAKS_BUKTI = 5 * 1024 * 1024;
const folderBukti = () => join(dirname(databasePath), 'bukti-cicilan');
const TIPE_BUKTI: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };

/** Cocokkan isi berkas dengan jenisnya (tanda tangan byte), bukan hanya label dari peramban. */
function isiCocok(buf: Buffer, ext: string) {
  if (ext === 'jpg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === 'png') return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === 'webp') return buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  if (ext === 'pdf') return buf.subarray(0, 5).toString('latin1') === '%PDF-';
  return false;
}

/** "dd/mm/yyyy" → "yyyy-mm-dd" (tanggal sah), atau null. */
export function tanggalDdmm(v: unknown) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * Zona "hari ini" peminjam — sama dengan zonaKaryawan (lib/karyawan.ts): zona absen terakhir, lalu
 * kantor penempatan, lalu perusahaan. Ditulis ulang di sini supaya cicilan.ts tidak mengimpor
 * karyawan.ts (rantai impor gaji).
 */
function zonaPeminjam(karyawanId: string, org: string) {
  const z = (db.prepare('SELECT zona FROM absensi WHERE karyawan_id=? AND zona IS NOT NULL ORDER BY tanggal DESC LIMIT 1').pluck().get(karyawanId) as string | undefined)
    || (db.prepare('SELECT kl.zona FROM karyawan k JOIN kantor_lokasi kl ON kl.id=k.kantor_id WHERE k.id=?').pluck().get(karyawanId) as string | undefined)
    || (db.prepare('SELECT zona FROM organizations WHERE id=?').pluck().get(org) as string | undefined);
  return zonaSah(z);
}

/**
 * Karyawan mengirim / mengganti bukti transfer satu cicilannya. Hanya pinjaman metode transfer
 * yang disetujui, cicilan berstatus "Belum dibayar" atau masih "Menunggu verifikasi" (ganti bukti).
 */
export async function kirimBukti(k: { id: string; organization_id: string }, cicilanId: unknown, file: File | null, tanggal: unknown, catatan: unknown) {
  const c = getCicilan(String(cicilanId ?? ''));
  if (!c || c.karyawan_id !== k.id) throw new Error('Cicilan tidak ditemukan');
  const p = db.prepare('SELECT status, metode_bayar FROM pinjaman WHERE id=?').get(c.pinjaman_id) as { status: string; metode_bayar: string } | undefined;
  if (!p || p.status !== 'disetujui') throw new Error('Pinjaman ini tidak sedang berjalan');
  if (p.metode_bayar !== 'transfer') throw new Error('Cicilan ini dibayar lewat potong gaji');
  if (c.status !== 'belum' && c.status !== 'menunggu') throw new Error(`Cicilan ini sudah ${LABEL_STATUS_CICILAN[c.status]!.toLowerCase()}`);
  if (!rekeningCicilan(c.organization_id)) throw new Error('Rekening tujuan belum diatur, hubungi admin');
  if (!String(tanggal ?? '').trim()) throw new GalatKolom('tanggal', 'Tanggal transfer wajib diisi');
  const tgl = isoDariIsian(tanggal);
  if (!tgl) throw new GalatKolom('tanggal', 'Tanggal transfer tidak valid. Pilih tanggal dari kalender.');
  const batas = hariIni(zonaPeminjam(k.id, c.organization_id));
  if (tgl > batas) throw new GalatKolom('tanggal', `Tanggal transfer tidak boleh melebihi hari ini (${batas.slice(8, 10)}/${batas.slice(5, 7)}/${batas.slice(0, 4)})`);
  if (!file || !file.size) throw new GalatKolom('bukti', 'Pilih berkas bukti transfer');
  if (file.size > MAKS_BUKTI) throw new GalatKolom('bukti', 'Bukti transfer maksimal 5 MB');
  const ext = TIPE_BUKTI[file.type];
  if (!ext) throw new GalatKolom('bukti', 'Bukti harus gambar (JPG, PNG, WEBP) atau PDF');
  const buf = Buffer.from(await file.arrayBuffer());
  if (!isiCocok(buf, ext)) throw new GalatKolom('bukti', 'Isi berkas tidak sesuai jenisnya');
  mkdirSync(folderBukti(), { recursive: true });
  const nama = `${randomBytes(16).toString('hex')}.${ext}`;
  writeFileSync(join(folderBukti(), nama), buf, { mode: 0o600 });
  const lama = c.bukti_berkas;
  const pengirim: Pelaku = { oleh: k.id, nama: (db.prepare('SELECT nama_lengkap FROM karyawan WHERE id=?').pluck().get(k.id) as string) || null };
  db.transaction(() => {
    ubah(c, 'menunggu', {
      bukti_berkas: nama, bukti_tipe: ext, bukti_tanggal: tgl, bukti_catatan: String(catatan ?? '').trim().slice(0, 300) || null,
      bukti_at: now(), alasan_tolak: null,
    }, pengirim);
    // Ganti bukti selagi menunggu: status tidak berubah, tetap dicatat.
    if (c.status === 'menunggu') catat(c, 'menunggu', 'menunggu', pengirim, 'Bukti transfer diganti');
  })();
  if (lama && lama !== nama) hapusBerkasBukti(lama);
  return getCicilan(c.id)!;
}

/**
 * Pengelola memverifikasi bukti transfer: Setujui → Lunas (tanggal pelunasan dicatat), Tolak →
 * kembali "Belum dibayar" dengan alasan (wajib) yang tampil ke karyawan. `org` null = dashboard admin.
 */
export function verifikasiCicilan(pelaku: Pelaku, org: string | null, cicilanId: unknown, setuju: boolean, alasan: unknown) {
  const c = getCicilan(String(cicilanId ?? ''));
  if (!c || (org && c.organization_id !== org)) throw new Error('Cicilan tidak ditemukan');
  if (c.status !== 'menunggu') throw new Error('Cicilan ini tidak sedang menunggu verifikasi');
  const teks = String(alasan ?? '').trim().slice(0, 300);
  if (!setuju && teks.length < 3) throw new GalatKolom('alasan', 'Alasan penolakan wajib diisi');
  db.transaction(() => {
    if (setuju) {
      ubah(c, 'lunas', { lunas_at: now(), diverifikasi_oleh: pelaku.oleh, diverifikasi_at: now(), alasan_tolak: null }, pelaku);
      cekPinjamanLunas(c.pinjaman_id, pelaku);
    } else {
      ubah(c, 'belum', { diverifikasi_oleh: pelaku.oleh, diverifikasi_at: now(), alasan_tolak: teks }, pelaku, teks);
    }
  })();
  const p = db.prepare('SELECT status FROM pinjaman WHERE id=?').get(c.pinjaman_id) as { status: string };
  return { ...getCicilan(c.id)!, pinjamanLunas: p.status === 'lunas', alasan: teks };
}

/** Cicilan yang menunggu verifikasi (satu perusahaan, atau semua bila org null). */
export const menungguVerifikasi = (org: string | null) => db.prepare(
  `SELECT c.*, k.nama_lengkap, o.name nama_perusahaan FROM pinjaman_cicilan c JOIN karyawan k ON k.id=c.karyawan_id JOIN organizations o ON o.id=c.organization_id
   WHERE c.status='menunggu' AND (? IS NULL OR c.organization_id=?) ORDER BY c.bukti_at`
).all(org, org) as (Cicilan & { nama_lengkap: string; nama_perusahaan: string })[];

/** Respons berkas bukti (pemanggil sudah memeriksa hak), atau 404. Tidak di-cache, tidak di-sniff. */
export function responBukti(c: Cicilan | null | undefined) {
  const nama = c?.bukti_berkas;
  if (!nama || !/^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/.test(nama)) return new Response('Tidak ada bukti', { status: 404 });
  const p = join(folderBukti(), nama);
  if (!existsSync(p)) return new Response('Tidak ada bukti', { status: 404 });
  const ext = nama.split('.').pop()!;
  return new Response(readFileSync(p), {
    headers: { 'Content-Type': MIME[ext]!, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename="bukti-cicilan-${c!.urutan}.${ext}"` },
  });
}
