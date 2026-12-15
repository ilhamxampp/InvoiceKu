import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { currentUser } from '../../../../lib/auth';
import { setLifecycle } from '../../../../lib/db';
import { bolehHapusDokumen, jenisDokumenSah, JENIS_DOKUMEN } from '../../../../lib/dokumenHapus';

/**
 * Hapus (lunak) / pulihkan penawaran, invoice, atau kwitansi dari daftarnya.
 *   action=hapus | pulihkan
 * Hanya Pemilik, Super admin perusahaan, dan Admin perusahaan itu — peran lain 403 (dicek di
 * server sebelum apa pun). Dokumen perusahaan lain tidak ditemukan (setLifecycle menyaring org).
 * Kwitansi: menghapus = membatalkan pembayarannya; memulihkan = menerapkannya lagi (lib/db.ts).
 */
export const POST: APIRoute = async (ctx) => {
  const jenis = String(ctx.params.jenis || '');
  if (!jenisDokumenSah(jenis)) return new Response('Jenis dokumen tidak dikenal', { status: 404 });
  const user = currentUser(ctx.request);
  if (user && !bolehHapusDokumen(user)) {
    return new Response('Peran Anda tidak boleh menghapus atau memulihkan dokumen', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const daftar = JENIS_DOKUMEN[jenis].daftar;
  return formHandler(daftar, ({ user, form, params }) => {
    const aksi = String(form.get('action') || '');
    if (aksi !== 'hapus' && aksi !== 'pulihkan') throw new Error('Aksi tidak dikenal');
    const d = setLifecycle(jenis, String(params.id || ''), user.organization_id, aksi === 'hapus' ? 'delete' : 'restore', user.id);
    const kembali = aksi === 'pulihkan' ? daftar : `${daftar}`;
    return ok(kembali, aksi === 'hapus'
      ? `${JENIS_DOKUMEN[jenis].label} ${d.number} dihapus${jenis === 'payment' ? ' — pembayarannya dibatalkan, sisa tagihan invoice dikembalikan' : ''}. Bisa dipulihkan dari "Tampilkan yang dihapus".`
      : `${JENIS_DOKUMEN[jenis].label} ${d.number} dipulihkan${jenis === 'payment' ? ' — pembayarannya berlaku lagi' : ''}`);
  })(ctx as any);
};
