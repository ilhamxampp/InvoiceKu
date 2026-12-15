import type { APIRoute } from 'astro';
import { authenticate, sessionCookie } from '../../../lib/auth';
import { deleteSession, getSessionUser } from '../../../lib/db';
import { fail } from '../../../lib/http';
import { hanyaPortalKaryawan } from '../../../lib/karyawan';
import { catatLogin } from '../../../lib/logLogin';

export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  const email = String(form.get('email') || '').trim();
  const password = String(form.get('password') || '');
  if (!email || !password) return fail('/login', 'Email dan kata sandi wajib diisi');
  const result = await authenticate(email, password);
  if (!result) {
    catatLogin(request, { hasil: 'gagal', email, alasan: 'email atau kata sandi salah' });
    return fail('/login', 'Email atau kata sandi tidak sesuai');
  }
  // Kata sandinya benar, tetapi semua perusahaan akun ini sedang dinonaktifkan super admin.
  if (!getSessionUser(result.session.id)) {
    deleteSession(result.session.id);
    catatLogin(request, { hasil: 'gagal', email, userId: result.user.id, alasan: hanyaPortalKaryawan(result.user.id) ? 'tanpa akses invoiceku.test' : 'perusahaan nonaktif' });
    if (hanyaPortalKaryawan(result.user.id)) {
      return fail('/login', 'Akun karyawan ini tidak punya akses ke invoiceku.test. Gunakan staff.invoiceku.test.');
    }
    return fail('/login', 'Perusahaan Anda sedang dinonaktifkan. Hubungi pengelola InvoiceKU.');
  }
  catatLogin(request, { hasil: 'berhasil', email, userId: result.user.id });
  return new Response(null, {
    status: 303,
    headers: { Location: '/', 'Set-Cookie': sessionCookie(result.session.id, new Date(result.session.expires), request) },
  });
};
