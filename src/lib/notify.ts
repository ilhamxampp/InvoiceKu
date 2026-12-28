import './env';
import { getOrganization, listQueuedJobs, markJob } from './db';
import { money, dateId } from './format';
import { adaPerangkatWa, urutanPerangkat, alasanTanpaPerangkat, catatKirimWa, perangkatTerbuka } from './integrasi';
import { ambilTemplateWa, isiTemplateWa } from './waTemplate';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * GERBANG KIRIM (salinan demo). Satu-satunya jalan keluar ke Resend, Fonnte, atau gateway
 * WhatsApp ada di tiga fungsi send* di bawah, dan ketiganya memeriksa gerbang ini lebih dulu.
 * Tanpa NOTIFY_MODE=live tidak ada satu pun permintaan jaringan: pesan ditulis ke log lokal
 * (data/log-pesan.log, ikut .gitignore) dan dilaporkan sebagai simulasi. Ini berlaku juga
 * bila ada token Fonnte yang tersimpan di database — token saja tidak cukup untuk mengirim.
 */
export const kirimNyata = () => process.env.NOTIFY_MODE === 'live';
const logPesan = () => resolve(process.cwd(), process.env.LOG_PESAN_PATH || 'data/log-pesan.log');
function catatSimulasi(kanal: string, tujuan: string, isi: string) {
  try {
    const berkas = logPesan();
    mkdirSync(dirname(berkas), { recursive: true });
    appendFileSync(berkas, JSON.stringify({ waktu: new Date().toISOString(), kanal, tujuan, isi }) + '\n');
  } catch (error) {
    console.warn('[invoiceku] log pesan simulasi gagal ditulis:', error instanceof Error ? error.message : error);
  }
  return `SIMULASI (tidak dikirim, dicatat di log lokal) → ${tujuan}`;
}

/**
 * Adaptor notifikasi. Secara bawaan berjalan dalam mode "mock": pesan dirender lengkap
 * dan disimpan ke antrean/audit, tetapi TIDAK dikirim ke pihak mana pun.
 * Pengiriman nyata hanya terjadi bila NOTIFY_MODE=live sekaligus kredensial provider tersedia.
 */
export const appUrl = () => (process.env.APP_URL || 'http://localhost:4321').replace(/\/$/, '');

/**
 * Provider WhatsApp yang dipakai. Fonnte didahulukan bila tokennya ada; gateway HTTP
 * generik dipertahankan supaya pemasangan lama tidak rusak.
 */
export type WaProvider = 'fonnte' | 'http-gateway' | 'mock';

/**
 * Perusahaan punya WhatsApp sendiri bila setidaknya satu perangkat Fonnte-nya bertoken (v51: dua
 * perangkat, lihat integrasi.ts). Kosong berarti pakai .env server (bila diizinkan).
 */
const tokenPerusahaan = (org?: string | null) => adaPerangkatWa(org);

/**
 * Perusahaan hasil pendaftaran mandiri WAJIB memakai WhatsApp-nya sendiri: tanpa token Fonnte
 * miliknya, pesannya tidak dikirim sama sekali — tidak meminjam nomor server, supaya pelanggan
 * perusahaan itu tidak pernah menerima pesan dari nomor perusahaan lain. Perusahaan lama
 * (dibuat sebelum pendaftaran mandiri) tetap boleh memakai pengaturan server (.env).
 */
export function bolehWaServer(org?: string | null) {
  if (!org) return true;
  const o = getOrganization(org) as any;
  return !(o?.perlu_dilengkapi_at || o?.dilengkapi_at);
}
export const WA_BELUM_TERSAMBUNG = 'WhatsApp perusahaan belum disambungkan — hubungi super admin InvoiceKU untuk memasang token Fonnte';

export function waProvider(org?: string | null): WaProvider {
  if (tokenPerusahaan(org)) return 'fonnte';
  if (!bolehWaServer(org)) return 'mock';
  if (process.env.FONNTE_TOKEN) return 'fonnte';
  if (process.env.WHATSAPP_API_URL && process.env.WHATSAPP_API_TOKEN) return 'http-gateway';
  return 'mock';
}

/**
 * Kesiapan kanal notifikasi. Dengan `org`, WhatsApp memakai token Fonnte perusahaan itu
 * bila ada (sumber 'perusahaan'); tanpa itu, pengaturan server (.env) seperti sebelumnya.
 */
export function notifySettings(org?: string | null) {
  const emailReady = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
  const provider = waProvider(org);
  const waReady = provider !== 'mock';
  const live = process.env.NOTIFY_MODE === 'live';
  return {
    mode: live ? 'live' : 'mock',
    email: { ready: emailReady, active: live && emailReady, provider: emailReady ? 'resend' : 'mock' },
    whatsapp: { ready: waReady, active: live && waReady, provider, sumber: tokenPerusahaan(org) ? 'perusahaan' as const : bolehWaServer(org) ? 'server' as const : 'belum' as const },
  };
}

/**
 * Menormalkan nomor Indonesia ke format yang diterima Fonnte: 62 tanpa tanda plus.
 *
 *   0000-0000-0000  → 0000000000000
 *   +00 000 0000…   → 0000000000000
 *   000 0000 0000   → 0000000000000
 *
 * Mengembalikan null bila nomornya tidak masuk akal, supaya pekerjaan ditandai
 * "dilewati" dengan alasan jelas — bukan dikirim ke nomor asing.
 */
export function normalizePhone(raw: string): string | null {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return null;

  let msisdn = digits;
  if (msisdn.startsWith('620')) msisdn = `62${msisdn.slice(3)}`;      // 62 + 0812…
  else if (msisdn.startsWith('62')) msisdn = msisdn;
  else if (msisdn.startsWith('0')) msisdn = `62${msisdn.slice(1)}`;
  else if (msisdn.startsWith('8')) msisdn = `62${msisdn}`;
  else return null;

  // Nomor seluler Indonesia: 62 + 9 sampai 13 digit.
  if (!/^62[8]\d{8,12}$/.test(msisdn)) return null;
  return msisdn;
}

/**
 * Menyusun pesan email/WhatsApp untuk pelanggan.
 *
 * Pengirimnya adalah BISNIS penerbit invoice, bukan nama aplikasi. Pelanggan menerima
 * tagihan dari "Toko Maju Jaya", bukan dari perangkat lunak yang kebetulan dipakai
 * untuk menerbitkannya — apalagi sejak satu akun bisa memegang beberapa bisnis.
 */
export function renderMessage(job: any, org?: string) {
  const portal = `${appUrl()}/portal/${job.portal_token || ''}`;
  // Invoice berulang lewat WhatsApp: isi dari template WA otomatis perusahaan (diatur Owner).
  if (job.type === 'berulang' && job.channel === 'whatsapp' && org) {
    const t = ambilTemplateWa(org, 'invoice_berulang');
    const body = isiTemplateWa(t.isi, {
      pelanggan: job.customer_name, nomor: job.invoice_number, total: money(job.total), jatuh_tempo: dateId(job.due_date),
      tautan: portal, perusahaan: job.org_name || 'kami',
    }).trim();
    return { subject: `Invoice ${job.invoice_number} dari ${job.org_name || 'kami'}`, body };
  }
  const reminder = job.type === 'reminder';
  const bisnis = job.org_name || 'kami';
  const subject = reminder
    ? `Pengingat pembayaran invoice ${job.invoice_number}`
    : `Invoice ${job.invoice_number} dari ${bisnis}`;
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
  if (!kirimNyata()) return catatSimulasi('email', to, `${subject}\n\n${body}`);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, text: body }),
  });
  if (!response.ok) throw new Error(`Resend menolak permintaan (${response.status})`);
  return `Email terkirim ke ${to}`;
}

const fonnteUrl = () => process.env.FONNTE_API_URL || 'https://api.fonnte.com/send';

/**
 * Pengiriman lewat Fonnte.
 *
 * Dua hal yang berbeda dari gateway pada umumnya:
 * 1. Header Authorization berisi token POLOS — tanpa awalan "Bearer".
 * 2. Fonnte tetap menjawab HTTP 200 ketika permintaan sebenarnya ditolak (device tidak
 *    terhubung, nomor tidak valid, kuota habis); kegagalan ditandai `status: false` di
 *    dalam body. Memeriksa response.ok saja akan membuat pesan yang tidak pernah sampai
 *    tercatat sebagai "terkirim".
 */
async function sendFonnte(target: string, body: string, token: string) {
  if (!kirimNyata()) return catatSimulasi('whatsapp-fonnte', target, body);
  const response = await fetch(fonnteUrl(), {
    method: 'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, message: body, countryCode: '62' }),
  });

  const text = await response.text();
  if (!response.ok) throw new Error(`Fonnte menolak permintaan (${response.status}) ${text.slice(0, 160)}`);

  let payload: any;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`Jawaban Fonnte bukan JSON: ${text.slice(0, 160)}`);
  }
  if (payload?.status === false) {
    throw new Error(`Fonnte gagal mengirim: ${payload.reason || payload.detail || text.slice(0, 160)}`);
  }
  const id = Array.isArray(payload?.id) ? payload.id[0] : payload?.id;
  return `WhatsApp terkirim ke ${target} via Fonnte${id ? ` (id ${id})` : ''}`;
}

/** Gateway HTTP generik berformat WhatsApp Cloud API. Dipertahankan untuk pemasangan lama. */
async function sendGatewayLama(to: string, body: string) {
  if (!kirimNyata()) return catatSimulasi('whatsapp-gateway', to, body);
  const response = await fetch(process.env.WHATSAPP_API_URL!, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to, type: 'text', text: { body } }),
  });
  if (!response.ok) throw new Error(`Gateway WhatsApp menolak permintaan (${response.status})`);
  return `WhatsApp terkirim ke ${to}`;
}

/**
 * Kirim lewat perangkat Fonnte perusahaan sesuai strateginya (Utama + Cadangan / Bergantian).
 * Perangkat yang gagal dilewati ke perangkat berikutnya; setiap percobaan dicatat di wa_kirim_log
 * (perangkat mana, berhasil/gagal). Hasil berhasil menyebut perangkat yang akhirnya mengirim.
 */
async function sendLewatPerangkat(org: string, target: string, body: string) {
  const daftar = urutanPerangkat(org);
  if (!daftar.length) {
    const alasan = alasanTanpaPerangkat(org);
    catatKirimWa(org, null, target, 'gagal', alasan);
    throw new Error(alasan);
  }
  const galat: string[] = [];
  for (const p of daftar) {
    const label = `Perangkat ${p.urutan}${p.nama ? ` (${p.nama})` : ''}`;
    try {
      const hasil = await sendFonnte(target, body, p.token);
      catatKirimWa(org, p, target, 'terkirim', galat.length ? `cadangan setelah: ${galat.join(' · ')}` : null);
      return `${hasil} · ${label}${galat.length ? ` — setelah ${galat.join(' · ')}` : ''}`;
    } catch (error) {
      const pesan = error instanceof Error ? error.message : String(error);
      catatKirimWa(org, p, target, 'gagal', pesan);
      galat.push(`${label} gagal: ${pesan}`);
    }
  }
  throw new Error(galat.join(' · '));
}

/** Dengan `org`, dikirim dari perangkat Fonnte milik perusahaan itu bila sudah dipasang. */
async function sendWhatsApp(to: string, body: string, org?: string | null) {
  const target = normalizePhone(to);
  if (!target) throw new Error(`Nomor WhatsApp "${to}" tidak valid`);
  if (org && tokenPerusahaan(org)) return sendLewatPerangkat(org, target, body);
  if (!bolehWaServer(org)) throw new Error(WA_BELUM_TERSAMBUNG);
  return waProvider() === 'fonnte' ? sendFonnte(target, body, process.env.FONNTE_TOKEN!) : sendGatewayLama(target, body);
}

const tidur = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Jeda antar pesan WhatsApp sungguhan. Mengirim beruntun tanpa jeda adalah cara tercepat
 * membuat nomor pengirim diblokir, jadi nilainya tidak diturunkan tanpa alasan.
 * Dalam mode simulasi jeda tidak dipakai — tidak ada yang benar-benar dikirim.
 */
const waDelayMs = () => Number(process.env.FONNTE_DELAY_MS || 3000) || 3000;

/** Batas pesan yang diproses dalam satu putaran, supaya satu permintaan tidak menggantung. */
const batchSize = () => Number(process.env.OUTBOX_BATCH_SIZE || 25) || 25;

/**
 * Proses antrean milik satu organisasi. Hanya pekerjaan yang sudah lewat jeda percobaan
 * ulangnya yang diambil; kegagalan dikembalikan ke antrean oleh markJob dengan backoff,
 * bukan langsung dianggap gagal permanen.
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
    // Nomor yang tidak valid tidak akan menjadi valid pada percobaan kelima. Lewati
    // sekarang dengan alasan yang jelas alih-alih membakar jatah percobaan ulang.
    if (job.channel === 'whatsapp' && !normalizePhone(target)) {
      markJob(job.id, 'skipped', `Nomor WhatsApp "${target}" tidak valid — perbaiki di data pelanggan`);
      summary.skipped++;
      continue;
    }
    if (job.channel === 'whatsapp' && settings.whatsapp.sumber === 'belum') {
      markJob(job.id, 'skipped', WA_BELUM_TERSAMBUNG);
      summary.skipped++;
      continue;
    }
    const { subject, body } = renderMessage(job, org);
    const channel = job.channel === 'email' ? settings.email : settings.whatsapp;
    if (!channel.active) {
      // Salinan demo: pesan yang tidak dikirim tetap dicatat utuh di log lokal (LOG_PESAN_PATH).
      catatSimulasi(job.channel, target, `${subject}

${body}`);
      markJob(job.id, 'mock', `SIMULASI (tidak dikirim) → ${target} · ${subject}`);
      summary.mock++;
      continue;
    }

    // Jeda hanya di antara dua pengiriman nyata, bukan sebelum yang pertama.
    if (sudahKirimNyata && job.channel === 'whatsapp') await tidur(waDelayMs());

    try {
      const detail = job.channel === 'email' ? await sendEmail(target, subject, body) : await sendWhatsApp(target, body, org);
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
 * Kabar WhatsApp ke pemilik bisnis saat ada uang masuk di rekening yang dipantau Moota.
 *
 * Dikirim langsung, bukan lewat antrean notification_jobs: antrean itu milik pesan ke
 * PELANGGAN dan setiap barisnya terikat ke satu invoice. Kabar ini untuk orang dalam dan
 * tidak terkait invoice mana pun. Mengikuti NOTIFY_MODE yang sama — di mode simulasi
 * pesannya hanya dicatat, tidak dikirim.
 */
export async function kabarUangMasuk(input: {
  nomor: string;
  bisnis: string;
  nominal: number;
  rekening?: string | null;
  keterangan?: string | null;
  waktu?: string | null;
  saldo?: number | null;
  /** Perusahaan penerima mutasi: kabar dikirim dari WhatsApp perusahaan itu bila diatur. */
  orgId?: string | null;
}): Promise<string> {
  const tujuan = input.nomor.split(',').map((n) => n.trim()).filter(Boolean);
  if (!tujuan.length) return 'Tidak dikirim: nomor WhatsApp notifikasi belum diisi';
  const pesan = [
    `Uang masuk ${money(input.nominal)}`,
    input.rekening ? `Rekening: ${input.rekening}` : null,
    input.keterangan ? `Keterangan: ${input.keterangan}` : null,
    input.waktu ? `Waktu: ${input.waktu}` : null,
    '',
    `Lihat mutasi: ${appUrl()}/mutasi`,
    `— ${input.bisnis}`,
    ...(input.saldo !== null && input.saldo !== undefined ? ['', `Saldo terakhir: ${money(input.saldo)}`] : []),
  ].filter((baris) => baris !== null).join('\n');

  const wa = notifySettings(input.orgId).whatsapp;
  if (wa.sumber === 'belum') return `Tidak dikirim: ${WA_BELUM_TERSAMBUNG}`;
  const hasil: string[] = [];
  for (const [i, nomor] of tujuan.entries()) {
    const target = normalizePhone(nomor);
    if (!target) { hasil.push(`Nomor "${nomor}" tidak valid`); continue; }
    if (!wa.active) { hasil.push(`SIMULASI (tidak dikirim) → ${target}`); continue; }
    if (i > 0) await tidur(waDelayMs());
    try {
      hasil.push(await sendWhatsApp(nomor, pesan, input.orgId));
    } catch (error) {
      hasil.push(`Gagal ke ${nomor}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return hasil.join(' · ');
}

/**
 * Pesan tes dari tombol "Kirim pesan tes" di pengaturan Integrasi.
 *
 * Dengan `token` (belum disimpan) tes memakai token itu; tanpa itu memakai token yang
 * tersimpan untuk perusahaan, lalu .env. Mengikuti NOTIFY_MODE: di mode simulasi tidak ada
 * yang dikirim, supaya tes di server uji tidak pernah mengirim WhatsApp sungguhan.
 */
export async function kirimTesWa(input: { nomor: string; bisnis: string; token?: string; orgId?: string | null; perangkat?: 1 | 2 | null }): Promise<{ ok: boolean; pesan: string }> {
  const target = normalizePhone(input.nomor);
  if (!target) return { ok: false, pesan: `Nomor "${input.nomor}" tidak valid` };
  // Tes per perangkat (v51): token yang diketik di kartu itu, atau token tersimpan perangkat itu SAJA —
  // tidak jatuh ke perangkat lain, supaya hasil tes benar-benar menunjukkan perangkat yang dites.
  const p = input.perangkat && input.orgId ? perangkatTerbuka(input.orgId).find((x) => x.urutan === input.perangkat) ?? null : null;
  const label = input.perangkat ? `Perangkat ${input.perangkat}${p?.nama ? ` (${p.nama})` : ''}` : '';
  const token = (input.token || '').trim()
    || (input.perangkat ? p?.token || '' : '')
    || (!input.perangkat ? (input.orgId ? perangkatTerbuka(input.orgId).find((x) => x.token)?.token || '' : '') || (bolehWaServer(input.orgId) && waProvider() === 'fonnte' ? process.env.FONNTE_TOKEN || '' : '') : '');
  if (!token) return { ok: false, pesan: `${label ? `${label}: ` : ''}Token Fonnte belum diisi` };
  if (process.env.NOTIFY_MODE !== 'live') return { ok: true, pesan: `SIMULASI (tidak dikirim) → ${target}${label ? ` · ${label}` : ''}` };
  const pesan = [`Tes WhatsApp dari InvoiceKU untuk ${input.bisnis}${label ? ` (${label})` : ''}.`, 'Kalau pesan ini sampai, WhatsApp perusahaan sudah tersambung.'].join('\n');
  try {
    const hasil = await sendFonnte(target, pesan, token);
    if (input.orgId && input.perangkat) catatKirimWa(input.orgId, { urutan: input.perangkat, nama: p?.nama ?? null }, target, 'terkirim', 'pesan tes');
    return { ok: true, pesan: `${hasil}${label ? ` · ${label}` : ''}` };
  } catch (error) {
    const alasan = error instanceof Error ? error.message : String(error);
    if (input.orgId && input.perangkat) catatKirimWa(input.orgId, { urutan: input.perangkat, nama: p?.nama ?? null }, target, 'gagal', `pesan tes: ${alasan}`);
    return { ok: false, pesan: `${label ? `${label}: ` : ''}${alasan}` };
  }
}

/**
 * Info login untuk admin master perusahaan baru, dikirim lewat WhatsApp SERVER (perusahaan
 * barunya belum punya WhatsApp sendiri). Mengikuti NOTIFY_MODE: di mode simulasi hanya
 * dicatat. Kata sandi ikut dikirim atas permintaan pengelola platform — pesannya
 * menyarankan penerima menggantinya di menu Profil.
 */
export async function kirimInfoLogin(input: { nomor: string; nama: string; email: string; password: string }): Promise<{ ok: boolean; pesan: string }> {
  const target = normalizePhone(input.nomor);
  if (!target) return { ok: false, pesan: `Nomor "${input.nomor}" tidak valid` };
  const wa = notifySettings().whatsapp;
  if (!wa.active) return { ok: true, pesan: `SIMULASI (tidak dikirim) → ${target}` };
  const pesan = [
    `Halo ${input.nama}, akun InvoiceKU untuk perusahaan Anda sudah dibuat.`,
    '',
    `Masuk di: ${appUrl()}/login`,
    `Email: ${input.email}`,
    `Kata sandi: ${input.password}`,
    '',
    'Setelah masuk, lengkapi data perusahaan Anda (nama, kop, penomoran, rekening, dan bila ada WhatsApp & Moota).',
    'Demi keamanan, ganti kata sandi di menu Profil dan hapus pesan ini.',
  ].join('\n');
  try {
    return { ok: true, pesan: await sendWhatsApp(target, pesan) };
  } catch (error) {
    return { ok: false, pesan: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Pesan WhatsApp langsung (bukan antrean invoice) atas nama perusahaan `org`: info login
 * karyawan, kata sandi baru, pengingat absen, kabar persetujuan. Memakai WhatsApp perusahaan
 * itu (token Fonnte miliknya, atau server bila diizinkan — lihat bolehWaServer). Mengikuti
 * NOTIFY_MODE: di mode simulasi tidak ada yang dikirim. Tidak pernah melempar galat.
 */
export async function kirimWaOrg(org: string, nomor: string | null | undefined, pesan: string): Promise<{ ok: boolean; terkirim: boolean; pesan: string }> {
  const target = normalizePhone(String(nomor || ''));
  if (!target) return { ok: false, terkirim: false, pesan: 'No. HP tidak valid' };
  const wa = notifySettings(org).whatsapp;
  if (!wa.ready) return { ok: false, terkirim: false, pesan: 'WhatsApp perusahaan belum tersambung' };
  if (!wa.active) return { ok: true, terkirim: false, pesan: `SIMULASI (tidak dikirim) → ${target}` };
  try {
    return { ok: true, terkirim: true, pesan: await sendWhatsApp(target, pesan, org) };
  } catch (error) {
    return { ok: false, terkirim: false, pesan: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Pesan WhatsApp langsung lewat WhatsApp SERVER (Fonnte dari /admin/integrasi atau .env) —
 * untuk akun yang tidak terikat satu perusahaan (super admin) atau sebagai cadangan bila
 * WhatsApp perusahaan belum tersambung. Mengikuti NOTIFY_MODE; tidak pernah melempar galat.
 */
export async function kirimWaServer(nomor: string | null | undefined, pesan: string): Promise<{ ok: boolean; terkirim: boolean; pesan: string }> {
  const target = normalizePhone(String(nomor || ''));
  if (!target) return { ok: false, terkirim: false, pesan: 'No. HP tidak valid' };
  const wa = notifySettings().whatsapp;
  if (process.env.NOTIFY_MODE !== 'live') return { ok: true, terkirim: false, pesan: `SIMULASI (tidak dikirim) → ${target}` };
  if (!wa.ready) return { ok: false, terkirim: false, pesan: 'WhatsApp server belum tersambung' };
  try {
    return { ok: true, terkirim: true, pesan: await sendWhatsApp(target, pesan) };
  } catch (error) {
    return { ok: false, terkirim: false, pesan: error instanceof Error ? error.message : String(error) };
  }
}
