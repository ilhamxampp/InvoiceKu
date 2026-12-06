import type { APIRoute } from 'astro';
import { authenticate, sessionCookie } from '../../../lib/auth';
import { deleteSession, getSessionUser } from '../../../lib/db';
import { fail } from '../../../lib/http';
import { catatLogin } from '../../../lib/logLogin';

/** Login Master Admin / Admin. Kata sandi diperiksa terhadap hash bcrypt (lib/auth.ts). */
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
  // Kata sandinya benar, tetapi akun ini tidak lagi menjadi anggota perusahaan.
  if (!getSessionUser(result.session.id)) {
    deleteSession(result.session.id);
    catatLogin(request, { hasil: 'gagal', email, userId: result.user.id, alasan: 'tanpa akses perusahaan' });
    return fail('/login', 'Akun ini tidak punya akses. Hubungi Master Admin.');
  }
  catatLogin(request, { hasil: 'berhasil', email, userId: result.user.id });
  return new Response(null, {
    status: 303,
    headers: { Location: '/', 'Set-Cookie': sessionCookie(result.session.id, new Date(result.session.expires), request) },
  });
};
