import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { updateProfile } from '../../lib/db';
import { profilSchema } from '../../lib/validate';

export const POST: APIRoute = formHandler('/profil', ({ user, form }) => {
  const input = profilSchema.parse(Object.fromEntries(form));
  updateProfile({ userId: user.id, ...input, actorId: user.id });
  return ok('/profil', 'Profil diperbarui');
});
