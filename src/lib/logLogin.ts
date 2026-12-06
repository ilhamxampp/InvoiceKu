import './env';
import { db } from './sqlite';
import { uid } from './db';
import { ipKlien } from './proxy';

/**
 * Pencatatan login: setiap percobaan login BERHASIL maupun GAGAL dicatat (waktu, akun, peran,
 * IP, peramban). Kata sandi tidak pernah dicatat. Gagal mencatat tidak pernah menggagalkan login.
 */

export type Hasil = 'berhasil' | 'gagal';
export const RETENSI_HARI = 180;

function profil(userId: string) {
  const u = db.prepare('SELECT id, name, email, organization_id FROM users WHERE id=?').get(userId) as any;
  if (!u) return null;
  const peran = db.prepare('SELECT role FROM user_organizations WHERE user_id=? AND organization_id=?').pluck().get(u.id, u.organization_id) as string | undefined;
  const o = db.prepare('SELECT name FROM organizations WHERE id=?').get(u.organization_id) as any;
  return { user_id: u.id, nama: u.name, email: u.email, role: peran || null, organization_id: u.organization_id, perusahaan: o?.name || null };
}

/**
 * Catat satu percobaan login. `userId` diisi bila akunnya dikenali; `email` = yang diketik pengguna.
 */
export function catatLogin(request: Request, data: { hasil: Hasil; email?: string | null; userId?: string | null; alasan?: string | null; role?: string | null; nama?: string | null }) {
  try {
    const p = data.userId ? profil(data.userId) : null;
    const emailKetik = String(data.email || '').trim().toLowerCase().slice(0, 160) || null;
    const akun = !p && emailKetik ? db.prepare('SELECT id FROM users WHERE lower(email)=?').pluck().get(emailKetik) as string | undefined : undefined;
    const q = p || (akun ? profil(akun) : null);
    db.prepare(`INSERT INTO login_log (id,waktu,user_id,nama,email,role,organization_id,perusahaan,hasil,alasan,ip,user_agent)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      uid('lgn'), new Date().toISOString(), q?.user_id ?? null, data.nama ?? q?.nama ?? null, q?.email ?? emailKetik,
      data.role ?? q?.role ?? null, q?.organization_id ?? null, q?.perusahaan ?? null,
      data.hasil, data.alasan ? String(data.alasan).slice(0, 200) : null,
      ipKlien(request).slice(0, 64) || null, (request.headers.get('user-agent') || '').slice(0, 300) || null,
    );
  } catch (e) {
    console.error('[invoiceku] gagal mencatat login:', e instanceof Error ? e.message : e);
  }
}

/** Pangkas log login yang lebih tua dari 180 hari (dipanggil scheduler). */
export function pangkasLog(hari = RETENSI_HARI) {
  const batas = new Date(Date.now() - hari * 864e5).toISOString();
  const login = db.prepare('DELETE FROM login_log WHERE waktu < ?').run(batas).changes;
  return { login };
}
