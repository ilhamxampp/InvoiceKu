import './env';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { db, databasePath, writeTx } from './sqlite';
import { uid, now, audit, getOrganization } from './db';
import { GalatKolom } from './formPintar';
import { kuotaCutiPerusahaan } from './divisi';
import { KATEGORI_CUTI, HUBUNGAN, kategoriDari, tanggalAkhir, type JenisCuti } from './kategoriCuti';
import { formatTanggal } from './waktu';
import { lanjutkanTugasHariIni, hitungBonusHari, ringkasanAktivitasBulan, bonusHarianPerusahaan } from './bonusAktivitas';
import { sinkronBonusAbsen } from './bonusAbsen';
import { hariIniWib, hariIniDi, jamWib, jamZona, absensiHari, zonaSah, zonaKaryawan, LABEL_ZONA, type Karyawan } from './karyawan';

/**
 * Fitur portal staff.invoiceku.test di luar data karyawan: absen dari HP dengan GPS + label lokasi
 * otomatis, izin/cuti dengan persetujuan, aktivitas harian, dan pengumuman.
 *
 * Semua fungsi menerima perusahaan (org) secara eksplisit dan menyaring dengannya — pemanggil
 * memastikan siapa aktornya (karyawan sendiri / superuser perusahaan itu), di sini datanya
 * tidak pernah menyeberang perusahaan.
 */

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;
const tanggalSah = (t: string) => POLA_TANGGAL.test(t) && !Number.isNaN(Date.parse(`${t}T00:00:00Z`));
/** Geser tanggal "YYYY-MM-DD" sebanyak n hari. */
/** Cuti boleh diajukan mundur paling lama sekian hari (mis. sakit yang baru dilaporkan). */
export const BATAS_CUTI_MUNDUR = 7;
export const geserHari = (t: string, n: number) => new Date(Date.parse(`${t}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const teks = (v: unknown, maks: number) => String(v ?? '').trim().slice(0, maks);

/* ---------- lokasi kantor & GPS ---------- */

export const RADIUS_BAWAAN = 100;
export const LABEL_LOKASI: Record<string, string> = { kantor: 'Kantor', lapangan: 'Lapangan', rumah: 'Lapangan' };
/** "Kantor Pusat" bila nama kantornya tercatat, selain itu "Kantor" / "Rumah". */
export const labelLokasiAbsen = (lokasi?: string | null, kantor?: string | null) =>
  lokasi ? (lokasi === 'kantor' && kantor ? kantor : LABEL_LOKASI[lokasi] || lokasi) : null;
/** Tautan Google Maps ke titik GPS absen (untuk absen yang belum berlabel). */
export const petaTitik = (lat?: number | null, lng?: number | null) =>
  lat != null && lng != null ? `https://www.google.com/maps?q=${lat},${lng}` : null;

/** Semua kantor semua perusahaan (form portal super admin), dengan nama perusahaannya. */
export const daftarKantorSemua = () => db.prepare(
  `SELECT k.*, COALESCE(NULLIF(trim(o.singkatan),''), o.name) perusahaan FROM kantor_lokasi k JOIN organizations o ON o.id=k.organization_id WHERE o.nonaktif_at IS NULL ORDER BY o.name COLLATE NOCASE, k.created_at`
).all() as (Kantor & { perusahaan: string })[];

/** Satu titik kantor. Satu perusahaan boleh punya beberapa (mis. cabang di kota lain). */
export type Kantor = { id: string; organization_id: string; nama: string; lat: number; lng: number; radius: number; zona: string; created_at: string };

/** Perkiraan zona Indonesia dari bujur: ≥125.5 WIT, ≥114.5 WITA, selain itu WIB. */
export const zonaDariKoordinat = (lng: number) => (lng >= 125.5 ? 'Asia/Jayapura' : lng >= 114.5 ? 'Asia/Makassar' : 'Asia/Jakarta');

export const daftarKantor = (org: string) =>
  db.prepare('SELECT * FROM kantor_lokasi WHERE organization_id=? ORDER BY created_at').all(org) as Kantor[];

const angka = (v: unknown) => (String(v ?? '').trim() === '' ? NaN : Number(String(v).replace(',', '.')));

/**
 * Membaca koordinat dari teks yang biasa disalin orang:
 *   desimal         "-7.780893, 110.447368"
 *   derajat (DMS)   0°29'09.4"S 117°06'54.1"E   (arah N/S/E/W atau U/S/T/B)
 *   link peta       https://maps.google.com/?q=-7.78,110.44  atau  .../@-7.78,110.44,17z
 * Mengembalikan null bila tidak terbaca.
 */
export function bacaKoordinat(teks: unknown): { lat: number; lng: number } | null {
  const t = String(teks ?? '').trim();
  if (!t) return null;
  const dms = [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*°\s*(?:(\d+(?:[.,]\d+)?)\s*['′’]\s*)?(?:(\d+(?:[.,]\d+)?)\s*(?:"|″|”|'')\s*)?([NSEWUTB])/gi)];
  if (dms.length >= 2) {
    let lat: number | null = null; let lng: number | null = null;
    for (const m of dms) {
      const nilai = Number(m[1]!.replace(',', '.')) + Number((m[2] || '0').replace(',', '.')) / 60 + Number((m[3] || '0').replace(',', '.')) / 3600;
      const arah = m[4]!.toUpperCase();
      if (arah === 'N' || arah === 'U') lat = nilai;
      else if (arah === 'S' && lat === null) lat = -nilai;
      else if (arah === 'E' || arah === 'T') lng = nilai;
      else if (arah === 'W' || arah === 'B') lng = -nilai;
    }
    if (lat !== null && lng !== null) return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
  }
  const pasangan = t.match(/(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  if (pasangan) return { lat: Number(pasangan[1]), lng: Number(pasangan[2]) };
  return null;
}

export const RADIUS_MIN = 50;
export type InputKantor = { nama: unknown; lat?: unknown; lng?: unknown; koordinat?: unknown; radius: unknown; zona?: unknown };

/**
 * Titik kantor dari form: lintang & bujur yang diisi manual (desimal, titik atau koma), atau
 * — bila keduanya kosong — teks koordinat/link peta yang ditempel (bacaKoordinat). Koordinat
 * kosong atau 0,0 ditolak; lintang −90..90, bujur −180..180.
 */
function titikKantor(input: InputKantor) {
  const latTeks = String(input.lat ?? '').trim(), lngTeks = String(input.lng ?? '').trim();
  if (latTeks || lngTeks || !String(input.koordinat ?? '').trim()) {
    if (!latTeks) throw new GalatKolom('lat', 'Lintang wajib diisi. Contoh: -0.230520');
    if (!lngTeks) throw new GalatKolom('lng', 'Bujur wajib diisi. Contoh: 115.799805');
    const lat = angka(latTeks), lng = angka(lngTeks);
    if (!Number.isFinite(lat)) throw new GalatKolom('lat', 'Lintang harus berupa angka desimal, mis. -0.230520');
    if (!Number.isFinite(lng)) throw new GalatKolom('lng', 'Bujur harus berupa angka desimal, mis. 115.799805');
    if (lat < -90 || lat > 90) throw new GalatKolom('lat', 'Lintang harus antara -90 sampai 90 — mungkin tertukar dengan bujur?');
    if (lng < -180 || lng > 180) throw new GalatKolom('lng', 'Bujur harus antara -180 sampai 180');
    if (lat === 0 && lng === 0) throw new GalatKolom('lat', 'Koordinat 0, 0 belum diisi dengan benar');
    return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
  }
  const titik = bacaKoordinat(input.koordinat);
  if (!titik) throw new GalatKolom('koordinat', 'Koordinat tidak terbaca. Contoh: -7.780893, 110.447368 atau 0°29\'09.4"S 117°06\'54.1"E');
  if (!(titik.lat >= -90 && titik.lat <= 90) || !(titik.lng >= -180 && titik.lng <= 180)) throw new GalatKolom('koordinat', 'Lintang harus -90..90 dan bujur -180..180');
  if (titik.lat === 0 && titik.lng === 0) throw new GalatKolom('koordinat', 'Koordinat 0, 0 belum diisi dengan benar');
  return titik;
}

/** Radius kantor dalam meter: kosong = bawaan; minimal 50 m supaya GPS HP biasa masih masuk. */
function radiusKantor(v: unknown, bawaan: number) {
  const radius = Math.round(String(v ?? '').trim() === '' ? bawaan : angka(v));
  if (!Number.isFinite(radius)) throw new GalatKolom('radius', 'Radius harus berupa angka meter');
  if (radius < RADIUS_MIN) throw new GalatKolom('radius', `Radius minimal ${RADIUS_MIN} meter`);
  if (radius > 5000) throw new GalatKolom('radius', 'Radius paling besar 5000 meter');
  return radius;
}

/** Superuser menambah satu kantor (nama + koordinat + radius meter) untuk perusahaannya. */
export function tambahKantor(aktor: { id: string }, org: string, input: InputKantor) {
  const nama = teks(input.nama, 80) || 'Kantor';
  const titik = titikKantor(input);
  const radius = radiusKantor(input.radius, RADIUS_BAWAAN);
  if (daftarKantor(org).length >= 20) throw new Error('Paling banyak 20 lokasi kantor per perusahaan');
  // Zona: pilihan superuser, atau perkiraan dari bujur kantor.
  const zona = String(input.zona || '') ? zonaSah(input.zona) : zonaDariKoordinat(titik.lng);
  const id = uid('ktr');
  db.prepare('INSERT INTO kantor_lokasi (id,organization_id,nama,lat,lng,radius,zona,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id, org, nama, titik.lat, titik.lng, radius, zona, now());
  audit(org, 'organization', org, 'kantor_ditambah', { nama, ...titik, radius, zona: LABEL_ZONA[zona] }, aktor.id);
  const dilengkapi = lengkapiLokasiAbsen(org);
  return { id, nama, ...titik, radius, zona, dilengkapi };
}

/**
 * Setelah kantor ditambah, absen ber-GPS yang belum berlabel (tercatat sebelum ada kantor) atau
 * berlabel Rumah dihitung ulang terhadap SEMUA kantor — titik yang ternyata di dalam radius kantor
 * baru menjadi Kantor <nama>. Label Kantor yang sudah ada tidak diubah. Urutan menambah kantor
 * jadi tidak berpengaruh. Mengembalikan jumlah absen yang dihitung ulang.
 */
export function lengkapiLokasiAbsen(org: string) {
  const baris = db.prepare("SELECT id, masuk_lat, masuk_lng, masuk_lokasi, pulang_lat, pulang_lng, pulang_lokasi FROM absensi WHERE organization_id=? AND ((ifnull(masuk_lokasi,'x') IN ('x','rumah','lapangan') AND masuk_lat IS NOT NULL) OR (ifnull(pulang_lokasi,'x') IN ('x','rumah','lapangan') AND pulang_lat IS NOT NULL))").all(org) as any[];
  const ubahMasuk = db.prepare('UPDATE absensi SET masuk_lokasi=?, masuk_jarak=?, masuk_kantor=? WHERE id=?');
  const ubahPulang = db.prepare('UPDATE absensi SET pulang_lokasi=?, pulang_jarak=?, pulang_kantor=? WHERE id=?');
  db.transaction(() => {
    for (const r of baris) {
      if (r.masuk_lokasi !== 'kantor' && r.masuk_lat != null) { const l = labelLokasi(org, { lat: r.masuk_lat, lng: r.masuk_lng }); ubahMasuk.run(l.lokasi, l.jarak, l.kantor, r.id); }
      if (r.pulang_lokasi !== 'kantor' && r.pulang_lat != null) { const l = labelLokasi(org, { lat: r.pulang_lat, lng: r.pulang_lng }); ubahPulang.run(l.lokasi, l.jarak, l.kantor, r.id); }
    }
  })();
  return baris.length;
}

/** Mengubah nama, koordinat, radius, atau zona satu kantor. Absen yang sudah tercatat tidak diubah. */
export function ubahKantor(aktor: { id: string }, org: string, id: string, input: InputKantor) {
  const lama = db.prepare('SELECT * FROM kantor_lokasi WHERE id=? AND organization_id=?').get(id, org) as Kantor | undefined;
  if (!lama) throw new Error('Lokasi kantor tidak ditemukan');
  const nama = teks(input.nama, 80) || lama.nama;
  const titik = titikKantor(input);
  const radius = radiusKantor(input.radius, lama.radius);
  const zona = String(input.zona || '') ? zonaSah(input.zona) : lama.zona;
  db.prepare('UPDATE kantor_lokasi SET nama=?, lat=?, lng=?, radius=?, zona=? WHERE id=?').run(nama, titik.lat, titik.lng, radius, zona, id);
  audit(org, 'organization', org, 'kantor_diubah', { dari: lama.nama, nama, ...titik, radius, zona: LABEL_ZONA[zona] }, aktor.id);
  return { id, nama, ...titik, radius, zona, dilengkapi: lengkapiLokasiAbsen(org) };
}

export function hapusKantor(aktor: { id: string }, org: string, id: string) {
  const k = db.prepare('SELECT * FROM kantor_lokasi WHERE id=? AND organization_id=?').get(id, org) as Kantor | undefined;
  if (!k) throw new Error('Lokasi kantor tidak ditemukan');
  db.transaction(() => {
    db.prepare('UPDATE karyawan SET kantor_id=NULL WHERE kantor_id=?').run(id);
    db.prepare('DELETE FROM kantor_lokasi WHERE id=? AND organization_id=?').run(id, org);
  })();
  audit(org, 'organization', org, 'kantor_dihapus', { nama: k.nama, lat: k.lat, lng: k.lng }, aktor.id);
  return k;
}

/** Jarak dua titik di permukaan bumi (meter, rumus haversine). */
export function jarakMeter(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Label lokasi otomatis terhadap SEMUA kantor perusahaan: di dalam radius salah satu kantor =
 * 'kantor' dengan nama kantor itu (radius bertumpuk → kantor TERDEKAT), di luar semuanya =
 * 'lapangan' (jarak ke kantor terdekat). Tanpa kantor terdaftar, label belum bisa ditentukan.
 *
 * Zona waktu SELALU dari koordinat absen itu sendiri (bujur → WIB / WITA / WIT, lihat
 * zonaDariKoordinat): absen di Makassar = WITA, di Yogyakarta = WIB — di kantor maupun Lapangan.
 */
export function labelLokasi(org: string, titik: { lat: number; lng: number }) {
  const semua = daftarKantor(org);
  const zona = zonaDariKoordinat(titik.lng);
  if (!semua.length) return { lokasi: null, jarak: null, kantor: null as string | null, zona, terdekat: null as string | null, radius: null as number | null };
  const ukur = semua.map((k) => ({ k, jarak: Math.round(jarakMeter(k, titik)) })).sort((x, y) => x.jarak - y.jarak);
  const dalam = ukur.find((u) => u.jarak <= u.k.radius);
  const pilih = dalam || ukur[0]!;
  return { lokasi: dalam ? 'kantor' : 'lapangan', jarak: pilih.jarak, kantor: dalam ? pilih.k.nama : null, zona, terdekat: pilih.k.nama, radius: pilih.k.radius };
}

export type Titik = { lat: number; lng: number; akurasi: number | null };

/** Titik GPS dari form absen. Tanpa titik yang sah, absen tidak diproses. */
export function bacaTitik(form: FormData): Titik {
  const lat = angka(form.get('lat'));
  const lng = angka(form.get('lng'));
  const akurasi = angka(form.get('akurasi'));
  if (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180) || (lat === 0 && lng === 0)) {
    throw new Error('Lokasi tidak terbaca. Izinkan akses lokasi di browser Anda, lalu coba lagi.');
  }
  return { lat, lng, akurasi: Number.isFinite(akurasi) && akurasi >= 0 ? Math.round(akurasi) : null };
}

/** Absen masuk / pulang dengan titik GPS. Jam dari server, label lokasi otomatis. */
export function absenGps(k: Karyawan, aksi: 'masuk' | 'pulang', titik: Titik) {
  const { lokasi, jarak, kantor, zona: zonaTitik, terdekat, radius } = labelLokasi(k.organization_id, titik);
  // Akurasi GPS lebih kasar dari radius kantor: absen TIDAK ditolak (sinyal lemah di daerah),
  // tetapi ditandai supaya admin bisa memeriksa di rekap.
  const rendah = titik.akurasi != null && radius != null && titik.akurasi > radius ? 1 : 0;
  // Pulang memakai zona catatan masuk hari itu supaya tetap satu baris walau kantornya beda.
  const terakhir = db.prepare('SELECT zona FROM absensi WHERE karyawan_id=? ORDER BY tanggal DESC LIMIT 1').get(k.id) as any;
  const zona = aksi === 'pulang' && terakhir?.zona ? zonaSah(terakhir.zona) : zonaTitik;
  const tanggal = hariIniDi(zona);
  const ada = absensiHari(k.id, tanggal);
  const waktu = now();
  if (aksi === 'masuk') {
    if (ada?.masuk_at) throw new Error(`Anda sudah absen masuk hari ini pukul ${jamZona(ada.masuk_at, ada.zona)}`);
    if (pengajuanAbsenMenunggu(k.id, tanggal, 'masuk')) throw new Error('Absen masuk tanpa lokasi Anda hari ini masih menunggu persetujuan admin');
    if (ada) {
      db.prepare("UPDATE absensi SET masuk_at=?, masuk_lat=?, masuk_lng=?, masuk_akurasi=?, masuk_jarak=?, masuk_lokasi=?, masuk_kantor=?, masuk_akurasi_rendah=?, zona=?, sumber='karyawan', updated_at=? WHERE id=?")
        .run(waktu, titik.lat, titik.lng, titik.akurasi, jarak, lokasi, kantor, rendah, zona, waktu, ada.id);
    } else {
      db.prepare('INSERT INTO absensi (id,organization_id,karyawan_id,tanggal,masuk_at,masuk_lat,masuk_lng,masuk_akurasi,masuk_jarak,masuk_lokasi,masuk_kantor,masuk_akurasi_rendah,zona,sumber,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(uid('abs'), k.organization_id, k.id, tanggal, waktu, titik.lat, titik.lng, titik.akurasi, jarak, lokasi, kantor, rendah, zona, 'karyawan', waktu);
    }
  } else {
    if (!ada?.masuk_at) throw new Error('Absen masuk dulu sebelum absen pulang');
    if (ada.pulang_at) throw new Error(`Anda sudah absen pulang hari ini pukul ${jamZona(ada.pulang_at, ada.zona)}`);
    db.prepare('UPDATE absensi SET pulang_at=?, pulang_lat=?, pulang_lng=?, pulang_akurasi=?, pulang_jarak=?, pulang_lokasi=?, pulang_kantor=?, pulang_akurasi_rendah=?, updated_at=? WHERE id=?')
      .run(waktu, titik.lat, titik.lng, titik.akurasi, jarak, lokasi, kantor, rendah, waktu, ada.id);
  }
  if (aksi === 'masuk') lanjutkanTugasHariIni(k, tanggal);
  // Bonus absen (v51): satu transaksi per hari absen masuk; null bila nominal perusahaan 0.
  const bonus = aksi === 'masuk' ? sinkronBonusAbsen(k, tanggal) : null;
  const id = absensiHari(k.id, tanggal)?.id ?? null;
  return { id, bonus, tanggal, waktu, zona, lat: titik.lat, lng: titik.lng, jam: jamWib(waktu, zona), zonaLabel: LABEL_ZONA[zona]!, lokasi, jarak, kantor, terdekat, radius, akurasi: titik.akurasi, akurasiRendah: Boolean(rendah) };
}

/** Kalimat setelah absen, mis. "Anda berada 320 meter dari Kantor Melak, batas yang diizinkan 100 meter". */
export function keteranganJarak(r: { lokasi: string | null; jarak: number | null; terdekat: string | null; radius: number | null; akurasi: number | null; akurasiRendah: boolean }) {
  const bagian: string[] = [];
  if (r.lokasi === 'lapangan' && r.terdekat && r.jarak != null) bagian.push(`Anda berada ${r.jarak} meter dari ${r.terdekat}, batas yang diizinkan ${r.radius} meter — tercatat Lapangan`);
  if (r.akurasiRendah) bagian.push(`akurasi GPS ±${r.akurasi} m lebih besar dari radius kantor, ditandai "akurasi rendah" untuk diperiksa admin`);
  return bagian.join(' · ');
}

/* ---------- absen tanpa lokasi (menunggu persetujuan) ---------- */

/**
 * Bila lokasi tetap tidak terbaca (izin ditolak, GPS mati, peramban tidak mendukung), karyawan
 * mengajukan absen dengan keterangan tempatnya. Pengajuan TIDAK langsung sah: absensi baru
 * tercatat setelah disetujui superuser perusahaan / dashboard admin, dengan jam saat diajukan.
 * Absen pulang ber-GPS saat absen masuknya masih menunggu juga menjadi pengajuan (beserta titiknya).
 */
export type PengajuanAbsen = {
  id: string; organization_id: string; karyawan_id: string; tanggal: string; aksi: 'masuk' | 'pulang'; waktu: string; zona: string;
  keterangan: string; sebab: string | null; lat: number | null; lng: number | null; akurasi: number | null;
  status: 'menunggu' | 'disetujui' | 'ditolak'; catatan_putusan: string | null; diputus_oleh: string | null; diputus_at: string | null; created_at: string;
  nama_lengkap?: string; nama_perusahaan?: string;
};
export const SEBAB_TANPA_LOKASI: Record<string, string> = {
  ditolak: 'Izin lokasi ditolak', tidak_tersedia: 'Lokasi tidak tersedia', waktu_habis: 'Waktu habis',
  tidak_didukung: 'Peramban tidak mendukung lokasi', bukan_https: 'Halaman tidak dibuka lewat HTTPS',
};

export const pengajuanAbsenMenunggu = (karyawanId: string, tanggal: string, aksi: 'masuk' | 'pulang') =>
  db.prepare("SELECT * FROM absen_pengajuan WHERE karyawan_id=? AND tanggal=? AND aksi=? AND status='menunggu'").get(karyawanId, tanggal, aksi) as PengajuanAbsen | undefined;

/** Pengajuan absen satu karyawan pada satu tanggal (kartu absen). */
export const pengajuanAbsenHari = (karyawanId: string, tanggal: string) =>
  db.prepare('SELECT * FROM absen_pengajuan WHERE karyawan_id=? AND tanggal=? ORDER BY created_at').all(karyawanId, tanggal) as PengajuanAbsen[];

/** Pengajuan absen tanpa lokasi (satu perusahaan atau semua); yang menunggu di atas. */
export const daftarPengajuanAbsen = (org: string | null, limit = 100) => db.prepare(
  `SELECT p.*, k.nama_lengkap, o.name nama_perusahaan FROM absen_pengajuan p JOIN karyawan k ON k.id=p.karyawan_id JOIN organizations o ON o.id=p.organization_id
   WHERE (? IS NULL OR p.organization_id=?) ORDER BY p.status<>'menunggu', p.created_at DESC LIMIT ?`
).all(org, org, limit) as PengajuanAbsen[];

export const orgPengajuanAbsen = (id: string) => (db.prepare('SELECT organization_id FROM absen_pengajuan WHERE id=?').get(id) as any)?.organization_id as string | undefined;

/**
 * Tanggal & zona sebuah pengajuan. Masuk: zona titik (bila ada) atau zona kantor karyawan.
 * Pulang: zona absen masuk hari itu (absensi atau pengajuan masuk), supaya tetap satu tanggal.
 */
function hariPengajuan(k: Karyawan, aksi: 'masuk' | 'pulang', titik?: Titik | null) {
  const zonaAwal = zonaSah(titik ? zonaDariKoordinat(titik.lng) : zonaKaryawan(k));
  if (aksi === 'masuk') return { zona: zonaAwal, tanggal: hariIniDi(zonaAwal) };
  const masuk = db.prepare(
    `SELECT zona, tanggal FROM (
       SELECT zona, tanggal, masuk_at waktu FROM absensi WHERE karyawan_id=? AND masuk_at IS NOT NULL
       UNION ALL SELECT zona, tanggal, waktu FROM absen_pengajuan WHERE karyawan_id=? AND aksi='masuk' AND status='menunggu'
     ) ORDER BY waktu DESC LIMIT 1`
  ).get(k.id, k.id) as { zona: string | null; tanggal: string } | undefined;
  const zona = zonaSah(masuk?.zona ?? zonaAwal);
  return { zona, tanggal: hariIniDi(zona) };
}

export function ajukanAbsenTanpaLokasi(k: Karyawan, aksi: 'masuk' | 'pulang', input: { keterangan: unknown; sebab?: unknown }, titik?: Titik | null) {
  const keterangan = teks(input.keterangan, 300);
  if (keterangan.length < 5) throw new GalatKolom('keterangan', 'Tulis singkat di mana Anda berada (minimal 5 karakter)');
  const sebab = SEBAB_TANPA_LOKASI[String(input.sebab || '')] ? String(input.sebab) : null;
  const { zona, tanggal } = hariPengajuan(k, aksi, titik);
  const ada = absensiHari(k.id, tanggal);
  if (aksi === 'masuk') {
    if (ada?.masuk_at) throw new Error(`Anda sudah absen masuk hari ini pukul ${jamZona(ada.masuk_at, ada.zona)}`);
    if (pengajuanAbsenMenunggu(k.id, tanggal, 'masuk')) throw new Error('Absen masuk tanpa lokasi Anda hari ini sudah diajukan dan menunggu persetujuan');
  } else {
    if (!ada?.masuk_at && !pengajuanAbsenMenunggu(k.id, tanggal, 'masuk')) throw new Error('Absen masuk dulu sebelum absen pulang');
    if (ada?.pulang_at) throw new Error(`Anda sudah absen pulang hari ini pukul ${jamZona(ada.pulang_at, ada.zona)}`);
    if (pengajuanAbsenMenunggu(k.id, tanggal, 'pulang')) throw new Error('Absen pulang Anda hari ini sudah diajukan dan menunggu persetujuan');
  }
  const id = uid('abp');
  const waktu = now();
  db.prepare(`INSERT INTO absen_pengajuan (id,organization_id,karyawan_id,tanggal,aksi,waktu,zona,keterangan,sebab,lat,lng,akurasi,status,created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'menunggu',?)`)
    .run(id, k.organization_id, k.id, tanggal, aksi, waktu, zona, keterangan, sebab, titik?.lat ?? null, titik?.lng ?? null, titik?.akurasi ?? null, waktu);
  audit(k.organization_id, 'absensi', id, 'tanpa_lokasi_diajukan', { aksi, tanggal, keterangan, sebab }, k.user_id);
  return { id, tanggal, zona, waktu, jam: jamWib(waktu, zona), zonaLabel: LABEL_ZONA[zona]! };
}

/**
 * Superuser / dashboard admin memutus pengajuan absen. Disetujui → tercatat di absensi dengan
 * jam saat diajukan (sumber 'tanpa_lokasi'; pengajuan pulang ber-GPS ikut diberi label lokasi).
 * Absen masuk yang ditolak ikut menolak pengajuan pulang hari itu.
 */
export function putuskanAbsenTanpaLokasi(aktor: { id: string }, org: string, id: string, setuju: boolean, catatan: unknown) {
  const p = db.prepare('SELECT p.*, k.nama_lengkap FROM absen_pengajuan p JOIN karyawan k ON k.id=p.karyawan_id WHERE p.id=? AND p.organization_id=?').get(id, org) as PengajuanAbsen | undefined;
  if (!p) throw new Error('Pengajuan absen tidak ditemukan');
  if (p.status !== 'menunggu') throw new Error(`Pengajuan ini sudah ${p.status}`);
  const waktu = now();
  const cat = teks(catatan, 300) || null;
  db.transaction(() => {
    if (setuju) {
      const ada = absensiHari(p.karyawan_id, p.tanggal);
      const ket = `Tanpa lokasi: ${p.keterangan}`;
      if (p.aksi === 'masuk') {
        if (ada?.masuk_at) throw new Error('Karyawan ini sudah punya absen masuk pada tanggal itu');
        if (ada) db.prepare("UPDATE absensi SET masuk_at=?, zona=?, sumber='tanpa_lokasi', catatan=?, diubah_oleh=?, updated_at=? WHERE id=?").run(p.waktu, p.zona, ket, aktor.id, waktu, ada.id);
        else db.prepare("INSERT INTO absensi (id,organization_id,karyawan_id,tanggal,masuk_at,zona,sumber,catatan,diubah_oleh,created_at) VALUES (?,?,?,?,?,?,'tanpa_lokasi',?,?,?)")
          .run(uid('abs'), org, p.karyawan_id, p.tanggal, p.waktu, p.zona, ket, aktor.id, waktu);
      } else {
        if (!ada?.masuk_at) throw new Error('Setujui absen masuk karyawan ini dulu');
        if (ada.pulang_at) throw new Error('Karyawan ini sudah punya absen pulang pada tanggal itu');
        const l = p.lat != null && p.lng != null ? labelLokasi(org, { lat: p.lat, lng: p.lng }) : null;
        const rendah = l?.radius != null && p.akurasi != null && p.akurasi > l.radius ? 1 : 0;
        db.prepare('UPDATE absensi SET pulang_at=?, pulang_lat=?, pulang_lng=?, pulang_akurasi=?, pulang_jarak=?, pulang_lokasi=?, pulang_kantor=?, pulang_akurasi_rendah=?, catatan=coalesce(catatan, ?), diubah_oleh=?, updated_at=? WHERE id=?')
          .run(p.waktu, p.lat, p.lng, p.akurasi, l?.jarak ?? null, l?.lokasi ?? null, l?.kantor ?? null, rendah, ket, aktor.id, waktu, ada.id);
      }
    } else if (p.aksi === 'masuk') {
      db.prepare("UPDATE absen_pengajuan SET status='ditolak', catatan_putusan='Absen masuk hari itu ditolak', diputus_oleh=?, diputus_at=? WHERE karyawan_id=? AND tanggal=? AND aksi='pulang' AND status='menunggu'")
        .run(aktor.id, waktu, p.karyawan_id, p.tanggal);
    }
    db.prepare('UPDATE absen_pengajuan SET status=?, catatan_putusan=?, diputus_oleh=?, diputus_at=? WHERE id=?').run(setuju ? 'disetujui' : 'ditolak', cat, aktor.id, waktu, id);
  })();
  if (setuju && p.aksi === 'masuk') {
    lanjutkanTugasHariIni({ id: p.karyawan_id, organization_id: org }, p.tanggal);
    sinkronBonusAbsen({ id: p.karyawan_id, organization_id: org }, p.tanggal);
  }
  audit(org, 'absensi', id, setuju ? 'tanpa_lokasi_disetujui' : 'tanpa_lokasi_ditolak', { karyawan: p.nama_lengkap, aksi: p.aksi, tanggal: p.tanggal }, aktor.id);
  return { ...p, status: setuju ? 'disetujui' : 'ditolak' };
}

/* ---------- izin & cuti ---------- */

export type JenisIzin = JenisCuti | 'izin';
export type TugasBentrok = { id: string; judul: string; deadline: string | null; status: string };
export type Izin = {
  id: string; organization_id: string; karyawan_id: string; jenis: JenisIzin; mulai: string; selesai: string;
  alasan: string; lampiran_berkas: string | null; lampiran_nama: string | null; lampiran_tipe: string | null;
  status: 'menunggu' | 'disetujui' | 'ditolak' | 'dibatalkan'; catatan_putusan: string | null; diputus_oleh: string | null;
  diputus_at: string | null; created_at: string; bentrok: string | null;
  /** Cuti kedukaan: hubungan dengan almarhum (HUBUNGAN di lib/kategoriCuti). */
  hubungan: string | null;
  /** Perpanjangan cuti melahirkan: pengajuan cuti melahirkan yang disambung. */
  induk_id: string | null;
  nama_lengkap?: string; jabatan?: string | null; nama_perusahaan?: string;
};
export const LABEL_STATUS_IZIN: Record<string, string> = { menunggu: 'Menunggu persetujuan', disetujui: 'Disetujui', ditolak: 'Ditolak', dibatalkan: 'Dibatalkan' };
/**
 * Label semua jenis (lib/kategoriCuti.ts), termasuk 'izin' yang sejak v48 DIHAPUS dari pilihan
 * (hanya untuk membaca catatan lama). Pilihan per karyawan: kategoriUntuk(jenis_kelamin).
 */
export const LABEL_JENIS_IZIN: Record<string, string> = { ...Object.fromEntries(KATEGORI_CUTI.map((k) => [k.jenis, k.label])), izin: 'Izin (dihapus)' };
export const PILIHAN_JENIS_IZIN = KATEGORI_CUTI.map((k) => k.jenis);
/** "Cuti kedukaan · Orang tua atau mertua" — jenis beserta hubungan (bila ada). */
export const labelPengajuan = (iz: { jenis: string; hubungan?: string | null }) =>
  `${LABEL_JENIS_IZIN[iz.jenis] || iz.jenis}${iz.hubungan && HUBUNGAN[iz.hubungan] ? ` · ${HUBUNGAN[iz.hubungan]!.label}` : ''}`;
/**
 * Cuti LUAR BIASA: tetap wajib persetujuan, tetapi boleh menimpa bentrok jadwal penugasan tanpa
 * pemblokiran tambahan — dengan catatan koordinasi yang wajib diisi penyetuju. Semua kategori
 * peristiwa (menikah, kedukaan, kelahiran, keguguran, …); bukan cuti tahunan & sakit.
 */
export const JENIS_LUAR_BIASA: readonly string[] = KATEGORI_CUTI.filter((k) => k.luarBiasa).map((k) => k.jenis);
export const luarBiasa = (jenis: string) => JENIS_LUAR_BIASA.includes(jenis);

/* ---------- kuota & saldo cuti (tingkat perusahaan) ---------- */

/**
 * Jumlah hari (inklusif) rentang [mulai, selesai] yang jatuh di tahun `tahun`.
 *
 * CARA HITUNG: hari KALENDER — Sabtu, Minggu, dan tanggal merah ikut terhitung (keputusan
 * 19/11/2026). Untuk beralih ke hari kerja, ganti isi fungsi ini (mis. lewati getUTCDay() 0/6
 * dan daftar libur) dan hitungHari di form izin (src/pages/staff/izin.astro) dengan cara yang sama.
 */
export function hariDalamTahun(mulai: string, selesai: string, tahun: number) {
  const a = mulai < `${tahun}-01-01` ? `${tahun}-01-01` : mulai;
  const b = selesai > `${tahun}-12-31` ? `${tahun}-12-31` : selesai;
  return b < a ? 0 : Math.round((Date.parse(b) - Date.parse(a)) / 864e5) + 1;
}

export type SaldoJenis = { kuota: number | null; terpakai: number; menunggu: number; sisa: number | null };

/**
 * Saldo cuti setahun kalender (01/01–31/12) dari kuota PERUSAHAAN, per kategori: kuota (hanya
 * kategori lingkup 'tahun'; null = tanpa batas / per pengajuan), terpakai (DISETUJUI), menunggu,
 * sisa = kuota − terpakai. Pengajuan ditolak/DIBATALKAN tidak dihitung. Field datar
 * kuota/terpakai/menunggu/sisa = cuti tahunan; `lain` = kategori lain yang dipakai tahun itu.
 */
export function saldoCuti(k: { id: string; organization_id: string }, tahun = Number(hariIniWib().slice(0, 4))) {
  const baris = db.prepare("SELECT jenis, status, mulai, selesai FROM izin WHERE karyawan_id=? AND status NOT IN ('ditolak','dibatalkan') AND mulai<=? AND selesai>=?")
    .all(k.id, `${tahun}-12-31`, `${tahun}-01-01`) as { jenis: string; status: string; mulai: string; selesai: string }[];
  const kuota = kuotaCutiPerusahaan(k.organization_id);
  const per = Object.fromEntries(KATEGORI_CUTI.map((c) => [c.jenis, {
    kuota: c.lingkup === 'tahun' && c.kunci ? kuota[c.kunci] ?? null : null, terpakai: 0, menunggu: 0, sisa: null,
  }])) as Record<JenisCuti, SaldoJenis>;
  for (const r of baris) {
    const s = per[r.jenis as JenisCuti];
    if (!s) continue;
    const n = hariDalamTahun(r.mulai, r.selesai, tahun);
    if (r.status === 'disetujui') s.terpakai += n; else s.menunggu += n;
  }
  for (const s of Object.values(per)) s.sisa = s.kuota == null ? null : Math.max(0, s.kuota - s.terpakai);
  const lain = KATEGORI_CUTI.filter((c) => c.jenis !== 'cuti' && (per[c.jenis].terpakai || per[c.jenis].menunggu))
    .map((c) => ({ jenis: c.jenis, label: c.label, ...per[c.jenis] }));
  return { tahun, kuota: per.cuti.kuota ?? 0, terpakai: per.cuti.terpakai, menunggu: per.cuti.menunggu, sisa: per.cuti.sisa ?? 0, per, lain };
}

/** Pengajuan [mulai, selesai] jenis ini masih muat dalam kuota TAHUNAN perusahaan tiap tahun yang disentuhnya? */
export function cekKuota(k: { id: string; organization_id: string }, jenis: string, mulai: string, selesai: string, hitungMenunggu: boolean) {
  for (let th = Number(mulai.slice(0, 4)); th <= Number(selesai.slice(0, 4)); th++) {
    const s = saldoCuti(k, th).per[jenis as JenisCuti];
    if (!s || s.kuota == null) continue;
    const butuh = hariDalamTahun(mulai, selesai, th);
    // Saat menyetujui, pengajuan itu sendiri masih menunggu — hanya yang sudah disetujui dihitung.
    const menunggu = hitungMenunggu ? s.menunggu : 0;
    const tersedia = s.kuota - s.terpakai - menunggu;
    if (butuh > tersedia) {
      const tahunLain = th !== Number(hariIniWib().slice(0, 4)) ? ` (tahun ${th})` : '';
      return `Melebihi sisa ${LABEL_JENIS_IZIN[jenis]!.toLowerCase()}${tahunLain}. Sisa Anda ${Math.max(0, tersedia)} hari, yang diajukan ${butuh} hari.`;
    }
  }
  return null;
}

/**
 * Batas lama SATU pengajuan untuk kategori lingkup 'pengajuan' (kedukaan menurut hubungan,
 * melahirkan, perpanjangan, keguguran, mendampingi istri). null = tidak dibatasi per pengajuan.
 */
export function batasPengajuan(org: string, jenis: string, hubungan?: string | null): { n: number; satuan: 'hari' | 'bulan' } | null {
  const kat = kategoriDari(jenis);
  if (!kat || kat.lingkup !== 'pengajuan') return null;
  const kuota = kuotaCutiPerusahaan(org);
  const kunci = jenis === 'kedukaan' ? (hubungan && HUBUNGAN[hubungan] ? HUBUNGAN[hubungan]!.kunci : null) : kat.kunci;
  const n = kunci ? kuota[kunci] : null;
  return n == null ? null : { n, satuan: kat.satuan };
}

/** Rekap cuti/sakit DISETUJUI setahun untuk seluruh karyawan aktif satu perusahaan (atau semua). */
export function rekapCutiTahun(org: string | null, tahun = Number(hariIniWib().slice(0, 4))) {
  const karyawan = db.prepare(`SELECT k.id, k.organization_id, k.nama_lengkap, o.name nama_perusahaan,
      (SELECT nama FROM divisi d WHERE d.id=k.divisi_id) divisi_nama
    FROM karyawan k JOIN organizations o ON o.id=k.organization_id
    WHERE k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL AND (? IS NULL OR k.organization_id=?)
    ORDER BY o.name COLLATE NOCASE, k.nama_lengkap COLLATE NOCASE`).all(org, org) as any[];
  return karyawan.map((k) => ({ ...k, ...saldoCuti(k, tahun) }));
}

/* ---------- bentrok jadwal penugasan ---------- */

/**
 * Penugasan pemohon yang bentrok dengan rentang cuti [mulai, selesai]:
 *   - tugas terbuka (tersedia/dikerjakan) miliknya yang TENGGATNYA jatuh di dalam rentang cuti, atau
 *   - tugas yang masih DIKERJAKAN saat cuti dimulai (tanpa tenggat, atau tenggatnya ≥ tanggal mulai).
 * (Tabel tugas hanya punya satu tanggal — tenggat — sehingga itulah acuan jadwalnya; keputusan 07/12/2026.)
 */
export function cekBentrokTugas(karyawanId: string, mulai: string, selesai: string): TugasBentrok[] {
  return db.prepare(`SELECT id, judul, deadline, status FROM tugas
    WHERE karyawan_id=? AND (
      (status IN ('tersedia','dikerjakan') AND deadline IS NOT NULL AND deadline BETWEEN ? AND ?)
      OR (status='dikerjakan' AND (deadline IS NULL OR deadline >= ?))
    ) ORDER BY deadline IS NULL, deadline, judul COLLATE NOCASE`).all(karyawanId, mulai, selesai, mulai) as TugasBentrok[];
}
export const bentrokDari = (iz: { bentrok: string | null }): TugasBentrok[] => {
  try { return iz.bentrok ? JSON.parse(iz.bentrok) as TugasBentrok[] : []; } catch { return []; }
};

/* ---------- riwayat keputusan ---------- */

export type Pelaku = { jenis: 'karyawan' | 'pengguna' | 'platform' | 'sistem'; id: string | null; nama: string | null };
function catatRiwayat(iz: { id: string; organization_id: string }, aksi: 'diajukan' | 'disetujui' | 'ditolak' | 'dibatalkan', p: Pelaku, alasan: string | null, bentrok?: TugasBentrok[]) {
  db.prepare('INSERT INTO izin_riwayat (id,izin_id,organization_id,aksi,oleh_jenis,oleh_id,oleh_nama,alasan,bentrok,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(uid('izr'), iz.id, iz.organization_id, aksi, p.jenis, p.id, p.nama, alasan, bentrok?.length ? JSON.stringify(bentrok) : null, now());
}
export const riwayatIzin = (izinId: string) => db.prepare(
  'SELECT * FROM izin_riwayat WHERE izin_id=? ORDER BY created_at, rowid'
).all(izinId) as { id: string; aksi: string; oleh_jenis: string; oleh_nama: string | null; alasan: string | null; bentrok: string | null; created_at: string }[];

/* ---------- pengajuan ---------- */

const TIPE_LAMPIRAN: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const MAKS_LAMPIRAN = 5 * 1024 * 1024;
const folderLampiran = () => join(dirname(databasePath), 'lampiran');

/**
 * Karyawan mengajukan cuti (kategori di lib/kategoriCuti.ts). SEMUA pengajuan berstatus
 * 'menunggu' (tidak ada yang disetujui otomatis).
 *   - kategori terikat jenis kelamin hanya untuk karyawan yang sesuai (karyawan.jenis_kelamin);
 *   - cuti kedukaan WAJIB menyebut hubungan dengan almarhum; lamanya tidak boleh melebihi batas
 *     hubungan itu (Pasal 93 ayat 4 UU 13/2003, atau lebih bila perusahaan menaikkannya);
 *   - kategori "per pengajuan" (melahirkan, keguguran, mendampingi istri, …) dibatasi lamanya;
 *   - perpanjangan cuti melahirkan menyambung tepat setelah cuti melahirkan yang dipilih;
 *   - kategori "per tahun" diperiksa terhadap saldo tahun kalender;
 *   - sakit, keguguran, dan perpanjangan melahirkan WAJIB surat keterangan dokter.
 * Lampiran JPG/PNG/WEBP/PDF maks 5 MB, disimpan di luar folder publik dengan nama ACAK dan hanya
 * dibuka lewat endpoint berautentikasi. Bentrok dengan penugasan dicatat untuk penyetuju.
 */
export async function ajukanIzin(k: Karyawan, input: { jenis: unknown; mulai: unknown; selesai: unknown; alasan: unknown; hubungan?: unknown; induk?: unknown }, lampiran?: File | null) {
  const jenis = String(input.jenis || '');
  const kat = kategoriDari(jenis);
  const kelamin = (k as Karyawan & { jenis_kelamin?: string | null }).jenis_kelamin ?? null;
  if (!kat) throw new GalatKolom('jenis', 'Pilih jenis cuti');
  if (kat.kelamin && kat.kelamin !== kelamin) {
    throw new GalatKolom('jenis', kelamin ? `${kat.label} tidak berlaku untuk Anda` : `${kat.label} memerlukan data jenis kelamin. Minta admin melengkapinya di data karyawan Anda.`);
  }
  const hubungan = jenis === 'kedukaan' ? String(input.hubungan || '') : null;
  if (jenis === 'kedukaan' && !HUBUNGAN[hubungan!]) throw new GalatKolom('hubungan', 'Pilih hubungan dengan almarhum');
  let mulai = String(input.mulai || '').trim();
  let induk: Izin | undefined;
  if (jenis === 'melahirkan_lanjut') {
    induk = getIzin(String(input.induk || ''), k.organization_id);
    if (!induk || induk.karyawan_id !== k.id || induk.jenis !== 'melahirkan' || !['menunggu', 'disetujui'].includes(induk.status)) {
      throw new GalatKolom('induk', 'Pilih cuti melahirkan yang akan diperpanjang');
    }
    if (db.prepare("SELECT 1 FROM izin WHERE induk_id=? AND status IN ('menunggu','disetujui')").get(induk.id)) {
      throw new GalatKolom('induk', 'Cuti melahirkan itu sudah punya pengajuan perpanjangan');
    }
    // Perpanjangan menyambung langsung: mulai = sehari setelah cuti melahirkan berakhir.
    mulai = tanggalAkhir(induk.selesai, 2, 'hari');
  }
  const selesai = String(input.selesai || '').trim() || mulai;
  if (!tanggalSah(mulai)) throw new GalatKolom('mulai', 'Tanggal mulai wajib diisi');
  if (!tanggalSah(selesai)) throw new GalatKolom('selesai', 'Tanggal selesai tidak valid');
  if (selesai < mulai) throw new GalatKolom('selesai', 'Tanggal selesai tidak boleh sebelum tanggal mulai');
  // Pengajuan mundur paling lama H-7 (tanggal kantor karyawan); perpanjangan melahirkan
  // menyambung otomatis dari cuti induknya sehingga tidak dibatasi di sini.
  if (!induk) {
    const batasMundur = geserHari(hariIniDi(zonaKaryawan(k)), -BATAS_CUTI_MUNDUR);
    if (mulai < batasMundur) throw new GalatKolom('mulai', `Tanggal mulai paling lama ${BATAS_CUTI_MUNDUR} hari ke belakang (paling awal ${formatTanggal(batasMundur)})`);
  }
  if ((Date.parse(selesai) - Date.parse(mulai)) / 864e5 > 400) throw new GalatKolom('selesai', 'Rentang tanggal terlalu panjang');
  const batas = batasPengajuan(k.organization_id, jenis, hubungan);
  if (batas) {
    const akhir = tanggalAkhir(mulai, batas.n, batas.satuan);
    if (selesai > akhir) {
      const dasar = jenis === 'kedukaan' ? ` untuk hubungan "${HUBUNGAN[hubungan!]!.label}"` : '';
      throw new GalatKolom('selesai', `${kat.label} paling lama ${batas.n} ${batas.satuan}${dasar} — paling lambat sampai ${formatTanggal(akhir)}`);
    }
  }
  const alasan = teks(input.alasan, 500);
  if (alasan.length < 3) throw new GalatKolom('alasan', 'Alasan wajib diisi');
  const tumpang = db.prepare("SELECT mulai, selesai FROM izin WHERE karyawan_id=? AND status NOT IN ('ditolak','dibatalkan') AND mulai<=? AND selesai>=?").get(k.id, selesai, mulai) as any;
  if (tumpang) throw new GalatKolom('mulai', `Sudah ada pengajuan pada ${formatTanggal(tumpang.mulai)}${tumpang.selesai !== tumpang.mulai ? ` s.d. ${formatTanggal(tumpang.selesai)}` : ''}`);
  const lewat = cekKuota(k, jenis, mulai, selesai, true);
  if (lewat) throw new GalatKolom('selesai', lewat);
  if (kat.wajibSurat && !(lampiran && lampiran.size > 0)) throw new GalatKolom('lampiran', `${kat.label} wajib melampirkan surat keterangan dokter (gambar atau PDF)`);

  let berkas: { nama: string; tipe: string; data: Buffer } | null = null;
  if (lampiran && lampiran.size > 0) {
    if (lampiran.size > MAKS_LAMPIRAN) throw new GalatKolom('lampiran', 'Lampiran maksimal 5 MB');
    if (!TIPE_LAMPIRAN[lampiran.type]) throw new GalatKolom('lampiran', 'Lampiran harus JPG, PNG, WEBP, atau PDF');
    berkas = { nama: teks(lampiran.name, 120) || 'lampiran', tipe: lampiran.type, data: Buffer.from(await lampiran.arrayBuffer()) };
  }
  const id = uid('izn');
  let namaBerkas: string | null = null;
  if (berkas) {
    mkdirSync(folderLampiran(), { recursive: true });
    // Nama acak 128 bit, terpisah dari id pengajuan yang terlihat di halaman.
    namaBerkas = `${randomBytes(16).toString('hex')}.${TIPE_LAMPIRAN[berkas.tipe]}`;
    writeFileSync(join(folderLampiran(), namaBerkas), berkas.data);
  }
  const bentrok = cekBentrokTugas(k.id, mulai, selesai);
  const waktu = now();
  const iz = { id, organization_id: k.organization_id };
  writeTx(() => {
    db.prepare(`INSERT INTO izin (id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,lampiran_berkas,lampiran_nama,lampiran_tipe,status,bentrok,hubungan,induk_id,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,'menunggu',?,?,?,?)`)
      .run(id, k.organization_id, k.id, jenis, mulai, selesai, alasan, namaBerkas, berkas?.nama ?? null, berkas?.tipe ?? null,
        bentrok.length ? JSON.stringify(bentrok) : null, hubungan, induk?.id ?? null, waktu);
    catatRiwayat(iz, 'diajukan', { jenis: 'karyawan', id: k.user_id, nama: k.nama_lengkap }, alasan, bentrok);
  });
  audit(k.organization_id, 'izin', id, 'diajukan', { jenis, hubungan, mulai, selesai, bentrok: bentrok.length }, k.user_id);
  return getIzin(id, k.organization_id)!;
}

export const getIzin = (id: string, org: string) => db.prepare(
  `SELECT i.*, k.nama_lengkap, k.jabatan, o.name nama_perusahaan FROM izin i JOIN karyawan k ON k.id=i.karyawan_id
   JOIN organizations o ON o.id=i.organization_id WHERE i.id=? AND i.organization_id=?`
).get(id, org) as Izin | undefined;

export const izinSaya = (karyawanId: string, limit = 50) => db.prepare(
  'SELECT * FROM izin WHERE karyawan_id=? ORDER BY mulai DESC, created_at DESC LIMIT ?'
).all(karyawanId, limit) as Izin[];

/** Semua pengajuan di perusahaan; yang menunggu di atas. */
export const izinPerusahaan = (org: string, limit = 200) => db.prepare(
  `SELECT i.*, k.nama_lengkap, k.jabatan, o.name nama_perusahaan FROM izin i JOIN karyawan k ON k.id=i.karyawan_id
   JOIN organizations o ON o.id=i.organization_id WHERE i.organization_id=?
   ORDER BY i.status<>'menunggu', i.mulai DESC, i.created_at DESC LIMIT ?`
).all(org, limit) as Izin[];

/** Pengajuan dari beberapa perusahaan sekaligus (penyetuju lintas perusahaan). */
export function izinBeberapaPerusahaan(orgs: string[], limit = 300) {
  if (!orgs.length) return [] as Izin[];
  return db.prepare(
    `SELECT i.*, k.nama_lengkap, k.jabatan, o.name nama_perusahaan FROM izin i JOIN karyawan k ON k.id=i.karyawan_id
     JOIN organizations o ON o.id=i.organization_id WHERE i.organization_id IN (${orgs.map(() => '?').join(',')})
     ORDER BY i.status<>'menunggu', i.mulai DESC, i.created_at DESC LIMIT ?`
  ).all(...orgs, limit) as Izin[];
}

/**
 * Pemutus pengajuan. `userId`/`email` dipakai untuk menolak keputusan atas pengajuan SENDIRI —
 * untuk akun /admin keduanya diambil dari platform_admins (user_id tertaut & email).
 * Hak memutus (cakupan perusahaan) diperiksa lebih dulu oleh lib/persetujuanCuti.ts.
 */
export type Pemutus = { jenis: 'pengguna' | 'platform'; id: string; nama: string | null; userId: string | null; email: string | null };

/**
 * Menyetujui / menolak pengajuan yang masih menunggu.
 *   - tidak boleh memutus pengajuan sendiri;
 *   - menolak: alasan wajib;
 *   - menyetujui pengajuan yang BENTROK dengan penugasan (dihitung ulang saat ini): alasan wajib;
 *   - menyetujui cuti LUAR BIASA (menikah/kedukaan): catatan koordinasi wajib, bentrok tidak memblokir;
 *   - setiap keputusan dicatat di izin_riwayat (siapa, kapan, alasan, bentrok saat itu).
 */
export function putuskanIzin(aktor: Pemutus, org: string, id: string, setuju: boolean, catatan: unknown) {
  const iz = getIzin(id, org);
  if (!iz) throw new Error('Pengajuan tidak ditemukan');
  if (iz.status !== 'menunggu') throw new Error(`Pengajuan ini sudah ${LABEL_STATUS_IZIN[iz.status]!.toLowerCase()}`);
  const pemohon = db.prepare('SELECT u.id, lower(u.email) email FROM karyawan k JOIN users u ON u.id=k.user_id WHERE k.id=?').get(iz.karyawan_id) as { id: string; email: string } | undefined;
  if (pemohon && ((aktor.userId && aktor.userId === pemohon.id) || (aktor.email && aktor.email.toLowerCase() === pemohon.email))) {
    throw new Error('Anda tidak bisa memutus pengajuan cuti Anda sendiri');
  }
  const alasan = teks(catatan, 300);
  const bentrok = cekBentrokTugas(iz.karyawan_id, iz.mulai, iz.selesai);
  if (!setuju && alasan.length < 3) throw new GalatKolom('catatan', 'Tulis alasan penolakan');
  if (setuju) {
    if (luarBiasa(iz.jenis) && alasan.length < 3) {
      throw new GalatKolom('catatan', `Cuti luar biasa (${LABEL_JENIS_IZIN[iz.jenis]!.toLowerCase()}): tulis catatan koordinasi sebelum menyetujui`);
    }
    if (!luarBiasa(iz.jenis) && bentrok.length && alasan.length < 3) {
      throw new GalatKolom('catatan', `Bentrok dengan ${bentrok.length} penugasan — tulis alasan sebelum menyetujui`);
    }
    // Kuota bisa berubah sejak diajukan: pengajuan yang tidak lagi muat tidak bisa disetujui.
    const lewat = cekKuota({ id: iz.karyawan_id, organization_id: org }, iz.jenis, iz.mulai, iz.selesai, false);
    if (lewat) throw new Error(`Tidak bisa disetujui: ${lewat}`);
  }
  const status = setuju ? 'disetujui' : 'ditolak';
  const oleh = aktor.jenis === 'platform' ? `platform:${aktor.id}` : aktor.id;
  writeTx(() => {
    db.prepare('UPDATE izin SET status=?, catatan_putusan=?, diputus_oleh=?, diputus_at=?, bentrok=? WHERE id=?')
      .run(status, alasan || null, oleh, now(), bentrok.length ? JSON.stringify(bentrok) : null, id);
    catatRiwayat(iz, status, { jenis: aktor.jenis, id: aktor.id, nama: aktor.nama }, alasan || null, bentrok);
  });
  audit(org, 'izin', id, status, { karyawan: iz.nama_lengkap, mulai: iz.mulai, selesai: iz.selesai, bentrok: bentrok.length, luarBiasa: luarBiasa(iz.jenis) }, oleh);
  return { ...iz, status };
}

/** Karyawan membatalkan pengajuannya sendiri selama masih menunggu (ditandai, tidak dihapus). */
export function batalkanIzin(k: Karyawan, id: string) {
  const iz = getIzin(id, k.organization_id);
  if (!iz || iz.karyawan_id !== k.id) throw new Error('Pengajuan tidak ditemukan');
  if (iz.status !== 'menunggu') throw new Error('Pengajuan yang sudah diputus tidak bisa dibatalkan');
  writeTx(() => {
    db.prepare("UPDATE izin SET status='dibatalkan', diputus_at=? WHERE id=?").run(now(), id);
    catatRiwayat(iz, 'dibatalkan', { jenis: 'karyawan', id: k.user_id, nama: k.nama_lengkap }, 'Dibatalkan pemohon');
  });
  audit(k.organization_id, 'izin', id, 'dibatalkan', { mulai: iz.mulai, selesai: iz.selesai }, k.user_id);
}

/** Lokasi berkas lampiran di disk (pemanggil sudah memeriksa hak akses). */
export function berkasLampiran(iz: Izin) {
  if (!iz.lampiran_berkas || !/^[a-z0-9_]+\.(jpg|png|webp|pdf)$/.test(iz.lampiran_berkas)) return null;
  const p = join(folderLampiran(), iz.lampiran_berkas);
  return existsSync(p) ? p : null;
}

/** Izin/cuti yang DISETUJUI dan menyentuh rentang [dari, sampai], per karyawan. */
function izinDisetujui(where: string, arg: string, dari: string, sampai: string) {
  return db.prepare(`SELECT karyawan_id, jenis, mulai, selesai FROM izin WHERE ${where}=? AND status='disetujui' AND mulai<=? AND selesai>=?`)
    .all(arg, sampai, dari) as { karyawan_id: string; jenis: string; mulai: string; selesai: string }[];
}

/** Peta tanggal → jenis izin (dalam rentang) untuk satu karyawan. */
function petaIzin(baris: { jenis: string; mulai: string; selesai: string }[], dari: string, sampai: string) {
  const peta = new Map<string, string>();
  for (const r of baris) {
    for (let t = r.mulai < dari ? dari : r.mulai; t <= r.selesai && t <= sampai; t = geserHari(t, 1)) peta.set(t, r.jenis);
  }
  return peta;
}

/* ---------- daftar absen karyawan (30 hari terakhir) ---------- */

export type BarisAbsen = {
  tanggal: string; masuk: string; pulang: string; lokasiMasuk: string | null; lokasiPulang: string | null; kantorMasuk?: string | null; latMasuk?: number | null; lngMasuk?: number | null;
  akurasiRendah?: number; akurasiMasuk?: number | null;
  keterangan: 'hadir' | 'izin' | 'cuti'; sumber: string | null; catatan: string | null;
};

/** Absen 30 hari terakhir: hari hadir + hari izin/cuti yang disetujui (terbaru di atas). */
export function absenSebulan(k: Karyawan): BarisAbsen[] {
  const sampai = hariIniDi(zonaKaryawan(k));
  const dari = geserHari(sampai, -29);
  const absen = db.prepare('SELECT * FROM absensi WHERE karyawan_id=? AND tanggal BETWEEN ? AND ?').all(k.id, dari, sampai) as any[];
  const izin = petaIzin(izinDisetujui('karyawan_id', k.id, dari, sampai), dari, sampai);
  const peta = new Map<string, BarisAbsen>();
  for (const [t, jenis] of izin) peta.set(t, { tanggal: t, masuk: '', pulang: '', lokasiMasuk: null, lokasiPulang: null, keterangan: jenis as any, sumber: null, catatan: null });
  for (const a of absen) {
    if (!a.masuk_at && peta.has(a.tanggal)) continue;
    peta.set(a.tanggal, {
      tanggal: a.tanggal, masuk: jamZona(a.masuk_at, a.zona), pulang: jamZona(a.pulang_at, a.zona), lokasiMasuk: a.masuk_lokasi, lokasiPulang: a.pulang_lokasi, kantorMasuk: a.masuk_kantor, latMasuk: a.masuk_lat, lngMasuk: a.masuk_lng,
      akurasiRendah: a.masuk_akurasi_rendah || a.pulang_akurasi_rendah, akurasiMasuk: a.masuk_akurasi_rendah ? a.masuk_akurasi : a.pulang_akurasi,
      keterangan: a.masuk_at ? 'hadir' : ((izin.get(a.tanggal) as any) || 'hadir'), sumber: a.sumber, catatan: a.catatan,
    });
  }
  return [...peta.values()].sort((a, b) => (a.tanggal < b.tanggal ? 1 : -1));
}

/* ---------- papan superuser (hari ini) ---------- */

export function papanHariIni(org: string, tanggal = hariIniWib()) {
  const baris = db.prepare(
    `SELECT k.id, k.nama_lengkap, k.nama_panggilan, k.jabatan, k.divisi_id, k.no_hp, k.diingatkan_at, (SELECT nama FROM divisi d WHERE d.id=k.divisi_id) divisi_nama, a.masuk_at, a.pulang_at, a.masuk_lokasi, a.pulang_lokasi, a.masuk_kantor, a.pulang_kantor, a.masuk_lat, a.masuk_lng, a.sumber, a.zona,
            a.masuk_akurasi, a.masuk_akurasi_rendah,
            ak.isi aktivitas, ak.updated_at aktivitas_diubah, ak.created_at aktivitas_dibuat
     FROM karyawan k
     LEFT JOIN absensi a ON a.karyawan_id=k.id AND a.tanggal=?
     LEFT JOIN aktivitas ak ON ak.karyawan_id=k.id AND ak.tanggal=?
     WHERE k.organization_id=? AND k.nonaktif_at IS NULL ORDER BY k.nama_lengkap COLLATE NOCASE`
  ).all(tanggal, tanggal, org) as any[];
  const izin = new Map(izinDisetujui('organization_id', org, tanggal, tanggal).map((r) => [r.karyawan_id, r.jenis]));
  const sudah = baris.filter((r) => r.masuk_at);
  const izinCuti = baris.filter((r) => !r.masuk_at && izin.has(r.id)).map((r) => ({ ...r, jenis: izin.get(r.id) }));
  const belum = baris.filter((r) => !r.masuk_at && !izin.has(r.id));
  return { sudah, belum, izinCuti, aktivitasSudah: baris.filter((r) => r.aktivitas), aktivitasBelum: baris.filter((r) => !r.aktivitas) };
}

/* ---------- aktivitas harian ---------- */

export const aktivitasHari = (karyawanId: string, tanggal: string) =>
  db.prepare('SELECT * FROM aktivitas WHERE karyawan_id=? AND tanggal=?').get(karyawanId, tanggal) as { id: string; tanggal: string; isi: string; created_at: string; updated_at: string | null } | undefined;

export const aktivitasSaya = (karyawanId: string, limit = 31) =>
  db.prepare('SELECT * FROM aktivitas WHERE karyawan_id=? ORDER BY tanggal DESC LIMIT ?').all(karyawanId, limit) as { id: string; tanggal: string; isi: string; updated_at: string | null }[];

/** Isi atau ubah aktivitas satu tanggal (hari ini atau sebelumnya, paling jauh 31 hari). */
export function simpanAktivitas(k: Karyawan, tanggal: unknown, isi: unknown) {
  const hariIni = hariIniDi(zonaKaryawan(k));
  const t = String(tanggal || '').trim() || hariIni;
  if (!tanggalSah(t)) throw new GalatKolom('tanggal', 'Tanggal tidak valid');
  if (t > hariIni) throw new GalatKolom('tanggal', 'Aktivitas untuk tanggal yang akan datang belum bisa diisi');
  if (t < geserHari(hariIni, -31)) throw new GalatKolom('tanggal', 'Aktivitas hanya bisa diisi untuk 31 hari terakhir');
  const isiBersih = String(isi ?? '').trim().slice(0, 3000);
  const ada = aktivitasHari(k.id, t);
  // Isi dikosongkan = aktivitas teks hari itu dihapus (bonus hari itu ikut dihitung ulang).
  if (!isiBersih && ada) {
    db.prepare('DELETE FROM aktivitas WHERE id=?').run(ada.id);
    hitungBonusHari(k, t);
    return { tanggal: t, baru: false, dihapus: true };
  }
  if (isiBersih.length < 3) throw new GalatKolom('isi', 'Isi aktivitas wajib diisi');
  if (ada) db.prepare('UPDATE aktivitas SET isi=?, updated_at=? WHERE id=?').run(isiBersih, now(), ada.id);
  else db.prepare('INSERT INTO aktivitas (id,organization_id,karyawan_id,tanggal,isi,created_at) VALUES (?,?,?,?,?,?)').run(uid('akt'), k.organization_id, k.id, t, isiBersih, now());
  hitungBonusHari(k, t);
  return { tanggal: t, baru: !ada, dihapus: false };
}

/* ---------- pengumuman ---------- */

export type Pengumuman = { id: string; organization_id: string; judul: string; isi: string; tanggal: string; created_at: string; updated_at: string | null };

export const listPengumuman = (org: string, limit = 20) =>
  db.prepare('SELECT * FROM pengumuman WHERE organization_id=? ORDER BY tanggal DESC, created_at DESC LIMIT ?').all(org, limit) as Pengumuman[];

export const getPengumuman = (id: string, org: string) =>
  db.prepare('SELECT * FROM pengumuman WHERE id=? AND organization_id=?').get(id, org) as Pengumuman | undefined;

/** Buat (id kosong) atau ubah pengumuman perusahaan. */
export function simpanPengumuman(aktor: { id: string }, org: string, id: string | null, input: { judul: unknown; isi: unknown; tanggal: unknown }) {
  const judul = teks(input.judul, 150);
  const isi = String(input.isi ?? '').trim().slice(0, 5000);
  const tanggal = String(input.tanggal || '').trim() || hariIniWib();
  if (judul.length < 3) throw new GalatKolom('judul', 'Judul minimal 3 karakter');
  if (isi.length < 3) throw new GalatKolom('isi', 'Isi pengumuman wajib diisi');
  if (!tanggalSah(tanggal)) throw new GalatKolom('tanggal', 'Tanggal tidak valid');
  if (id) {
    if (!getPengumuman(id, org)) throw new Error('Pengumuman tidak ditemukan');
    db.prepare('UPDATE pengumuman SET judul=?, isi=?, tanggal=?, updated_at=? WHERE id=? AND organization_id=?').run(judul, isi, tanggal, now(), id, org);
    audit(org, 'pengumuman', id, 'diubah', { judul }, aktor.id);
    return id;
  }
  const baru = uid('pgm');
  db.prepare('INSERT INTO pengumuman (id,organization_id,judul,isi,tanggal,dibuat_oleh,created_at) VALUES (?,?,?,?,?,?,?)').run(baru, org, judul, isi, tanggal, aktor.id, now());
  audit(org, 'pengumuman', baru, 'dibuat', { judul }, aktor.id);
  return baru;
}

export function hapusPengumuman(aktor: { id: string }, org: string, id: string) {
  const p = getPengumuman(id, org);
  if (!p) throw new Error('Pengumuman tidak ditemukan');
  db.prepare('DELETE FROM pengumuman WHERE id=? AND organization_id=?').run(id, org);
  audit(org, 'pengumuman', id, 'dihapus', { judul: p.judul }, aktor.id);
}


/* ---------- riwayat kehadiran per bulan & bonus aktivitas ---------- */

/** "8j 05m" dari dua cap waktu ISO; kosong bila belum lengkap. */
export function durasiKerja(masuk?: string | null, pulang?: string | null) {
  if (!masuk || !pulang) return '';
  const menit = Math.max(0, Math.round((Date.parse(pulang) - Date.parse(masuk)) / 60000));
  return `${Math.floor(menit / 60)}j ${String(menit % 60).padStart(2, '0')}m`;
}

export type BarisKehadiran = {
  tanggal: string; masuk_at: string | null; pulang_at: string | null; zona: string | null; durasi: string;
  lokasi: string | null; kantor: string | null; lat?: number | null; lng?: number | null; akurasi?: number | null; akurasiRendah?: number; status: 'hadir' | 'izin' | 'cuti' | 'sakit' | 'alpa' | 'libur' | 'belum';
  aktivitas: string | null; sumber: string | null;
};

/**
 * Kehadiran satu karyawan dalam sebulan ("YYYY-MM"), satu baris per tanggal sampai hari ini
 * (terbaru di atas): hadir, izin/cuti/sakit yang disetujui, atau belum absen. Minggu tanpa
 * absen ditandai libur.
 */
export function riwayatKehadiran(k: Karyawan, bulan: string): BarisKehadiran[] {
  const hariIni = hariIniDi(zonaKaryawan(k));
  const awal = `${bulan}-01`;
  const akhirBulan = new Date(Date.UTC(Number(bulan.slice(0, 4)), Number(bulan.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const akhir = akhirBulan < hariIni ? akhirBulan : hariIni;
  if (akhir < awal) return [];
  const absen = new Map((db.prepare('SELECT * FROM absensi WHERE karyawan_id=? AND tanggal BETWEEN ? AND ?').all(k.id, awal, akhir) as any[]).map((a) => [a.tanggal, a]));
  const akt = new Map((db.prepare('SELECT tanggal, isi FROM aktivitas WHERE karyawan_id=? AND tanggal BETWEEN ? AND ?').all(k.id, awal, akhir) as any[]).map((a) => [a.tanggal, a.isi]));
  const izin = petaIzin(izinDisetujui('karyawan_id', k.id, awal, akhir), awal, akhir);
  const baris: BarisKehadiran[] = [];
  for (let t = akhir; t >= awal; t = geserHari(t, -1)) {
    const a = absen.get(t);
    const hadir = Boolean(a?.masuk_at);
    const minggu = new Date(`${t}T00:00:00Z`).getUTCDay() === 0;
    baris.push({
      tanggal: t, masuk_at: a?.masuk_at ?? null, pulang_at: a?.pulang_at ?? null, zona: a?.zona ?? null,
      durasi: durasiKerja(a?.masuk_at, a?.pulang_at), lokasi: a?.masuk_lokasi ?? null, kantor: a?.masuk_kantor ?? null, lat: a?.masuk_lat ?? null, lng: a?.masuk_lng ?? null,
      akurasi: a?.masuk_akurasi_rendah ? a.masuk_akurasi : a?.pulang_akurasi ?? null, akurasiRendah: (a?.masuk_akurasi_rendah || a?.pulang_akurasi_rendah) ?? 0,
      status: hadir ? 'hadir' : (izin.get(t) as any) || (minggu ? 'libur' : t === hariIni ? 'belum' : 'alpa'),
      aktivitas: akt.get(t) ?? null, sumber: a?.sumber ?? null,
    });
  }
  return baris;
}

/** Bonus aktivitas sebulan: jumlah hari ber-aktivitas × bonus per aktivitas karyawan. */
/**
 * Bonus aktivitas bulan ini (beranda): hari yang tercatat dapat bonus (absen masuk + aktivitas)
 * dan totalnya; perHari = nominal perusahaan sekarang. Sejak v46 tidak lagi memakai
 * karyawan.bonus_aktivitas (lihat lib/bonusAktivitas.ts).
 */
export function bonusAktivitasBulan(k: Karyawan, bulan = hariIniWib().slice(0, 7)) {
  const r = ringkasanAktivitasBulan(k.id, bulan);
  return { jumlah: r.hariBonus, hariAktivitas: r.hariAktivitas, perHari: bonusHarianPerusahaan(k.organization_id), total: r.total };
}

/** Kehadiran `n` hari terakhir (melintasi awal bulan bila perlu), terbaru di atas. */
export function kehadiranTerakhir(k: Karyawan, n = 7) {
  const bulanIni = hariIniDi(zonaKaryawan(k)).slice(0, 7);
  const baris = riwayatKehadiran(k, bulanIni);
  if (baris.length >= n) return baris.slice(0, n);
  const d = new Date(`${bulanIni}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return [...baris, ...riwayatKehadiran(k, d.toISOString().slice(0, 7))].slice(0, n);
}

/** Pengajuan cuti/izin/sakit lintas perusahaan (portal super admin); yang menunggu di atas. */
export const izinSemua = (org: string | null, status?: string | null, limit = 300) => db.prepare(
  `SELECT i.*, k.nama_lengkap, k.jabatan, o.name nama_perusahaan FROM izin i JOIN karyawan k ON k.id=i.karyawan_id JOIN organizations o ON o.id=i.organization_id
   WHERE (? IS NULL OR i.organization_id=?) AND (? IS NULL OR i.status=?)
   ORDER BY i.status<>'menunggu', i.mulai DESC, i.created_at DESC LIMIT ?`
).all(org, org, status || null, status || null, limit) as (Izin & { nama_perusahaan: string })[];

/** Perusahaan pemilik sebuah pengajuan (portal super admin). */
export const orgIzin = (id: string) => (db.prepare('SELECT organization_id FROM izin WHERE id=?').get(id) as any)?.organization_id as string | undefined;

/* ---------- data kehadiran (beranda staff) ---------- */

/**
 * Siapa saja yang sudah absen MASUK pada tanggal itu, LINTAS PERUSAHAAN (org null = semua
 * perusahaan aktif; diisi = satu perusahaan), urut jam masuk paling awal. Jam ditampilkan pemanggil
 * menurut absensi.zona (zona kantor karyawan) — WIB/WITA/WIT bisa bercampur dalam satu tabel.
 * Karyawan nonaktif & perusahaan nonaktif tidak dihitung. `aktif` = jumlah karyawan aktif.
 */
export function dataKehadiran(org: string | null, tanggal: string) {
  const baris = db.prepare(
    `SELECT k.id, k.nama_lengkap, o.id org_id, o.name nama_perusahaan, COALESCE(NULLIF(trim(o.singkatan),''), o.name) perusahaan_pendek,
            a.masuk_at, a.zona, a.masuk_lokasi, a.masuk_kantor, a.masuk_lat, a.masuk_lng, a.catatan
     FROM absensi a JOIN karyawan k ON k.id=a.karyawan_id JOIN organizations o ON o.id=a.organization_id
     WHERE (@org IS NULL OR a.organization_id=@org) AND a.tanggal=@tanggal AND a.masuk_at IS NOT NULL
       AND k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL
     ORDER BY a.masuk_at, k.nama_lengkap COLLATE NOCASE`
  ).all({ org, tanggal }) as { id: string; nama_lengkap: string; org_id: string; nama_perusahaan: string; perusahaan_pendek: string; masuk_at: string; zona: string | null; masuk_lokasi: string | null; masuk_kantor: string | null; masuk_lat: number | null; masuk_lng: number | null; catatan: string | null }[];
  const aktif = (db.prepare(
    'SELECT count(*) c FROM karyawan k JOIN organizations o ON o.id=k.organization_id WHERE (@org IS NULL OR k.organization_id=@org) AND k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL'
  ).get({ org }) as { c: number }).c;
  return { baris, aktif };
}
