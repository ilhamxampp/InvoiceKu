import './env';
import { db } from './sqlite';
import { uid } from './db';
import { hostAsli, ipKlien } from './proxy';
import { zonaSah } from './waktu';

/**
 * Pencatatan login (v47): setiap login BERHASIL maupun GAGAL di invoiceku.test, staff.invoiceku.test, dan
 * dashboard admin. Disimpan apa adanya untuk ditarik lewat /api/v1/login-log.
 *
 * Peran: peran invoiceku.test di perusahaan aktif akun itu (master/owner/admin/staf/noc/teknisi); akun
 * yang hanya karyawan dicatat 'karyawan'. Jabatan karyawan (mis. NOC, Teknisi) disimpan terpisah,
 * beserta kantor penempatan & zonanya — dipakai /api/v1/login-log/noc.
 * Kata sandi tidak pernah dicatat. Gagal mencatat tidak pernah menggagalkan login.
 */

export type Hasil = 'berhasil' | 'gagal';
export const RETENSI_HARI = 180;

function profil(userId: string) {
  const u = db.prepare('SELECT id, name, email, organization_id FROM users WHERE id=?').get(userId) as any;
  if (!u) return null;
  const peran = db.prepare('SELECT role FROM user_organizations WHERE user_id=? AND organization_id=?').pluck().get(u.id, u.organization_id) as string | undefined;
  const k = db.prepare(`SELECT k.organization_id, k.jabatan, kl.nama kantor, kl.zona FROM karyawan k LEFT JOIN kantor_lokasi kl ON kl.id=k.kantor_id
    WHERE k.user_id=? AND k.nonaktif_at IS NULL LIMIT 1`).get(u.id) as any;
  const org = u.organization_id || k?.organization_id || null;
  const o = org ? db.prepare('SELECT name, zona FROM organizations WHERE id=?').get(org) as any : null;
  return {
    user_id: u.id, nama: u.name, email: u.email, role: peran || (k ? 'karyawan' : null), jabatan: k?.jabatan || null,
    organization_id: org, perusahaan: o?.name || null, kantor: k?.kantor || null, zona: zonaSah(k?.zona || o?.zona),
  };
}

/** Host asal (invoiceku.test / staff.invoiceku.test); dashboard admin ditandai "/admin". */
function subdomain(request: Request) {
  const host = (hostAsli(request) || '').toLowerCase().replace(/:\d+$/, '');
  let path = '';
  try { path = new URL(request.url).pathname; } catch { /* abaikan */ }
  return `${host || '-'}${path.startsWith('/admin') ? '/admin' : ''}`;
}

/**
 * Catat satu percobaan login. `userId` diisi bila akunnya dikenali (termasuk sandi benar tetapi
 * ditolak karena tidak punya akses); `email` = yang diketik pengguna.
 */
export function catatLogin(request: Request, data: { hasil: Hasil; email?: string | null; userId?: string | null; alasan?: string | null; role?: string | null; nama?: string | null }) {
  try {
    const p = data.userId ? profil(data.userId) : null;
    const emailKetik = String(data.email || '').trim().toLowerCase().slice(0, 160) || null;
    const akun = !p && emailKetik ? db.prepare('SELECT id FROM users WHERE lower(email)=?').pluck().get(emailKetik) as string | undefined : undefined;
    const q = p || (akun ? profil(akun) : null);
    db.prepare(`INSERT INTO login_log (id,waktu,user_id,nama,email,role,jabatan,organization_id,perusahaan,kantor,zona,hasil,alasan,ip,user_agent,subdomain)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      uid('lgn'), new Date().toISOString(), q?.user_id ?? null, data.nama ?? q?.nama ?? null, q?.email ?? emailKetik,
      data.role ?? q?.role ?? null, q?.jabatan ?? null, q?.organization_id ?? null, q?.perusahaan ?? null, q?.kantor ?? null, q?.zona ?? null,
      data.hasil, data.alasan ? String(data.alasan).slice(0, 200) : null,
      ipKlien(request).slice(0, 64) || null, (request.headers.get('user-agent') || '').slice(0, 300) || null, subdomain(request),
    );
  } catch (e) {
    console.error('[invoiceku] gagal mencatat login:', e instanceof Error ? e.message : e);
  }
}

/** Pangkas log login & log API yang lebih tua dari 180 hari (dipanggil scheduler). */
export function pangkasLog(hari = RETENSI_HARI) {
  const batas = new Date(Date.now() - hari * 864e5).toISOString();
  const login = db.prepare('DELETE FROM login_log WHERE waktu < ?').run(batas).changes;
  const api = db.prepare('DELETE FROM api_log WHERE waktu < ?').run(batas).changes;
  return { login, api };
}
