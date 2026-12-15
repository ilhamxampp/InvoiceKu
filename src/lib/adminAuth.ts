import { timingSafeEqual } from 'node:crypto';
import { lewatHttps, ipKlien } from './proxy';
import { currentUser } from './auth';
import { superAdminDariToken, hapusSesiSuperAdmin, type SuperAdmin } from './platform';
import { jawabForm } from './formPintar';

/**
 * Cookie sesi portal /admin — terpisah dari cookie aplikasi perusahaan.
 *
 *   Path=/admin      tidak pernah dikirim ke halaman aplikasi perusahaan
 *   HttpOnly         tidak terbaca JavaScript
 *   SameSite=Strict  tidak ikut terkirim dari situs lain sama sekali
 *   Secure           hanya lewat https (bila permintaannya https)
 */
export const ADMIN_COOKIE = 'invoiceku_admin';

const atribut = (request: Request) => `Path=/admin; HttpOnly; SameSite=Strict${lewatHttps(request) ? '; Secure' : ''}`;

export const bacaTokenAdmin = (request: Request) => {
  const cocok = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`));
  return cocok ? decodeURIComponent(cocok[1]!) : null;
};

export const superAdminSaatIni = (request: Request): SuperAdmin | null => superAdminDariToken(bacaTokenAdmin(request));

export const cookieSesiAdmin = (token: string, expires: string, request: Request) =>
  `${ADMIN_COOKIE}=${encodeURIComponent(token)}; ${atribut(request)}; Expires=${new Date(expires).toUTCString()}`;

export function hapusCookieAdmin(request: Request) {
  hapusSesiSuperAdmin(bacaTokenAdmin(request));
  return `${ADMIN_COOKIE}=; ${atribut(request)}; Max-Age=0`;
}

/**
 * Pembatas tebak kata sandi di /admin/login: maksimal 5 kegagalan per 15 menit untuk
 * pasangan IP+email, dan 20 per 15 menit per IP. Disimpan di memori proses — cukup untuk
 * satu server; setelah restart hitungan dimulai dari nol.
 */
const JENDELA_MS = 15 * 60_000;
const gagal = new Map<string, { n: number; sampai: number }>();

const kunci = (request: Request, email: string) => {
  const ip = ipKlien(request, 'lokal');
  return [`ip:${ip}`, `ipemail:${ip}|${email.trim().toLowerCase()}`];
};

export function loginDiblokir(request: Request, email: string): boolean {
  const [ip, pasangan] = kunci(request, email);
  const t = Date.now();
  const lewat = (k: string, batas: number) => {
    const v = gagal.get(k);
    return Boolean(v && v.sampai > t && v.n >= batas);
  };
  return lewat(pasangan!, 5) || lewat(ip!, 20);
}

export function catatLoginGagal(request: Request, email: string) {
  const t = Date.now();
  for (const k of kunci(request, email)) {
    const v = gagal.get(k);
    gagal.set(k, v && v.sampai > t ? { n: v.n + 1, sampai: v.sampai } : { n: 1, sampai: t + JENDELA_MS });
  }
  if (gagal.size > 5000) for (const [k, v] of gagal) if (v.sampai <= t) gagal.delete(k);
}

export function lupakanLoginGagal(request: Request, email: string) {
  gagal.delete(kunci(request, email)[1]!);
}

/**
 * Pembungkus endpoint POST /admin/api/*. Middleware sudah memastikan ada super admin;
 * pemeriksaan diulang di sini supaya endpoint tidak pernah berjalan tanpa aktor.
 * Galat ditampilkan sebagai flash di halaman asal.
 */
export function aksiAdmin(
  halamanGagal: string | ((params: Record<string, string | undefined>) => string),
  handler: (ctx: { admin: SuperAdmin; form: FormData; request: Request; params: Record<string, string | undefined> }) => Response | Promise<Response>,
) {
  return async ({ request, params }: { request: Request; params: Record<string, string | undefined> }) => {
    const admin = superAdminSaatIni(request);
    if (!admin) return new Response(null, { status: 303, headers: { Location: '/admin/login' } });
    const balik = typeof halamanGagal === 'function' ? halamanGagal(params) : halamanGagal;
    return jawabForm(request, async () => {
      // Tombol tanpa isian (mis. "Masuk") boleh datang tanpa badan form.
      const form = await request.formData().catch(() => new FormData());
      return await handler({ admin, form, request, params });
    }, (error) => {
      const pesan = error instanceof Error ? error.message : String(error);
      return new Response(null, { status: 303, headers: { Location: `${balik}${balik.includes('?') ? '&' : '?'}error=${encodeURIComponent(pesan)}` } });
    });
  };
}

export const keHalaman = (path: string, pesan?: string) =>
  new Response(null, { status: 303, headers: { Location: pesan ? `${path}${path.includes('?') ? '&' : '?'}success=${encodeURIComponent(pesan)}` : path } });

/**
 * Siapa boleh membuat super admin PERTAMA lewat /admin/setup (hanya selama belum ada satu
 * pun super admin):
 *   - master utama yang sedang login di aplikasi perusahaan, atau
 *   - siapa pun yang tahu ADMIN_SETUP_TOKEN di .env server (untuk pemasangan baru).
 * Tanpa salah satunya, orang asing yang lebih dulu membuka /admin/setup di server publik
 * bisa merebut seluruh platform.
 */
export function izinSetupAdmin(request: Request, tokenDiisi?: string | null): { boleh: boolean; olehUser: string | null } {
  const user = currentUser(request);
  if (user?.is_master_utama) return { boleh: true, olehUser: user.id };
  const rahasia = process.env.ADMIN_SETUP_TOKEN || '';
  if (rahasia.length >= 16 && tokenDiisi) {
    const a = Buffer.from(rahasia);
    const b = Buffer.from(String(tokenDiisi));
    if (a.length === b.length && timingSafeEqual(a, b)) return { boleh: true, olehUser: 'token' };
  }
  return { boleh: false, olehUser: user?.id ?? null };
}
