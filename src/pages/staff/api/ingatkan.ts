import { aksiSuper, sukses, jalurLokal } from '../../../lib/portal';
import { ingatkanAbsen, keteranganKirim } from '../../../lib/akunStaff';

/** Superuser mengingatkan karyawan yang belum absen lewat WhatsApp (maks sekali per jam). */
export const POST = aksiSuper('/absen?tab=tim', async ({ su, form }) => {
  const r = await ingatkanAbsen({ id: su.id }, su.org, String(form.get('id') || ''));
  return sukses(jalurLokal(form.get('kembali'), '/absen?tab=tim'), `${r.nama}: ${keteranganKirim(r, 'Pengingat')}`);
});
