import './env';
import { db } from './sqlite';
import { uid, now } from './db';
import { formatTanggal } from './waktu';
import { kirimWaOrg, kirimWaServer, notifySettings, normalizePhone } from './notify';
import { auditPlatform, type SuperAdmin } from './platform';
import { GalatKolom } from './formPintar';

/**
 * Pesan WhatsApp massal dari dashboard admin: template + kirim ke semua karyawan aktif atau
 * karyawan satu perusahaan. HANYA super admin utama & Owner.
 *
 * Tiap pesan memakai WhatsApp perusahaan karyawannya (Fonnte perusahaan); bila perusahaan itu
 * belum menyambungkan WhatsApp, dipakai WhatsApp server. Pengiriman berjalan di latar belakang
 * satu per satu (diberi jeda di mode live supaya nomor tidak diblokir) dan hasil tiap karyawan
 * dicatat di wa_siaran_penerima.
 */

export const bolehSiaran = (a: SuperAdmin | null | undefined) => Boolean(a && (a.utama || a.peran === 'owner'));
export function wajibSiaran(a: SuperAdmin | null | undefined) {
  if (!bolehSiaran(a)) throw new Error('Pesan WhatsApp massal hanya untuk super admin utama & Owner');
}

export const VARIABEL_SIARAN: [string, string][] = [
  ['$nama', 'nama panggilan karyawan (atau nama lengkap)'],
  ['$nama_lengkap', 'nama lengkap karyawan'],
  ['$perusahaan', 'nama perusahaan karyawan'],
  ['$jabatan', 'jabatan karyawan'],
  ['$tanggal', 'tanggal hari ini, dd/mm/yyyy'],
];

const MAKS_ISI = 2000;
/** Jeda antarpesan di mode live (ms). */
const JEDA_MS = Number(process.env.SIARAN_JEDA_MS || 2500);

/* ---------- template ---------- */

export type TemplateWa = { id: string; nama: string; isi: string; created_at: string; updated_at: string };
export const daftarTemplate = () => db.prepare('SELECT * FROM wa_template ORDER BY nama COLLATE NOCASE').all() as TemplateWa[];

function isianTemplate(nama: unknown, isi: unknown) {
  const n = String(nama ?? '').trim().slice(0, 80);
  const t = String(isi ?? '').replace(/\r\n/g, '\n').trim();
  if (!n) throw new GalatKolom('nama', 'Nama template wajib diisi');
  if (!t) throw new GalatKolom('isi', 'Isi pesan wajib diisi');
  if (t.length > MAKS_ISI) throw new GalatKolom('isi', `Isi pesan maksimal ${MAKS_ISI} karakter`);
  return { n, t };
}

export function simpanTemplate(admin: SuperAdmin, id: unknown, nama: unknown, isi: unknown) {
  wajibSiaran(admin);
  const { n, t } = isianTemplate(nama, isi);
  const ada = id ? db.prepare('SELECT id FROM wa_template WHERE id=?').get(String(id)) as any : null;
  if (id && !ada) throw new Error('Template tidak ditemukan');
  if (ada) db.prepare('UPDATE wa_template SET nama=?, isi=?, updated_at=? WHERE id=?').run(n, t, now(), ada.id);
  else db.prepare('INSERT INTO wa_template (id,nama,isi,dibuat_oleh,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(uid('wat'), n, t, admin.id, now(), now());
  auditPlatform(admin.id, ada ? 'wa_template.ubah' : 'wa_template.tambah', ada?.id ?? null, { nama: n });
  return n;
}

export function hapusTemplate(admin: SuperAdmin, id: unknown) {
  wajibSiaran(admin);
  const t = db.prepare('SELECT id, nama FROM wa_template WHERE id=?').get(String(id ?? '')) as any;
  if (!t) throw new Error('Template tidak ditemukan');
  db.prepare('DELETE FROM wa_template WHERE id=?').run(t.id);
  auditPlatform(admin.id, 'wa_template.hapus', t.id, { nama: t.nama });
  return t.nama as string;
}

/* ---------- penerima ---------- */

type Penerima = { id: string; organization_id: string; nama_lengkap: string; nama_panggilan: string | null; jabatan: string | null; no_hp: string | null; perusahaan: string; zona: string | null };

/** Karyawan aktif di perusahaan aktif (semua, atau satu perusahaan). */
const calonPenerima = (org: string | null) => db.prepare(
  `SELECT k.id, k.organization_id, k.nama_lengkap, k.nama_panggilan, k.jabatan, k.no_hp, o.name perusahaan, o.zona
   FROM karyawan k JOIN organizations o ON o.id=k.organization_id
   WHERE k.nonaktif_at IS NULL AND o.nonaktif_at IS NULL AND (? IS NULL OR k.organization_id=?)
   ORDER BY o.name COLLATE NOCASE, k.nama_lengkap COLLATE NOCASE`
).all(org, org) as Penerima[];

/** Jumlah penerima per perusahaan untuk pilihan sasaran: { org: {total, adaHp, wa} }. */
export function ringkasPenerima() {
  const hasil: Record<string, { nama: string; total: number; adaHp: number; wa: boolean }> = {};
  for (const p of calonPenerima(null)) {
    const r = hasil[p.organization_id] ??= { nama: p.perusahaan, total: 0, adaHp: 0, wa: notifySettings(p.organization_id).whatsapp.ready };
    r.total += 1;
    if (p.no_hp) r.adaHp += 1;
  }
  return hasil;
}

export function isiPesan(template: string, p: Penerima) {
  const nilai: Record<string, string> = {
    $nama_lengkap: p.nama_lengkap,
    $nama: p.nama_panggilan || p.nama_lengkap,
    $perusahaan: p.perusahaan,
    $jabatan: p.jabatan || 'Karyawan',
    $tanggal: formatTanggal(new Date(), p.zona),
  };
  // $nama_lengkap dicocokkan lebih dulu daripada $nama.
  return template.replace(/\$(nama_lengkap|nama|perusahaan|jabatan|tanggal)\b/g, (v) => nilai[v] ?? v);
}

/* ---------- kirim ---------- */

const sedangJalan = () => db.prepare("SELECT id FROM wa_siaran WHERE status='berjalan' LIMIT 1").get() as any;

/**
 * Mulai siaran. Pengirimannya berjalan di latar belakang; fungsi ini langsung kembali
 * dengan jumlah penerima. Karyawan tanpa No. HP dicatat sebagai "dilewati".
 */
export function mulaiSiaran(admin: SuperAdmin, input: { org: unknown; isi: unknown; template: unknown }) {
  wajibSiaran(admin);
  const isi = String(input.isi ?? '').replace(/\r\n/g, '\n').trim();
  if (!isi) throw new GalatKolom('isi', 'Isi pesan wajib diisi');
  if (isi.length > MAKS_ISI) throw new GalatKolom('isi', `Isi pesan maksimal ${MAKS_ISI} karakter`);
  const semua = String(input.org ?? '') === 'semua';
  const org = semua ? null : String(input.org ?? '');
  let sasaran = 'Semua perusahaan';
  if (!semua) {
    const o = db.prepare('SELECT name, nonaktif_at FROM organizations WHERE id=?').get(org) as any;
    if (!o) throw new GalatKolom('org', 'Pilih perusahaan tujuan');
    if (o.nonaktif_at) throw new GalatKolom('org', 'Perusahaan itu nonaktif');
    sasaran = o.name;
  }
  if (sedangJalan()) throw new Error('Masih ada pesan massal yang sedang dikirim — tunggu sampai selesai');
  const penerima = calonPenerima(org);
  if (!penerima.length) throw new GalatKolom('org', 'Tidak ada karyawan aktif di sasaran ini');
  const templateId = String(input.template ?? '') || null;

  const id = uid('was');
  db.transaction(() => {
    db.prepare('INSERT INTO wa_siaran (id,template_id,isi,organization_id,sasaran,total,status,oleh,oleh_nama,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, templateId, isi, org, sasaran, penerima.length, 'berjalan', admin.id, admin.name, now());
    const tambah = db.prepare('INSERT INTO wa_siaran_penerima (siaran_id,karyawan_id,organization_id,nama,nomor,status,keterangan) VALUES (?,?,?,?,?,?,?)');
    for (const p of penerima) tambah.run(id, p.id, p.organization_id, p.nama_lengkap, p.no_hp, p.no_hp ? 'antre' : 'dilewati', p.no_hp ? null : 'Belum punya No. HP');
  })();
  auditPlatform(admin.id, 'wa_siaran.kirim', id, { sasaran, total: penerima.length });
  void jalankan(id, isi, penerima);
  return { id, sasaran, total: penerima.length, tanpaHp: penerima.filter((p) => !p.no_hp).length };
}

/**
 * Kirim TES ke satu nomor (mis. nomor pribadi admin) sebelum dikirim massal. Langsung dikirim
 * (tidak di latar belakang) supaya hasilnya terlihat saat itu juga. Variabel diisi dengan data
 * karyawan pertama di sasaran yang dipilih; pesan memakai WhatsApp perusahaan sasaran itu
 * (bila tersambung), selain itu WhatsApp server — sama seperti pengiriman sungguhan.
 */
export async function kirimTes(admin: SuperAdmin, input: { org: unknown; isi: unknown; nomor: unknown; template: unknown }) {
  wajibSiaran(admin);
  const nomor = normalizePhone(String(input.nomor ?? ''));
  if (!nomor) throw new GalatKolom('nomor', 'Isi nomor WhatsApp tes yang benar, mis. 0812xxxxxxx');
  const isi = String(input.isi ?? '').replace(/\r\n/g, '\n').trim();
  if (!isi) throw new GalatKolom('isi', 'Isi pesan wajib diisi');
  if (isi.length > MAKS_ISI) throw new GalatKolom('isi', `Isi pesan maksimal ${MAKS_ISI} karakter`);
  const semua = String(input.org ?? '') === 'semua';
  const org = semua ? null : String(input.org ?? '') || null;
  const contoh = calonPenerima(org)[0];
  const p: Penerima = contoh ?? { id: 'tes', organization_id: org ?? '', nama_lengkap: admin.name || 'Admin', nama_panggilan: null, jabatan: null, no_hp: nomor, perusahaan: 'InvoiceKU', zona: null };
  const pesan = isiPesan(isi, p);
  const lewatOrg = Boolean(contoh && !semua && notifySettings(contoh.organization_id).whatsapp.ready);
  const hasil = lewatOrg ? await kirimWaOrg(contoh!.organization_id, nomor, pesan) : await kirimWaServer(nomor, pesan);
  const status = hasil.ok ? 'terkirim' : 'gagal';
  const id = uid('was');
  const sasaran = `Tes ke ${nomor}`;
  db.transaction(() => {
    db.prepare('INSERT INTO wa_siaran (id,template_id,isi,organization_id,sasaran,total,terkirim,gagal,status,oleh,oleh_nama,created_at,selesai_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, String(input.template ?? '') || null, isi, null, sasaran, 1, hasil.ok ? 1 : 0, hasil.ok ? 0 : 1, 'selesai', admin.id, admin.name, now(), now());
    db.prepare('INSERT INTO wa_siaran_penerima (siaran_id,karyawan_id,organization_id,nama,nomor,status,keterangan,dikirim_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, 'tes', contoh && !semua ? contoh.organization_id : null, 'Nomor tes', nomor, status, hasil.terkirim ? null : hasil.pesan, now());
  })();
  auditPlatform(admin.id, 'wa_siaran.tes', id, { nomor, ok: hasil.ok });
  return { id, nomor, ok: hasil.ok, terkirim: hasil.terkirim, pesan: hasil.pesan, lewat: lewatOrg ? 'WhatsApp perusahaan' : 'WhatsApp server' };
}

const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function jalankan(id: string, isi: string, penerima: Penerima[]) {
  const catat = db.prepare('UPDATE wa_siaran_penerima SET status=?, keterangan=?, dikirim_at=? WHERE siaran_id=? AND karyawan_id=?');
  const hitung = db.prepare(`UPDATE wa_siaran SET
      terkirim=(SELECT count(*) FROM wa_siaran_penerima WHERE siaran_id=@id AND status='terkirim'),
      gagal=(SELECT count(*) FROM wa_siaran_penerima WHERE siaran_id=@id AND status IN ('gagal','dilewati')) WHERE id=@id`);
  const live = process.env.NOTIFY_MODE === 'live';
  let pertama = true;
  try {
    for (const p of penerima) {
      if (!p.no_hp) continue;
      if (live && !pertama) await tidur(JEDA_MS);
      pertama = false;
      const pesan = isiPesan(isi, p);
      const hasil = notifySettings(p.organization_id).whatsapp.ready ? await kirimWaOrg(p.organization_id, p.no_hp, pesan) : await kirimWaServer(p.no_hp, pesan);
      catat.run(hasil.ok ? 'terkirim' : 'gagal', hasil.terkirim ? null : hasil.pesan, now(), id, p.id);
      hitung.run({ id });
    }
  } catch (error) {
    console.error('[siaran-wa]', error);
  } finally {
    hitung.run({ id });
    db.prepare("UPDATE wa_siaran SET status='selesai', selesai_at=? WHERE id=?").run(now(), id);
  }
}

/**
 * Setelah server dinyalakan ulang, siaran yang terputus di tengah jalan ditandai "terputus";
 * penerima yang belum terkirim TIDAK dikirim ulang otomatis (supaya tidak ada pesan ganda).
 */
export function tandaiSiaranTerputus() {
  try {
    db.prepare("UPDATE wa_siaran_penerima SET status='gagal', keterangan='Terputus (server dinyalakan ulang)' WHERE status='antre' AND siaran_id IN (SELECT id FROM wa_siaran WHERE status='berjalan')").run();
    db.prepare("UPDATE wa_siaran SET status='terputus', selesai_at=?, gagal=(SELECT count(*) FROM wa_siaran_penerima p WHERE p.siaran_id=wa_siaran.id AND p.status IN ('gagal','dilewati')) WHERE status='berjalan'").run(now());
  } catch { /* tabel belum ada (sebelum migrasi) */ }
}

/* ---------- riwayat ---------- */

export type Siaran = { id: string; isi: string; sasaran: string; organization_id: string | null; total: number; terkirim: number; gagal: number; status: string; oleh_nama: string | null; created_at: string; selesai_at: string | null };
export const riwayatSiaran = (limit = 20) => db.prepare('SELECT * FROM wa_siaran ORDER BY created_at DESC LIMIT ?').all(limit) as Siaran[];
export const penerimaSiaran = (id: string) => db.prepare(
  `SELECT p.*, o.name perusahaan FROM wa_siaran_penerima p LEFT JOIN organizations o ON o.id=p.organization_id
   WHERE p.siaran_id=? ORDER BY CASE p.status WHEN 'gagal' THEN 0 WHEN 'dilewati' THEN 1 WHEN 'antre' THEN 2 ELSE 3 END, o.name, p.nama`
).all(id) as any[];

// Modul ini dimuat pertama kali di proses server yang baru: siaran berstatus "berjalan" pasti
// berasal dari proses sebelumnya yang sudah berhenti.
tandaiSiaranTerputus();
