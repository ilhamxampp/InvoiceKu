import './env';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { db, databasePath } from './sqlite';
import { now, audit } from './db';
import { GalatKolom } from './formPintar';

/**
 * Foto KTP & NPWP karyawan. Diunggah karyawan SENDIRI di staff.invoiceku.test (apa pun jabatan /
 * perannya); dilihat oleh karyawan itu, superuser perusahaannya (staff & invoiceku.test), dan
 * dashboard admin. Berkas di data/dokumen-karyawan/<karyawan>-<jenis>.<ext> — di luar folder
 * publik dan tidak ikut cadangan database; selalu disajikan lewat endpoint yang memeriksa hak.
 */
export const JENIS_DOKUMEN = { ktp: 'KTP', npwp: 'NPWP' } as const;
export type JenisDokumen = keyof typeof JENIS_DOKUMEN;
export const jenisSah = (v: unknown): JenisDokumen | null => (v === 'ktp' || v === 'npwp' ? v : null);

export const MAKS_DOKUMEN = 5 * 1024 * 1024;
const TIPE: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const folder = () => join(dirname(databasePath), 'dokumen-karyawan');
const kolom = (jenis: JenisDokumen) => (jenis === 'ktp' ? 'ktp_berkas' : 'npwp_berkas');

type PunyaDokumen = { id: string; organization_id: string; ktp_berkas?: string | null; npwp_berkas?: string | null };

/** Simpan / ganti foto KTP atau NPWP milik karyawan `k`. */
export async function simpanDokumen(k: PunyaDokumen, jenis: JenisDokumen, file: File | null) {
  const label = JENIS_DOKUMEN[jenis];
  if (!file || !file.size) throw new GalatKolom('berkas', `Pilih foto ${label} dulu`);
  if (file.size > MAKS_DOKUMEN) throw new GalatKolom('berkas', `Foto ${label} maksimal 5 MB`);
  const ext = TIPE[file.type];
  if (!ext) throw new GalatKolom('berkas', `Foto ${label} harus JPG, PNG, atau WEBP`);
  mkdirSync(folder(), { recursive: true });
  const nama = `${k.id}-${jenis}.${ext}`;
  const lama = k[kolom(jenis)];
  if (lama && lama !== nama) { try { unlinkSync(join(folder(), lama)); } catch { /* sudah tidak ada */ } }
  writeFileSync(join(folder(), nama), Buffer.from(await file.arrayBuffer()));
  db.prepare(`UPDATE karyawan SET ${kolom(jenis)}=?, updated_at=? WHERE id=?`).run(nama, now(), k.id);
  audit(k.organization_id, 'karyawan', k.id, `dokumen_${jenis}_diunggah`, null);
}

/** Hapus foto KTP / NPWP. */
export function hapusDokumen(k: PunyaDokumen, jenis: JenisDokumen) {
  const lama = k[kolom(jenis)];
  if (lama) { try { unlinkSync(join(folder(), lama)); } catch { /* sudah tidak ada */ } }
  db.prepare(`UPDATE karyawan SET ${kolom(jenis)}=NULL, updated_at=? WHERE id=?`).run(now(), k.id);
  audit(k.organization_id, 'karyawan', k.id, `dokumen_${jenis}_dihapus`, null);
}

/** Hapus semua berkas dokumen karyawan (dipanggil saat karyawan / perusahaan dihapus). */
export function hapusBerkasDokumen(berkas: (string | null | undefined)[]) {
  for (const b of berkas) if (b && /^[a-z0-9_-]+\.(jpg|png|webp)$/.test(b)) { try { unlinkSync(join(folder(), b)); } catch { /* sudah tidak ada */ } }
}

/** Respons berisi gambar dokumen, atau 404. Tidak di-cache bersama dan tidak bisa di-sniff. */
export function responDokumen(k: PunyaDokumen | null | undefined, jenis: JenisDokumen | null) {
  const nama = k && jenis ? k[kolom(jenis)] : null;
  if (!nama || !/^[a-z0-9_-]+\.(jpg|png|webp)$/.test(nama)) return new Response('Tidak ada dokumen', { status: 404 });
  const p = join(folder(), nama);
  if (!existsSync(p)) return new Response('Tidak ada dokumen', { status: 404 });
  const ext = nama.split('.').pop()!;
  return new Response(readFileSync(p), {
    headers: { 'Content-Type': ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename="${jenis}-${k!.id}.${ext}"` },
  });
}

/** Karyawan (dengan kolom dokumen) berdasarkan id, untuk pemeriksaan hak di endpoint. */
export const karyawanDokumen = (id: string) =>
  db.prepare('SELECT id, organization_id, nama_lengkap, ktp_berkas, npwp_berkas, updated_at FROM karyawan WHERE id=?').get(id) as (PunyaDokumen & { nama_lengkap: string; updated_at: string | null }) | undefined;
