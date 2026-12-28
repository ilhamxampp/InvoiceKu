import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../../lib/adminAuth';
import { setSuperAdminAktif, setPeranSuperAdmin, setHpSuperAdmin, setCakupanAkun, LABEL_PERAN_PLATFORM } from '../../../../lib/platform';

/** Ubah No. HP, peran (Owner / Super admin) atau aktif/nonaktif super admin lain — hanya super admin utama. */
export const POST: APIRoute = aksiAdmin('/admin/admins', ({ admin, form, params }) => {
  const aksi = String(form.get('action') || '');
  if (aksi === 'peran') {
    const t = setPeranSuperAdmin(admin, String(params.id), form.get('peran'));
    return keHalaman('/admin/admins', `Peran ${t.email} sekarang ${LABEL_PERAN_PLATFORM[t.peran]}`);
  }
  if (aksi === 'cakupan') {
    const r = setCakupanAkun(admin, String(params.id), form.getAll('org'));
    return keHalaman('/admin/admins', `Cakupan ${r.target.nama_pengguna || r.target.email}: ${r.jumlah} perusahaan${r.dicabut ? ` — ${r.dicabut} API key di luar cakupan dicabut` : ''}`);
  }
  if (aksi === 'hp') {
    const t = setHpSuperAdmin(admin, String(params.id), form.get('phone'));
    return keHalaman('/admin/admins', t.phone ? `No. HP ${t.email} disimpan` : `No. HP ${t.email} dikosongkan`);
  }
  if (aksi !== 'aktifkan' && aksi !== 'nonaktifkan') throw new Error('Aksi tidak dikenal');
  const target = setSuperAdminAktif(admin, String(params.id), aksi === 'aktifkan');
  return keHalaman('/admin/admins', `${target.email} ${aksi === 'aktifkan' ? 'diaktifkan' : 'dinonaktifkan'}`);
});
