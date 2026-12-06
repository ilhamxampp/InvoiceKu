import './env';

/**
 * Membaca keadaan permintaan yang SEBENARNYA dilihat pengunjung, ketika aplikasi berjalan
 * di belakang reverse proxy (Cloudflare Tunnel, nginx, dan sejenisnya).
 *
 * Di balik proxy, soket yang diterima aplikasi selalu http dan datang dari 127.0.0.1 —
 * pengunjung sebenarnya memakai https dan punya alamat IP sendiri. Tanpa membaca header
 * yang dititipkan proxy, aplikasi akan salah menyimpulkan tiga hal sekaligus: menganggap
 * sambungan tidak aman (cookie kehilangan tanda Secure), menolak submit form sebagai
 * lintas situs, dan mencatat setiap pengunjung sebagai localhost.
 *
 * KEPERCAYAAN. Header-header ini dikirim oleh siapa pun yang bisa menjangkau aplikasi,
 * jadi memercayainya hanya aman bila aplikasi TIDAK terjangkau langsung dari internet.
 * Pada susunan yang disiapkan di deploy/cloudflare, aplikasi hanya mendengar di
 * 127.0.0.1 dan satu-satunya yang bisa menghubunginya adalah cloudflared di mesin yang
 * sama. Bila kelak portnya dibuka ke luar, pembacaan ini harus ditinjau ulang.
 */

const satuNilai = (nilai: string | null) => (nilai || '').split(',')[0]!.trim();

/** Origin yang dikonfigurasi sebagai alamat publik aplikasi (dari APP_URL). */
export function originTerkonfigurasi(): string {
  try {
    return new URL(process.env.APP_URL || '').origin;
  } catch {
    return '';
  }
}

/**
 * Protokol menurut PERNYATAAN proxy saja, atau null bila tidak ada proxy yang menyatakan.
 *
 * Berbeda dengan protokolAsli(), fungsi ini tidak pernah jatuh ke protokol koneksi
 * langsung — yang di belakang proxy selalu http. Dipakai untuk keputusan yang salah
 * total bila ditebak: redirect ke https dan header HSTS.
 */
export function protokolDariProxy(request: Request): 'http' | 'https' | null {
  const diteruskan = satuNilai(request.headers.get('x-forwarded-proto')).toLowerCase();
  if (diteruskan === 'https' || diteruskan === 'http') return diteruskan;
  const visitor = satuNilai(request.headers.get('cf-visitor'));
  if (visitor.includes('"https"')) return 'https';
  if (visitor.includes('"http"')) return 'http';
  return null;
}

/** Protokol yang dipakai pengunjung: https bila proxy mengatakan begitu. */
export function protokolAsli(request: Request): string {
  const diteruskan = satuNilai(request.headers.get('x-forwarded-proto')).toLowerCase();
  if (diteruskan === 'https' || diteruskan === 'http') return diteruskan;
  // Cloudflare juga menitipkan ini pada sebagian konfigurasi.
  if (satuNilai(request.headers.get('cf-visitor')).includes('https')) return 'https';
  try {
    return new URL(request.url).protocol.replace(':', '') || 'http';
  } catch {
    return 'http';
  }
}

/** Host yang diketik pengunjung di bilah alamat. */
export function hostAsli(request: Request): string {
  return satuNilai(request.headers.get('x-forwarded-host')) || satuNilai(request.headers.get('host'));
}

/** Alamat asal yang dilihat pengunjung, mis. `https://invoiceku.contoh.test`. */
export function originAsli(request: Request): string {
  const host = hostAsli(request);
  return host ? `${protokolAsli(request)}://${host}` : '';
}

/** Benarkah pengunjung terhubung lewat HTTPS? Menentukan tanda Secure pada cookie sesi. */
export const lewatHttps = (request?: Request) =>
  originTerkonfigurasi().startsWith('https://') || (request ? protokolAsli(request) === 'https' : false);

/**
 * Alamat IP pengunjung.
 *
 * Di belakang Cloudflare, `CF-Connecting-IP` adalah satu-satunya yang menyebut pengunjung
 * asli; `X-Forwarded-For` bisa berisi rantai panjang yang sebagian ditulis pihak lain.
 */
export function ipKlien(request: Request, fallback?: string): string {
  const cf = satuNilai(request.headers.get('cf-connecting-ip'));
  if (cf) return cf;
  const rantai = (request.headers.get('x-forwarded-for') || '').split(',').map((s) => s.trim()).filter(Boolean);
  return rantai[0] || fallback || '';
}

/**
 * Daftar origin yang boleh mengirim form ke aplikasi ini.
 *
 * Ketiganya bernilai tetap atau berasal dari konfigurasi — bukan dari isi permintaan —
 * sehingga penyerang tidak bisa menambahkan dirinya sendiri ke daftar ini.
 */
export function originDiizinkan(request: Request, urlOrigin: string): string[] {
  return [urlOrigin, originAsli(request), originTerkonfigurasi()].filter(Boolean);
}
