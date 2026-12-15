import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { bolehLengkapi, simpanBertahap, KOLOM_DRAF } from '../../lib/pendaftaran';

/**
 * Melengkapi data perusahaan (/mulai) — bisa disimpan bertahap. Begitu isian wajib lengkap,
 * pendaftaran selesai dengan sendirinya. Hanya Super admin perusahaan, master utama, dan
 * pemilik (owner); peran lain ditolak di sini walau mengetik alamatnya langsung.
 */
export const POST: APIRoute = formHandler('/mulai', ({ user, form }) => {
  if (!bolehLengkapi(user)) return new Response('Hanya pemilik atau super admin yang bisa melengkapi data perusahaan', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const isian: Record<string, unknown> = {};
  for (const k of KOLOM_DRAF) if (form.has(k)) isian[k] = form.get(k);
  const r = simpanBertahap(user.organization_id, user.id, isian);
  if (r.selesai) return ok('/', `Selamat! ${r.org.name} siap dipakai.`);
  const langkah = String(form.get('langkah') || '');
  return ok(`/mulai${/^[123]$/.test(langkah) ? `?langkah=${langkah}` : ''}`, `Tersimpan. Masih perlu diisi: ${r.kurang.join(', ')}.`);
});
