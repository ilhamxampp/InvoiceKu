import type { APIRoute } from 'astro';
import { terimaPindah } from '../../../../lib/permukaan';

/** Tukar token pindah menjadi sesi staff.invoiceku.test. */
export const GET: APIRoute = ({ request, url }) => terimaPindah(request, url, 'staff');
