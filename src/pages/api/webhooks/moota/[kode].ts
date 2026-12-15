import type { APIRoute } from 'astro';
import { verifyMootaWebhook, tolakIpAsing, mootaEnabled } from '../../../../lib/moota';
import { catatNotifMutasi, getOrganization, ingestMutation } from '../../../../lib/db';
import { integrasiTerbuka, orgDariKodeWebhook, tandaiMootaTerhubung, catatWebhookMoota, catatTolakMoota } from '../../../../lib/integrasi';
import { kabarUangMasuk } from '../../../../lib/notify';
import { db } from '../../../../lib/sqlite';

/**
 * Webhook Moota MILIK SATU PERUSAHAAN: /api/webhooks/moota/<kode>.
 *
 * Sama seperti webhook lama (hanya mencatat, idempoten, kabar WhatsApp untuk uang masuk),
 * bedanya:
 *   - perusahaannya ditentukan oleh kode di alamat, bukan ditebak dari nomor rekening;
 *   - tanda tangan diperiksa dengan secret milik perusahaan itu, jadi secret perusahaan A
 *     tidak bisa dipakai untuk mengirim mutasi ke perusahaan B;
 *   - kabar uang masuk dikirim dari WhatsApp perusahaan itu bila diatur.
 * Kode yang tidak dikenal dijawab 404 tanpa keterangan apa pun. Tanda tangan salah / tidak ada →
 * 401, dicatat (log server + "webhook ditolak terakhir" di detail perusahaan) TANPA isi secret.
 * Ringkasan kiriman yang diterima disimpan untuk tombol "Uji koneksi". Mutasi yang nomor
 * rekeningnya tidak cocok tetap disimpan dengan penanda "Rekening belum terdaftar".
 */
export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  if (!mootaEnabled()) return Response.json({ error: 'Integrasi Moota tidak aktif pada instalasi ini' }, { status: 503 });

  const org = orgDariKodeWebhook(String(params.kode || ''));
  if (!org) return Response.json({ error: 'Tidak ditemukan' }, { status: 404 });

  const asing = tolakIpAsing(request.headers, clientAddress);
  if (asing) return Response.json({ error: asing }, { status: 403 });

  const raw = await request.text();
  const hasil = verifyMootaWebhook(raw, request.headers, integrasiTerbuka(org).mootaSecret);
  if (!hasil.ok) {
    if (hasil.status === 401) {
      console.warn(`[moota] webhook ${getOrganization(org)?.name || org} ditolak: ${hasil.error}`);
      catatTolakMoota(org, hasil.error, clientAddress || null);
    }
    return Response.json({ error: hasil.error }, { status: hasil.status });
  }
  // Kiriman bertanda tangan sah — termasuk tombol tes di dasbor Moota — berarti terhubung.
  tandaiMootaTerhubung(org);

  const rekap = { masuk: 0, keluar: 0, duplicate: 0 };
  const rincian: { mutation: string; outcome: string }[] = [];
  const bisnis = getOrganization(org);

  for (const m of hasil.mutations) {
    const out = ingestMutation(org, m);
    rekap[out.outcome] += 1;
    rincian.push({ mutation: m.mutationId, outcome: out.outcome });
    if (out.outcome !== 'masuk') continue;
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

  catatWebhookMoota(org, {
    jumlah: hasil.mutations.length, ...rekap,
    mutasi: hasil.mutations.slice(0, 5).map((m, i) => ({
      tanggal: m.mutationAt, rekening: m.accountNumber, jenis: m.type, nominal: m.amount, keterangan: String(m.description || '').slice(0, 120),
      hasil: rincian[i]?.outcome, rekening_terdaftar: rincian[i]?.outcome === 'duplicate' ? null : Boolean(db.prepare('SELECT bank_account_id FROM bank_mutations WHERE moota_mutation_id=?').pluck().get(m.mutationId)),
    })),
  });
  return Response.json({ ok: true, ...rekap, rincian });
};
