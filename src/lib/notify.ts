import './env';
import { listQueuedJobs, markJob } from './db';
import { money, dateId } from './format';
import { integrasiTerbuka } from './integrasi';

/**
 * Adaptor notifikasi WhatsApp & email.
 *
 * MODE SIMULASI ADALAH BAWAAN. Pesan dirender lengkap lalu dicatat ke log pengiriman
 * (tabel notification_jobs, terlihat di halaman Otomasi) dan ke konsol server, tetapi TIDAK
 * dikirim ke siapa pun. Pengiriman sungguhan hanya terjadi bila KEDUANYA terpenuhi:
 *   1. NOTIFY_MODE=live di .env, dan
 *   2. kredensial tersedia (token Fonnte perusahaan atau FONNTE_TOKEN; RESEND_API_KEY untuk email).
 * Tanpa salah satunya, salinan ini tidak akan pernah mengirim pesan ke nomor pelanggan.
 */
export const appUrl = () => (process.env.APP_URL || 'http://localhost:4321').replace(/\/$/, '');

export type WaProvider = 'fonnte' | 'mock';

/** Token Fonnte milik perusahaan (Pengaturan → Integrasi); kosong berarti pakai .env. */
const tokenPerusahaan = (org?: string | null) => (org ? integrasiTerbuka(org).fonnteToken : '');
const tokenWa = (org?: string | null) => tokenPerusahaan(org) || process.env.FONNTE_TOKEN || '';

export function waProvider(org?: string | null): WaProvider {
  return tokenWa(org) ? 'fonnte' : 'mock';
}

/** Kesiapan kanal notifikasi. `active` = benar-benar mengirim. */
export function notifySettings(org?: string | null) {
  const emailReady = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
  const provider = waProvider(org);
  const waReady = provider !== 'mock';
  const live = process.env.NOTIFY_MODE === 'live';
  return {
    mode: live ? 'live' : 'mock',
    email: { ready: emailReady, active: live && emailReady, provider: emailReady ? 'resend' : 'mock' },
    whatsapp: { ready: waReady, active: live && waReady, provider, sumber: tokenPerusahaan(org) ? 'perusahaan' as const : process.env.FONNTE_TOKEN ? 'server' as const : 'belum' as const },
  };
}

/**
 * Menormalkan nomor seluler Indonesia ke format 62xxxxxxxxx. Mengembalikan null bila
 * nomornya bukan nomor seluler (mis. telepon kantor 0274-…), supaya pekerjaan ditandai
 * "dilewati" dengan alasan jelas — bukan dikirim ke nomor asing.
 */
export function normalizePhone(raw: string): string | null {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return null;
  let msisdn = digits;
  if (msisdn.startsWith('620')) msisdn = `62${msisdn.slice(3)}`;
  else if (msisdn.startsWith('62')) msisdn = msisdn;
  else if (msisdn.startsWith('0')) msisdn = `62${msisdn.slice(1)}`;
  else if (msisdn.startsWith('8')) msisdn = `62${msisdn}`;
  else return null;
  if (!/^62[8]\d{8,12}$/.test(msisdn)) return null;
  return msisdn;
}

/**
 * Menyusun pesan invoice / pengingat untuk pelanggan. Pengirimnya adalah PERUSAHAAN penerbit
 * invoice. Tautan portal bertoken membuat pelanggan bisa melihat tagihannya tanpa akun.
 */
export function renderMessage(job: any) {
  const portal = `${appUrl()}/portal/${job.portal_token || ''}`;
  const reminder = job.type === 'reminder';
  const bisnis = job.org_name || 'kami';
  const subject = reminder ? `Pengingat pembayaran invoice ${job.invoice_number}` : `Invoice ${job.invoice_number} dari ${bisnis}`;
  const body = [
    `Halo ${job.customer_name},`,
    '',
    reminder
      ? `Kami mencatat invoice ${job.invoice_number} senilai ${money(job.balance)} masih menunggu pembayaran dengan jatuh tempo ${dateId(job.due_date)}.`
      : `Berikut invoice ${job.invoice_number} senilai ${money(job.total)} dengan jatuh tempo ${dateId(job.due_date)}.`,
    '',
    `Detail dan pembayaran: ${portal}`,
    '',
    'Terima kasih,',
    bisnis,
  ].join('\n');
  return { subject, body };
}

async function sendEmail(to: string, subject: string, body: string) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, text: body }),
  });
  if (!response.ok) throw new Error(`Penyedia email menolak permintaan (${response.status})`);
  return `Email terkirim ke ${to}`;
}

const fonnteUrl = () => process.env.FONNTE_API_URL || 'https://api.fonnte.com/send';

/**
 * Pengiriman lewat Fonnte. Fonnte tetap menjawab HTTP 200 ketika permintaan sebenarnya
 * ditolak; kegagalan ditandai `status: false` di body, jadi body ikut diperiksa.
 */
async function sendFonnte(target: string, body: string, token: string) {
  const response = await fetch(fonnteUrl(), {
    method: 'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, message: body, countryCode: '62' }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Gateway WhatsApp menolak permintaan (${response.status})`);
  let payload: any;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error('Jawaban gateway WhatsApp bukan JSON');
  }
  if (payload?.status === false) throw new Error(`Gateway WhatsApp gagal mengirim: ${payload.reason || payload.detail || 'tanpa alasan'}`);
  return `WhatsApp terkirim ke ${target}`;
}

const tidur = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Jeda antar pesan WhatsApp sungguhan, supaya nomor pengirim tidak diblokir. */
const waDelayMs = () => Number(process.env.FONNTE_DELAY_MS || 3000) || 3000;
const batchSize = () => Number(process.env.OUTBOX_BATCH_SIZE || 25) || 25;

/** Mencatat pesan simulasi ke log lokal (konsol server) selain ke tabel notification_jobs. */
function logSimulasi(channel: string, target: string, subject: string) {
  console.log(`[invoiceku] SIMULASI ${channel} → ${target} · ${subject} (tidak dikirim)`);
}

/**
 * Proses antrean milik satu perusahaan. Kegagalan dikembalikan ke antrean oleh markJob
 * dengan jeda bertahap, bukan langsung dianggap gagal permanen.
 */
export async function processQueue(org: string) {
  const jobs = listQueuedJobs(org).slice(0, batchSize());
  const summary = { sent: 0, mock: 0, skipped: 0, failed: 0, retry: 0 };
  const settings = notifySettings(org);
  let sudahKirimNyata = false;

  for (const job of jobs) {
    const target = job.channel === 'email' ? job.customer_email : job.customer_phone;
    if (!target) {
      markJob(job.id, 'skipped', `Pelanggan belum punya ${job.channel === 'email' ? 'email' : 'nomor WhatsApp'}`);
      summary.skipped++;
      continue;
    }
    if (job.channel === 'whatsapp' && !normalizePhone(target)) {
      markJob(job.id, 'skipped', `Nomor WhatsApp "${target}" bukan nomor seluler — perbaiki di data pelanggan`);
      summary.skipped++;
      continue;
    }
    const { subject, body } = renderMessage(job);
    const channel = job.channel === 'email' ? settings.email : settings.whatsapp;
    if (!channel.active) {
      logSimulasi(job.channel, target, subject);
      markJob(job.id, 'mock', `SIMULASI (tidak dikirim) → ${target} · ${subject}`);
      summary.mock++;
      continue;
    }
    if (sudahKirimNyata && job.channel === 'whatsapp') await tidur(waDelayMs());
    try {
      const detail = job.channel === 'email'
        ? await sendEmail(target, subject, body)
        : await sendFonnte(normalizePhone(target)!, body, tokenWa(org));
      markJob(job.id, 'sent', detail);
      summary.sent++;
    } catch (error) {
      const hasil = markJob(job.id, 'failed', error instanceof Error ? error.message : String(error));
      if (hasil === 'retry') summary.retry++;
      else summary.failed++;
    }
    sudahKirimNyata = true;
  }
  return summary;
}

/**
 * Pesan tes dari tombol "Kirim pesan tes" di Pengaturan → Integrasi. Mengikuti NOTIFY_MODE:
 * di mode simulasi tidak ada yang dikirim.
 */
export async function kirimTesWa(input: { nomor: string; bisnis: string; token?: string; orgId?: string | null }): Promise<{ ok: boolean; pesan: string }> {
  const target = normalizePhone(input.nomor);
  if (!target) return { ok: false, pesan: `Nomor "${input.nomor}" bukan nomor seluler yang valid` };
  const token = (input.token || '').trim() || tokenWa(input.orgId);
  if (process.env.NOTIFY_MODE !== 'live' || !token) {
    logSimulasi('whatsapp', target, 'pesan tes');
    return { ok: true, pesan: `SIMULASI (tidak dikirim) → ${target}` };
  }
  const pesan = [`Tes WhatsApp dari InvoiceKU untuk ${input.bisnis}.`, 'Kalau pesan ini sampai, WhatsApp perusahaan sudah tersambung.'].join('\n');
  try {
    return { ok: true, pesan: await sendFonnte(target, pesan, token) };
  } catch (error) {
    return { ok: false, pesan: error instanceof Error ? error.message : String(error) };
  }
}
