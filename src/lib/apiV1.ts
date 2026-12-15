import './env';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { APIRoute } from 'astro';
import { db } from './sqlite';
import { uid, now } from './db';
import { protokolAsli, ipKlien } from './proxy';
import { hariIni, isoDariIsian, zonaSah, LABEL_ZONA, formatTanggal, formatJam } from './waktu';
import type { SuperAdmin } from './platform';

/**
 * API read-only /api/v1 untuk NOC (v47): absensi & log login, keluaran json / ndjson / text / csv.
 *
 * KEAMANAN
 *  - Kunci dibuat di /admin/api-key; nilai aslinya ditampilkan SEKALI, yang disimpan hanya hash
 *    SHA-256 (api_key.hash) + awalan pendek untuk dikenali. Nilai kunci tidak pernah ditulis ke log,
 *    konsol, maupun pesan galat.
 *  - Header `Authorization: Bearer <kunci>`; tanpa / salah / dicabut → 401. Hanya GET (lainnya 405),
 *    hanya rute di bawah /api/v1/ yang membaca kunci — kunci tidak berlaku di rute lain mana pun.
 *  - 60 permintaan per menit per kunci (429). Wajib HTTPS (403) — kecuali API_V1_IZINKAN_HTTP=1
 *    yang hanya dipakai uji lokal.
 *  - Cakupan: api_key.organization_id; NULL (lintas perusahaan) hanya untuk super admin utama.
 *  - Setiap panggilan dicatat di api_log (waktu, nama kunci, endpoint, jumlah baris, status).
 */

export const AWALAN_KUNCI = 'invoiceku_';
const BATAS_PER_MENIT = 60;
export const KOLOM_TEKS = ['waktu', 'tanggal', 'nama', 'role', 'perusahaan', 'kantor', 'status', 'lokasi', 'ip'] as const;

const hashKunci = (kunci: string) => createHash('sha256').update(kunci, 'utf8').digest('hex');

/* ---------- kelola kunci (dashboard admin) ---------- */

export type ApiKey = {
  id: string; nama: string; awalan: string; organization_id: string | null; perusahaan?: string | null;
  dibuat_nama: string | null; created_at: string; terakhir_dipakai: string | null; dicabut_at: string | null;
};

export const daftarKunci = () => db.prepare(
  `SELECT k.id, k.nama, k.awalan, k.organization_id, o.name perusahaan, k.dibuat_nama, k.created_at, k.terakhir_dipakai, k.dicabut_at
   FROM api_key k LEFT JOIN organizations o ON o.id=k.organization_id ORDER BY k.dicabut_at IS NOT NULL, k.created_at DESC`
).all() as ApiKey[];

/**
 * Membuat kunci baru. Lintas perusahaan (`orgId` kosong) hanya untuk super admin utama.
 * Mengembalikan nilai asli SATU KALI — pemanggil menampilkannya lalu membuangnya.
 */
export function buatKunci(aktor: SuperAdmin, input: { nama: unknown; orgId: unknown }) {
  const nama = String(input.nama ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (nama.length < 3) throw new Error('Nama kunci minimal 3 karakter, mis. "Skrip NOC Kantor Pusat"');
  const org = String(input.orgId ?? '').trim() || null;
  if (!org && !aktor.utama) throw new Error('Kunci lintas perusahaan hanya bisa dibuat super admin utama — pilih satu perusahaan');
  if (org && !db.prepare('SELECT 1 FROM organizations WHERE id=?').get(org)) throw new Error('Perusahaan tidak ditemukan');
  const kunci = `${AWALAN_KUNCI}${randomBytes(30).toString('base64url')}`;
  const id = uid('apk');
  db.prepare('INSERT INTO api_key (id,nama,hash,awalan,organization_id,dibuat_oleh,dibuat_nama,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, nama, hashKunci(kunci), kunci.slice(0, AWALAN_KUNCI.length + 4), org, aktor.id, aktor.name, now());
  return { id, nama, kunci };
}

export function cabutKunci(aktor: SuperAdmin, id: string) {
  const k = db.prepare('SELECT * FROM api_key WHERE id=?').get(id) as any;
  if (!k) throw new Error('Kunci tidak ditemukan');
  if (k.dicabut_at) throw new Error('Kunci ini sudah dicabut');
  if (!k.organization_id && !aktor.utama) throw new Error('Kunci lintas perusahaan hanya bisa dicabut super admin utama');
  db.prepare('UPDATE api_key SET dicabut_at=?, dicabut_oleh=? WHERE id=?').run(now(), aktor.id, id);
  return k as ApiKey;
}

/**
 * Nilai kunci yang baru dibuat disimpan sebentar di memori (5 menit, sekali baca) supaya halaman
 * admin bisa menampilkannya tanpa membawanya di URL. Bukan di database, bukan di log.
 */
const titipan = new Map<string, { kunci: string; nama: string; sampai: number }>();
export function titipKunci(kunci: string, nama: string) {
  for (const [t, v] of titipan) if (v.sampai < Date.now()) titipan.delete(t);
  const token = randomBytes(16).toString('hex');
  titipan.set(token, { kunci, nama, sampai: Date.now() + 5 * 60_000 });
  return token;
}
export function ambilTitipan(token: string | null) {
  if (!token) return null;
  const v = titipan.get(token);
  titipan.delete(token);
  return v && v.sampai >= Date.now() ? v : null;
}

/* ---------- otentikasi & batas laju ---------- */

type KunciAktif = { id: string; nama: string; organization_id: string | null };

function kunciDari(request: Request): KunciAktif | 'tanpa' | 'salah' | 'dicabut' {
  const h = request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(\S+)\s*$/i);
  if (!m) return 'tanpa';
  const hash = hashKunci(m[1]!);
  const k = db.prepare('SELECT id, nama, hash, organization_id, dicabut_at FROM api_key WHERE hash=?').get(hash) as any;
  // Perbandingan ulang waktu-konstan (indeks unik sudah mencocokkan; ini sabuk pengaman).
  if (!k || !timingSafeEqual(Buffer.from(k.hash, 'hex'), Buffer.from(hash, 'hex'))) return 'salah';
  if (k.dicabut_at) return 'dicabut';
  return { id: k.id, nama: k.nama, organization_id: k.organization_id };
}

const laju = new Map<string, { menit: number; n: number }>();
function lewatBatas(keyId: string) {
  const menit = Math.floor(Date.now() / 60_000);
  const v = laju.get(keyId);
  if (!v || v.menit !== menit) { laju.set(keyId, { menit, n: 1 }); return false; }
  v.n += 1;
  return v.n > BATAS_PER_MENIT;
}

/* ---------- parameter ---------- */

export type Saring = {
  dari: string | null; sampai: string | null; karyawan: string | null; perusahaan: string | null;
  kantor: string | null; role: string | null; status: string | null; limit: number;
  cursor: Record<string, string> | null;
};

class GalatApi extends Error { constructor(public status: number, pesan: string) { super(pesan); } }

function bacaSaring(url: URL): Saring {
  const q = url.searchParams;
  const tgl = (n: string) => {
    const v = q.get(n);
    if (!v) return null;
    const iso = isoDariIsian(v);
    if (!iso) throw new GalatApi(400, `Parameter ${n} harus tanggal dd/mm/yyyy`);
    return iso;
  };
  const teks = (n: string) => (q.get(n) || '').trim().slice(0, 80) || null;
  const limitTeks = q.get('limit');
  const limit = limitTeks == null || limitTeks === '' ? 100 : Number(limitTeks);
  if (!Number.isInteger(limit) || limit < 1) throw new GalatApi(400, 'Parameter limit harus bilangan bulat 1–1000');
  let cursor: Record<string, string> | null = null;
  if (q.get('cursor')) {
    try { cursor = JSON.parse(Buffer.from(q.get('cursor')!, 'base64url').toString('utf8')); } catch { throw new GalatApi(400, 'Parameter cursor tidak valid'); }
    if (!cursor || typeof cursor !== 'object') throw new GalatApi(400, 'Parameter cursor tidak valid');
  }
  const s = { dari: tgl('dari'), sampai: tgl('sampai'), karyawan: teks('karyawan'), perusahaan: teks('perusahaan'), kantor: teks('kantor'),
    role: teks('role')?.toLowerCase() ?? null, status: teks('status')?.toLowerCase() ?? null, limit: Math.min(1000, limit), cursor };
  if (s.dari && s.sampai && s.dari > s.sampai) throw new GalatApi(400, 'Parameter dari tidak boleh setelah sampai');
  return s;
}
const keCursor = (v: Record<string, string>) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');

/* ---------- data ---------- */

export type Baris = Record<string, string | number | null> & { [K in (typeof KOLOM_TEKS)[number]]: string };

const label = (z: string | null) => LABEL_ZONA[zonaSah(z)];
const jam = (ts: string | null, z: string | null) => (ts ? `${formatJam(ts, zonaSah(z))} ${label(z)}` : '-');

/** Absensi. `hariIniSaja`: tanggal = hari ini menurut zona masing-masing absen (WIB/WITA/WIT). */
export function ambilAbsensi(scope: string | null, s: Saring, hariIniSaja: boolean) {
  const w: string[] = [];
  const a: unknown[] = [];
  if (scope) { w.push('a.organization_id=?'); a.push(scope); }
  if (hariIniSaja) {
    w.push(`((coalesce(a.zona,'Asia/Jakarta')='Asia/Jakarta' AND a.tanggal=?) OR (a.zona='Asia/Makassar' AND a.tanggal=?) OR (a.zona='Asia/Jayapura' AND a.tanggal=?))`);
    a.push(hariIni('Asia/Jakarta'), hariIni('Asia/Makassar'), hariIni('Asia/Jayapura'));
  }
  if (s.dari) { w.push('a.tanggal>=?'); a.push(s.dari); }
  if (s.sampai) { w.push('a.tanggal<=?'); a.push(s.sampai); }
  if (s.karyawan) { w.push('(k.id=? OR k.nama_lengkap LIKE ? COLLATE NOCASE)'); a.push(s.karyawan, `%${s.karyawan}%`); }
  if (s.perusahaan) { w.push('(o.id=? OR o.name LIKE ? COLLATE NOCASE)'); a.push(s.perusahaan, `%${s.perusahaan}%`); }
  if (s.kantor) { w.push('(coalesce(a.masuk_kantor, kl.nama) LIKE ? COLLATE NOCASE)'); a.push(`%${s.kantor}%`); }
  if (s.role) { w.push("lower(coalesce(k.jabatan,''))=?"); a.push(s.role); }
  if (s.status === 'lengkap') w.push('a.masuk_at IS NOT NULL AND a.pulang_at IS NOT NULL');
  else if (s.status === 'masuk') w.push('a.masuk_at IS NOT NULL AND a.pulang_at IS NULL');
  else if (s.status) throw new GalatApi(400, 'Parameter status absensi: lengkap atau masuk');
  if (s.cursor) { w.push('(a.tanggal<? OR (a.tanggal=? AND a.id<?))'); a.push(s.cursor.t, s.cursor.t, s.cursor.id); }
  const rows = db.prepare(`SELECT a.id, a.tanggal, a.masuk_at, a.pulang_at, a.zona, a.masuk_lokasi, a.masuk_kantor, a.masuk_lat, a.masuk_lng,
      a.masuk_akurasi_rendah, a.sumber, k.id karyawan_id, k.nama_lengkap, k.jabatan, o.name perusahaan, kl.nama kantor_penempatan
    FROM absensi a JOIN karyawan k ON k.id=a.karyawan_id JOIN organizations o ON o.id=a.organization_id
    LEFT JOIN kantor_lokasi kl ON kl.id=k.kantor_id
    ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY a.tanggal DESC, a.id DESC LIMIT ?`).all(...a, s.limit + 1) as any[];
  const lebih = rows.length > s.limit;
  const data: Baris[] = rows.slice(0, s.limit).map((r) => ({
    waktu: jam(r.masuk_at, r.zona),
    tanggal: formatTanggal(r.tanggal),
    nama: r.nama_lengkap,
    role: r.jabatan || 'karyawan',
    perusahaan: r.perusahaan,
    kantor: r.masuk_kantor || r.kantor_penempatan || '-',
    status: r.masuk_at && r.pulang_at ? 'lengkap' : r.masuk_at ? 'masuk' : 'belum',
    lokasi: r.masuk_lokasi === 'kantor' ? (r.masuk_kantor || 'Kantor') : r.masuk_lokasi ? 'Lapangan' : r.sumber === 'tanpa_lokasi' ? 'Tanpa lokasi' : '-',
    ip: '-',
    id: r.id, karyawan_id: r.karyawan_id, masuk: jam(r.masuk_at, r.zona), pulang: jam(r.pulang_at, r.zona), zona: label(r.zona),
    lat: r.masuk_lat ?? null, lng: r.masuk_lng ?? null, akurasi_rendah: r.masuk_akurasi_rendah ? 1 : 0,
  }));
  const akhir = rows[s.limit - 1];
  return { data, next: lebih && akhir ? keCursor({ t: akhir.tanggal, id: akhir.id }) : null };
}

/** Tanggal lokal (zona log) dari cap waktu UTC. */
const tanggalLokal = (ts: string, z: string | null) => hariIni(zonaSah(z), new Date(ts));

/** Log login. `nocSaja`: peran NOC / teknisi (peran invoiceku.test ATAU jabatan karyawan). */
export function ambilLoginLog(scope: string | null, s: Saring, nocSaja: boolean) {
  const w: string[] = [];
  const a: unknown[] = [];
  if (scope) { w.push('l.organization_id=?'); a.push(scope); }
  // Rentang tanggal: dilebarkan satu hari di SQL, lalu disaring tepat per zona log (WIB/WITA/WIT).
  if (s.dari) { w.push('l.waktu>=?'); a.push(new Date(Date.parse(`${s.dari}T00:00:00Z`) - 864e5).toISOString()); }
  if (s.sampai) { w.push('l.waktu<?'); a.push(new Date(Date.parse(`${s.sampai}T00:00:00Z`) + 2 * 864e5).toISOString()); }
  if (s.karyawan) { w.push('(l.user_id=? OR l.nama LIKE ? COLLATE NOCASE OR l.email LIKE ? COLLATE NOCASE)'); a.push(s.karyawan, `%${s.karyawan}%`, `%${s.karyawan}%`); }
  if (s.perusahaan) { w.push('(l.organization_id=? OR l.perusahaan LIKE ? COLLATE NOCASE)'); a.push(s.perusahaan, `%${s.perusahaan}%`); }
  if (s.kantor) { w.push('l.kantor LIKE ? COLLATE NOCASE'); a.push(`%${s.kantor}%`); }
  if (s.role) { w.push("(lower(coalesce(l.role,''))=? OR lower(coalesce(l.jabatan,''))=?)"); a.push(s.role, s.role); }
  if (nocSaja) w.push("(lower(coalesce(l.role,'')) IN ('noc','teknisi') OR lower(coalesce(l.jabatan,'')) IN ('noc','teknisi'))");
  if (s.status === 'berhasil' || s.status === 'gagal') { w.push('l.hasil=?'); a.push(s.status); }
  else if (s.status) throw new GalatApi(400, 'Parameter status login: berhasil atau gagal');
  if (s.cursor) { w.push('(l.waktu<? OR (l.waktu=? AND l.id<?))'); a.push(s.cursor.w, s.cursor.w, s.cursor.id); }
  const sql = `SELECT * FROM login_log l ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY l.waktu DESC, l.id DESC LIMIT ? OFFSET ?`;
  const cocokTanggal = (r: any) => {
    const t = tanggalLokal(r.waktu, r.zona);
    return (!s.dari || t >= s.dari) && (!s.sampai || t <= s.sampai);
  };
  const hasil: any[] = [];
  // Ambil per potong sampai limit+1 baris lolos saring tanggal lokal (baris ke limit+1 = ada lanjutan).
  for (let offset = 0; hasil.length <= s.limit; offset += 500) {
    const potong = db.prepare(sql).all(...a, 500, offset) as any[];
    for (const r of potong) { if (cocokTanggal(r)) { hasil.push(r); if (hasil.length > s.limit) break; } }
    if (potong.length < 500) break;
  }
  const lebih = hasil.length > s.limit;
  const data: Baris[] = hasil.slice(0, s.limit).map((r) => ({
    waktu: jam(r.waktu, r.zona),
    tanggal: formatTanggal(r.waktu, zonaSah(r.zona)),
    nama: r.nama || r.email || '-',
    role: r.role || r.jabatan || '-',
    perusahaan: r.perusahaan || '-',
    kantor: r.kantor || '-',
    status: r.hasil,
    lokasi: r.subdomain || '-',
    ip: r.ip || '-',
    id: r.id, user_id: r.user_id, email: r.email, jabatan: r.jabatan, alasan: r.alasan, zona: label(r.zona), user_agent: r.user_agent,
  }));
  const akhir = hasil[s.limit - 1];
  return { data, next: lebih && akhir ? keCursor({ w: akhir.waktu, id: akhir.id }) : null };
}

/* ---------- format keluaran ---------- */

const bersih = (v: unknown) => String(v ?? '-').replace(/[\t\r\n]+/g, ' ');
const csvSel = (v: unknown) => { const t = String(v ?? ''); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

function jawab(format: string, data: Baris[], next: string | null) {
  const kepala: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Jumlah-Baris': String(data.length) };
  if (next) kepala['X-Next-Cursor'] = next;
  if (format === 'ndjson') return new Response(data.map((d) => JSON.stringify(d)).join('\n') + (data.length ? '\n' : ''), { headers: { ...kepala, 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
  if (format === 'text') {
    // Urutan kolom TETAP (KOLOM_TEKS) — jangan diubah antar rilis; skrip pengguna bergantung padanya.
    const isi = data.map((d) => KOLOM_TEKS.map((k) => bersih(d[k])).join('\t')).join('\n');
    return new Response(isi + (data.length ? '\n' : ''), { headers: { ...kepala, 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (format === 'csv') {
    const kolom = [...KOLOM_TEKS, ...Object.keys(data[0] ?? {}).filter((k) => !(KOLOM_TEKS as readonly string[]).includes(k))];
    const isi = [kolom.join(','), ...data.map((d) => kolom.map((k) => csvSel(d[k])).join(','))].join('\r\n');
    return new Response(isi + '\r\n', { headers: { ...kepala, 'Content-Type': 'text/csv; charset=utf-8' } });
  }
  return new Response(JSON.stringify({ jumlah: data.length, next_cursor: next, data }), { headers: { ...kepala, 'Content-Type': 'application/json; charset=utf-8' } });
}

const galat = (status: number, pesan: string) =>
  new Response(JSON.stringify({ galat: pesan }), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}) } });

function catatPanggilan(key: KunciAktif | null, url: URL, baris: number, status: number, request: Request) {
  try {
    // Query dicatat TANPA nilai apa pun yang bisa berisi rahasia (kunci hanya di header, tidak pernah di URL).
    db.prepare('INSERT INTO api_log (id,waktu,key_id,key_nama,endpoint,query,baris,status,ip) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(uid('apl'), now(), key?.id ?? null, key?.nama ?? null, url.pathname, url.search.slice(0, 300) || null, baris, status, ipKlien(request).slice(0, 64) || null);
  } catch { /* pencatatan tidak boleh menggagalkan jawaban */ }
}

/** Pembungkus endpoint /api/v1: HTTPS, kunci, batas laju, cakupan, format, dan log panggilan. */
export function endpointV1(ambil: (scope: string | null, s: Saring) => { data: Baris[]; next: string | null }): Record<string, APIRoute> {
  const GET: APIRoute = async ({ request, url }) => {
    if (protokolAsli(request) !== 'https' && process.env.API_V1_IZINKAN_HTTP !== '1') {
      catatPanggilan(null, url, 0, 403, request);
      return galat(403, 'API hanya bisa diakses lewat HTTPS');
    }
    const k = kunciDari(request);
    if (typeof k === 'string') {
      catatPanggilan(null, url, 0, 401, request);
      return galat(401, k === 'tanpa' ? 'Sertakan header Authorization: Bearer <API key>' : k === 'dicabut' ? 'API key sudah dicabut' : 'API key tidak dikenal');
    }
    if (lewatBatas(k.id)) {
      catatPanggilan(k, url, 0, 429, request);
      return new Response(JSON.stringify({ galat: `Batas ${BATAS_PER_MENIT} permintaan per menit terlampaui, coba lagi sebentar` }), { status: 429, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '60' } });
    }
    const format = (url.searchParams.get('format') || 'json').toLowerCase();
    if (!['json', 'ndjson', 'text', 'csv'].includes(format)) { catatPanggilan(k, url, 0, 400, request); return galat(400, 'Parameter format: json, ndjson, text, atau csv'); }
    try {
      const s = bacaSaring(url);
      const { data, next } = ambil(k.organization_id, s);
      db.prepare('UPDATE api_key SET terakhir_dipakai=? WHERE id=?').run(now(), k.id);
      catatPanggilan(k, url, data.length, 200, request);
      return jawab(format, data, next);
    } catch (e) {
      const status = e instanceof GalatApi ? e.status : 500;
      catatPanggilan(k, url, 0, status, request);
      if (status === 500) console.error('[invoiceku] api v1 galat:', e instanceof Error ? e.message : e);
      return galat(status, e instanceof GalatApi ? e.message : 'Terjadi galat di server');
    }
  };
  const tolak: APIRoute = () => new Response(JSON.stringify({ galat: 'API ini hanya-baca: gunakan GET' }), { status: 405, headers: { 'Content-Type': 'application/json; charset=utf-8', Allow: 'GET' } });
  return { GET, POST: tolak, PUT: tolak, PATCH: tolak, DELETE: tolak };
}

export const logApiTerbaru = (limit = 30) =>
  db.prepare('SELECT * FROM api_log ORDER BY waktu DESC LIMIT ?').all(limit) as { waktu: string; key_nama: string | null; endpoint: string; query: string | null; baris: number; status: number }[];
