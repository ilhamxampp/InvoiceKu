import type { APIRoute } from 'astro';
import { setupAwal, createSession, jumlahPengguna } from '../../lib/db';
import { sessionCookie } from '../../lib/auth';
import { fail } from '../../lib/http';
import { messageOf } from '../../lib/validate';

/**
 * Portal setup sekali pakai: membuat akun Master Admin pertama.
 *
 * Hanya berlaku selama database belum punya akun sama sekali. Pemeriksaan ini diulang di
 * dalam transaksi pembuatnya (setupAwal), jadi dua permintaan yang datang bersamaan tidak
 * bisa sama-sama menjadi Master Admin. Begitu satu akun ada, endpoint ini menjawab 404
 * selamanya — tidak ada sakelar untuk membukanya kembali.
 */
export const POST: APIRoute = async ({ request }) => {
  if (jumlahPengguna() > 0) return new Response('Tidak ditemukan', { status: 404 });

  const form = await request.formData();
  const teks = (nama: string) => String(form.get(nama) || '');
  if (teks('password') !== teks('passwordUlang')) return fail('/setup', 'Kedua kata sandi tidak sama');

  try {
    const { akun } = setupAwal({
      companyName: teks('companyName'),
      name: teks('name'),
      email: teks('email'),
      password: teks('password'),
      jobTitle: teks('jobTitle'),
    });
    const sesi = createSession(akun.id);
    return new Response(null, {
      status: 303,
      headers: { Location: '/pengaturan', 'Set-Cookie': sessionCookie(sesi.id, new Date(sesi.expires), request) },
    });
  } catch (error) {
    if (jumlahPengguna() > 0) return new Response('Tidak ditemukan', { status: 404 });
    return fail('/setup', messageOf(error));
  }
};
