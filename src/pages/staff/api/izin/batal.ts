import { aksiPortal, sukses, jalurLokal } from '../../../../lib/portal';
import { batalkanIzin } from '../../../../lib/staff';

/** Karyawan membatalkan pengajuannya sendiri yang masih menunggu. */
export const POST = aksiPortal('/izin', ({ k, form }) => {
  batalkanIzin(k, String(form.get('id') || ''));
  return sukses(jalurLokal(form.get('kembali'), '/izin'), 'Pengajuan dibatalkan');
});
