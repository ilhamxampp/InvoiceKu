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
    fonnteToken: dekripsi(b?.fonnte_token_enc),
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
    fonnte: { terpasang: Boolean(t.fonnteToken), samar: samarkan(t.fonnteToken), rusak: Boolean(b.fonnte_token_enc) && !t.fonnteToken },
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

export type IntegrasiInput = {
  fonnteToken?: string; mootaSecret?: string; mootaApiToken?: string;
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

  if (input.hapusFonnte) ubah('fonnte_token_enc', null); else if (v.fonnte) ubah('fonnte_token_enc', enkripsi(v.fonnte));
  if (input.hapusMoota) ubah('moota_secret_enc', null); else if (v.moota) ubah('moota_secret_enc', enkripsi(v.moota));
  if (input.hapusMootaApi) ubah('moota_api_token_enc', null); else if (v.api) ubah('moota_api_token_enc', enkripsi(v.api));

  if (v.moota && !org.webhook_kode) {
    const diminta = bersih(input.webhookKode).toLowerCase();
    let kode = kodeWebhookSah(diminta) ? diminta : buatKodeWebhook();
    if (db.prepare('SELECT 1 FROM organizations WHERE webhook_kode=?').get(kode)) kode = buatKodeWebhook();
    ubah('webhook_kode', kode);
  }
  if (!set.length) return { berubah: false };

  ubah('integrasi_diubah_at', now());
  ubah('integrasi_diubah_oleh', oleh);
  db.prepare(`UPDATE organizations SET ${set.join(', ')} WHERE id=?`).run(...nilai, orgId);
  audit(orgId, 'organization', orgId, 'integrasi', {
    fonnte: input.hapusFonnte ? 'dihapus' : v.fonnte ? 'diganti' : undefined,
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
