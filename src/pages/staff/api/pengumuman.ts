import { aksiSuper, sukses } from '../../../lib/portal';
import { simpanPengumuman, hapusPengumuman } from '../../../lib/staff';

/** Superuser: simpan (buat/ubah) atau hapus pengumuman perusahaannya. */
export const POST = aksiSuper('/pengumuman', ({ su, form }) => {
  const id = String(form.get('id') || '') || null;
  if (String(form.get('action') || '') === 'hapus') {
    if (!id) throw new Error('Pengumuman tidak ditemukan');
    hapusPengumuman({ id: su.id }, su.org, id);
    return sukses('/pengumuman', 'Pengumuman dihapus');
  }
  simpanPengumuman({ id: su.id }, su.org, id, { judul: form.get('judul'), isi: form.get('isi'), tanggal: form.get('tanggal') });
  return sukses('/pengumuman', id ? 'Pengumuman diperbarui' : 'Pengumuman diterbitkan');
});
