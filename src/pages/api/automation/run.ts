import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { runAutomation } from '../../../lib/db';

export const POST: APIRoute = formHandler('/automation', ({ user }) => {
  const result = runAutomation(user.organization_id, user.id);
  const detail = result.created.length ? ` (${result.created.join(', ')})` : '';
  return ok('/automation', `Scheduler selesai: ${result.overdue} invoice ditandai terlambat, ${result.recurringCreated} invoice berulang dibuat${detail}`);
});
