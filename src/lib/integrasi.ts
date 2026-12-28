import './env';
import { randomBytes } from 'node:crypto';
import { db } from './sqlite';
import { now, audit, getOrganization } from './db';
import { enkripsi, dekripsi, samarkan } from './rahasia';

/**
 * Integrasi WhatsApp (Fonnte) dan Moota MILIK SATU PERUSAHAAN.
 *
 * Perusahaan yang tidak mengisi apa pun tetap memakai pengaturan server (.env) seperti
 * sebelumnya. Token disimpan terenkripsi dan tidak pernah dikirim balik ke peramban —
 * tampilan hanya menerima versi tersamar (••••a91f).
 *
 * Yang boleh mengubah: super admin (/admin) dan admin master perusahaan itu (izin
 * 'integrasi.kelola'). Pemeriksaan izin ada di pemanggil.
 */

const POLA_KODE = /^[a-z0-9]{24}$/;
export const kodeWebhookSah = (kode: string) => POLA_KODE.test(kode);

/** Bagian acak alamat webhook: 24 huruf kecil/angka, tidak bisa ditebak. */
export function buatKodeWebhook(): string {
  const huruf = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const acak = randomBytes(24);
  let kode = '';
  for (const b of acak) kode += huruf[b % huruf.length];
  return kode;
}

const baris = (orgId: string) => db.prepare(
  `SELECT id, name, fonnte_token_enc, moota_secret_enc, moota_api_token_enc, webhook_kode,
          moota_terakhir_at, integrasi_diubah_at, integrasi_diubah_oleh
   FROM organizations WHERE id=?`
).get(orgId) as any;

/** Nilai asli (terbuka). HANYA untuk dipakai di server, jangan pernah dikirim ke tampilan. */
export function integrasiTerbuka(orgId: string | null | undefined) {
  const b = orgId ? baris(orgId) : null;
  return {
    /** Token Perangkat 1 (kompatibilitas pemanggil lama). Pengiriman memakai urutanPerangkat(). */
    fonnteToken: orgId ? tokenPerangkat(orgId, 1) : '',
    mootaSecret: dekripsi(b?.moota_secret_enc),
    mootaApiToken: dekripsi(b?.moota_api_token_enc),
    webhookKode: (b?.webhook_kode as string | null) || null,
  };
}

export const alamatWebhookMoota = (appUrl: string, kode: string | null) => (kode ? `${appUrl}/api/webhooks/moota/${kode}` : '');

/** Ringkasan aman untuk tampilan. */
export function ringkasIntegrasi(orgId: string, appUrl: string) {
  const b = baris(orgId);
  if (!b) return null;
  const t = integrasiTerbuka(orgId);
  return {
    fonnte: (() => { const tok = perangkatTerbuka(orgId).find((p) => p.token)?.token || ''; return { terpasang: Boolean(tok), samar: tok ? '••••••••' : '', rusak: false }; })(),
    /** Dua perangkat Fonnte (v51) — tanpa token, hanya versi tersamar. */
    perangkat: ringkasPerangkat(orgId),
    strategi: strategiWa(orgId),
    moota: {
      terpasang: Boolean(t.mootaSecret),
      samar: samarkan(t.mootaSecret),
      rusak: Boolean(b.moota_secret_enc) && !t.mootaSecret,
      apiTerpasang: Boolean(t.mootaApiToken),
      apiSamar: samarkan(t.mootaApiToken),
      webhookKode: b.webhook_kode as string | null,
      webhookUrl: alamatWebhookMoota(appUrl, b.webhook_kode),
      terakhir: b.moota_terakhir_at as string | null,
    },
    diubahAt: b.integrasi_diubah_at as string | null,
    diubahOleh: b.integrasi_diubah_oleh as string | null,
  };
}

export type InputPerangkat = { urutan: 1 | 2; nama?: string; nomor?: string; token?: string; hapusToken?: boolean; aktif?: boolean };
export type IntegrasiInput = {
  /** Lama: token Fonnte = token Perangkat 1. */
  fonnteToken?: string; mootaSecret?: string; mootaApiToken?: string;
  /** v51: isian dua perangkat + strategi. Perangkat yang tidak dikirim tidak diubah. */
  perangkat?: InputPerangkat[]; strategi?: string;
  hapusFonnte?: boolean; hapusMoota?: boolean; hapusMootaApi?: boolean;
  /** Kode webhook yang sudah ditampilkan di form (perusahaan baru); dibuat bila kosong. */
  webhookKode?: string;
};

const bersih = (v: string | undefined) => String(v || '').trim();

function validasi(input: IntegrasiInput) {
  const fonnte = bersih(input.fonnteToken);
  const moota = bersih(input.mootaSecret);
  const api = bersih(input.mootaApiToken);
  if (fonnte && (fonnte.length < 8 || fonnte.length > 200 || /\s/.test(fonnte))) throw new Error('Token Fonnte tidak valid (8–200 karakter, tanpa spasi)');
  if (moota && (moota.length < 16 || moota.length > 200 || /\s/.test(moota))) throw new Error('Secret webhook Moota minimal 16 karakter, tanpa spasi');
  if (api && (api.length < 8 || api.length > 2000 || /\s/.test(api))) throw new Error('API token Moota tidak valid');
  return { fonnte, moota, api };
}

/**
 * Menyimpan integrasi. Kolom yang DIKOSONGKAN berarti "tidak diubah" (karena form tidak
 * pernah menampilkan token aslinya); untuk menghapus dipakai centang hapus*.
 * Kode webhook dibuat begitu secret Moota pertama kali dipasang, dan tidak berubah lagi
 * supaya alamat yang sudah ditempel di Moota tetap berlaku.
 */
export function simpanIntegrasi(orgId: string, input: IntegrasiInput, oleh: string) {
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  const v = validasi(input);
  const set: string[] = [];
  const nilai: any[] = [];
  const ubah = (kolom: string, isi: string | null) => { set.push(`${kolom}=?`); nilai.push(isi); };

  // Token Fonnte lama (satu kolom) kini = Perangkat 1.
  const ubahPerangkat = simpanPerangkatWa(orgId, [
    ...(input.hapusFonnte || v.fonnte ? [{ urutan: 1 as const, token: v.fonnte, hapusToken: input.hapusFonnte }] : []),
    ...(input.perangkat || []),
  ], input.strategi, oleh);
  if (input.hapusMoota) ubah('moota_secret_enc', null); else if (v.moota) ubah('moota_secret_enc', enkripsi(v.moota));
  if (input.hapusMootaApi) ubah('moota_api_token_enc', null); else if (v.api) ubah('moota_api_token_enc', enkripsi(v.api));

  if (v.moota && !org.webhook_kode) {
    const diminta = bersih(input.webhookKode).toLowerCase();
    let kode = kodeWebhookSah(diminta) ? diminta : buatKodeWebhook();
    if (db.prepare('SELECT 1 FROM organizations WHERE webhook_kode=?').get(kode)) kode = buatKodeWebhook();
    ubah('webhook_kode', kode);
  }
  if (!set.length && !ubahPerangkat.length) return { berubah: false };

  ubah('integrasi_diubah_at', now());
  ubah('integrasi_diubah_oleh', oleh);
  db.prepare(`UPDATE organizations SET ${set.join(', ')} WHERE id=?`).run(...nilai, orgId);
  audit(orgId, 'organization', orgId, 'integrasi', {
    perangkat: ubahPerangkat.length ? ubahPerangkat : undefined,
    moota: input.hapusMoota ? 'dihapus' : v.moota ? 'diganti' : undefined,
    mootaApi: input.hapusMootaApi ? 'dihapus' : v.api ? 'diganti' : undefined,
  }, oleh);
  return { berubah: true };
}

/** Perusahaan pemilik alamat webhook ini (null bila kodenya tidak dikenal). */
export function orgDariKodeWebhook(kode: string): string | null {
  if (!kodeWebhookSah(kode)) return null;
  const b = db.prepare('SELECT id FROM organizations WHERE webhook_kode=?').get(kode) as any;
  return b?.id || null;
}

export const tandaiMootaTerhubung = (orgId: string) =>
  db.prepare('UPDATE organizations SET moota_terakhir_at=? WHERE id=?').run(now(), orgId);

/** Secret acak untuk diisikan ke Moota dan ke InvoiceKU sekaligus. */
export const buatSecretAcak = () => randomBytes(24).toString('hex');

/** Batas tombol "Kirim pesan tes": 5 per menit per pengguna, supaya kuota Fonnte tidak terkuras. */
const tesTerakhir = new Map<string, number[]>();
export function bolehTesWa(kunci: string): boolean {
  const t = Date.now();
  const daftar = (tesTerakhir.get(kunci) || []).filter((x) => t - x < 60_000);
  if (daftar.length >= 5) return false;
  daftar.push(t);
  tesTerakhir.set(kunci, daftar);
  return true;
}

/* ---------- Moota dari detail perusahaan (dashboard admin) ---------- */

/**
 * Secret yang baru dibuat disimpan SEBENTAR di memori (bukan di database dalam bentuk terbuka)
 * supaya bisa ditampilkan penuh SEKALI di halaman detail perusahaan tepat setelah dibuat. Begitu
 * dibaca, langsung dihapus; setelah itu layar hanya menampilkan 4 karakter terakhir.
 */
const SECRET_SEKALI = new Map<string, { secret: string; sampai: number }>();
const kunciSekali = (adminId: string, orgId: string) => `${adminId}:${orgId}`;

/**
 * Buat secret webhook Moota BARU (32 byte acak kriptografis, hex), simpan terenkripsi, dan pastikan
 * perusahaan punya kode webhook. Secret lama langsung tidak berlaku — ganti juga di dashboard Moota.
 */
export function buatSecretMootaBaru(orgId: string, adminId: string, oleh: string) {
  const org = getOrganization(orgId);
  if (!org) throw new Error('Perusahaan tidak ditemukan');
  const secret = randomBytes(32).toString('hex');
  const set: string[] = ['moota_secret_enc=?', 'integrasi_diubah_at=?', 'integrasi_diubah_oleh=?'];
  const nilai: unknown[] = [enkripsi(secret), now(), oleh];
  if (!(org as any).webhook_kode) {
    let kode = buatKodeWebhook();
    while (db.prepare('SELECT 1 FROM organizations WHERE webhook_kode=?').get(kode)) kode = buatKodeWebhook();
    set.push('webhook_kode=?'); nilai.push(kode);
  }
  db.prepare(`UPDATE organizations SET ${set.join(', ')} WHERE id=?`).run(...nilai, orgId);
  audit(orgId, 'organization', orgId, 'integrasi', { moota: 'secret baru dibuat' }, oleh);
  SECRET_SEKALI.set(kunciSekali(adminId, orgId), { secret, sampai: Date.now() + 10 * 60_000 });
  return { org };
}

/** Secret yang baru dibuat oleh admin ini untuk perusahaan ini — SEKALI baca, lalu hilang. */
export function ambilSecretSekali(adminId: string, orgId: string): string | null {
  const k = kunciSekali(adminId, orgId);
  const v = SECRET_SEKALI.get(k);
  SECRET_SEKALI.delete(k);
  return v && v.sampai > Date.now() ? v.secret : null;
}

/** Ringkasan webhook terakhir yang DITERIMA (tombol "Uji koneksi"). Tanpa secret / tanda tangan. */
export function catatWebhookMoota(orgId: string, ringkas: unknown) {
  db.prepare('UPDATE organizations SET moota_terakhir_isi=? WHERE id=?').run(JSON.stringify({ waktu: now(), ...(ringkas as object) }).slice(0, 8000), orgId);
}
/** Webhook yang DITOLAK (tanda tangan salah / tidak ada) — alasan saja, tanpa isi secret. */
export function catatTolakMoota(orgId: string, alasan: string, ip: string | null) {
  db.prepare('UPDATE organizations SET moota_tolak_terakhir=? WHERE id=?').run(JSON.stringify({ waktu: now(), alasan, ip }), orgId);
}
export function webhookTerakhir(orgId: string) {
  const b = db.prepare('SELECT moota_terakhir_isi, moota_tolak_terakhir FROM organizations WHERE id=?').get(orgId) as any;
  const baca = (v: string | null) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
  return { diterima: baca(b?.moota_terakhir_isi), ditolak: baca(b?.moota_tolak_terakhir) };
}

/* ---------- WhatsApp: dua perangkat Fonnte per perusahaan (v51) ---------- */

/**
 * Setiap perusahaan punya dua slot perangkat Fonnte (wa_perangkat urutan 1 & 2): nama, nomor,
 * token (AES-256-GCM, tidak pernah dikirim ke tampilan), aktif/nonaktif.
 *
 * Strategi (organizations.wa_strategi):
 *   cadangan    Perangkat 1 dipakai; Perangkat 2 otomatis dipakai bila Perangkat 1 gagal/nonaktif
 *   bergantian  pembagian beban — perangkat aktif dipakai bergiliran; yang gagal dilempar ke yang lain
 * Perusahaan tanpa token di perangkat mana pun = belum punya WhatsApp sendiri (pakai aturan server lama).
 */
export const STRATEGI_WA: Record<string, string> = { cadangan: 'Utama + Cadangan', bergantian: 'Bergantian (pembagian beban)' };
export type PerangkatTerbuka = { urutan: 1 | 2; nama: string | null; nomor: string | null; token: string; aktif: boolean };

const barisPerangkat = (orgId: string) => db.prepare(
  'SELECT urutan, nama, nomor, token_enc, aktif, diubah_at FROM wa_perangkat WHERE organization_id=? ORDER BY urutan'
).all(orgId) as { urutan: 1 | 2; nama: string | null; nomor: string | null; token_enc: string | null; aktif: number; diubah_at: string | null }[];

/** Token terbuka satu perangkat — HANYA untuk server. */
export function tokenPerangkat(orgId: string, urutan: 1 | 2) {
  const b = db.prepare('SELECT token_enc FROM wa_perangkat WHERE organization_id=? AND urutan=?').get(orgId, urutan) as { token_enc: string | null } | undefined;
  return dekripsi(b?.token_enc);
}

/** Dua perangkat lengkap dengan token terbuka — HANYA untuk server. Slot kosong tetap dikembalikan. */
export function perangkatTerbuka(orgId: string): PerangkatTerbuka[] {
  const ada = new Map(barisPerangkat(orgId).map((b) => [b.urutan, b]));
  return ([1, 2] as const).map((u) => {
    const b = ada.get(u);
    return { urutan: u, nama: b?.nama ?? null, nomor: b?.nomor ?? null, token: dekripsi(b?.token_enc), aktif: b ? Boolean(b.aktif) : true };
  });
}

/** Perusahaan sudah memasang token di setidaknya satu perangkat (aktif atau tidak). */
export const adaPerangkatWa = (orgId: string | null | undefined) => Boolean(orgId) && perangkatTerbuka(orgId!).some((p) => p.token);

export const strategiWa = (orgId: string) =>
  ((db.prepare('SELECT wa_strategi s FROM organizations WHERE id=?').get(orgId) as { s: string } | undefined)?.s === 'bergantian' ? 'bergantian' : 'cadangan') as 'cadangan' | 'bergantian';

/** Ringkasan aman untuk tampilan: tanpa token. */
export function ringkasPerangkat(orgId: string) {
  const ada = new Map(barisPerangkat(orgId).map((b) => [b.urutan, b]));
  return ([1, 2] as const).map((u) => {
    const b = ada.get(u);
    const token = dekripsi(b?.token_enc);
    return { urutan: u, nama: b?.nama ?? '', nomor: b?.nomor ?? '', aktif: b ? Boolean(b.aktif) : true, terpasang: Boolean(token), samar: token ? '••••••••' : '', rusak: Boolean(b?.token_enc) && !token, diubahAt: b?.diubah_at ?? null };
  });
}

/**
 * Urutan perangkat untuk SATU pengiriman: hanya yang aktif & bertoken. Strategi bergantian
 * memutar titik awal (wa_giliran) setiap kali dipanggil; perangkat berikutnya tetap jadi cadangan.
 */
export function urutanPerangkat(orgId: string): PerangkatTerbuka[] {
  const siap = perangkatTerbuka(orgId).filter((p) => p.aktif && p.token);
  if (siap.length < 2 || strategiWa(orgId) !== 'bergantian') return siap;
  const giliran = (db.prepare('UPDATE organizations SET wa_giliran = wa_giliran + 1 WHERE id=? RETURNING wa_giliran').get(orgId) as { wa_giliran: number }).wa_giliran;
  return giliran % 2 === 0 ? siap : [siap[1]!, siap[0]!];
}

/** Alasan jelas bila tidak ada perangkat yang bisa dipakai. */
export function alasanTanpaPerangkat(orgId: string) {
  const p = perangkatTerbuka(orgId);
  const ket = p.map((x) => `Perangkat ${x.urutan} ${!x.token ? 'belum diisi' : !x.aktif ? 'nonaktif' : 'siap'}`);
  return `Tidak ada perangkat WhatsApp yang aktif (${ket.join(', ')}) — atur di Integrasi`;
}

const POLA_NOMOR_WA = /^(\+?62|0)8\d{7,12}$/;

/**
 * Simpan isian perangkat. Kolom token KOSONG = tidak diubah (form tidak pernah menampilkan token
 * asli); hapusToken = kosongkan. Mengembalikan ringkasan perubahan untuk audit (tanpa token).
 */
export function simpanPerangkatWa(orgId: string, isian: InputPerangkat[], strategi: string | undefined, oleh: string) {
  const ubahan: string[] = [];
  const lama = new Map(barisPerangkat(orgId).map((b) => [b.urutan, b]));
  for (const p of isian) {
    if (p.urutan !== 1 && p.urutan !== 2) continue;
    const b = lama.get(p.urutan);
    const token = bersih(p.token);
    if (token && (token.length < 8 || token.length > 200 || /\s/.test(token))) throw new Error(`Token Perangkat ${p.urutan} tidak valid (8–200 karakter, tanpa spasi)`);
    const nomorMentah = p.nomor === undefined ? undefined : bersih(p.nomor).replace(/[\s.-]/g, '');
    if (nomorMentah && !POLA_NOMOR_WA.test(nomorMentah)) throw new Error(`Nomor Perangkat ${p.urutan} tidak valid (mis. 0812xxxxxxx)`);
    const nama = p.nama === undefined ? (b?.nama ?? null) : (bersih(p.nama).slice(0, 60) || null);
    const nomor = nomorMentah === undefined ? (b?.nomor ?? null) : (nomorMentah || null);
    const tokenEnc = p.hapusToken ? null : token ? enkripsi(token) : (b?.token_enc ?? null);
    const aktif = p.aktif === undefined ? (b ? b.aktif : 1) : (p.aktif ? 1 : 0);
    const berubah = !b || nama !== b.nama || nomor !== b.nomor || tokenEnc !== b.token_enc || aktif !== b.aktif;
    if (!berubah) continue;
    db.prepare(`INSERT INTO wa_perangkat (id,organization_id,urutan,nama,nomor,token_enc,aktif,diubah_at,diubah_oleh) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(organization_id, urutan) DO UPDATE SET nama=excluded.nama, nomor=excluded.nomor, token_enc=excluded.token_enc, aktif=excluded.aktif, diubah_at=excluded.diubah_at, diubah_oleh=excluded.diubah_oleh`)
      .run(`wap_${randomBytes(10).toString('hex')}`, orgId, p.urutan, nama, nomor, tokenEnc, aktif, now(), oleh);
    ubahan.push(`Perangkat ${p.urutan}: ${[p.hapusToken ? 'token dihapus' : token ? 'token diganti' : null, aktif !== (b?.aktif ?? 1) ? (aktif ? 'diaktifkan' : 'dinonaktifkan') : null, nama !== (b?.nama ?? null) || nomor !== (b?.nomor ?? null) ? 'nama/nomor diubah' : null].filter(Boolean).join(', ') || 'diubah'}`);
  }
  if (strategi !== undefined) {
    const s = strategi === 'bergantian' ? 'bergantian' : 'cadangan';
    if (s !== strategiWa(orgId)) {
      db.prepare('UPDATE organizations SET wa_strategi=? WHERE id=?').run(s, orgId);
      ubahan.push(`strategi: ${STRATEGI_WA[s]}`);
    }
  }
  return ubahan;
}

/** Nomor tujuan disamarkan di log (6281234567890 → 628123•••890). */
const samarNomor = (n: string) => (n.length > 8 ? `${n.slice(0, 6)}•••${n.slice(-3)}` : n);

/** Catat satu percobaan kirim lewat perangkat perusahaan. Tanpa token, tanpa isi pesan. */
export function catatKirimWa(orgId: string | null, p: { urutan: number; nama: string | null } | null, tujuan: string, status: 'terkirim' | 'gagal', keterangan: string | null) {
  try {
    db.prepare('INSERT INTO wa_kirim_log (id,organization_id,perangkat,perangkat_nama,tujuan,status,keterangan,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(`wkl_${randomBytes(10).toString('hex')}`, orgId, p?.urutan ?? null, p?.nama ?? null, samarNomor(tujuan), status, keterangan ? keterangan.slice(0, 300) : null, now());
  } catch (e) { console.error('[wa] gagal mencatat log kirim', e instanceof Error ? e.message : e); }
}

export const logKirimWa = (orgId: string, limit = 30) => db.prepare(
  'SELECT * FROM wa_kirim_log WHERE organization_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?'
).all(orgId, limit) as { perangkat: number | null; perangkat_nama: string | null; tujuan: string; status: string; keterangan: string | null; created_at: string }[];

/**
 * Baca kartu Perangkat 1 & 2 dari FormIntegrasi. Kartu hanya dibaca bila penandanya (pNAda) ada,
 * supaya form lama/wizard yang tidak menampilkan kartu tidak mematikan perangkat.
 */
export function bacaIsianPerangkat(form: FormData): Pick<IntegrasiInput, 'perangkat' | 'strategi'> {
  const perangkat: InputPerangkat[] = [];
  for (const u of [1, 2] as const) {
    if (!form.has(`p${u}Ada`)) continue;
    const t = (n: string) => String(form.get(`p${u}${n}`) ?? '');
    perangkat.push({ urutan: u, nama: t('Nama'), nomor: t('Nomor'), token: t('Token'), hapusToken: form.get(`p${u}HapusToken`) === 'yes', aktif: form.get(`p${u}Aktif`) === 'yes' });
  }
  const strategi = form.has('waStrategi') ? String(form.get('waStrategi')) : undefined;
  return { perangkat, strategi };
}
