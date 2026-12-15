import { aksiPortal, sukses } from '../../../lib/portal';
import { gantiSandiSaya } from '../../../lib/karyawan';

export const POST = aksiPortal('/profil', ({ k, p, form }) => {
  const t = (n: string) => String(form.get(n) || '');
  gantiSandiSaya(k, p.sesiId, t('lama'), t('baru'), t('ulang'));
  return sukses('/profil', 'Kata sandi diganti. Sesi di perangkat lain sudah ditutup.');
});
