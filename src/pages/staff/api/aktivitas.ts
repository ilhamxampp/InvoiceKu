import { aksiPortal, sukses, jalurLokal } from '../../../lib/portal';
import { simpanAktivitas } from '../../../lib/staff';
import { ubahCatatanEntri, hapusEntri } from '../../../lib/bonusAktivitas';

/**
 * Aktivitas karyawan:
 *   (bawaan)        isi / ubah teks aktivitas satu tanggal; isi kosong = hapus
 *   catatan-tugas   catatan pada entri "dari tugas" (judul tugas tidak bisa diubah)
 *   hapus-tugas     hapus entri "dari tugas"
 * Hanya entri milik karyawan itu sendiri; bonus hari itu dihitung ulang di lib.
 */
export const POST = aksiPortal('/aktivitas', ({ k, form }) => {
  const action = String(form.get('action') || '');
  if (action === 'catatan-tugas') {
    const e = ubahCatatanEntri(k, String(form.get('id') || ''), form.get('catatan'));
    return sukses(jalurLokal(form.get('kembali'), `/aktivitas?tanggal=${e.tanggal}`), 'Catatan disimpan');
  }
  if (action === 'hapus-tugas') {
    const e = hapusEntri(k, String(form.get('id') || ''));
    return sukses(jalurLokal(form.get('kembali'), `/aktivitas?tanggal=${e.tanggal}`), 'Entri aktivitas dihapus');
  }
  const r = simpanAktivitas(k, form.get('tanggal'), form.get('isi'));
  return sukses(jalurLokal(form.get('kembali'), `/aktivitas?tanggal=${r.tanggal}`), r.dihapus ? 'Aktivitas dihapus' : r.baru ? 'Aktivitas disimpan' : 'Aktivitas diperbarui');
});
