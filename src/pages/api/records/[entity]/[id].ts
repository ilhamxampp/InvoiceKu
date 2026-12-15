import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { isLifecycleEntity, setLifecycle, LIFECYCLE_TITLE, type LifecycleAction } from '../../../../lib/db';
import { wajib, AksesDitolak } from '../../../../lib/akses';
import { bolehHapusDokumen } from '../../../../lib/dokumenHapus';

const VERB: Record<LifecycleAction, string> = {
  archive: 'diarsipkan',
  restore: 'dipulihkan',
  delete: 'dihapus',
};

/**
 * Hanya menerima path relatif dari aplikasi sendiri. Tanpa penyaring ini, nilai `back`
 * yang dikirim penyerang bisa memaksa redirect ke situs luar (open redirect).
 */
const safeBack = (value: string) => (/^\/[^/\\]/.test(value) ? value : '/arsip');

export const POST: APIRoute = formHandler('/arsip', ({ user, form, params }) => {
  const entity = String(params.entity || '');
  if (!isLifecycleEntity(entity)) throw new Error('Jenis data tidak dikenal');

  const action = String(form.get('action') || '') as LifecycleAction;
  if (!['archive', 'restore', 'delete'].includes(action)) throw new Error('Aksi tidak dikenal');

  const back = safeBack(String(form.get('back') || '/arsip'));
  // Menghapus pelanggan — walau hanya lunak — mengikuti hak hapus pelanggan.
  if (entity === 'customer' && action === 'delete') wajib(user, 'pelanggan.hapus');
  // Hapus / pulihkan penawaran, invoice, kwitansi: hanya Pemilik, Super admin perusahaan, Admin (sama dengan /api/dokumen).
  if ((entity === 'quote' || entity === 'invoice' || entity === 'payment') && (action === 'delete' || action === 'restore') && !bolehHapusDokumen(user)) {
    throw new AksesDitolak('Peran Anda tidak boleh menghapus atau memulihkan dokumen');
  }
  setLifecycle(entity, params.id!, user.organization_id, action, user.id);
  return ok(back, `${LIFECYCLE_TITLE[entity]} ${VERB[action]}`);
});
