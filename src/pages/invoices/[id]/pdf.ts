import type { APIRoute } from 'astro';
import { currentUser, currentSessionId } from '../../../lib/auth';
import { getInvoice } from '../../../lib/db';
import { cetakPdf, namaBerkas } from '../../../lib/pdf';

/**
 * Unduhan PDF invoice.
 *
 * Isinya dibuat dari halaman cetak yang sama dengan yang tampil di layar, jadi tidak ada
 * tata letak kedua yang harus dijaga agar tetap seragam.
 */
export const GET: APIRoute = async ({ request, params }) => {
  const user = currentUser(request);
  const sessionId = currentSessionId(request);
  if (!user || !sessionId) return new Response(null, { status: 303, headers: { Location: '/login' } });

  const invoice = getInvoice(params.id!);
  if (!invoice || invoice.organization_id !== user.organization_id) return new Response('Invoice tidak ditemukan', { status: 404 });

  try {
    const pdf = await cetakPdf(`/invoices/${invoice.id}/cetak`, sessionId);
    return new Response(pdf, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${namaBerkas('Invoice', invoice.number)}"`,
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
