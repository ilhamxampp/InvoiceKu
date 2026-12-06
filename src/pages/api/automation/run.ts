import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { runAutomation } from '../../../lib/db';

/** Menjalankan otomasi sekarang: menandai invoice yang lewat jatuh tempo. */
export const POST: APIRoute = formHandler('/automation', ({ user }) => {
  const result = runAutomation(user.organization_id, user.id);
  return ok('/automation', `Scheduler selesai: ${result.overdue} invoice ditandai jatuh tempo`);
});
