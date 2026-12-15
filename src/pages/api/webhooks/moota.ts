import type { APIRoute } from 'astro';
import { verifyMootaWebhook, tolakIpAsing, mootaEnabled } from '../../../lib/moota';
import { catatNotifMutasi, findOrganizationForMutation, getOrganization, ingestMutation } from '../../../lib/db';
import { kabarUangMasuk } from '../../../lib/notify';

/**
 * Webhook mutasi bank dari Moota — hanya MENCATAT, tidak pernah melunasi invoice.
 *
 * 1. Signature diverifikasi dari BODY MENTAH sebelum apa pun dipercaya.
 * 2. Setiap mutasi disimpan (masuk maupun keluar) beserta payload mentahnya.
 * 3. Idempoten — Moota mengirim ulang webhook yang gagal, dan kiriman ulang itu tidak
 *    boleh tercatat atau dikabarkan dua kali.
 * 4. Uang masuk dikabarkan lewat WhatsApp ke nomor yang diatur di halaman Mutasi bank.
 *    Pengirimannya tidak ditunggu, supaya Moota langsung mendapat jawaban.
 */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  // MOOTA_ENABLED adalah sakelar yang sebenarnya: selama bukan "true", semua kiriman ditolak.
  if (!mootaEnabled()) {
    return Response.json({ error: 'Integrasi Moota tidak aktif pada instalasi ini' }, { status: 503 });
  }

  // Saring IP lebih dulu supaya pengirim asing tidak sempat membuat kerja apa pun.
  const asing = tolakIpAsing(request.headers, clientAddress);
  if (asing) return Response.json({ error: asing }, { status: 403 });

  const raw = await request.text();
  const hasil = verifyMootaWebhook(raw, request.headers);
  if (!hasil.ok) {
    return Response.json({ error: hasil.error }, { status: hasil.status });
  }

  const rekap = { masuk: 0, keluar: 0, duplicate: 0 };
  const rincian: { mutation: string; outcome: string }[] = [];

  for (const m of hasil.mutations) {
    const org = findOrganizationForMutation(m.bankId, m.accountNumber);
    if (!org) return Response.json({ error: 'Belum ada organisasi' }, { status: 503 });
    const out = ingestMutation(org, m);
    rekap[out.outcome] += 1;
    rincian.push({ mutation: m.mutationId, outcome: out.outcome });

    if (out.outcome === 'masuk') {
      const bisnis = getOrganization(org);
      const nomor = String(bisnis?.notif_mutasi_wa || '');
      if (!nomor) continue;
      void kabarUangMasuk({
        nomor,
        bisnis: bisnis?.name || 'InvoiceKU',
        nominal: m.amount,
        rekening: out.bank ? `${out.bank.bank_name} ${out.bank.account_number}` : m.accountNumber,
        keterangan: m.description,
        waktu: m.mutationAt,
        saldo: m.balance,
        orgId: org,
      })
        .then((detail) => catatNotifMutasi(out.mutationId, detail))
        .catch((error) => catatNotifMutasi(out.mutationId, `Gagal: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  return Response.json({ ok: true, ...rekap, rincian });
};
