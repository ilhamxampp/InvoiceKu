import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { setNotifMutasiWa } from '../../lib/db';
import { wajib } from '../../lib/akses';
import { normalizePhone } from '../../lib/notify';

/** Menyimpan nomor WhatsApp yang dikabari setiap ada uang masuk dari Moota. */
export const POST: APIRoute = formHandler('/mutasi', ({ user, form }) => {
  wajib(user, 'pengaturan.operasional');
  const nomor = String(form.get('nomor') || '');
  const salah = nomor.split(/[,;\n]/).map((n) => n.trim()).filter(Boolean).find((n) => !normalizePhone(n));
  if (salah) throw new Error(`Nomor WhatsApp "${salah}" tidak valid`);
  const org = setNotifMutasiWa(user.organization_id, nomor, user.id);
  return ok('/mutasi', org?.notif_mutasi_wa ? 'Nomor notifikasi uang masuk disimpan' : 'Notifikasi WhatsApp uang masuk dimatikan');
});
