import { defineMiddleware } from 'astro:middleware';
import { ensureScheduler } from './lib/scheduler';
import { originDiizinkan, protokolDariProxy, hostAsli, originTerkonfigurasi } from './lib/proxy';
import { currentUser } from './lib/auth';
import { getOrganization } from './lib/db';
import { pastikanDataDemo } from './lib/seed';
import { denganZona, zonaSah } from './lib/waktu';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const HSTS = 'max-age=31536000; includeSubDomains';

/**
 * Memaksa HTTPS di belakang reverse proxy.
 *
 * TLS diterminasi di proxy, sehingga aplikasi menerima http dari 127.0.0.1 — memutuskan
 * redirect dari protokol koneksi itu sendiri membuat setiap permintaan dialihkan tanpa henti.
 * Yang dipakai adalah pernyataan proxy: hanya bila proxy berkata "http", pengunjung dialihkan
 * 301 ke https. Permintaan tanpa header proxy (mis. localhost) dibiarkan.
 *
 * Host tujuan diambil dari APP_URL bila tersedia, bukan dari header Host, supaya redirect tidak
 * bisa diarahkan ke host lain.
 */
function paksaHttps(request: Request, url: URL): Response | null {
  if (protokolDariProxy(request) !== 'http') return null;
  const terkonfigurasi = originTerkonfigurasi();
  const host = terkonfigurasi.startsWith('https://') ? new URL(terkonfigurasi).host : hostAsli(request) || url.host;
  const tujuan = `https://${host}${url.pathname}${url.search}`;
  if (!SAFE_METHODS.includes(request.method)) {
    return new Response('Gunakan HTTPS', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  return new Response(null, { status: 301, headers: { Location: tujuan } });
}

/** HSTS hanya pada jawaban yang memang dikirim lewat https. */
function denganHsts(response: Response, request: Request): Response {
  if (protokolDariProxy(request) !== 'https') return response;
  try {
    response.headers.set('Strict-Transport-Security', HSTS);
    return response;
  } catch {
    const salinan = new Response(response.body, response);
    salinan.headers.set('Strict-Transport-Security', HSTS);
    return salinan;
  }
}

/** Zona waktu permintaan ini: zona perusahaan pengguna yang login, selain itu WIB. */
function zonaPermintaan(request: Request): string | null {
  try {
    const u = currentUser(request);
    return u?.organization_id ? zonaSah(getOrganization(u.organization_id)?.zona) : null;
  } catch {
    return null;
  }
}

export const onRequest = defineMiddleware((context, next) => denganZona(zonaPermintaan(context.request), () => tangani(context, next)));

async function tangani(context: Parameters<Parameters<typeof defineMiddleware>[0]>[0], next: Parameters<Parameters<typeof defineMiddleware>[0]>[1]): Promise<Response> {
  const { request, url } = context;

  // Scheduler dan data demo disiapkan pada permintaan pertama, bukan saat modul dimuat,
  // supaya `astro build` dan `astro check` tidak ikut menjalankannya.
  pastikanDataDemo();
  ensureScheduler();

  const alih = paksaHttps(request, url);
  if (alih) return alih;

  if (SAFE_METHODS.includes(request.method)) return denganHsts(await next(), request);
  // Pemicu cron datang tanpa Origin; keamanannya dari CRON_TOKEN di endpoint itu.
  if (url.pathname.startsWith('/api/cron/')) return denganHsts(await next(), request);

  /**
   * Proteksi CSRF: setiap permintaan yang mengubah data wajib berasal dari origin yang sama
   * (browser selalu mengirim header Origin pada submit form). Cookie sesi juga SameSite=Lax.
   * Pembanding diambil dari alamat publik yang dikonfigurasi dan header proxy.
   */
  const origin = request.headers.get('origin');
  if (!origin || !originDiizinkan(request, url.origin).includes(origin)) {
    return new Response('Permintaan lintas situs ditolak', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  return denganHsts(await next(), request);
}
