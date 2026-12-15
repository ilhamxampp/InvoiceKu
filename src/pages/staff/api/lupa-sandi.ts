import type { APIRoute } from 'astro';
import { apiLupaSandi } from '../../../lib/lupaSandi';

/** Lupa kata sandi staff.invoiceku.test: email + No. HP → tulis kata sandi baru → dikirim ke WhatsApp. */
export const POST: APIRoute = apiLupaSandi({ jenis: 'akun', portal: 'staff', halaman: '/lupa-sandi', login: '/login' });
