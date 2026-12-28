import { requireUser } from './auth';
import { messageOf } from './validate';
import { jawabForm } from './formPintar';

/** Redirect 303 dengan pesan sukses/gagal yang dibaca layout sebagai flash message. */
export const redirectTo = (path: string) => new Response(null, { status: 303, headers: { Location: path } });
/**
 * Tambah parameter ke alamat tujuan redirect. Parameter disisipkan SEBELUM #jangkar: alamat
 * seperti /profil#pin?error=… membuat pesan ikut tertelan ke dalam jangkar dan tidak tampil.
 */
export function tambahParam(path: string, kunci: string, nilai: string) {
  const i = path.indexOf('#');
  const dasar = i < 0 ? path : path.slice(0, i);
  const jangkar = i < 0 ? '' : path.slice(i);
  return `${dasar}${dasar.includes('?') ? '&' : '?'}${kunci}=${encodeURIComponent(nilai)}${jangkar}`;
}
export const ok = (path: string, message?: string) => redirectTo(message ? tambahParam(path, 'success', message) : path);
/**
 * Alamat "kembali ke daftar" dari isian/URL: hanya jalur lokal yang diawali `awalan`
 * (mis. "/admin/karyawan"), selain itu `bawaan`. Mencegah open redirect.
 */
export function jalurKembali(nilai: unknown, awalan: string, bawaan: string) {
  const s = String(nilai ?? '');
  return s.startsWith(awalan) && !/[\\\r\n]/.test(s) && (s.length === awalan.length || '?/#'.includes(s[awalan.length]!)) ? s : bawaan;
}
export const fail = (path: string, message: string) => redirectTo(tambahParam(path, 'error', message));

/**
 * Pengguna sesi. `role` adalah role keanggotaan di perusahaan yang sedang aktif
 * ('master' | 'owner' | 'admin'), lihat src/lib/akses.ts untuk artinya.
 */
export type SessionUser = { id: string; organization_id: string; name: string; email: string; role: string; job_title?: string | null; is_master_utama: number };

/**
 * Bungkus handler form: memastikan sesi valid, lalu mengubah error apa pun menjadi
 * redirect ber-flash sehingga pengguna tidak pernah melihat halaman error mentah.
 */
export function formHandler(errorPath: string | ((request: Request, params: Record<string, string | undefined>) => string), handler: (ctx: { user: SessionUser; form: FormData; request: Request; params: Record<string, string | undefined> }) => Promise<Response> | Response) {
  return async ({ request, params }: { request: Request; params: Record<string, string | undefined> }) => {
    let user: SessionUser;
    try {
      user = requireUser(request) as SessionUser;
    } catch {
      return redirectTo('/login?error=' + encodeURIComponent('Sesi berakhir, silakan masuk kembali'));
    }
    const back = typeof errorPath === 'function' ? errorPath(request, params) : errorPath;
    // Form pintar (X-Form-Pintar) menerima JSON supaya isiannya tidak hilang; lihat formPintar.ts.
    return jawabForm(request, async () => {
      // Tombol aksi tanpa field (kirim, batalkan, jalankan scheduler) dikirim tanpa body,
      // jadi formData() hanya dipanggil bila permintaan benar-benar membawa form.
      const type = request.headers.get('content-type') || '';
      const hasForm = type.includes('form-data') || type.includes('x-www-form-urlencoded');
      const form = hasForm ? await request.formData() : new FormData();
      return await handler({ user, form, request, params });
    }, (error) => fail(back, messageOf(error)));
  };
}
