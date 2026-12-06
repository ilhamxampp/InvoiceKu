import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { setBankAccountActive } from '../../../lib/db';
import { db } from '../../../lib/sqlite';
import { wajib } from '../../../lib/akses';

/** Menyalakan atau mematikan satu rekening tujuan transfer. */
export const POST: APIRoute = formHandler('/pengaturan', ({ user, form, params }) => {
  wajib(user, 'pengaturan.operasional');
  const id = String(params.id || '');
  // Rekening perusahaan lain: 403, bukan sekadar "tidak ditemukan".
  const pemilik = db.prepare('SELECT organization_id FROM bank_accounts WHERE id=?').get(id) as { organization_id: string } | undefined;
  if (pemilik && pemilik.organization_id !== user.organization_id) return new Response('Pengaturan hanya untuk perusahaan Anda sendiri', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const aktif = String(form.get('action') || '') === 'activate';
  const bank = setBankAccountActive(id, user.organization_id, aktif, user.id);
  return ok('/pengaturan', `Rekening ${bank.bank_name} ${bank.account_number} ${aktif ? 'diaktifkan' : 'dinonaktifkan'}`);
});
