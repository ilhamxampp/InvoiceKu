import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform, bolehUbahData } from '../../../lib/platform';
import { simpanPenyetuju, hapusPenyetuju } from '../../../lib/persetujuanCuti';
import { simpanAkses, hapusAkses } from '../../../lib/permukaan';

const tolak = (pesan: string) => new Response(pesan, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/**
 * Pengaturan /admin/akses.
 *   penyetuju.simpan / penyetuju.hapus  — super admin utama & super admin (Owner: 403)
 *   akses.simpan / akses.hapus          — HANYA super admin utama (menautkan akun ke portal
 *                                          platform sama dengan memberi jalan masuk /admin)
 */
export const POST: APIRoute = aksiAdmin('/admin/akses', ({ admin, form }) => {
  const aksi = String(form.get('action') || '');
  if (aksi.startsWith('akses.') && !admin.utama) return tolak('Akses permukaan hanya diubah super admin utama');
  if (!bolehUbahData(admin)) return tolak('Owner hanya bisa melihat pengaturan ini');
  if (aksi === 'penyetuju.simpan') {
    const r = simpanPenyetuju(`platform:${admin.id}`, { email: form.get('email'), org: form.get('org'), mode: form.get('mode') });
    auditPlatform(admin.id, 'penyetuju_cuti.simpan', r.org === '*' ? null : r.org, { nama: r.nama, mode: r.mode, org: r.org });
    return keHalaman('/admin/akses', `Penyetuju cuti ${r.nama} disimpan`);
  }
  if (aksi === 'penyetuju.hapus') {
    hapusPenyetuju(String(form.get('id') || ''));
    auditPlatform(admin.id, 'penyetuju_cuti.hapus', null, { id: String(form.get('id') || '') });
    return keHalaman('/admin/akses', 'Baris penyetuju dihapus');
  }
  if (aksi === 'akses.simpan') {
    const nama = simpanAkses(`platform:${admin.id}`, { email: form.get('email'), adminEmail: form.get('admin_email'), invoiceku: form.get('invoiceku'), staff: form.get('staff'), admin: form.get('admin') });
    auditPlatform(admin.id, 'akses_permukaan.simpan', null, { nama, invoiceku: !!form.get('invoiceku'), staff: !!form.get('staff'), admin: !!form.get('admin') });
    return keHalaman('/admin/akses', `Akses permukaan ${nama} disimpan`);
  }
  if (aksi === 'akses.hapus') {
    hapusAkses(String(form.get('user_id') || ''));
    auditPlatform(admin.id, 'akses_permukaan.hapus', null, { user_id: String(form.get('user_id') || '') });
    return keHalaman('/admin/akses', 'Akses permukaan dicabut');
  }
  throw new Error('Aksi tidak dikenal');
});
