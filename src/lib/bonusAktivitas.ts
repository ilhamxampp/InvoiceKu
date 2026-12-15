import './env';
import { db } from './sqlite';
import { uid, now, audit } from './db';
import { GalatKolom } from './formPintar';

/**
 * Aktivitas dari tugas & bonus aktivitas harian (v46).
 *
 * Entri aktivitas OTOMATIS dari tugas (tabel aktivitas_tugas), di samping isian teks harian
 * (tabel aktivitas):
 *   'ambil'     saat karyawan menekan Ambil tugas — tanggal hari itu
 *   'lanjutan'  setiap absen masuk selama tugas masih 'dikerjakan' olehnya; berhenti sendiri
 *               begitu tugas selesai / batal / dilepas
 * Satu entri per karyawan per tanggal per tugas. Judul diambil dari tugasnya (tidak bisa diubah);
 * karyawan hanya menambah catatan.
 *
 * BONUS: satu per karyawan per tanggal bila hari itu ada absen masuk DAN minimal satu aktivitas
 * (teks harian atau entri tugas). Nominal dari organizations.bonus_aktivitas_harian, DIBEKUKAN
 * saat pertama tercatat di bonus_aktivitas_hari — mengubah pengaturan tidak menghitung ulang hari
 * yang sudah tercatat. Hari yang kehilangan syaratnya (aktivitas dihapus semua, absen dihapus)
 * menjadi status 'batal'; bila syaratnya terpenuhi lagi, nominal lamanya dipakai kembali.
 *
 * Modul ini sengaja tidak mengimpor karyawan.ts / staff.ts (keduanya memanggil ke sini).
 */

export type EntriTugas = {
  id: string; karyawan_id: string; tanggal: string; tugas_id: string; jenis: 'ambil' | 'lanjutan'; catatan: string | null;
  created_at: string; judul: string | null; tiket_id: string | null; tiket_nomor: string | null; status_tugas: string | null;
};

const KOLOM_ENTRI = `a.*, t.judul, t.tiket_id, t.status status_tugas,
  (SELECT x.nomor FROM tiket x WHERE x.id=t.tiket_id) tiket_nomor`;

/** Tambah entri aktivitas dari tugas (tidak ganda untuk tugas & tanggal yang sama). */
export function catatAktivitasTugas(k: { id: string; organization_id: string }, tugasId: string, jenis: 'ambil' | 'lanjutan', tanggal: string) {
  const r = db.prepare(`INSERT OR IGNORE INTO aktivitas_tugas (id,organization_id,karyawan_id,tanggal,tugas_id,jenis,created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(uid('akt'), k.organization_id, k.id, tanggal, tugasId, jenis, now());
  hitungBonusHari(k, tanggal);
  return r.changes > 0;
}

/** Absen masuk: setiap tugas yang masih dikerjakan karyawan ini mendapat entri 'lanjutan' hari itu. */
export function lanjutkanTugasHariIni(k: { id: string; organization_id: string }, tanggal: string) {
  const tugas = db.prepare("SELECT id FROM tugas WHERE karyawan_id=? AND status='dikerjakan'").pluck().all(k.id) as string[];
  let baru = 0;
  for (const id of tugas) {
    const r = db.prepare(`INSERT OR IGNORE INTO aktivitas_tugas (id,organization_id,karyawan_id,tanggal,tugas_id,jenis,created_at) VALUES (?,?,?,?,?,'lanjutan',?)`)
      .run(uid('akt'), k.organization_id, k.id, tanggal, id, now());
    baru += r.changes;
  }
  hitungBonusHari(k, tanggal);
  return baru;
}

export const entriTugasHari = (karyawanId: string, tanggal: string) => db.prepare(
  `SELECT ${KOLOM_ENTRI} FROM aktivitas_tugas a LEFT JOIN tugas t ON t.id=a.tugas_id WHERE a.karyawan_id=? AND a.tanggal=? ORDER BY a.created_at`
).all(karyawanId, tanggal) as EntriTugas[];

export const entriTugasSejak = (karyawanId: string, dari: string) => db.prepare(
  `SELECT ${KOLOM_ENTRI} FROM aktivitas_tugas a LEFT JOIN tugas t ON t.id=a.tugas_id WHERE a.karyawan_id=? AND a.tanggal>=? ORDER BY a.tanggal DESC, a.created_at`
).all(karyawanId, dari) as EntriTugas[];

/** Tanggal-tanggal aktivitas sebuah tugas (detail tugas): siapa, kapan, ambil/lanjutan. */
export const tanggalAktivitasTugas = (tugasId: string) => db.prepare(
  `SELECT a.tanggal, a.jenis, a.catatan, k.nama_lengkap FROM aktivitas_tugas a JOIN karyawan k ON k.id=a.karyawan_id WHERE a.tugas_id=? ORDER BY a.tanggal`
).all(tugasId) as { tanggal: string; jenis: string; catatan: string | null; nama_lengkap: string }[];

function entriMilik(karyawanId: string, id: string) {
  const e = db.prepare('SELECT * FROM aktivitas_tugas WHERE id=? AND karyawan_id=?').get(id, karyawanId) as EntriTugas | undefined;
  if (!e) throw new Error('Entri aktivitas tidak ditemukan');
  return e;
}

/** Karyawan menambah / mengubah catatan pada entri dari tugas (judul tugas tetap). */
export function ubahCatatanEntri(k: { id: string }, id: string, catatan: unknown) {
  const e = entriMilik(k.id, id);
  const isi = String(catatan ?? '').trim().slice(0, 1000) || null;
  db.prepare('UPDATE aktivitas_tugas SET catatan=?, updated_at=? WHERE id=?').run(isi, now(), id);
  return e;
}

/** Karyawan menghapus entri dari tugas; bonus hari itu dihitung ulang. */
export function hapusEntri(k: { id: string; organization_id: string }, id: string) {
  const e = entriMilik(k.id, id);
  db.prepare('DELETE FROM aktivitas_tugas WHERE id=?').run(id);
  hitungBonusHari(k, e.tanggal);
  return e;
}

/* ---------- bonus ---------- */

export const bonusHarianPerusahaan = (org: string) =>
  Number((db.prepare('SELECT bonus_aktivitas_harian v FROM organizations WHERE id=?').get(org) as any)?.v ?? 0);

/** Syarat bonus hari itu: absen masuk + minimal satu aktivitas (teks harian atau entri tugas). */
function memenuhiSyarat(karyawanId: string, tanggal: string) {
  const absen = db.prepare('SELECT 1 FROM absensi WHERE karyawan_id=? AND tanggal=? AND masuk_at IS NOT NULL').get(karyawanId, tanggal);
  if (!absen) return { ok: false, alasan: 'tanpa absen masuk' };
  const teks = db.prepare("SELECT 1 FROM aktivitas WHERE karyawan_id=? AND tanggal=? AND trim(isi)<>''").get(karyawanId, tanggal);
  const tugas = db.prepare('SELECT 1 FROM aktivitas_tugas WHERE karyawan_id=? AND tanggal=?').get(karyawanId, tanggal);
  return teks || tugas ? { ok: true, alasan: null } : { ok: false, alasan: 'tanpa aktivitas' };
}

/**
 * Mencatat / membatalkan bonus satu karyawan pada satu tanggal sesuai syaratnya sekarang.
 * Dipanggil setiap kali absen masuk atau aktivitas hari itu berubah.
 */
export function hitungBonusHari(k: { id: string; organization_id: string }, tanggal: string) {
  const syarat = memenuhiSyarat(k.id, tanggal);
  const ada = db.prepare('SELECT * FROM bonus_aktivitas_hari WHERE karyawan_id=? AND tanggal=?').get(k.id, tanggal) as any;
  const waktu = now();
  if (syarat.ok) {
    if (!ada) {
      db.prepare("INSERT INTO bonus_aktivitas_hari (id,organization_id,karyawan_id,tanggal,nominal,status,created_at) VALUES (?,?,?,?,?,'dapat',?)")
        .run(uid('bns'), k.organization_id, k.id, tanggal, bonusHarianPerusahaan(k.organization_id), waktu);
    } else if (ada.status !== 'dapat') {
      db.prepare("UPDATE bonus_aktivitas_hari SET status='dapat', keterangan=NULL, updated_at=? WHERE id=?").run(waktu, ada.id);
    }
  } else if (ada && ada.status === 'dapat') {
    db.prepare("UPDATE bonus_aktivitas_hari SET status='batal', keterangan=?, updated_at=? WHERE id=?").run(syarat.alasan, waktu, ada.id);
  }
}

/** Ringkasan bulan ("YYYY-MM"): hari beraktivitas, hari dapat bonus, total bonus. */
export function ringkasanAktivitasBulan(karyawanId: string, bulan: string) {
  const pola = `${bulan}-%`;
  const hari = (db.prepare(`SELECT count(*) c FROM (
      SELECT tanggal FROM aktivitas WHERE karyawan_id=? AND tanggal LIKE ? AND trim(isi)<>''
      UNION SELECT tanggal FROM aktivitas_tugas WHERE karyawan_id=? AND tanggal LIKE ?)`).get(karyawanId, pola, karyawanId, pola) as any).c as number;
  const b = db.prepare("SELECT count(*) n, coalesce(sum(nominal),0) total FROM bonus_aktivitas_hari WHERE karyawan_id=? AND tanggal LIKE ? AND status='dapat'").get(karyawanId, pola) as any;
  return { hariAktivitas: hari, hariBonus: b.n as number, total: b.total as number };
}

/** Pengaturan perusahaan: nominal bonus per hari (hanya Super admin perusahaan; dicek pemanggil). */
export function simpanBonusHarian(aktor: { id: string; name?: string | null }, org: string, nilai: unknown) {
  const teks = String(nilai ?? '').replace(/[^\d-]/g, '');
  const n = Number(teks);
  if (teks === '' || !Number.isInteger(n)) throw new GalatKolom('bonusHarian', 'Isi nominal bonus dalam rupiah');
  if (n < 0) throw new GalatKolom('bonusHarian', 'Nominal tidak boleh negatif');
  if (n > 10_000_000) throw new GalatKolom('bonusHarian', 'Nominal terlalu besar');
  const lama = bonusHarianPerusahaan(org);
  if (lama === n) return { lama, baru: n, berubah: false };
  db.transaction(() => {
    db.prepare('UPDATE organizations SET bonus_aktivitas_harian=? WHERE id=?').run(n, org);
    db.prepare('INSERT INTO bonus_aktivitas_log (id,organization_id,oleh,oleh_nama,nilai_lama,nilai_baru,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(uid('bnl'), org, aktor.id, aktor.name || null, lama, n, now());
  })();
  audit(org, 'organization', org, 'bonus_aktivitas_diubah', { dari: lama, ke: n }, aktor.id);
  return { lama, baru: n, berubah: true };
}

export const logBonusHarian = (org: string, limit = 10) => db.prepare(
  'SELECT * FROM bonus_aktivitas_log WHERE organization_id=? ORDER BY created_at DESC LIMIT ?'
).all(org, limit) as { oleh_nama: string | null; nilai_lama: number; nilai_baru: number; created_at: string }[];
