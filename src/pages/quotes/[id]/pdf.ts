import type { APIRoute } from 'astro';
import { currentUser, currentSessionId } from '../../../lib/auth';
import { getQuote } from '../../../lib/db';
import { cetakPdf, namaBerkas } from '../../../lib/pdf';

/**
 * Unduhan PDF penawaran.
 *
 * Isinya dibuat dari halaman cetak yang sama dengan yang tampil di layar, jadi tidak ada
 * tata letak kedua yang harus dijaga agar tetap seragam.
 */
export const GET: APIRoute = async ({ request, params, url }) => {
  const user = currentUser(request);
  const sessionId = currentSessionId(request);
  if (!user || !sessionId) return new Response(null, { status: 303, headers: { Location: '/login' } });

  const quote = getQuote(params.id!);
  if (!quote || quote.organization_id !== user.organization_id) return new Response('Penawaran tidak ditemukan', { status: 404 });
  const gaya = url.searchParams.get('gaya') === 'ringkas' ? 'ringkas' : 'surat';

  try {
    const pdf = await cetakPdf(`/quotes/${quote.id}/cetak?gaya=${gaya}`, sessionId);
    return new Response(pdf, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${namaBerkas('Penawaran', quote.number)}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    // Kegagalan di sini hampir selalu soal lingkungan (Chrome belum terpasang, memori
    // habis), bukan soal dokumennya. Pesan mentahnya lebih berguna daripada 500 kosong.
    return new Response(`Gagal membuat PDF: ${error instanceof Error ? error.message : String(error)}`, {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
};
