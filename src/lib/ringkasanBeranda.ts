import { db } from './sqlite';
import { isoDay } from './db';
import { mootaEnabled } from './moota';
import { ringkasIntegrasi } from './integrasi';
import { denganZona } from './waktu';
import { zonaPerusahaan } from './karyawan';

/**
 * Tiga kartu ringkasan di /admin (saldo rekening, omset tahun ini, invoice bulan ini) — per perusahaan
 * dan gabungan. Tidak ditampilkan di beranda perusahaan (keputusan pengguna 2026-12-22).
 *
 * Semua dihitung di server dengan SUM/COUNT SQL untuk SATU perusahaan; browser hanya menerima
 * angka jadi. "Hari ini" memakai zona kantor perusahaan (isoDay() mengikuti zona permintaan),
 * bukan UTC dan bukan zona server.
 *
 * Dasar invoice (sama dengan kartu Omset yang sudah ada di beranda, getDashboardView): invoice yang
 * tidak dihapus dan tidak dibatalkan, menurut TANGGAL TERBIT, nilai = invoices.total (termasuk PPN).
 * Lunas = sisa tagihan 0; jatuh tempo = belum lunas dan tanggal jatuh tempo sebelum hari ini.
 */

const DASAR = "i.organization_id=? AND i.deleted_at IS NULL AND i.status<>'cancelled'";

type Agregat = { jumlah: number; nilai: number };
const agregat = (org: string, dari: string, sampai: string, tambahan = '', ...args: unknown[]): Agregat => {
  const r = db.prepare(`SELECT count(*) jumlah, COALESCE(SUM(i.total),0) nilai FROM invoices i
    WHERE ${DASAR} AND i.issue_date BETWEEN ? AND ? ${tambahan}`).get(org, dari, sampai, ...args) as Agregat;
  return { jumlah: Number(r.jumlah) || 0, nilai: Number(r.nilai) || 0 };
};

/** Tanggal yang sama di bulan/tahun lain, dipotong ke hari terakhir bulan itu (29/02 → 28/02). */
function tanggalSetara(tahun: number, bulan: number, hari: number) {
  const akhir = new Date(Date.UTC(tahun, bulan, 0)).getUTCDate();
  return `${tahun}-${String(bulan).padStart(2, '0')}-${String(Math.min(hari, akhir)).padStart(2, '0')}`;
}

/** Perubahan persen; null bila pembandingnya 0 (tidak bisa dihitung persennya). */
export const perubahan = (kini: number, lalu: number) =>
  lalu > 0 ? { arah: kini > lalu ? 'naik' : kini < lalu ? 'turun' : 'tetap', persen: Math.round(((kini - lalu) / lalu) * 1000) / 10 } as const : null;

export function saldoRekening(org: string) {
  const integrasi = ringkasIntegrasi(org, '');
  const adaMutasi = Boolean(db.prepare('SELECT 1 FROM bank_mutations WHERE organization_id=? LIMIT 1').get(org));
  // Terhubung = secret webhook Moota perusahaan ini terpasang, atau jalur Moota lama (.env) aktif
  // dan sudah pernah mengirim mutasi untuk perusahaan ini.
  const terhubung = Boolean(integrasi?.moota.terpasang) || (mootaEnabled() && adaMutasi);
  // Rekening yang diubah "hanya invoice baru" (v53) menjadi baris baru; riwayat mutasinya tetap
  // tercatat pada baris lama. Telusuri pendahulunya lewat rekening_log supaya saldo terakhir tidak
  // hilang sampai mutasi berikutnya masuk.
  const garis = `WITH RECURSIVE garis(id) AS (SELECT b.id UNION
      SELECT l.bank_account_id FROM rekening_log l JOIN garis g ON l.bank_account_baru_id=g.id
       WHERE l.organization_id=b.organization_id AND l.status='berhasil')`;
  const rekening = (db.prepare(`SELECT b.id, b.bank_name, b.account_number,
      (${garis} SELECT m.balance FROM bank_mutations m WHERE m.bank_account_id IN (SELECT id FROM garis) AND m.balance IS NOT NULL
        ORDER BY COALESCE(m.mutation_at, m.received_at) DESC, m.received_at DESC LIMIT 1) saldo,
      (${garis} SELECT max(m.received_at) FROM bank_mutations m WHERE m.bank_account_id IN (SELECT id FROM garis)) diperbarui
    FROM bank_accounts b WHERE b.organization_id=? AND b.active=1 AND b.deleted_at IS NULL AND b.archived_at IS NULL
    ORDER BY b.created_at`).all(org) as any[]).map((r) => ({
      id: r.id as string, bank: r.bank_name as string,
      akhir4: String(r.account_number || '').replace(/\D+/g, '').slice(-4),
      saldo: r.saldo === null || r.saldo === undefined ? null : Number(r.saldo),
      diperbarui: (r.diperbarui as string | null) ?? null,
    }));
  const diketahui = rekening.filter((r) => r.saldo !== null);
  const terakhir = (db.prepare('SELECT max(received_at) FROM bank_mutations WHERE organization_id=?').pluck().get(org) as string | null)
    ?? integrasi?.moota.terakhir ?? null;
  return {
    terhubung,
    rekening,
    total: diketahui.reduce((s, r) => s + (r.saldo as number), 0),
    lengkap: diketahui.length === rekening.length,
    adaSaldo: diketahui.length > 0,
    terakhir,
  };
}

export function omsetTahunIni(org: string) {
  const hari = isoDay();
  const [t, b, h] = hari.split('-').map(Number) as [number, number, number];
  const dari = `${t}-01-01`;
  const kini = agregat(org, dari, hari);
  const lunas = agregat(org, dari, hari, 'AND i.balance<=0');
  const laluSampai = tanggalSetara(t - 1, b, h);
  const lalu = agregat(org, `${t - 1}-01-01`, laluSampai);
  return {
    tahun: t, dari, sampai: hari, laluDari: `${t - 1}-01-01`, laluSampai,
    total: kini.nilai, jumlah: kini.jumlah, lunas: lunas.nilai, belum: kini.nilai - lunas.nilai,
    lalu: lalu.nilai, banding: perubahan(kini.nilai, lalu.nilai),
  };
}

export function invoiceBulanIni(org: string) {
  const hari = isoDay();
  const [t, b, h] = hari.split('-').map(Number) as [number, number, number];
  const bulan = hari.slice(0, 7);
  const dari = `${bulan}-01`;
  const kini = agregat(org, dari, hari);
  const lunas = agregat(org, dari, hari, 'AND i.balance<=0');
  const tempo = agregat(org, dari, hari, 'AND i.balance>0 AND i.due_date<?', hari);
  const belum = { jumlah: kini.jumlah - lunas.jumlah - tempo.jumlah, nilai: kini.nilai - lunas.nilai - tempo.nilai };
  // Pembanding: bulan sebelumnya pada rentang tanggal yang sama (1 s.d. tanggal hari ini).
  const pt = b === 1 ? t - 1 : t, pb = b === 1 ? 12 : b - 1;
  const laluDari = `${pt}-${String(pb).padStart(2, '0')}-01`;
  const laluSampai = tanggalSetara(pt, pb, h);
  const lalu = agregat(org, laluDari, laluSampai);
  return {
    bulan, dari, sampai: hari, laluDari, laluSampai,
    jumlah: kini.jumlah, total: kini.nilai, lunas, belum, tempo,
    lalu, banding: perubahan(kini.nilai, lalu.nilai),
  };
}

export function ringkasanBeranda(org: string) {
  return { saldo: saldoRekening(org), omset: omsetTahunIni(org), bulan: invoiceBulanIni(org) };
}

/**
 * Gabungan tiga kartu untuk SEMUA perusahaan (beranda /admin, super admin utama saja — penjaga
 * aksesnya di halaman). Tiap perusahaan dihitung dengan zona kantornya sendiri ("hari ini",
 * "bulan ini" bisa berbeda di pergantian hari), lalu dijumlahkan; persentase dihitung ulang dari
 * jumlahnya. Rentang tanggal yang ditampilkan mengikuti zona permintaan.
 */
export function ringkasanGabungan() {
  const orgs = db.prepare('SELECT id, name, singkatan FROM organizations ORDER BY created_at').all() as { id: string; name: string; singkatan: string | null }[];
  const tampil = ringkasanBerandaKosong();
  const perusahaan: { id: string; nama: string; singkat: string; total: number; adaSaldo: boolean }[] = [];
  let belumTerhubung = 0, terakhir: string | null = null;
  const tambah = (a: Agregat, b: Agregat) => { a.jumlah += b.jumlah; a.nilai += b.nilai; };
  for (const o of orgs) {
    const r = denganZona(zonaPerusahaan(o.id), () => ringkasanBeranda(o.id));
    if (r.saldo.terhubung) perusahaan.push({ id: o.id, nama: o.name, singkat: o.singkatan || o.name, total: r.saldo.total, adaSaldo: r.saldo.adaSaldo });
    else belumTerhubung++;
    if (r.saldo.terakhir && (!terakhir || r.saldo.terakhir > terakhir)) terakhir = r.saldo.terakhir;
    tampil.omset.total += r.omset.total; tampil.omset.jumlah += r.omset.jumlah;
    tampil.omset.lunas += r.omset.lunas; tampil.omset.belum += r.omset.belum; tampil.omset.lalu += r.omset.lalu;
    tampil.bulan.jumlah += r.bulan.jumlah; tampil.bulan.total += r.bulan.total;
    tambah(tampil.bulan.lunas, r.bulan.lunas); tambah(tampil.bulan.belum, r.bulan.belum);
    tambah(tampil.bulan.tempo, r.bulan.tempo); tambah(tampil.bulan.lalu, r.bulan.lalu);
  }
  tampil.omset.banding = perubahan(tampil.omset.total, tampil.omset.lalu);
  tampil.bulan.banding = perubahan(tampil.bulan.total, tampil.bulan.lalu.nilai);
  const total = perusahaan.reduce((n, p) => n + p.total, 0);
  tampil.saldo = { ...tampil.saldo, terhubung: perusahaan.length > 0, total, adaSaldo: perusahaan.some((p) => p.adaSaldo), terakhir };
  return { ...tampil, gabungan: { perusahaan, total, adaSaldo: tampil.saldo.adaSaldo, belumTerhubung } };
}

/** Kerangka bernilai nol dengan rentang tanggal menurut zona permintaan (dasar penjumlahan). */
function ringkasanBerandaKosong() {
  const o = omsetTahunIni('__tidak_ada__');
  const b = invoiceBulanIni('__tidak_ada__');
  return {
    saldo: { terhubung: false, rekening: [] as ReturnType<typeof saldoRekening>['rekening'], total: 0, lengkap: true, adaSaldo: false, terakhir: null as string | null },
    omset: { ...o, banding: o.banding as ReturnType<typeof perubahan> },
    bulan: { ...b, lunas: { ...b.lunas }, belum: { ...b.belum }, tempo: { ...b.tempo }, lalu: { ...b.lalu }, banding: b.banding as ReturnType<typeof perubahan> },
  };
}
