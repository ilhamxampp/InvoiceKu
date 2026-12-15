import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform, aktorKaryawanPlatform, wajibUbahData } from '../../../lib/platform';
import { simpanTugas, batalkanTugas, hapusTugas, getTugas } from '../../../lib/tugas';
import { jalurLokal } from '../../../lib/portal';

/** Super admin: buat / ubah / batalkan / hapus tugas perusahaan mana pun. */
export const POST: APIRoute = aksiAdmin('/admin/tugas', ({ admin, form }) => {
  wajibUbahData(admin);
  const id = String(form.get('id') || '') || null;
  const lama = id ? getTugas(id) : null;
  if (id && !lama) throw new Error('Tugas tidak ditemukan');
  const aktor = aktorKaryawanPlatform(admin, lama?.organization_id || String(form.get('org') || ''));
  const org = aktor.organization_id;
  const kembali = jalurLokal(form.get('kembali'), `/admin/tugas?org=${org}`);
  const aksi = String(form.get('action') || '');
  let pesan: string;
  if (aksi === 'batal') pesan = `Tugas "${batalkanTugas(aktor, org, id!).judul}" dibatalkan`;
  else if (aksi === 'hapus') pesan = `Tugas "${hapusTugas(aktor, org, id!).judul}" dihapus`;
  else if (aksi === 'simpan') {
    const t = simpanTugas(aktor, org, id, {
      judul: form.get('judul'), deskripsi: form.get('deskripsi'), prioritas: form.get('prioritas'), deadline: form.get('deadline'),
      divisiId: form.get('divisiId'), karyawanId: form.get('karyawanId'), tiketId: form.has('tiketId') ? form.get('tiketId') : undefined,
    });
    pesan = `Tugas "${t.judul}" ${id ? 'diubah' : 'dibuat'}`;
  } else throw new Error('Aksi tidak dikenal');
  auditPlatform(admin.id, `tugas.${aksi}`, org, { nama: aktor.namaPerusahaan });
  return keHalaman(kembali, pesan);
});
