import './env';
import { db } from './sqlite';
import { now, audit, getOrganization } from './db';
import { enkripsi, dekripsi, samarkan } from './rahasia';

/**
 * Integrasi WhatsApp Gateway (Fonnte) milik perusahaan.
 *
 * Token disimpan terenkripsi (AES-256-GCM, lihat rahasia.ts) dan tidak pernah dikirim balik
 * ke peramban — tampilan hanya menerima versi tersamar (••••a91f). Tanpa token, pesan
 * WhatsApp berjalan dalam MODE SIMULASI: dicatat di log pengiriman, tidak benar-benar dikirim.
 *
 * Yang boleh mengubah: Master Admin (izin 'integrasi.kelola'). Pemeriksaan izin ada di pemanggil.
 */

const baris = (orgId: string) => db.prepare(
  'SELECT id, name, fonnte_token_enc, integrasi_diubah_at, integrasi_diubah_oleh FROM organizations WHERE id=?'
).get(orgId) as any;

/** Nilai asli (terbuka). HANYA untuk dipakai di server, jangan pernah dikirim ke tampilan. */
export function integrasiTerbuka(orgId: string | null | undefined) {
  const b = orgId ? baris(orgId) : null;
  return { fonnteToken: dekripsi(b?.fonnte_token_enc) };
}

/** Ringkasan aman untuk tampilan. */
export function ringkasIntegrasi(orgId: string) {
  const b = baris(orgId);
  if (!b) return null;
  const t = integrasiTerbuka(orgId);
  return {
    fonnte: { terpasang: Boolean(t.fonnteToken), samar: samarkan(t.fonnteToken), rusak: Boolean(b.fonnte_token_enc) && !t.fonnteToken },
    diubahAt: b.integrasi_diubah_at as string | null,
    diubahOleh: b.integrasi_diubah_oleh as string | null,
  };
}

export type IntegrasiInput = { fonnteToken?: string; hapusFonnte?: boolean };

const bersih = (v: string | undefined) => String(v || '').trim();

/**
 * Menyimpan integrasi. Kolom yang DIKOSONGKAN berarti "tidak diubah" (form tidak pernah
 * menampilkan token aslinya); untuk menghapus dipakai centang hapusFonnte.
 */
export function simpanIntegrasi(orgId: string, input: IntegrasiInput, oleh: string) {
  if (!getOrganization(orgId)) throw new Error('Perusahaan tidak ditemukan');
  const fonnte = bersih(input.fonnteToken);
  if (fonnte && (fonnte.length < 8 || fonnte.length > 200 || /\s/.test(fonnte))) throw new Error('Token Fonnte tidak valid (8–200 karakter, tanpa spasi)');
  if (!input.hapusFonnte && !fonnte) return { berubah: false };

  db.prepare('UPDATE organizations SET fonnte_token_enc=?, integrasi_diubah_at=?, integrasi_diubah_oleh=? WHERE id=?')
    .run(input.hapusFonnte ? null : enkripsi(fonnte), now(), oleh, orgId);
  audit(orgId, 'organization', orgId, 'integrasi', { fonnte: input.hapusFonnte ? 'dihapus' : 'diganti' }, oleh);
  return { berubah: true };
}

/** Batas tombol "Kirim pesan tes": 5 per menit per pengguna, supaya kuota gateway tidak terkuras. */
const tesTerakhir = new Map<string, number[]>();
export function bolehTesWa(kunci: string): boolean {
  const t = Date.now();
  const daftar = (tesTerakhir.get(kunci) || []).filter((x) => t - x < 60_000);
  if (daftar.length >= 5) return false;
  daftar.push(t);
  tesTerakhir.set(kunci, daftar);
  return true;
}
