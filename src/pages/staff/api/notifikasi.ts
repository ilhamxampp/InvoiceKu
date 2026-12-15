import { aksiPortal, sukses } from '../../../lib/portal';
import { aturNotif } from '../../../lib/akunStaff';

/** Karyawan menyalakan / mematikan notifikasi WhatsApp miliknya. */
export const POST = aksiPortal('/sistem', ({ k, form }) => {
  aturNotif(k, form.getAll('absen').includes('yes'), form.getAll('persetujuan').includes('yes'));
  return sukses('/sistem', 'Pengaturan notifikasi disimpan');
});
