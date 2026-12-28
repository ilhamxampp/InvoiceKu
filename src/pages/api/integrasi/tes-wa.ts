import type { APIRoute } from 'astro';
import { currentUser } from '../../../lib/auth';
import { boleh } from '../../../lib/akses';
import { kirimTesWa } from '../../../lib/notify';
import { bolehTesWa } from '../../../lib/integrasi';
import { getOrganization } from '../../../lib/db';

/** Tombol "Kirim pesan tes" di Pengaturan → Integrasi (admin master perusahaan). */
export const POST: APIRoute = async ({ request }) => {
  const user = currentUser(request);
  if (!user) return Response.json({ ok: false, pesan: 'Sesi berakhir, silakan masuk lagi' }, { status: 401 });
  if (!boleh(user, 'integrasi.kelola')) return Response.json({ ok: false, pesan: 'Integrasi diatur super admin utama InvoiceKU' }, { status: 403 });
  if (!bolehTesWa(`usr:${user.id}`)) return Response.json({ ok: false, pesan: 'Terlalu sering. Tunggu satu menit.' }, { status: 429 });
  const body = await request.json().catch(() => ({}));
  const hasil = await kirimTesWa({
    nomor: String(body.nomor || ''),
    token: String(body.token || ''),
    orgId: user.organization_id,
    perangkat: body.perangkat === 1 || body.perangkat === 2 ? body.perangkat : null,
    bisnis: getOrganization(user.organization_id)?.name || 'perusahaan',
  });
  return Response.json(hasil);
};
