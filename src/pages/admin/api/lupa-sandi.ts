import type { APIRoute } from 'astro';
import { apiLupaSandi } from '../../../lib/lupaSandi';

/** Lupa kata sandi dashboard admin: email + No. HP → tulis kata sandi baru → dikirim ke WhatsApp. */
export const POST: APIRoute = apiLupaSandi({ jenis: 'admin', portal: 'admin', halaman: '/admin/lupa-sandi', login: '/admin/login' });
