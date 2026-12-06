import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { queueReminders } from '../../../lib/db';

export const POST: APIRoute = formHandler('/automation', ({ user }) => {
  const count = queueReminders(user.organization_id, user.id);
  return ok('/automation', count ? `${count} invoice ditambahkan ke antrean reminder` : 'Tidak ada invoice terbuka yang perlu ditagih');
});
