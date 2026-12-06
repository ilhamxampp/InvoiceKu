import './env';
import bcrypt from 'bcryptjs';
import { createSession, deleteSession, getSessionUser, getUserByEmail } from './db';
import { lewatHttps } from './proxy';

export const SESSION_COOKIE = 'invoiceku_session';

const readCookie = (request: Request) => {
  const match = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]!) : null;
};
/**
 * Cookie sesi hanya boleh dikirim lewat sambungan aman.
 *
 * Permintaannya ikut diperiksa, bukan cuma APP_URL: aplikasi di belakang proxy menerima
 * sambungan http dari proxy itu walau pengunjung memakai https, dan sebaliknya APP_URL
 * bisa saja belum disetel pada pemasangan baru.
 */
const secure = (request?: Request) => (lewatHttps(request) ? '; Secure' : '');

export async function authenticate(email: string, password: string) {
  const user = getUserByEmail(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) return null;
  return { user, session: createSession(user.id) };
}

export function currentUser(request: Request) {
  const id = readCookie(request);
  return id ? getSessionUser(id) : null;
}

/** Id sesi yang sedang dipakai. Dibutuhkan untuk memindahkan organisasi aktif per sesi. */
export const currentSessionId = (request: Request) => readCookie(request);

export function requireUser(request: Request) {
  const user = currentUser(request);
  if (!user) throw new Error('UNAUTHORIZED');
  return user;
}

export const sessionCookie = (id: string, expires: Date, request?: Request) =>
  `${SESSION_COOKIE}=${encodeURIComponent(id)}; Path=/; HttpOnly; SameSite=Lax${secure(request)}; Expires=${expires.toUTCString()}`;

export function clearSession(request: Request) {
  const id = readCookie(request);
  if (id) deleteSession(id);
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${secure(request)}; Max-Age=0`;
}
