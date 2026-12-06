import type { APIRoute } from 'astro';
import { currentUser, currentSessionId } from '../../../lib/auth';
import { getPaymentDetail } from '../../../lib/db';
import { cetakPdf, namaBerkas } from '../../../lib/pdf';

/**
 * Unduhan PDF kwitansi.
 *
 * Isinya dibuat dari halaman cetak yang sama dengan yang tampil di layar, jadi tidak ada
 * tata letak kedua yang harus dijaga agar tetap seragam.
 */
export const GET: APIRoute = async ({ request, params }) => {
  const user = currentUser(request);
  const sessionId = currentSessionId(request);
  if (!user || !sessionId) return new Response(null, { status: 303, headers: { Location: '/login' } });

  const detail = getPaymentDetail(params.id!, user.organization_id);
  if (!detail) return new Response('Pembayaran tidak ditemukan', { status: 404 });
  // Kwitansi hanya terbit untuk pembayaran yang sudah diverifikasi.
  if (detail.payment.status !== 'terverifikasi') return new Response('Kwitansi belum tersedia: pembayaran ini belum diverifikasi', { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

  try {
    const pdf = await cetakPdf(`/payments/${detail.payment.id}/cetak`, sessionId);
    return new Response(pdf, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${namaBerkas('Kwitansi', detail.payment.number)}"`,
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
