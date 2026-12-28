import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { setBankAccountActive } from '../../../lib/db';
import { db } from '../../../lib/sqlite';
import { boleh, LABEL_PERAN } from '../../../lib/akses';
import { ubahRekening } from '../../../lib/rekening';

import { mintaJson } from '../../../lib/formPintar';

/** 403. Dialog (form pintar) menerima JSON {ok:false,pesan} supaya pesannya bisa ditampilkan rapi. */
const tolak = (request: Request, pesan: string) => mintaJson(request)
  ? Response.json({ ok: false, pesan }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  : new Response(pesan, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/**
 * Satu rekening tujuan transfer:
 *   action=activate | pause  menyalakan / mematikan
 *   action=ubah              mengubah nama bank, nomor, atas nama (v53; lihat lib/rekening.ts) —
 *                            wajib konfirmasi=1 dan terapkan=semua|baru dari dialog konfirmasi.
 * Hanya Super admin perusahaan & Pemilik (izin pengaturan.operasional). Peran lain dan rekening
 * perusahaan lain: 403 langsung (bukan redirect), dicek sebelum isian dibaca.
 */
export const POST: APIRoute = formHandler('/pengaturan', ({ user, form, params, request }) => {
  if (!boleh(user, 'pengaturan.operasional')) return tolak(request, 'Hanya Super admin perusahaan dan Pemilik yang boleh mengubah rekening');
  const id = String(params.id || '');
  const pemilik = db.prepare('SELECT organization_id FROM bank_accounts WHERE id=?').get(id) as { organization_id: string } | undefined;
  if (pemilik && pemilik.organization_id !== user.organization_id) return tolak(request, 'Pengaturan hanya untuk perusahaan Anda sendiri');
  // Aksi WAJIB disebut: permintaan tanpa action tidak boleh diam-diam menonaktifkan rekening.
  const aksi = String(form.get('action') || '');
  if (aksi === 'ubah') {
    if (form.get('konfirmasi') !== '1') throw new Error('Perubahan rekening harus dikonfirmasi lewat dialog konfirmasi');
    const h = ubahRekening({
      id, org: user.organization_id,
      aktor: { id: user.id, nama: user.name, peran: user.is_master_utama ? 'Master utama' : LABEL_PERAN[user.role] ?? user.role, sumber: 'pengaturan' },
      bankName: form.get('bankName'), accountNumber: form.get('accountNumber'), accountHolder: form.get('accountHolder'),
      terapkan: form.get('terapkan'), keterangan: form.get('keterangan'),
    });
    const ke = h.terapkan === 'semua' ? `diterapkan ke ${h.jumlah} invoice (lama & baru)` : 'hanya untuk invoice baru; invoice lama tetap memakai nilai lama';
    return ok('/pengaturan', `Rekening ${h.rekening.bank_name} diubah — ${ke}`);
  }
  if (aksi !== 'activate' && aksi !== 'pause') throw new Error('Aksi rekening tidak dikenal');
  const aktif = aksi === 'activate';
  const bank = setBankAccountActive(id, user.organization_id, aktif, user.id);
  return ok('/pengaturan', `Rekening ${bank.bank_name} ${bank.account_number} ${aktif ? 'diaktifkan' : 'dinonaktifkan'}`);
});
