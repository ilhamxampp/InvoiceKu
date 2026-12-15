import type { APIRoute } from 'astro';

/**
 * Checkout portal pelanggan — DINONAKTIFKAN.
 *
 * Dulu endpoint ini mencatat pembayaran lewat payment gateway (mode mock langsung menandai
 * invoice lunas tanpa uang berpindah). Integrasi gateway dicopot atas permintaan pemilik
 * bisnis: pembayaran dilakukan dengan transfer bank manual, dan pelunasan dicatat oleh staf
 * setelah dana benar-benar diterima di rekening.
 *
 * Yang penting dari penolakan ini: tidak ada lagi jalan dari internet terbuka untuk
 * menandai sebuah invoice sebagai lunas. Endpoint dipertahankan (bukan dihapus) supaya
 * tautan lama yang masih beredar menjawab dengan alasan, bukan 404 yang membingungkan.
 */
export const POST: APIRoute = () =>
  new Response('Pembayaran online tidak tersedia. Silakan transfer ke rekening yang tercantum pada invoice.', {
    status: 410,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
