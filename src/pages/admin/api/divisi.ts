import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform, aktorKaryawanPlatform, wajibUbahData } from '../../../lib/platform';
import { tambahDivisi, ubahDivisi, hapusDivisi, simpanKuotaCuti, ringkasKuota } from '../../../lib/divisi';
import { jalurLokal } from '../../../lib/portal';

/** Super admin (utama & super admin; bukan Owner — wajibUbahData): kelola divisi dan kuota cuti sebuah perusahaan. */
export const POST: APIRoute = aksiAdmin('/admin/divisi', ({ admin, form }) => {
  wajibUbahData(admin);
  const aktor = aktorKaryawanPlatform(admin, String(form.get('org') || ''));
  const org = aktor.organization_id;
  const kembali = jalurLokal(form.get('kembali'), `/admin/divisi?org=${org}`);
  const id = String(form.get('id') || '');
  const aksi = String(form.get('action') || '');
  let pesan: string;
  if (aksi === 'tambah') pesan = `Divisi ${tambahDivisi(aktor, org, form.get('nama')).nama} ditambahkan`;
  else if (aksi === 'ubah') pesan = `Divisi diganti nama menjadi ${ubahDivisi(aktor, org, id, form.get('nama')).nama}`;
  else if (aksi === 'hapus') pesan = `Divisi ${hapusDivisi(aktor, org, id).nama} dihapus`;
  else if (aksi === 'kuota') {
    const k = simpanKuotaCuti(aktor, org, (n) => form.get(n));
    pesan = `Kuota cuti disimpan: ${ringkasKuota(k)}`;
  }
  else throw new Error('Aksi tidak dikenal');
  auditPlatform(admin.id, `divisi.${aksi}`, org, { nama: aktor.namaPerusahaan });
  return keHalaman(kembali, pesan);
});
