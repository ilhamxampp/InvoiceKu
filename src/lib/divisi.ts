import './env';
import { db } from './sqlite';
import { uid, now, audit } from './db';
import { GalatKolom } from './formPintar';
import { KUOTA_DIATUR } from './kategoriCuti';

/**
 * Divisi karyawan (mis. NOC, Teknisi, Finance) dan pengaturan staff per perusahaan (kuota cuti
 * per jenis).Divisi dipakai untuk menyaring papan absensi dan untuk tugas per divisi.
 * Semua fungsi menyaring dengan perusahaan (org) — tidak pernah menyeberang perusahaan.
 */

export type Divisi = { id: string; organization_id: string; nama: string; created_at: string; jumlah?: number };

export const listDivisi = (org: string) => db.prepare(
  `SELECT d.*, (SELECT count(*) FROM karyawan k WHERE k.divisi_id=d.id AND k.nonaktif_at IS NULL) jumlah
   FROM divisi d WHERE d.organization_id=? ORDER BY d.nama COLLATE NOCASE`
).all(org) as Divisi[];

const namaSah = (v: unknown) => {
  const nama = String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (nama.length < 2) throw new GalatKolom('nama', 'Nama divisi minimal 2 karakter');
  return nama;
};

export function tambahDivisi(aktor: { id: string }, org: string, nama: unknown) {
  const n = namaSah(nama);
  if (db.prepare('SELECT 1 FROM divisi WHERE organization_id=? AND nama=? COLLATE NOCASE').get(org, n)) throw new GalatKolom('nama', `Divisi "${n}" sudah ada`);
  const id = uid('div');
  db.prepare('INSERT INTO divisi (id,organization_id,nama,created_at) VALUES (?,?,?,?)').run(id, org, n, now());
  audit(org, 'divisi', id, 'dibuat', { nama: n }, aktor.id);
  return { id, nama: n };
}

export function ubahDivisi(aktor: { id: string }, org: string, id: string, nama: unknown) {
  const lama = db.prepare('SELECT * FROM divisi WHERE id=? AND organization_id=?').get(id, org) as Divisi | undefined;
  if (!lama) throw new Error('Divisi tidak ditemukan');
  const n = namaSah(nama);
  if (db.prepare('SELECT 1 FROM divisi WHERE organization_id=? AND nama=? COLLATE NOCASE AND id<>?').get(org, n, id)) throw new GalatKolom('nama', `Divisi "${n}" sudah ada`);
  db.prepare('UPDATE divisi SET nama=? WHERE id=?').run(n, id);
  audit(org, 'divisi', id, 'diubah', { dari: lama.nama, ke: n }, aktor.id);
  return { id, nama: n };
}

/** Hapus divisi: karyawan & tugas di divisi itu menjadi "tanpa divisi" (tidak ikut terhapus). */
export function hapusDivisi(aktor: { id: string }, org: string, id: string) {
  const d = db.prepare('SELECT * FROM divisi WHERE id=? AND organization_id=?').get(id, org) as Divisi | undefined;
  if (!d) throw new Error('Divisi tidak ditemukan');
  db.transaction(() => {
    db.prepare('UPDATE karyawan SET divisi_id=NULL WHERE divisi_id=?').run(id);
    db.prepare('UPDATE tugas SET divisi_id=NULL WHERE divisi_id=?').run(id);
    db.prepare('DELETE FROM divisi WHERE id=?').run(id);
  })();
  audit(org, 'divisi', id, 'dihapus', { nama: d.nama }, aktor.id);
  return d;
}

/**
 * Kuota cuti per PERUSAHAAN per kategori (tabel kuota_cuti, sejak v50). Kunci & ketentuan
 * undang-undang ada di lib/kategoriCuti.ts (KUOTA_DIATUR). null = tanpa batas.
 */
export type KuotaCuti = Record<string, number | null>;
export const KUOTA_BAWAAN: KuotaCuti = Object.fromEntries(KUOTA_DIATUR.map((b) => [b.kunci, b.bawaan]));

export function kuotaCutiPerusahaan(org: string): KuotaCuti {
  const baris = db.prepare('SELECT kunci, nilai FROM kuota_cuti WHERE organization_id=?').all(org) as { kunci: string; nilai: number | null }[];
  const hasil: KuotaCuti = { ...KUOTA_BAWAAN };
  for (const b of baris) if (b.kunci in hasil) hasil[b.kunci] = b.nilai;
  return hasil;
}

/**
 * Menyimpan kuota semua kategori. Pemanggil sudah memastikan aktornya berhak (cuti.kuota).
 * Kategori yang diatur undang-undang tidak boleh DITURUNKAN di bawah ketentuannya — perusahaan
 * hanya boleh menaikkan; penyimpanan ditolak seluruhnya dengan penjelasan.
 */
export function simpanKuotaCuti(aktor: { id: string }, org: string, input: (nama: string) => unknown) {
  const lama = kuotaCutiPerusahaan(org);
  const baru: KuotaCuti = { ...lama };
  for (const b of KUOTA_DIATUR) {
    const teks = String(input(b.kunci) ?? '').trim();
    if (teks === '') {
      if (!b.bolehKosong) throw new GalatKolom(b.kunci, `${b.label} wajib diisi`);
      baru[b.kunci] = null;
      continue;
    }
    const n = Number(teks);
    if (!Number.isInteger(n)) throw new GalatKolom(b.kunci, `Isi dengan bilangan bulat ${b.satuan}`);
    if (n < 0) throw new GalatKolom(b.kunci, 'Tidak boleh negatif');
    if (b.minimumUU != null && n < b.minimumUU) {
      throw new GalatKolom(b.kunci, `${b.label} tidak boleh kurang dari ${b.minimumUU} ${b.satuan}: itu ketentuan minimum ${b.dasar}. Perusahaan boleh menaikkan, tidak boleh menurunkan.`);
    }
    if (n > (b.satuan === 'bulan' ? 12 : 366)) throw new GalatKolom(b.kunci, `Paling banyak ${b.satuan === 'bulan' ? '12 bulan' : '366 hari'}`);
    baru[b.kunci] = n;
  }
  const t = now();
  const simpan = db.prepare(`INSERT INTO kuota_cuti (organization_id,kunci,nilai,diubah_at) VALUES (?,?,?,?)
    ON CONFLICT(organization_id,kunci) DO UPDATE SET nilai=excluded.nilai, diubah_at=excluded.diubah_at`);
  db.transaction(() => { for (const b of KUOTA_DIATUR) simpan.run(org, b.kunci, baru[b.kunci], t); })();
  audit(org, 'organization', org, 'kuota_cuti_diubah', { dari: lama, ke: baru }, aktor.id);
  return baru;
}

/** "20 hari" / "3 bulan" / "tanpa batas". */
export const teksKuota = (n: number | null, satuan: 'hari' | 'bulan' = 'hari') => (n == null ? 'tanpa batas' : `${n} ${satuan}`);
/** Ringkasan untuk pesan sukses simpan. */
export const ringkasKuota = (k: KuotaCuti) => `tahunan ${teksKuota(k.cuti ?? null)}, menikah ${teksKuota(k.menikah ?? null)}, melahirkan ${teksKuota(k.melahirkan ?? null, 'bulan')}, sakit ${teksKuota(k.sakit ?? null)}`;

/** Divisi seluruh perusahaan aktif beserta nama perusahaannya (form super admin). */
export const listDivisiSemua = () => db.prepare(
  `SELECT d.id, d.nama, d.organization_id, o.name perusahaan FROM divisi d JOIN organizations o ON o.id=d.organization_id
   WHERE o.nonaktif_at IS NULL ORDER BY o.name COLLATE NOCASE, d.nama COLLATE NOCASE`
).all() as { id: string; nama: string; organization_id: string; perusahaan: string }[];
