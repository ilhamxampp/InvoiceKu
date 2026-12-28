import './env';
import bcrypt from 'bcryptjs';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { db, databasePath } from './sqlite';
import { uid, now, audit, getOrganization } from './db';
import { formatTanggal, formatJam } from './waktu';
import { GalatKolom } from './formPintar';
import { kirimWaOrg, kirimWaServer, notifySettings } from './notify';
import { alamatPortal } from './portal';
import type { Karyawan } from './karyawan';
import { akumulasiBonusAbsen, type TransaksiBonus } from './bonusAbsen';
import { money } from './format';
import { namaBulan } from './periode';
import { ambilTemplateWa, simpanTemplateWa, isiTemplateWa, catatWaOtomatis, perbaruiWaOtomatis, DEFINISI_WA, type JenisWa } from './waTemplate';

/**
 * Akun karyawan di staff.invoiceku.test: info login & kata sandi baru lewat WhatsApp, PIN verifikasi,
 * foto profil, setelan notifikasi, pengingat absen, dan kabar WhatsApp (absen, pengajuan).
 *
 * Pesan WhatsApp ke KARYAWAN memakai WhatsApp perusahaannya; bila perusahaan belum menyambungkan
 * WhatsApp, dipakai WhatsApp server (kirimWaKaryawan) — sama seperti pesan massal & info login —
 * supaya karyawan perusahaan tanpa token Fonnte tetap menerima kabar. Isi pesan mengikuti template
 * WA otomatis perusahaan (lib/waTemplate.ts). Pesan tidak pernah menggagalkan aksi utamanya.
 */

const namaPerusahaan = (org: string) => getOrganization(org)?.name || 'perusahaan Anda';

/** Kirim WA ke karyawan: WhatsApp perusahaan bila tersambung, selain itu WhatsApp server. */
export function kirimWaKaryawan(org: string, nomor: string | null | undefined, pesan: string) {
  return notifySettings(org).whatsapp.ready ? kirimWaOrg(org, nomor, pesan) : kirimWaServer(nomor, pesan);
}
const alamatStaff = () => alamatPortal('staff');

/* ---------- info login (lupa kata sandi: lib/lupaSandi.ts) ---------- */

/** Info login untuk karyawan baru. `sandi` null = akun lama yang ditautkan (sandi tidak dikirim). */
export async function kirimInfoLoginKaryawan(k: Pick<Karyawan, 'organization_id' | 'nama_lengkap' | 'email' | 'no_hp'> & { nama_panggilan?: string | null }, sandi: string | null, ulang = false) {
  // Isi dari template WA otomatis perusahaan (info login baru / kirim ulang). Info login memakai
  // WhatsApp server bila WhatsApp perusahaan belum tersambung (kirimWaKaryawan).
  const t = ambilTemplateWa(k.organization_id, ulang ? 'info_login_ulang' : 'info_login_baru');
  const pesan = isiTemplateWa(t.isi, {
    nama_lengkap: k.nama_lengkap, nama: (k.nama_panggilan || '').trim() || k.nama_lengkap, perusahaan: namaPerusahaan(k.organization_id),
    alamat: `${alamatStaff()}/login`, username: k.email, sandi: sandi || 'sama dengan akun invoiceku.test Anda',
  }).trim();
  return kirimWaKaryawan(k.organization_id, k.no_hp, pesan);
}

/** Jeda minimum antar kirim ulang info login untuk satu karyawan (cegah pesan beruntun). */
const JEDA_KIRIM_ULANG_MS = 2 * 60_000;
const kirimUlangTerakhir = new Map<string, number>();

/**
 * KIRIM ULANG info login: kata sandi tersimpan berupa hash dan tidak bisa dibaca kembali,
 * jadi dibuatkan kata sandi acak BARU lalu dikirim ke WhatsApp karyawan. Kata sandi baru
 * hanya disimpan bila pesannya berhasil dikirim (atau disimulasikan di mode uji) — bila
 * WhatsApp gagal, kata sandi lama tetap berlaku. Semua sesi login akun itu ditutup.
 * Akun yang juga super admin / master utama tidak diubah dari sini.
 */
export async function kirimUlangInfoLogin(karyawanId: string, org: string | null, aktor: { id: string; platform?: boolean }) {
  const k = db.prepare(
    `SELECT k.id, k.user_id, k.organization_id, k.nama_lengkap, k.no_hp, k.nonaktif_at, u.email, u.is_master_utama,
       EXISTS (SELECT 1 FROM platform_admins a WHERE a.user_id=u.id OR lower(a.email)=lower(u.email)) super_admin
     FROM karyawan k JOIN users u ON u.id=k.user_id WHERE k.id=? AND (? IS NULL OR k.organization_id=?)`
  ).get(karyawanId, org, org) as any;
  if (!k) throw new Error('Karyawan tidak ditemukan');
  if (k.nonaktif_at) throw new Error(`${k.nama_lengkap} nonaktif — aktifkan dulu sebelum mengirim info login`);
  if (!k.no_hp) throw new Error(`${k.nama_lengkap} belum punya No. HP — isi dulu lewat Ubah data`);
  if (k.is_master_utama || k.super_admin) throw new Error('Akun ini juga akun super admin / master utama — kata sandinya tidak bisa direset dari sini');
  const terakhir = kirimUlangTerakhir.get(k.id) || 0;
  if (Date.now() - terakhir < JEDA_KIRIM_ULANG_MS) throw new Error(`Info login ${k.nama_lengkap} baru saja dikirim — tunggu 2 menit sebelum mengirim lagi`);
  kirimUlangTerakhir.set(k.id, Date.now());

  const sandi = sandiAcak();
  const hasil = await kirimInfoLoginKaryawan(k, sandi, true);
  if (!hasil.ok) {
    kirimUlangTerakhir.delete(k.id);
    throw new Error(`Info login tidak terkirim (${hasil.pesan}). Kata sandi lama tetap berlaku.`);
  }
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(sandi, 10), k.user_id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(k.user_id);
  })();
  audit(k.organization_id, 'karyawan', k.id, 'info_login_dikirim_ulang', { terkirim: hasil.terkirim, platform: Boolean(aktor.platform) }, aktor.platform ? undefined : aktor.id);
  return { nama: k.nama_lengkap as string, org: k.organization_id as string, pesan: `Info login ${k.nama_lengkap} dikirim ulang dengan kata sandi baru. ${keteranganKirim(hasil)}` };
}

/** Pesan hasil pengiriman info login untuk ditempel ke pesan sukses. */
export const keteranganKirim = (hasil: { ok: boolean; terkirim: boolean; pesan: string }, apa = 'Info login') =>
  hasil.terkirim ? `${apa} dikirim lewat WhatsApp` : hasil.ok ? `${apa} disimulasikan (mode uji, tidak dikirim)` : `${apa} BELUM terkirim: ${hasil.pesan}`;

const HURUF = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Kata sandi acak 10 karakter tanpa huruf yang mirip (l/1, O/0). */
export const sandiAcak = (panjang = 10) => Array.from({ length: panjang }, () => HURUF[randomInt(HURUF.length)]).join('');

/* ---------- PIN verifikasi ---------- */

const POLA_PIN = /^\d{6}$/;

/** Atur / ganti PIN 6 digit. Wajib kata sandi akun sebagai konfirmasi. */
export function aturPin(k: Karyawan, sandi: unknown, pin: unknown, ulang: unknown) {
  const u = db.prepare('SELECT password_hash FROM users WHERE id=?').get(k.user_id) as any;
  if (!u || !bcrypt.compareSync(String(sandi ?? ''), u.password_hash)) throw new GalatKolom('sandi', 'Kata sandi salah');
  const p = String(pin ?? '').trim();
  if (!POLA_PIN.test(p)) throw new GalatKolom('pin', 'PIN harus 6 digit angka');
  if (/^(\d)\1{5}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p)) throw new GalatKolom('pin', 'PIN terlalu mudah ditebak (angka sama / berurutan)');
  if (p !== String(ulang ?? '').trim()) throw new GalatKolom('ulang', 'Ulangi PIN dengan sama persis');
  db.prepare('UPDATE karyawan SET pin_hash=?, updated_at=? WHERE id=?').run(bcrypt.hashSync(p, 10), now(), k.id);
  audit(k.organization_id, 'karyawan', k.id, 'pin_diatur', null, k.user_id);
}

/** Periksa PIN untuk aksi penting (mis. mengajukan pinjaman). */
export function cekPin(k: Karyawan, pin: unknown) {
  if (!k.pin_hash) throw new GalatKolom('pin', 'Atur PIN verifikasi dulu di Setting → Profil');
  if (!bcrypt.compareSync(String(pin ?? '').trim(), k.pin_hash)) throw new GalatKolom('pin', 'PIN salah');
}

/* ---------- foto profil ---------- */

const TIPE_FOTO: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const MAKS_FOTO = 2 * 1024 * 1024;
const folderFoto = () => join(dirname(databasePath), 'foto');

export async function simpanFoto(k: Karyawan, file: File | null) {
  if (!file || !file.size) throw new GalatKolom('foto', 'Pilih foto dulu');
  if (file.size > MAKS_FOTO) throw new GalatKolom('foto', 'Foto maksimal 2 MB');
  const ext = TIPE_FOTO[file.type];
  if (!ext) throw new GalatKolom('foto', 'Foto harus JPG, PNG, atau WEBP');
  mkdirSync(folderFoto(), { recursive: true });
  const nama = `${k.id}.${ext}`;
  if (k.foto_berkas && k.foto_berkas !== nama) { try { unlinkSync(join(folderFoto(), k.foto_berkas)); } catch { /* sudah tidak ada */ } }
  writeFileSync(join(folderFoto(), nama), Buffer.from(await file.arrayBuffer()));
  db.prepare('UPDATE karyawan SET foto_berkas=?, updated_at=? WHERE id=?').run(nama, now(), k.id);
}

/** Lokasi file foto + tipenya, atau null. */
export function berkasFoto(k: { foto_berkas: string | null }) {
  if (!k.foto_berkas || !/^[a-z0-9_]+\.(jpg|png|webp)$/.test(k.foto_berkas)) return null;
  const p = join(folderFoto(), k.foto_berkas);
  if (!existsSync(p)) return null;
  const ext = k.foto_berkas.split('.').pop()!;
  return { path: p, tipe: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` };
}

/* ---------- setelan notifikasi ---------- */

export function aturNotif(k: Karyawan, absen: boolean, persetujuan: boolean) {
  db.prepare('UPDATE karyawan SET notif_absen=?, notif_persetujuan=?, updated_at=? WHERE id=?').run(absen ? 1 : 0, persetujuan ? 1 : 0, now(), k.id);
}

/* ---------- pengingat & kabar WhatsApp ---------- */

/**
 * Ingatkan karyawan yang belum absen lewat WhatsApp. Satu karyawan paling sering sekali per
 * 60 menit, supaya tombolnya tidak bisa dipakai untuk membanjiri nomornya.
 * `org` null = super admin utama (perusahaan diambil dari karyawannya).
 */
export async function ingatkanAbsen(aktor: { id: string }, org: string | null, karyawanId: string) {
  const k = db.prepare('SELECT id, organization_id, nama_lengkap, nama_panggilan, no_hp, diingatkan_at FROM karyawan WHERE id=? AND nonaktif_at IS NULL AND (? IS NULL OR organization_id=?)')
    .get(karyawanId, org, org) as any;
  if (!k) throw new Error('Karyawan tidak ditemukan');
  if (!k.no_hp) throw new Error(`${k.nama_lengkap} belum punya No. HP`);
  if (k.diingatkan_at && Date.now() - Date.parse(k.diingatkan_at) < 60 * 60 * 1000) throw new Error(`${k.nama_lengkap} sudah diingatkan kurang dari 1 jam lalu`);
  const hasil = await kirimWaOrg(k.organization_id, k.no_hp, [
    `Halo ${k.nama_panggilan || k.nama_lengkap}, Anda belum absen masuk hari ini.`,
    `Silakan absen di ${alamatStaff()} — abaikan pesan ini bila sedang izin/cuti.`,
  ].join('\n'));
  if (!hasil.ok) throw new Error(`Pengingat tidak terkirim: ${hasil.pesan}`);
  db.prepare('UPDATE karyawan SET diingatkan_at=? WHERE id=?').run(now(), k.id);
  audit(k.organization_id, 'karyawan', k.id, 'diingatkan_absen', { terkirim: hasil.terkirim }, aktor.id);
  return { nama: k.nama_lengkap, ...hasil };
}

/* ---------- WhatsApp setelah absen (template per perusahaan) ---------- */

export const TEMPLATE_ABSEN_BAWAAN = DEFINISI_WA.find((d) => d.jenis === 'absen_masuk')!.bawaan;
export const VARIABEL_ABSEN: [string, string][] = [
  ['$nama', 'nama panggilan karyawan (atau nama lengkap)'],
  ['$date', 'tanggal absen, dd/mm/yyyy'],
  ['$posisi', 'nama kantor, atau "Lapangan" beserta tautan peta'],
  ['$jam', 'jam absen beserta zona, mis. 08:15 WITA'],
  ['$jenis', 'jenis absen: Masuk / Pulang'],
];

/**
 * Setelan notifikasi absen di Pengaturan invoiceku.test — kini satu sumber dengan template WA otomatis
 * (absen masuk & absen pulang) yang juga diatur Owner di dashboard admin.
 */
export type SetelanNotifAbsen = { aktif: boolean; template: string };
export const setelanNotifAbsen = (org: string): SetelanNotifAbsen => {
  const t = ambilTemplateWa(org, 'absen_masuk');
  return { aktif: t.aktif, template: t.isi };
};

/** Simpan saklar & template notifikasi absen dari invoiceku.test: berlaku untuk absen masuk & pulang. */
export function aturNotifAbsenPerusahaan(aktor: { id: string }, org: string, aktif: boolean, template: unknown) {
  const t = String(template ?? '').replace(/\r\n/g, '\n').trim();
  if (t.length > 1000) throw new GalatKolom('template', 'Template maksimal 1000 karakter');
  const nama = (db.prepare('SELECT name FROM users WHERE id=?').pluck().get(aktor.id) as string) || null;
  for (const jenis of ['absen_masuk', 'absen_pulang'] as const) simpanTemplateWa({ id: aktor.id, nama }, org, jenis, t, aktif);
  audit(org, 'organization', org, 'notif_absen_diatur', { aktif, template: t && t !== TEMPLATE_ABSEN_BAWAAN ? 'kustom' : 'bawaan' }, aktor.id);
}

/** Isi template: variabel diganti nilai; variabel yang tidak dikenal dibiarkan apa adanya. */
export function isiTemplateAbsen(template: string, nilai: Record<string, string>) {
  return isiTemplateWa(template, nilai);
}

export type DataAbsen = { absensiId?: string | null; jenis: 'masuk' | 'pulang'; waktu: string; zona: string; lokasi: string | null; kantor: string | null; lat: number | null; lng: number | null;
  /** Transaksi bonus absen yang BARU tercatat oleh absen ini (v51); null = tidak ada bonus. */
  bonus?: TransaksiBonus | null };

/**
 * WhatsApp ke karyawan yang baru absen, memakai Fonnte perusahaannya (kirimWaOrg). TIDAK PERNAH
 * menunda atau menggagalkan absen: pemanggil tidak menunggu, galat apa pun ditelan, dan hasilnya
 * (terkirim / simulasi / gagal + alasan / dilewati) dicatat di absen_notif_log.
 */
export function kabarAbsen(k: Karyawan, d: DataAbsen) {
  const catat = (status: 'terkirim' | 'simulasi' | 'gagal' | 'dilewati', keterangan: string | null) => {
    try {
      db.prepare('INSERT INTO absen_notif_log (id,organization_id,karyawan_id,absensi_id,jenis,nomor,status,keterangan,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(uid('anl'), k.organization_id, k.id, d.absensiId ?? null, d.jenis, k.no_hp || null, status, keterangan ? keterangan.slice(0, 300) : null, now());
    } catch (e) { console.error('[absen] gagal mencatat log notifikasi', e); }
  };
  try {
    // Absen masuk yang mencatat bonus: pesan berisi bonus + akumulasi (template absen_bonus), menggantikan balasan biasa.
    const bonus = d.jenis === 'masuk' && d.bonus ? d.bonus : null;
    const setelanBonus = bonus ? ambilTemplateWa(k.organization_id, 'absen_bonus') : null;
    const pakaiBonus = Boolean(bonus && setelanBonus?.aktif);
    const setelan = pakaiBonus ? setelanBonus! : ambilTemplateWa(k.organization_id, d.jenis === 'masuk' ? 'absen_masuk' : 'absen_pulang');
    if (!setelan.aktif) return catat('dilewati', `Notifikasi absen ${d.jenis} perusahaan dimatikan`);
    if (!k.notif_absen) return catat('dilewati', 'Karyawan mematikan notifikasi absensi');
    if (!k.no_hp) return catat('dilewati', 'Karyawan belum punya No. HP');
    const lapangan = d.lokasi === 'lapangan' || d.lokasi === 'rumah';
    const peta = d.lat != null && d.lng != null ? `https://www.google.com/maps?q=${d.lat},${d.lng}` : '';
    const posisi = d.lokasi === 'kantor' ? (d.kantor || 'Kantor') : lapangan ? `Lapangan${peta ? ` (${peta})` : ''}` : (peta ? `belum ada kantor (${peta})` : '-');
    const pesan = isiTemplateWa(setelan.isi, {
      perusahaan: namaPerusahaan(k.organization_id),
      nama: (k.nama_panggilan || '').trim() || k.nama_lengkap,
      date: formatTanggal(d.waktu, d.zona),
      posisi,
      jam: formatJam(d.waktu, d.zona, true),
      jenis: d.jenis === 'masuk' ? 'Masuk' : 'Pulang',
      ...(pakaiBonus && bonus ? (() => {
        const akum = akumulasiBonusAbsen(k.id, bonus.bulan);
        return { bonus: money(bonus.nominal), akumulasi: money(akum.total), hari: String(akum.hari), bulan: namaBulan(bonus.bulan) };
      })() : {}),
    });
    const awalan = pakaiBonus ? '[bonus absen] ' : '';
    kirimWaKaryawan(k.organization_id, k.no_hp, pesan)
      .then((h) => catat(h.terkirim ? 'terkirim' : h.ok ? 'simulasi' : 'gagal', awalan + h.pesan))
      .catch((e) => catat('gagal', e instanceof Error ? e.message : String(e)));
  } catch (e) {
    catat('gagal', e instanceof Error ? e.message : String(e));
  }
}

/**
 * Kabar ke pengelola perusahaan (Admin master / Pemilik dengan No. HP) bahwa ada pengajuan baru
 * yang perlu diputus. Pengelola yang juga karyawan dan mematikan notif persetujuan dilewati.
 */
export function kabarPengajuanBaru(org: string, isi: string, perluPutusan = true) {
  const penerima = db.prepare(
    `SELECT DISTINCT u.phone FROM users u JOIN user_organizations m ON m.user_id=u.id
     LEFT JOIN karyawan k ON k.user_id=u.id
     WHERE m.organization_id=? AND m.role IN ('master','owner') AND u.phone IS NOT NULL AND u.phone<>'' AND coalesce(k.notif_persetujuan,1)=1`
  ).all(org) as { phone: string }[];
  for (const p of penerima) void kirimWaOrg(org, p.phone, `${isi}\n${perluPutusan ? 'Putuskan' : 'Lihat'} di ${alamatStaff()}`);
}

/** Kabar ke karyawan bahwa pengajuannya diputus (bila notif_persetujuan menyala). */
export function kabarPutusan(karyawanId: string, isi: string) {
  const k = db.prepare('SELECT organization_id, no_hp, notif_persetujuan FROM karyawan WHERE id=?').get(karyawanId) as any;
  if (!k?.no_hp || !k.notif_persetujuan) return;
  void kirimWaKaryawan(k.organization_id, k.no_hp, isi);
}

/**
 * Kabar persetujuan memakai template WA otomatis perusahaan (cuti/izin, pinjaman, cicilan).
 * Template yang dimatikan Owner = tidak dikirim. Nilai variabel disusun pemanggil.
 */
export function kabarTemplate(karyawanId: string, jenis: JenisWa, nilai: Record<string, string | number | null | undefined>) {
  const k = db.prepare('SELECT organization_id, no_hp, notif_persetujuan, nama_lengkap, nama_panggilan FROM karyawan WHERE id=?').get(karyawanId) as any;
  if (!k?.no_hp || !k.notif_persetujuan) return;
  const t = ambilTemplateWa(k.organization_id, jenis);
  if (!t.aktif) return;
  const pesan = isiTemplateWa(t.isi, { nama: (k.nama_panggilan || '').trim() || k.nama_lengkap, perusahaan: namaPerusahaan(k.organization_id), ...nilai }).trim();
  void kirimWaKaryawan(k.organization_id, k.no_hp, pesan);
}
/** "" atau " Catatan: …" — untuk variabel $catatan. */
export const teksCatatan = (c: unknown) => { const t = String(c ?? '').trim(); return t ? ` Catatan: ${t}` : ''; };

/* ---------- ucapan ulang tahun (scheduler) ---------- */

/**
 * Kirim ucapan ulang tahun untuk karyawan aktif yang berulang tahun HARI INI menurut zona waktu
 * perusahaannya, mulai pukul 07.00. Sekali per karyawan per tahun (kunci unik di wa_otomatis_log),
 * jadi aman dipanggil berkali-kali oleh scheduler. Lahir 29/02 → diucapkan 28/02 di tahun non-kabisat.
 */
export async function kirimUcapanUlangTahun(sekarang = new Date()) {
  const hasil = { dikirim: 0, dilewati: 0, gagal: 0 };
  const orgs = db.prepare("SELECT id, name, COALESCE(zona,'Asia/Jakarta') zona FROM organizations WHERE nonaktif_at IS NULL").all() as { id: string; name: string; zona: string }[];
  for (const o of orgs) {
    const t = ambilTemplateWa(o.id, 'ulang_tahun');
    if (!t.aktif) continue;
    const bagian = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: o.zona, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(sekarang).map((x) => [x.type, x.value]));
    if (Number(bagian.hour) < 7) continue;
    const y = Number(bagian.year), md = `${bagian.month}-${bagian.day}`;
    const kabisat = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const cocok = md === '02-28' && !kabisat ? ['02-28', '02-29'] : [md];
    const daftar = db.prepare(
      `SELECT id, nama_lengkap, nama_panggilan, no_hp, tanggal_lahir FROM karyawan
       WHERE organization_id=? AND nonaktif_at IS NULL AND tanggal_lahir IS NOT NULL AND substr(tanggal_lahir,6,5) IN (${cocok.map(() => '?').join(',')})`
    ).all(o.id, ...cocok) as { id: string; nama_lengkap: string; nama_panggilan: string | null; no_hp: string | null; tanggal_lahir: string }[];
    for (const k of daftar) {
      const kunci = `ultah:${k.id}:${y}`;
      if (!k.no_hp) { if (catatWaOtomatis(o.id, k.id, 'ulang_tahun', kunci, null, 'dilewati', 'Karyawan belum punya No. HP')) hasil.dilewati++; continue; }
      // Kunci dicatat DULU (status "dikirim"): proses lain yang berjalan bersamaan tidak ikut mengirim.
      if (!catatWaOtomatis(o.id, k.id, 'ulang_tahun', kunci, k.no_hp, 'dikirim', null)) continue;
      const pesan = isiTemplateWa(t.isi, {
        nama: (k.nama_panggilan || '').trim() || k.nama_lengkap, nama_lengkap: k.nama_lengkap, perusahaan: o.name,
        umur: String(y - Number(k.tanggal_lahir.slice(0, 4))), tanggal: `${bagian.day}/${bagian.month}/${y}`,
      }).trim();
      try {
        const h = await kirimWaKaryawan(o.id, k.no_hp, pesan);
        perbaruiWaOtomatis(kunci, h.terkirim ? 'terkirim' : h.ok ? 'simulasi' : 'gagal', h.pesan);
        if (h.ok) hasil.dikirim++; else hasil.gagal++;
      } catch (e) {
        perbaruiWaOtomatis(kunci, 'gagal', e instanceof Error ? e.message : String(e));
        hasil.gagal++;
      }
    }
  }
  return hasil;
}
