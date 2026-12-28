import { defineMiddleware } from 'astro:middleware';
import { ensureScheduler } from './lib/scheduler';
import { originDiizinkan, protokolDariProxy, hostAsli, originTerkonfigurasi } from './lib/proxy';
import { superAdminSaatIni } from './lib/adminAuth';
import { akunTerbatas, ruteDiizinkan, catatAksesDitolak } from './lib/peranPlatform';
import { currentUser } from './lib/auth';
import { lihatSaja } from './lib/akses';
import { perluDilengkapi } from './lib/pendaftaran';
import { portalDari, penggunaPortal, alamatPortal, PORTAL, type Portal } from './lib/portal';
import { zonaPerusahaan } from './lib/karyawan';
import { denganZona } from './lib/waktu';
import { pastikanDataDemo } from './lib/seed';

/**
 * Pendaftaran mandiri: selama perusahaan pengguna masih "perlu dilengkapi", seluruh
 * aplikasi mengarah ke /mulai — dokumen bernomor belum boleh dibuat karena awalan nomornya
 * masih sementara. Yang tetap terbuka: halaman pendaftaran itu sendiri, keluar, profil
 * (ganti kata sandi), tes WhatsApp, dan jalur yang tidak memakai sesi perusahaan.
 */
const TERBUKA_SAAT_DAFTAR = ['/mulai', '/api/permukaan', '/api/mulai', '/api/auth/', '/login', '/setup', '/api/setup', '/profil', '/api/profil', '/api/integrasi/tes-wa', '/portal', '/api/portal', '/api/webhooks/', '/api/cron/', '/admin', '/_astro/', '/favicon'];
function jagaPendaftaran(request: Request, url: URL): Response | null {
  const p = url.pathname;
  if (TERBUKA_SAAT_DAFTAR.some((t) => p === t || p.startsWith(t.endsWith('/') ? t : `${t}/`) || p === t.replace(/\/$/, ''))) return null;
  if (!request.headers.get('cookie')) return null;
  const user = currentUser(request);
  if (!user || !perluDilengkapi(user.organization_id)) return null;
  const tujuan = p.startsWith('/api/') ? `/mulai?error=${encodeURIComponent('Lengkapi data perusahaan dulu sebelum memakai fitur ini')}` : '/mulai';
  return new Response(null, { status: SAFE_METHODS.includes(request.method) ? 302 : 303, headers: { Location: tujuan } });
}

/**
 * NOC & teknisi (lihat src/lib/akses.ts): hanya MELIHAT pelanggan dan invoice beserta status
 * bayarnya, plus profil sendiri. Halaman lain dialihkan ke daftar invoice; semua perubahan
 * ditolak kecuali keluar, kembali ke portal admin, dan profil/kata sandi sendiri.
 */
const LIHAT_SAJA_HALAMAN = [/^\/invoices$/, /^\/invoices\/[^/]+$/, /^\/invoices\/[^/]+\/(cetak|pdf)$/, /^\/customers$/, /^\/customers\/[^/]+$/, /^\/profil$/];
const LIHAT_SAJA_TERBUKA = ['/api/auth/', '/api/permukaan', '/api/profil', '/login', '/logout', '/setup', '/mulai', '/portal', '/api/portal', '/api/webhooks/', '/api/cron/', '/admin', '/_astro/', '/favicon'];
function jagaLihatSaja(request: Request, url: URL): Response | null {
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (LIHAT_SAJA_TERBUKA.some((t) => p === t.replace(/\/$/, '') || p.startsWith(t.endsWith('/') ? t : `${t}/`))) return null;
  if (!request.headers.get('cookie')) return null;
  const user = currentUser(request);
  if (!lihatSaja(user)) return null;
  const aman = SAFE_METHODS.includes(request.method);
  if (aman && (p === '/invoices/new' || p === '/customers/new')) {
    return new Response(null, { status: 302, headers: { Location: `${p.split('/new')[0]}?error=${encodeURIComponent('Peran Anda hanya bisa melihat data')}` } });
  }
  if (aman && LIHAT_SAJA_HALAMAN.some((r) => r.test(p))) return null;
  // Beranda berisi angka keuangan: langsung ke daftar invoice tanpa pesan galat.
  if (aman && p === '/') return new Response(null, { status: 302, headers: { Location: '/invoices' } });
  // Panggilan endpoint langsung (bukan halaman) yang mengubah data: 403, bukan pengalihan.
  if (!aman && p.startsWith('/api/')) return new Response('Peran Anda hanya bisa melihat data', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const pesan = encodeURIComponent(aman ? 'Peran Anda hanya bisa melihat pelanggan dan invoice' : 'Peran Anda hanya bisa melihat data');
  return new Response(null, { status: aman ? 302 : 303, headers: { Location: `/invoices?error=${pesan}` } });
}

/**
 * Peran Staf (lihat src/lib/akses.ts) tidak memakai invoiceku.test: setiap halaman dialihkan ke portal
 * karyawan staff.invoiceku.test, dan setiap perubahan ditolak. Keluar & profil sendiri tetap terbuka.
 */
const STAF_TERBUKA = ['/api/auth/', '/api/permukaan', '/api/profil', '/login', '/logout', '/setup', '/portal', '/api/portal', '/api/webhooks/', '/api/cron/', '/admin', '/_astro/', '/favicon'];
function jagaStaf(request: Request, url: URL): Response | null {
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (STAF_TERBUKA.some((t) => p === t.replace(/\/$/, '') || p.startsWith(t.endsWith('/') ? t : `${t}/`))) return null;
  if (!request.headers.get('cookie')) return null;
  const user = currentUser(request);
  if (!user || user.role !== 'staf' || user.is_master_utama) return null;
  if (!SAFE_METHODS.includes(request.method)) {
    return new Response('Akun Staf hanya bisa memakai portal karyawan', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  return new Response(null, { status: 302, headers: { Location: alamatPortal('staff') } });
}

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const HSTS = 'max-age=31536000; includeSubDomains';

/**
 * Memaksa HTTPS di belakang reverse proxy.
 *
 * TLS diterminasi di proxy (nginx Hestia, Cloudflare), sehingga aplikasi SELALU menerima
 * http dari 127.0.0.1 — memutuskan redirect dari protokol koneksi itu sendiri membuat
 * setiap permintaan dialihkan tanpa henti. Yang dipakai adalah pernyataan proxy:
 * hanya bila proxy terang-terangan berkata "http", pengunjung dialihkan 301 ke https.
 * Permintaan tanpa header proxy sama sekali (mis. `curl localhost` di server) dibiarkan.
 *
 * 301 untuk GET/HEAD saja. POST lewat http tidak dialihkan karena peramban mengubahnya
 * menjadi GET dan isinya hilang; ia ditolak, supaya form yang bocor ke http terlihat gagal
 * alih-alih diam-diam kehilangan data.
 *
 * Host tujuan diambil dari APP_URL bila tersedia, bukan dari header Host: header itu bisa
 * diisi apa saja oleh pengirim, dan redirect tidak boleh mengantar pengunjung ke host lain.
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
    // Sebagian Response (mis. hasil Response.redirect) punya header yang tidak bisa diubah.
    const salinan = new Response(response.body, response);
    salinan.headers.set('Strict-Transport-Security', HSTS);
    return salinan;
  }
}

/**
 * Proteksi CSRF milik aplikasi sendiri.
 *
 * Astro punya `security.checkOrigin`, tetapi hanya aktif pada server hasil build —
 * di `astro dev` pemeriksaan itu tidak berjalan, sehingga perilaku dev dan produksi
 * berbeda. Middleware ini menyamakan keduanya: setiap permintaan yang mengubah data
 * wajib berasal dari origin yang sama (browser selalu mengirim header Origin pada
 * submit form). Cookie sesi juga sudah SameSite=Lax sebagai lapisan kedua.
 *
 * Webhook provider pembayaran dikecualikan karena server-to-server tidak mengirim
 * Origin; endpoint tersebut diamankan dengan verifikasi signature/secret di
 * `src/lib/gateway.ts`.
 */
/**
 * Penjaga portal super admin (/admin).
 *
 * Diperiksa di SINI, sebelum halaman mana pun di bawah /admin dirender, supaya halaman baru
 * yang lupa memeriksa sendiri tetap terlindungi. Hanya sesi super admin (cookie invoiceku_admin)
 * yang diterima; sesi aplikasi perusahaan — termasuk master utama lama — tidak berlaku.
 * Halaman login & setup terbuka; setup punya penjaganya sendiri.
 */
const ADMIN_TERBUKA = new Set(['/admin/login', '/admin/setup', '/admin/api/login', '/admin/api/setup', '/admin/lupa-sandi', '/admin/api/lupa-sandi', '/admin/api/permukaan/terima']);
// HANYA super admin utama: pengelolaan akun super admin/Owner & peran, serta integrasi
// WhatsApp & Moota seluruh perusahaan.
const HANYA_UTAMA = ['/admin/admins', '/admin/api/admins', '/admin/integrasi', '/admin/api/integrasi'];
// Owner: boleh melihat semua, menambah perusahaan (+ akun pemilik) & karyawan, mengubah &
// menonaktifkan karyawan, mengelola gaji bulanan, menyetujui cuti/pinjaman, dan masuk ke
// perusahaan. Yang tetap ditutup: hapus permanen perusahaan, koreksi absensi, divisi, tugas.
// Aksi lain di /admin/api/perusahaan/:id (nonaktifkan, hapus, tambah admin) dicegah di platform.ts.
const ownerDilarang = (jalur: string) =>
  /^\/admin\/api\/perusahaan\/[^/]+\/hapus$/.test(jalur)
  || /^\/admin\/api\/karyawan\/[^/]+\/./.test(jalur)
  || jalur === '/admin/api/divisi' || jalur === '/admin/api/tugas';
const bagianAdmin = (path: string) => path === '/admin' || path.startsWith('/admin/');

/** Halaman ganti kata sandi & keluar: satu-satunya yang terbuka selama akun wajib ganti kata sandi. */
const SAAT_WAJIB_GANTI = new Set(['/admin/ganti-sandi', '/admin/api/ganti-sandi', '/admin/api/logout']);
const tolak403 = (pesan: string) => new Response(pesan, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/**
 * Akun peran TERBATAS (v52, mis. Pengelola API) dan akun yang wajib ganti kata sandi.
 * DAFTAR-IZIN: hanya rute di platform_peran.rute_izin yang lolos; SEMUA rute /admin lain —
 * halaman maupun endpoint, termasuk yang ditambahkan kelak — ditolak 403 dan dicatat.
 * 'terlarang' = render halaman 403 berkerangka minimal (GET/HEAD); Response = jawaban langsung.
 */
function jagaAkunTerbatas(context: Parameters<Parameters<typeof defineMiddleware>[0]>[0], admin: any, jalur: string): Response | 'terlarang' | null {
  const { request } = context;
  const baca = SAFE_METHODS.includes(request.method);
  const peran = akunTerbatas(admin);
  if (!peran || ruteDiizinkan(peran, jalur)) {
    // Rute yang sebenarnya boleh, tetapi kata sandi awal belum diganti: hanya halaman ganti kata sandi.
    if (!admin.wajib_ganti_sandi || SAAT_WAJIB_GANTI.has(jalur)) return null;
    if (baca) return new Response(null, { status: 302, headers: { Location: '/admin/ganti-sandi' } });
    return tolak403('Ganti kata sandi Anda lebih dulu');
  }
  // Sudah masuk lalu membuka /admin/login: langsung ke halamannya sendiri, bukan 403.
  if (jalur === '/admin/login' && baca) return new Response(null, { status: 302, headers: { Location: admin.wajib_ganti_sandi ? '/admin/ganti-sandi' : peran.beranda } });
  catatAksesDitolak(admin.id, request.method, jalur, 'rute terlarang');
  (context.locals as any).ruteDitolak = jalur;
  return baca ? 'terlarang' : tolak403('Akses ditolak: akun ini hanya untuk halaman API key');
}

function jagaAdmin(context: Parameters<Parameters<typeof defineMiddleware>[0]>[0]): Response | 'terlarang' | null {
  const { request, url } = context;
  if (!bagianAdmin(url.pathname)) return null;
  const admin = superAdminSaatIni(request);
  (context.locals as any).superAdmin = admin;
  const jalur = url.pathname.replace(/\/+$/, '') || '/';
  if (admin) {
    const terbatas = jagaAkunTerbatas(context, admin, jalur);
    if (terbatas) return terbatas;
  }
  if (admin && !admin.utama && HANYA_UTAMA.some((p) => jalur === p || jalur.startsWith(`${p}/`))) {
    const pesan = encodeURIComponent('Halaman itu hanya untuk super admin utama');
    return new Response(null, { status: SAFE_METHODS.includes(request.method) ? 302 : 303, headers: { Location: `/admin?error=${pesan}` } });
  }
  if (admin && !admin.utama && admin.peran === 'owner' && !SAFE_METHODS.includes(request.method) && ownerDilarang(jalur)) {
    const pesan = encodeURIComponent('Owner hanya bisa melihat data ini — perubahan dilakukan super admin');
    return new Response(null, { status: SAFE_METHODS.includes(request.method) ? 302 : 303, headers: { Location: `/admin?error=${pesan}` } });
  }
  if (admin || ADMIN_TERBUKA.has(jalur)) return null;
  return new Response(null, { status: SAFE_METHODS.includes(request.method) ? 302 : 303, headers: { Location: '/admin/login' } });
}

/** Halaman /admin tidak boleh disimpan cache atau dibingkai situs lain. */
function amankanAdmin(response: Response, url: URL): Response {
  if (!bagianAdmin(url.pathname)) return response;
  try {
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('X-Frame-Options', 'DENY');
    response.headers.set('Referrer-Policy', 'same-origin');
    return response;
  } catch {
    const salinan = new Response(response.body, response);
    salinan.headers.set('Cache-Control', 'no-store');
    salinan.headers.set('X-Frame-Options', 'DENY');
    return salinan;
  }
}

/**
 * Subdomain portal karyawan (staff.invoiceku.test, absen.invoiceku.test) — lihat src/lib/portal.ts.
 *
 * Seluruh jalur di host portal di-rewrite ke /staff/* atau /absen/*; aplikasi utama,
 * /admin, dan portal pelanggan TIDAK terjangkau dari host ini. Aturan HTTPS dan CSRF sama
 * dengan host utama; redirect https tetap ke subdomain yang sama (diturunkan dari APP_URL,
 * bukan dari header Host).
 */
const bagianPortal = (path: string) => PORTAL.some((p) => path === `/${p}` || path.startsWith(`/${p}/`));

async function layaniPortal(context: Parameters<Parameters<typeof defineMiddleware>[0]>[0], next: Parameters<Parameters<typeof defineMiddleware>[0]>[1], portal: Portal): Promise<Response> {
  const { request, url } = context;
  // absen.invoiceku.test sudah digabung ke staff.invoiceku.test: alamat lama dialihkan permanen.
  if (portal === 'absen') {
    const asal = originTerkonfigurasi();
    const tujuan = asal.startsWith('https://')
      ? `https://staff.${new URL(asal).host}`
      : `${url.protocol}//${(hostAsli(request) || url.host).replace(/^absen\./i, 'staff.')}`;
    return new Response(null, { status: SAFE_METHODS.includes(request.method) ? 301 : 303, headers: { Location: `${tujuan}/absen` } });
  }
  if (protokolDariProxy(request) === 'http') {
    const asal = originTerkonfigurasi();
    const host = asal.startsWith('https://') ? `${portal}.${new URL(asal).host}` : hostAsli(request) || url.host;
    if (!SAFE_METHODS.includes(request.method)) return new Response('Gunakan HTTPS', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    return new Response(null, { status: 301, headers: { Location: `https://${host}${url.pathname}${url.search}` } });
  }
  const jalur = url.pathname;
  if (jalur.startsWith('/_astro/') || jalur.startsWith('/favicon')) return next();
  if (!SAFE_METHODS.includes(request.method)) {
    const origin = request.headers.get('origin');
    if (!origin || !originDiizinkan(request, url.origin).includes(origin)) {
      return new Response('Permintaan lintas situs ditolak', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  }
  const respons = await next(new URL(`/${portal}${jalur === '/' ? '' : jalur}${url.search}`, url));
  // Halaman portal berisi data pribadi karyawan: jangan di-cache atau dibingkai situs lain.
  try {
    respons.headers.set('Cache-Control', 'no-store');
    respons.headers.set('X-Frame-Options', 'DENY');
  } catch { /* header tidak bisa diubah: biarkan */ }
  return denganHsts(respons, request);
}

/**
 * Zona waktu bawaan permintaan ini (lib/waktu.ts): zona perusahaan pengguna di invoiceku.test dan
 * staff.invoiceku.test, WIB di /admin (lintas perusahaan) dan untuk pengunjung tanpa sesi.
 */
function zonaPermintaan(request: Request, url: URL): string | null {
  try {
    if (portalDari(request)) {
      const p = penggunaPortal(request);
      const org = p?.k?.organization_id || p?.su?.org;
      return org ? zonaPerusahaan(org) : null;
    }
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return null;
    const u = currentUser(request);
    return u?.organization_id ? zonaPerusahaan(u.organization_id) : null;
  } catch {
    return null;
  }
}

export const onRequest = defineMiddleware(async (context, next) => {
  const respons = await denganZona(zonaPermintaan(context.request, context.url), () => tangani(context, next));
  catatGalatApi(context.request, context.url, respons);
  return respons;
});

/**
 * Jawaban gagal dari endpoint (403/404/405/5xx di /api/… dan /admin/api/…) dicatat ke log server,
 * karena browser hanya menampilkan pesan ringkas + kode status. Yang dicatat HANYA metode, path,
 * status, jenis isi, dan penanda form pintar — tanpa query, isi form, maupun isi respons, supaya
 * data seperti nomor rekening tidak pernah masuk log. 400 (validasi isian) tidak dicatat: itu
 * jawaban wajar yang pesannya sudah tampil di form.
 */
function catatGalatApi(request: Request, url: URL, respons: Response) {
  if (respons.status < 403) return;
  const p = url.pathname;
  if (!p.startsWith('/api/') && !p.startsWith('/admin/api/')) return;
  const jenis = (respons.headers.get('content-type') || '-').split(';')[0];
  console.error(`[invoiceku] api gagal: ${request.method} ${p.slice(0, 200)} → ${respons.status} (${jenis})${request.headers.get('x-form-pintar') === '1' ? ' [form pintar]' : ''}`);
}

async function tangani(context: Parameters<Parameters<typeof defineMiddleware>[0]>[0], next: Parameters<Parameters<typeof defineMiddleware>[0]>[1]): Promise<Response> {
  const { request, url } = context;

  // Salinan demo: basis data kosong diisi data fiktif sekali (hanya mode pengembangan; lihat lib/seed.ts).
  pastikanDataDemo();

  // Scheduler dinyalakan pada permintaan pertama, bukan saat modul dimuat, supaya
  // `astro build` dan `astro check` tidak ikut menjalankan tugas terjadwal.
  ensureScheduler();

  const portal = portalDari(request);
  if (portal) return layaniPortal(context, next, portal);
  // Halaman portal hanya dari subdomainnya, bukan invoiceku.test/staff.
  if (bagianPortal(url.pathname)) return new Response('Tidak ditemukan', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

  // API read-only NOC: otentikasi HANYA lewat Bearer key di endpoint itu sendiri (lib/apiV1.ts),
  // termasuk tolak non-HTTPS (403, bukan dialihkan — kunci sudah terkirim polos) dan non-GET (405).
  // Penjaga sesi/cookie & pemeriksaan Origin form tidak berlaku untuknya.
  if (url.pathname.startsWith('/api/v1/')) return denganHsts(await next(), request);

  const alih = paksaHttps(request, url);
  if (alih) return alih;

  const tolakAdmin = jagaAdmin(context);
  // Akun terbatas membuka rute terlarang: halaman 403 berkerangka minimal (status diatur halamannya).
  if (tolakAdmin === 'terlarang') return denganHsts(amankanAdmin(await next('/admin/terlarang'), url), request);
  if (tolakAdmin) return tolakAdmin;
  const belumLengkap = jagaPendaftaran(request, url);
  if (belumLengkap) return belumLengkap;
  const hanyaLihat = jagaLihatSaja(request, url);
  if (hanyaLihat) return hanyaLihat;
  const staf = jagaStaf(request, url);
  if (staf) return staf;
  const lanjut = async () => amankanAdmin(await next(), url);

  if (SAFE_METHODS.includes(request.method)) return denganHsts(await lanjut(), request);
  if (url.pathname.startsWith('/api/webhooks/')) return denganHsts(await lanjut(), request);
  // Pemicu cron juga datang tanpa Origin; keamanannya dari CRON_TOKEN di endpoint itu.
  if (url.pathname.startsWith('/api/cron/')) return denganHsts(await lanjut(), request);

  // Di belakang proxy, `url.origin` bisa saja berbunyi http sementara pengunjung memakai
  // https — membandingkan Origin hanya dengan nilai itu membuat SELURUH submit form
  // ditolak 403, termasuk login. Pembanding diambil dari alamat publik yang dikonfigurasi
  // dan dari header yang dititipkan proxy; semuanya nilai tetap, tidak bisa disisipi
  // penyerang lewat isi permintaan.
  const origin = request.headers.get('origin');
  if (!origin || !originDiizinkan(request, url.origin).includes(origin)) {
    return new Response('Permintaan lintas situs ditolak', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  return denganHsts(await lanjut(), request);
}
