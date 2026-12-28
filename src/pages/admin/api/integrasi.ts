import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform, aktorKaryawanPlatform } from '../../../lib/platform';
import { simpanIntegrasi, bacaIsianPerangkat } from '../../../lib/integrasi';
import { checkbox } from '../../../lib/validate';

/** Super admin UTAMA menyimpan integrasi WhatsApp/Moota sebuah perusahaan (middleware menjaga). */
export const POST: APIRoute = aksiAdmin('/admin/integrasi', ({ admin, form }) => {
  if (!admin.utama) throw new Error('Integrasi hanya diatur super admin utama');
  const aktor = aktorKaryawanPlatform(admin, String(form.get('org') || ''));
  const teks = (n: string) => String(form.get(n) || '');
  const hasil = simpanIntegrasi(aktor.organization_id, {
    fonnteToken: teks('fonnteToken'), mootaSecret: teks('mootaSecret'), mootaApiToken: teks('mootaApiToken'),
    ...bacaIsianPerangkat(form),
    hapusFonnte: checkbox(form, 'hapusFonnte'), hapusMoota: checkbox(form, 'hapusMoota'), hapusMootaApi: checkbox(form, 'hapusMootaApi'),
  }, aktor.id);
  if (hasil.berubah) auditPlatform(admin.id, 'integrasi.ubah', aktor.organization_id, { nama: aktor.namaPerusahaan });
  return keHalaman(`/admin/integrasi?org=${aktor.organization_id}`, hasil.berubah ? `Integrasi ${aktor.namaPerusahaan} disimpan` : 'Tidak ada yang diubah');
});
