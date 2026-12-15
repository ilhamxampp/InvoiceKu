import type { APIRoute } from 'astro';
import { jumlahSuperAdmin, setupSuperAdmin, buatSesiSuperAdmin } from '../../../lib/platform';
import { izinSetupAdmin, cookieSesiAdmin } from '../../../lib/adminAuth';

const gagal = (pesan: string) =>
  new Response(null, { status: 303, headers: { Location: `/admin/setup?error=${encodeURIComponent(pesan)}` } });

/** Membuat super admin pertama. Setelah ada satu, endpoint ini menjawab 404 selamanya. */
export const POST: APIRoute = async ({ request }) => {
  if (jumlahSuperAdmin() > 0) return new Response('Tidak ditemukan', { status: 404 });
  const form = await request.formData();
  const teks = (n: string) => String(form.get(n) || '');
  const izin = izinSetupAdmin(request, teks('token'));
  if (!izin.boleh) return gagal('Tidak diizinkan. Masuk sebagai master utama di aplikasi perusahaan, atau isi token setup yang benar.');
  if (teks('password') !== teks('passwordUlang')) return gagal('Kedua kata sandi tidak sama');
  try {
    const admin = setupSuperAdmin({ name: teks('name'), email: teks('email'), password: teks('password') }, izin.olehUser || 'token');
    const sesi = buatSesiSuperAdmin(admin.id);
    return new Response(null, {
      status: 303,
      headers: { Location: '/admin?success=' + encodeURIComponent('Super admin utama dibuat. Selamat datang!'), 'Set-Cookie': cookieSesiAdmin(sesi.token, sesi.expires, request) },
    });
  } catch (error) {
    if (jumlahSuperAdmin() > 0) return new Response('Tidak ditemukan', { status: 404 });
    return gagal(error instanceof Error ? error.message : String(error));
  }
};
