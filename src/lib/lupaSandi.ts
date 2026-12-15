import './env';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { db } from './sqlite';
import { now, audit, getOrganization } from './db';
import { GalatKolom } from './formPintar';
import { kirimWaOrg, kirimWaServer, normalizePhone, notifySettings, appUrl } from './notify';
import { loginDiblokir, catatLoginGagal } from './adminAuth';
import { alamatPortal } from './portal';
import { auditPlatform } from './platform';

/**
 * Lupa kata sandi di SEMUA halaman login (invoiceku.test, staff.invoiceku.test, dashboard /admin):
 *
 *   1. isi email + No. HP — bila cocok dengan akunnya, terbit token sekali pakai (10 menit)
 *   2. tulis kata sandi baru (2x) — disimpan, semua sesi akun itu ditutup, lalu kata sandi
 *      barunya dikirim ke WhatsApp nomor tadi lewat Fonnte
 *
 * Alur ini dipilih pemilik platform (2026-10-29) walau verifikasinya hanya email + No. HP:
 * siapa pun yang tahu keduanya bisa mengganti sandi. Pengamannya: batas percobaan (sama
 * dengan login), token sekali pakai berumur pendek, dan pesan WhatsApp ke pemilik nomor.
 *
 * Akun invoiceku.test & staff (tabel users) cocok dengan users.phone ATAU No. HP data karyawannya;
 * pesannya lewat WhatsApp perusahaan, atau WhatsApp server bila perusahaan belum tersambung.
 * Akun /admin (platform_admins) cocok dengan platform_admins.phone atau No. HP akun invoiceku.test
 * miliknya; pesannya lewat WhatsApp server.
 */
export type JenisAkun = 'akun' | 'admin';
export type Portal = 'invoiceku' | 'staff' | 'admin';

type Tiket = { jenis: JenisAkun; id: string; nomor: string; sampai: number };
const tiket = new Map<string, Tiket>();
const UMUR_MS = 10 * 60 * 1000;

const bersihkanTiket = () => { const t = Date.now(); for (const [k, v] of tiket) if (v.sampai <= t) tiket.delete(k); };

const nomorCocok = (nomor: string, ...calon: unknown[]) => calon.some((c) => c && normalizePhone(String(c)) === nomor);

function cariAkun(jenis: JenisAkun, email: string, nomor: string): string | null {
  if (jenis === 'admin') {
    const a = db.prepare(
      `SELECT a.id, a.phone, (SELECT u.phone FROM users u WHERE u.id=a.user_id OR lower(u.email)=lower(a.email) ORDER BY u.id=a.user_id DESC LIMIT 1) hp_akun
       FROM platform_admins a WHERE lower(a.email)=? AND a.active=1`
    ).get(email) as any;
    return a && nomorCocok(nomor, a.phone, a.hp_akun) ? a.id : null;
  }
  const u = db.prepare(
    `SELECT u.id, u.phone, (SELECT k.no_hp FROM karyawan k WHERE k.user_id=u.id) hp_karyawan FROM users u WHERE lower(u.email)=?`
  ).get(email) as any;
  return u && nomorCocok(nomor, u.phone, u.hp_karyawan) ? u.id : null;
}

export const PESAN_TIDAK_COCOK = 'Email atau No. HP tidak cocok dengan akun mana pun';
export const PESAN_KEDALUWARSA = 'Waktu mengganti kata sandi habis atau tautannya sudah dipakai. Ulangi dari awal.';

/** Langkah 1: email + No. HP. Mengembalikan token untuk langkah 2, atau pesan galat. */
export function cekLupaSandi(request: Request, jenis: JenisAkun, emailMentah: unknown, noHp: unknown): { token: string } | { galat: string } {
  const email = String(emailMentah ?? '').trim().toLowerCase();
  const nomor = normalizePhone(String(noHp ?? ''));
  const kunci = `lupa:${jenis}:${email}`;
  if (loginDiblokir(request, kunci)) return { galat: 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.' };
  if (!email || !nomor) return { galat: 'Email dan No. HP wajib diisi dengan benar' };
  const id = cariAkun(jenis, email, nomor);
  if (!id) {
    catatLoginGagal(request, kunci);
    return { galat: PESAN_TIDAK_COCOK };
  }
  bersihkanTiket();
  const token = randomBytes(24).toString('base64url');
  tiket.set(token, { jenis, id, nomor, sampai: Date.now() + UMUR_MS });
  return { token };
}

/** Token langkah 2 masih berlaku? (tanpa memakainya) */
export const tiketBerlaku = (jenis: JenisAkun, token: unknown) => {
  const t = tiket.get(String(token ?? ''));
  return Boolean(t && t.jenis === jenis && t.sampai > Date.now());
};

const alamatMasuk = (portal: Portal) => (portal === 'staff' ? `${alamatPortal('staff')}/login` : portal === 'admin' ? `${appUrl()}/admin/login` : `${appUrl()}/login`);
const NAMA_PORTAL: Record<Portal, string> = { invoiceku: 'InvoiceKU', staff: 'staff InvoiceKU', admin: 'dashboard admin InvoiceKU' };

/**
 * Langkah 2: simpan kata sandi baru, tutup semua sesi akun itu, lalu kirim kata sandinya ke
 * WhatsApp. Gagal terkirim tidak membatalkan penggantian (sandinya sudah diketik sendiri).
 */
export async function simpanSandiLupa(jenis: JenisAkun, portal: Portal, token: unknown, sandi: unknown, ulang: unknown): Promise<{ terkirim: boolean; pesanKirim: string }> {
  const t = tiket.get(String(token ?? ''));
  if (!t || t.jenis !== jenis || t.sampai <= Date.now()) throw new Error(PESAN_KEDALUWARSA);
  const baru = String(sandi ?? '');
  if (baru.length < 8) throw new GalatKolom('password', 'Kata sandi minimal 8 karakter');
  if (baru !== String(ulang ?? '')) throw new GalatKolom('ulang', 'Ulangi kata sandi belum sama');
  tiket.delete(String(token));
  const hash = bcrypt.hashSync(baru, 10);

  let nama = '';
  let hasil: { ok: boolean; terkirim: boolean; pesan: string };
  const pesan = (n: string) => [
    `Halo ${n}, kata sandi akun ${NAMA_PORTAL[portal]} Anda baru saja diganti lewat "Lupa kata sandi".`,
    '',
    `Kata sandi baru: ${baru}`,
    `Masuk di: ${alamatMasuk(portal)}`,
    '',
    'Bila bukan Anda yang menggantinya, segera hubungi admin. Hapus pesan ini setelah dibaca.',
  ].join('\n');

  if (jenis === 'admin') {
    const a = db.prepare('SELECT id, name FROM platform_admins WHERE id=?').get(t.id) as any;
    if (!a) throw new Error(PESAN_KEDALUWARSA);
    db.transaction(() => {
      db.prepare('UPDATE platform_admins SET password_hash=? WHERE id=?').run(hash, a.id);
      db.prepare('DELETE FROM platform_sessions WHERE admin_id=?').run(a.id);
    })();
    nama = a.name;
    hasil = await kirimWaServer(t.nomor, pesan(nama));
    auditPlatform(a.id, 'admin.lupa_sandi', a.id, { terkirim: hasil.terkirim, pesan: hasil.ok ? undefined : hasil.pesan });
  } else {
    const u = db.prepare('SELECT id, name, organization_id FROM users WHERE id=?').get(t.id) as any;
    if (!u) throw new Error(PESAN_KEDALUWARSA);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hash, u.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    })();
    nama = u.name;
    const org = u.organization_id && getOrganization(u.organization_id) ? u.organization_id : null;
    hasil = org && notifySettings(org).whatsapp.ready ? await kirimWaOrg(org, t.nomor, pesan(nama)) : await kirimWaServer(t.nomor, pesan(nama));
    if (org) audit(org, 'user', u.id, 'lupa_sandi', { portal, terkirim: hasil.terkirim, pesan: hasil.ok ? undefined : hasil.pesan, at: now() }, u.id);
  }
  const pesanKirim = hasil.terkirim ? 'Kata sandi baru juga dikirim ke WhatsApp Anda.'
    : hasil.ok ? 'Kata sandi baru disimulasikan ke WhatsApp (mode uji, tidak dikirim).'
    : `Kata sandi baru belum terkirim ke WhatsApp (${hasil.pesan}).`;
  return { terkirim: hasil.terkirim, pesanKirim };
}

/** Endpoint lupa kata sandi untuk satu halaman login. `halaman` = alamat halaman lupa sandinya. */
export function apiLupaSandi(opsi: { jenis: JenisAkun; portal: Portal; halaman: string; login: string }) {
  const ke = (path: string, q: Record<string, string>) =>
    new Response(null, { status: 303, headers: { Location: `${path}?${new URLSearchParams(q)}` } });
  return async ({ request }: { request: Request }) => {
    const form = await request.formData().catch(() => new FormData());
    if (String(form.get('action') || '') === 'simpan') {
      const token = String(form.get('t') || '');
      try {
        const hasil = await simpanSandiLupa(opsi.jenis, opsi.portal, token, form.get('password'), form.get('ulang'));
        return ke(opsi.login, { success: `Kata sandi berhasil diganti, silakan masuk. ${hasil.pesanKirim}` });
      } catch (error) {
        const pesan = error instanceof Error ? error.message : String(error);
        return tiketBerlaku(opsi.jenis, token) ? ke(opsi.halaman, { t: token, error: pesan }) : ke(opsi.halaman, { error: pesan });
      }
    }
    const hasil = cekLupaSandi(request, opsi.jenis, form.get('email'), form.get('noHp'));
    return 'token' in hasil ? ke(opsi.halaman, { t: hasil.token }) : ke(opsi.halaman, { error: hasil.galat });
  };
}
