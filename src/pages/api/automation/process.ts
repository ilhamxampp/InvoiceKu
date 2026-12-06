import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { audit } from '../../../lib/db';
import { processQueue } from '../../../lib/notify';

export const POST: APIRoute = formHandler('/automation', async ({ user }) => {
  const summary = await processQueue(user.organization_id);
  audit(user.organization_id, 'automation', 'queue', 'run', summary, user.id);
  const total = summary.sent + summary.mock + summary.skipped + summary.failed + summary.retry;
  if (!total) return ok('/automation', 'Tidak ada pesan yang siap dikirim saat ini');
  const retry = summary.retry ? `, ${summary.retry} dijadwalkan ulang` : '';
  return ok('/automation', `Antrean diproses: ${summary.mock} simulasi, ${summary.sent} terkirim nyata, ${summary.skipped} dilewati, ${summary.failed} gagal${retry}`);
});
