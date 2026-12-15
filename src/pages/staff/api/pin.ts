import { aksiPortal, sukses } from '../../../lib/portal';
import { aturPin } from '../../../lib/akunStaff';

/** Karyawan mengatur / mengganti PIN verifikasi 6 digit (konfirmasi kata sandi). */
export const POST = aksiPortal('/profil#pin', ({ k, form }) => {
  const ada = Boolean(k.pin_hash);
  aturPin(k, form.get('sandi'), form.get('pin'), form.get('ulang'));
  return sukses('/profil', ada ? 'PIN verifikasi diganti' : 'PIN verifikasi diatur');
});
