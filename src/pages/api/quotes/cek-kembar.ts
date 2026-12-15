import type { APIRoute } from 'astro';
import { currentUser } from '../../../lib/auth';
import { totalDokumen } from '../../../lib/db';
import { parseItems, parsePpn } from '../../../lib/validate';
import { penawaranKembar } from '../../../lib/dokumenHapus';

/**
 * Dipanggil form Buat penawaran sebelum menyimpan: adakah penawaran aktif dengan pelanggan,
 * tanggal terbit (hari ini), dan total yang sama? Jawab { nomor } (null bila tidak ada).
 * Isian yang belum lengkap cukup dijawab null — validasi sebenarnya tetap di /api/quotes.
 */
export const POST: APIRoute = async ({ request }) => {
  const user = currentUser(request);
  if (!user) return Response.json({ nomor: null }, { status: 401 });
  let nomor: string | null = null;
  try {
    const form = await request.formData();
    const customerId = String(form.get('customerId') || '').trim();
    if (customerId) nomor = penawaranKembar(user.organization_id, customerId, totalDokumen(parseItems(form), parsePpn(form)));
  } catch {
    nomor = null;
  }
  return Response.json({ nomor });
};
