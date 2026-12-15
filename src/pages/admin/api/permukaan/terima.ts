import type { APIRoute } from 'astro';
import { terimaPindah } from '../../../../lib/permukaan';

/** Tukar token pindah menjadi sesi portal platform (cookie invoiceku_admin). Terbuka di middleware; token yang menjaganya. */
export const GET: APIRoute = ({ request, url }) => terimaPindah(request, url, 'admin');
