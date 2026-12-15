import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { createBankAccount } from '../../lib/db';
import { wajib } from '../../lib/akses';

/**
 * Mendaftarkan rekening bank tujuan transfer.
 *
 * Dipanggil dari dua tempat — Pengaturan (pengelolaan rekening) dan halaman Mutasi bank —
 * jadi tujuan kembalinya ikut dikirim bersama form. Nilainya dibatasi pada path internal
 * supaya tidak bisa dipakai mengarahkan pengguna ke situs lain.
 */
export const POST: APIRoute = formHandler('/pengaturan', ({ user, form }) => {
  wajib(user, 'pengaturan.operasional');
  const diminta = String(form.get('back') || '/pengaturan');
  const back = /^\/[^/\\]/.test(diminta) ? diminta : '/pengaturan';

  const bank = createBankAccount({
    organizationId: user.organization_id,
    bankName: String(form.get('bankName') || ''),
    accountNumber: String(form.get('accountNumber') || ''),
    accountHolder: String(form.get('accountHolder') || ''),
    mootaBankId: String(form.get('mootaBankId') || ''),
    actorId: user.id,
  });
  return ok(back, `Rekening ${bank.bank_name} ${bank.account_number} didaftarkan`);
});
