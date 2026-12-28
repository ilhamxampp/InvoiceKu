import type { APIRoute } from 'astro';
import { superAdminSaatIni } from '../../../../lib/adminAuth';
import { kirimTesWa } from '../../../../lib/notify';
import { bolehTesWa } from '../../../../lib/integrasi';
import { getOrganization } from '../../../../lib/db';

/** Tombol "Kirim pesan tes" di /admin/integrasi (super admin utama). */
export const POST: APIRoute = async ({ request }) => {
  const admin = superAdminSaatIni(request);
  if (!admin?.utama) return Response.json({ ok: false, pesan: 'Hanya super admin utama yang bisa mengatur integrasi' }, { status: 403 });
  if (!bolehTesWa(`sa:${admin.id}`)) return Response.json({ ok: false, pesan: 'Terlalu sering. Tunggu satu menit.' }, { status: 429 });
  const body = await request.json().catch(() => ({}));
  const org = getOrganization(String(body.orgId || ''));
  if (!org) return Response.json({ ok: false, pesan: 'Perusahaan tidak ditemukan' }, { status: 404 });
  return Response.json(await kirimTesWa({ nomor: String(body.nomor || ''), token: String(body.token || ''), orgId: org.id, bisnis: org.name, perangkat: body.perangkat === 1 || body.perangkat === 2 ? body.perangkat : null }));
};
