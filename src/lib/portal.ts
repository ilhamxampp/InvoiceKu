import './env';
import { tambahParam } from './http';
import type { APIRoute } from 'astro';
import { hostAsli, originTerkonfigurasi, lewatHttps } from './proxy';
import { currentSessionId, sessionCookie, clearSession, authenticate } from './auth';
import { cekLoginSuperAdmin, buatSesiSuperAdmin, superAdminDariToken, hapusSesiSuperAdmin, auditPlatform, type SuperAdmin } from './platform';
import { karyawanDariSesi, karyawanOtomatis, type Karyawan } from './karyawan';
import { loginDiblokir, catatLoginGagal, lupakanLoginGagal } from './adminAuth';
import { getSessionUser, getOrganization, deleteSession, namaPendek } from './db';
import { boleh } from './akses';
import { catatLogin } from './logLogin';
import { akunTerbatas } from './peranPlatform';
import { jawabForm } from './formPintar';

/**
 * Portal karyawan di SUBDOMAIN, dari aplikasi & database yang sama:
 *
 *   invoiceku.test         aplikasi utama
 *   staff.invoiceku.test   portal karyawan (termasuk absensi) → halaman src/pages/staff/*
 *   absen.invoiceku.test   alamat lama, dialihkan ke staff.invoiceku.test
 *
 * Middleware membaca host yang dilihat pengunjung (X-Forwarded-Host dulu, baru Host — lihat
 * hostAsli) lalu me-rewrite jalurnya: staff.invoiceku.test/login dilayani src/pages/staff/login.
 * Di host utama, jalur /staff dan /absen ditutup, jadi portal hanya bisa dibuka dari
 * subdomainnya. Cookie sesi tanpa atribut Domain = hanya berlaku di host tempat login,
 * sehingga sesi tiap host terpisah walau tabel sesinya sama.
 *
 * DUA peran di staff.invoiceku.test (tanpa field peran baru). Semua akun invoiceku.test bisa masuk: yang
 * belum punya data karyawan dibuatkan otomatis saat pertama masuk (karyawanOtomatis).
 *   karyawan   akun yang punya data karyawan AKTIF → absen, aktivitas, izin, data dirinya
 *   superuser  akun invoiceku.test yang berhak mengelola karyawan di perusahaannya (izin
 *              'karyawan.kelola' = Admin master / Pemilik) → mengelola karyawan, absensi, izin,
 *              pengumuman, dan lokasi kantor perusahaan itu saja
 * Satu akun bisa keduanya (mis. pemilik yang juga absen).
 */
export type Portal = 'staff' | 'absen';
export const PORTAL: readonly Portal[] = ['staff', 'absen'];

/** Portal dari host permintaan, mis. "staff.invoiceku.test" / "staff.localhost:4399" → 'staff'. */
export function portalDari(request: Request): Portal | null {
  const host = hostAsli(request).toLowerCase().split(':')[0] || '';
  return PORTAL.find((p) => host.startsWith(`${p}.`)) || null;
}

/** Alamat sebuah portal, diturunkan dari APP_URL: https://invoiceku.test → https://staff.invoiceku.test. */
export function alamatPortal(portal: Portal | null): string {
  const asal = originTerkonfigurasi();
  if (!asal) {
    // Salinan demo tanpa APP_URL (pengembangan lokal): portal ada di <portal>.localhost pada port
    // yang sama, yang oleh peramban diarahkan ke komputer sendiri. Di produksi APP_URL selalu diisi.
    if (process.env.NODE_ENV !== 'production') {
      const port = process.env.PORT || '4321';
      return portal ? `http://${portal}.localhost:${port}` : `http://localhost:${port}`;
    }
    return '/';
  }
  const u = new URL(asal);
  return portal ? `${u.protocol}//${portal}.${u.host}` : u.origin;
}

/* ---------- mode pantau: akun dashboard admin di staff/absen ---------- */

/**
 * Akun dashboard admin (super admin utama, Super admin, Owner) boleh masuk staff.invoiceku.test &
 * absen.invoiceku.test dengan email + sandi /admin-nya untuk MEMANTAU karyawan seluruh perusahaan.
 * Haknya sama dengan di /admin: utama & Super admin mengubah data, Owner hanya melihat dan
 * menambah karyawan (bolehUbahData). Sesinya sesi platform yang sama (platform_sessions,
 * token di-hash), dibawa cookie terpisah yang hanya berlaku di host portal itu.
 */
const COOKIE_PANTAU = 'invoiceku_portal_sa';
const bacaCookie = (request: Request, nama: string) => {
  const cocok = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${nama}=([^;]+)`));
  return cocok ? decodeURIComponent(cocok[1]!) : null;
};
const atributPantau = (request: Request) => `Path=/; HttpOnly; SameSite=Lax${lewatHttps(request) ? '; Secure' : ''}`;

/** Akun dashboard admin yang sedang memantau di portal ini, atau null. */
export function superAdminPortal(request: Request): SuperAdmin | null {
  const a = superAdminDariToken(bacaCookie(request, COOKIE_PANTAU));
  // Akun peran terbatas (mis. Pengelola API) tidak pernah memantau portal ini.
  return a?.active && !akunTerbatas(a) && !a.wajib_ganti_sandi ? a : null;
}

/** Karyawan yang login di portal ini (null bila belum/tidak berhak). */
export const karyawanSaatIni = (request: Request): Karyawan | null => karyawanDariSesi(currentSessionId(request));

export type Superuser = { id: string; org: string; role: string; utama: number; nama: string; namaPerusahaan: string };
export type PenggunaPortal = { sesiId: string; k: Karyawan | null; su: Superuser | null; nama: string };

function superuserDariSesi(sesiId: string): Superuser | null {
  const u = getSessionUser(sesiId);
  if (!u || !boleh(u, 'karyawan.kelola')) return null;
  return { id: u.id, org: u.organization_id, role: u.role, utama: u.is_master_utama, nama: u.name, namaPerusahaan: namaPendek(getOrganization(u.organization_id) as any) };
}

/** Siapa yang login di staff.invoiceku.test: karyawan, superuser, atau keduanya. */
export function penggunaPortal(request: Request): PenggunaPortal | null {
  const sesiId = currentSessionId(request);
  if (!sesiId) return null;
  const k = karyawanDariSesi(sesiId);
  const su = superuserDariSesi(sesiId);
  if (!k && !su) return null;
  return { sesiId, k, su, nama: k?.nama_panggilan || k?.nama_lengkap || su?.nama || '' };
}

const kembali = (path: string, pesan: string, jenis: 'error' | 'success' = 'error') =>
  new Response(null, { status: 303, headers: { Location: tambahParam(path, jenis, pesan) } });

/** Endpoint login portal (staff & absen memakai akun yang sama). */
export const loginPortal: APIRoute = async ({ request }) => {
  const form = await request.formData().catch(() => new FormData());
  const email = String(form.get('email') || '').trim();
  const password = String(form.get('password') || '');
  if (!email || !password) return kembali('/login', 'Email dan kata sandi wajib diisi');
  if (loginDiblokir(request, email)) return kembali('/login', 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
  // 1) Akun invoiceku.test/karyawan: diterima bila ia karyawan aktif ATAU superuser perusahaannya.
  //    Akun invoiceku.test lain (Admin, NOC, Teknisi, …) dibuatkan data karyawan saat pertama masuk.
  const hasil = await authenticate(email, password);
  if (hasil) {
    if (karyawanDariSesi(hasil.session.id) || superuserDariSesi(hasil.session.id)
      || (karyawanOtomatis(hasil.user.id) && karyawanDariSesi(hasil.session.id))) {
      lupakanLoginGagal(request, email);
      catatLogin(request, { hasil: 'berhasil', email, userId: hasil.user.id });
      return new Response(null, { status: 303, headers: { Location: '/', 'Set-Cookie': sessionCookie(hasil.session.id, new Date(hasil.session.expires), request) } });
    }
    deleteSession(hasil.session.id);
  }
  // 2) Bukan karyawan/superuser: mungkin akun dashboard admin yang masuk untuk memantau.
  // Akun peran terbatas (mis. Pengelola API) hanya untuk halamannya di /admin — tidak di portal ini.
  const saMentah = cekLoginSuperAdmin(email, password);
  const sa = saMentah && !akunTerbatas(saMentah) ? saMentah : null;
  if (sa) {
    lupakanLoginGagal(request, email);
    catatLogin(request, { hasil: 'berhasil', email, userId: (sa as any).user_id ?? null, nama: sa.name, role: sa.peran === 'owner' ? 'owner platform' : 'super admin' });
    const sesi = buatSesiSuperAdmin(sa.id);
    auditPlatform(sa.id, 'portal.masuk', null, { portal: portalDari(request) });
    return new Response(null, { status: 303, headers: { Location: '/', 'Set-Cookie': `${COOKIE_PANTAU}=${encodeURIComponent(sesi.token)}; ${atributPantau(request)}; Expires=${new Date(sesi.expires).toUTCString()}` } });
  }
  catatLoginGagal(request, email);
  catatLogin(request, { hasil: 'gagal', email, userId: hasil?.user.id ?? null, alasan: hasil ? 'bukan karyawan aktif' : 'email atau kata sandi salah' });
  return kembali('/login', hasil ? 'Akun ini bukan akun karyawan aktif. Hubungi admin perusahaan Anda.' : 'Email atau kata sandi tidak sesuai');
};

export const logoutPortal: APIRoute = ({ request }) => {
  hapusSesiSuperAdmin(bacaCookie(request, COOKIE_PANTAU));
  const h = new Headers({ Location: '/login' });
  h.append('Set-Cookie', clearSession(request));
  h.append('Set-Cookie', `${COOKIE_PANTAU}=; ${atributPantau(request)}; Max-Age=0`);
  return new Response(null, { status: 303, headers: h });
};

const pesanGalat = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sesiBerakhir = () => kembali('/login', 'Sesi berakhir, silakan masuk kembali');

/** Pembungkus aksi mode pantau: wajib akun dashboard admin; galat menjadi flash (atau JSON form pintar). */
export function aksiPantau(balik: string, handler: (ctx: { sa: SuperAdmin; form: FormData; request: Request }) => Response | Promise<Response>): APIRoute {
  return async ({ request }) => {
    const sa = superAdminPortal(request);
    if (!sa) return sesiBerakhir();
    const form = await request.formData().catch(() => new FormData());
    return jawabForm(request, async () => handler({ sa, form, request }), (e) => kembali(jalurLokal(form.get('kembali'), balik), pesanGalat(e)));
  };
}

/** Pembungkus aksi KARYAWAN (absen, aktivitas, izin, data diri): wajib karyawan aktif. */
export function aksiPortal(balik: string, handler: (ctx: { k: Karyawan; p: PenggunaPortal; form: FormData; request: Request }) => Response | Promise<Response>): APIRoute {
  return async ({ request }) => {
    const p = penggunaPortal(request);
    if (!p?.k) return p ? kembali('/', 'Fitur ini untuk akun karyawan') : sesiBerakhir();
    const form = await request.formData().catch(() => new FormData());
    return jawabForm(request, async () => handler({ k: p.k!, p, form, request }), (e) => kembali(jalurLokal(form.get('kembali'), balik), pesanGalat(e)));
  };
}

/** Pembungkus aksi SUPERUSER: wajib superuser; datanya dibatasi ke perusahaan su.org. */
export function aksiSuper(balik: string, handler: (ctx: { su: Superuser; p: PenggunaPortal; form: FormData; request: Request }) => Response | Promise<Response>): APIRoute {
  return async ({ request }) => {
    const p = penggunaPortal(request);
    if (!p?.su) return p ? kembali('/', 'Hanya superuser perusahaan yang bisa melakukan ini') : sesiBerakhir();
    const form = await request.formData().catch(() => new FormData());
    return jawabForm(request, async () => handler({ su: p.su!, p, form, request }), (e) => kembali(jalurLokal(form.get('kembali'), balik), pesanGalat(e)));
  };
}

/**
 * Siapa boleh MEMBUAT / mengubah / menghapus tiket & tugas tim di staff.invoiceku.test: superuser
 * perusahaan, dan semua karyawan aktif KECUALI yang berjabatan Teknisi. Teknisi hanya mengambil
 * tugas, melaporkan progres, dan melihat tiket yang terkait tugasnya. null = tidak boleh.
 */
export type PengelolaTugas = { id: string; org: string; nama: string };
export function pengelolaTugas(p: PenggunaPortal | null | undefined): PengelolaTugas | null {
  if (!p) return null;
  if (p.su) return { id: p.su.id, org: p.su.org, nama: p.su.nama };
  if (p.k && !p.k.nonaktif_at && p.k.jabatan !== 'Teknisi') return { id: p.k.user_id, org: p.k.organization_id, nama: p.k.nama_lengkap };
  return null;
}
export const teknisi = (p: PenggunaPortal | null | undefined) => Boolean(p?.k && !pengelolaTugas(p));

/** Pembungkus aksi tiket & tugas tim: wajib pengelola tugas; Teknisi ditolak 403 (bukan sekadar disembunyikan). */
export function aksiPengelolaTugas(balik: string, handler: (ctx: { pt: PengelolaTugas; p: PenggunaPortal; form: FormData; request: Request }) => Response | Promise<Response>): APIRoute {
  return async ({ request }) => {
    const p = penggunaPortal(request);
    if (!p) return sesiBerakhir();
    const pt = pengelolaTugas(p);
    if (!pt) return new Response('Teknisi tidak boleh membuat atau mengubah tiket maupun tugas', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const form = await request.formData().catch(() => new FormData());
    return jawabForm(request, async () => handler({ pt, p, form, request }), (e) => kembali(jalurLokal(form.get('kembali'), balik), pesanGalat(e)));
  };
}

export const sukses = (path: string, pesan: string) => kembali(path, pesan, 'success');
/**
 * Jalur kembali dari form, hanya bila lokal ('/...'); '//host' atau URL penuh — yang bisa
 * membawa pengunjung ke situs lain — diganti `cadangan`.
 */
export function jalurLokal(nilai: unknown, cadangan: string) {
  const t = String(nilai || '');
  return /^\/(?![\/\\])/.test(t) ? t : cadangan;
}

/**
 * Id dari segmen terakhir alamat (/karyawan/<id>, /api/koreksi/<id>).
 *
 * Halaman portal dijangkau lewat rewrite di middleware, dan Astro tetap memakai `params`
 * dari rute ASLI (sebelum rewrite) — yang bisa saja rute lain atau tidak ada. Membaca id
 * dari alamatnya sendiri tidak bergantung pada itu.
 */
export const idDariUrl = (url: URL) => decodeURIComponent(url.pathname.replace(/\/+$/, '').split('/').pop() || '');
