import type { APIRoute } from 'astro';
import { cekLoginSuperAdmin, buatSesiSuperAdmin, auditPlatform, labelPeranPlatform } from '../../../lib/platform';
import { akunTerbatas } from '../../../lib/peranPlatform';
import { cookieSesiAdmin, loginDiblokir, catatLoginGagal, lupakanLoginGagal } from '../../../lib/adminAuth';
import { catatLogin } from '../../../lib/logLogin';

const gagal = (pesan: string) =>
  new Response(null, { status: 303, headers: { Location: `/admin/login?error=${encodeURIComponent(pesan)}` } });

/**
 * Login portal super admin. Tidak menerima akun perusahaan sama sekali. Kolom `email` juga menerima
 * nama pengguna (v52, akun peran terbatas). Akun terbatas langsung ke halamannya sendiri; akun yang
 * wajib ganti kata sandi ke halaman ganti kata sandi.
 */
export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  const email = String(form.get('email') || '').trim();
  const password = String(form.get('password') || '');
  if (!email || !password) return gagal('Email/nama pengguna dan kata sandi wajib diisi');
  if (loginDiblokir(request, email)) return gagal('Terlalu banyak percobaan gagal. Coba lagi 15 menit lagi.');

  const admin = cekLoginSuperAdmin(email, password);
  if (!admin) {
    catatLoginGagal(request, email);
    auditPlatform(null, 'login.gagal', null, { email: email.toLowerCase().slice(0, 120) });
    catatLogin(request, { hasil: 'gagal', email, alasan: 'email atau kata sandi salah', role: 'admin platform' });
    return gagal('Email atau kata sandi tidak sesuai');
  }
  lupakanLoginGagal(request, email);
  const terbatas = akunTerbatas(admin);
  catatLogin(request, { hasil: 'berhasil', email, userId: (admin as any).user_id ?? null, nama: admin.name, role: terbatas ? labelPeranPlatform(admin).toLowerCase() : admin.peran === 'owner' ? 'owner platform' : 'super admin' });
  const sesi = buatSesiSuperAdmin(admin.id);
  const tujuan = admin.wajib_ganti_sandi ? '/admin/ganti-sandi' : terbatas ? terbatas.beranda : '/admin';
  return new Response(null, { status: 303, headers: { Location: tujuan, 'Set-Cookie': cookieSesiAdmin(sesi.token, sesi.expires, request) } });
};
