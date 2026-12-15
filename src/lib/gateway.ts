import './env';
import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Adaptor payment gateway. Tanpa kredensial, aplikasi berjalan dalam mode "mock":
 * checkout diselesaikan secara lokal dan tidak ada uang yang benar-benar berpindah.
 * Struktur di bawah sudah menyiapkan jalur Midtrans dan Xendit untuk diaktifkan nanti.
 */
export type Provider = 'mock' | 'midtrans' | 'xendit';

export function gatewaySettings() {
  const provider = (process.env.PAYMENT_PROVIDER || 'mock') as Provider;
  const configured =
    (provider === 'midtrans' && Boolean(process.env.MIDTRANS_SERVER_KEY)) ||
    (provider === 'xendit' && Boolean(process.env.XENDIT_CALLBACK_TOKEN));
  return { provider, configured, active: provider !== 'mock' && configured, webhookPath: '/api/webhooks/payment' };
}

const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

export type WebhookResult =
  | { ok: true; provider: Provider; invoiceRef: string; amount: number; reference: string; method: string }
  | { ok: false; status: number; error: string };

/**
 * Verifikasi keaslian webhook sebelum pembayaran dicatat.
 * Mode mock tetap memerlukan secret bersama agar endpoint tidak bisa dipakai
 * sembarang pihak untuk menandai invoice sebagai lunas.
 */
export function verifyWebhook(rawBody: string, headers: Headers): WebhookResult {
  const { provider } = gatewaySettings();
  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: 'Body harus berupa JSON yang valid' };
  }

  if (provider === 'midtrans') {
    const serverKey = process.env.MIDTRANS_SERVER_KEY;
    if (!serverKey) return { ok: false, status: 503, error: 'MIDTRANS_SERVER_KEY belum diatur' };
    const expected = createHash('sha512').update(`${payload.order_id}${payload.status_code}${payload.gross_amount}${serverKey}`).digest('hex');
    if (!payload.signature_key || !safeEqual(String(payload.signature_key), expected)) return { ok: false, status: 401, error: 'Signature Midtrans tidak cocok' };
    const settled = ['settlement', 'capture'].includes(String(payload.transaction_status));
    if (!settled) return { ok: false, status: 202, error: `Status ${payload.transaction_status} diabaikan` };
    return { ok: true, provider, invoiceRef: String(payload.order_id), amount: Math.round(Number(payload.gross_amount)), reference: String(payload.transaction_id || payload.order_id), method: 'midtrans' };
  }

  if (provider === 'xendit') {
    const token = process.env.XENDIT_CALLBACK_TOKEN;
    if (!token) return { ok: false, status: 503, error: 'XENDIT_CALLBACK_TOKEN belum diatur' };
    const sent = headers.get('x-callback-token') || '';
    if (!safeEqual(sent, token)) return { ok: false, status: 401, error: 'Callback token Xendit tidak cocok' };
    if (payload.status && String(payload.status).toUpperCase() !== 'PAID') return { ok: false, status: 202, error: `Status ${payload.status} diabaikan` };
    return { ok: true, provider, invoiceRef: String(payload.external_id), amount: Math.round(Number(payload.paid_amount ?? payload.amount)), reference: String(payload.id || payload.external_id), method: 'xendit' };
  }

  const secret = process.env.WEBHOOK_SECRET || '';
  if (!secret) return { ok: false, status: 503, error: 'WEBHOOK_SECRET belum diatur di environment' };
  if (!safeEqual(headers.get('x-webhook-secret') || '', secret)) return { ok: false, status: 401, error: 'Secret webhook tidak cocok' };
  if (!payload.invoiceId || !payload.amount) return { ok: false, status: 400, error: 'Payload invoiceId dan amount diperlukan' };
  return { ok: true, provider: 'mock', invoiceRef: String(payload.invoiceId), amount: Math.round(Number(payload.amount)), reference: String(payload.reference || `MOCK-${Date.now()}`), method: 'gateway_mock' };
}
