import type { APIRoute } from 'astro';

/**
 * Webhook payment gateway — DINONAKTIFKAN.
 *
 * Verifikasi signature Midtrans/Xendit/mock masih ada di `src/lib/gateway.ts`, tetapi tidak
 * ada lagi yang memanggilnya: integrasi gateway dicopot dan pembayaran masuk lewat transfer
 * bank yang dicatat manual. Endpoint menjawab 410 supaya provider yang masih mengirim
 * callback mendapat jawaban tegas, bukan 404 yang terbaca seperti salah alamat.
 *
 * Untuk menyalakannya kembali: pulihkan berkas ini dari riwayat git dan isi kredensial
 * provider di .env.
 */
export const POST: APIRoute = () =>
  new Response('Integrasi payment gateway tidak aktif pada instalasi ini.', {
    status: 410,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
