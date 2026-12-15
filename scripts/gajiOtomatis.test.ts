// Unit test gaji bulanan otomatis (lib/gajiOtomatis.ts) dengan tanggal SIMULASI:
//   npm run test:gaji
// Memakai database sementara yang baru (bukan data/invoiceku.db).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folder = mkdtempSync(join(tmpdir(), 'uji-gaji-'));
process.env.DATABASE_PATH = join(folder, 'uji.db');
process.env.SCHEDULER_ENABLED = 'false';
const { db } = await import('../src/lib/sqlite.ts');
await import('../src/lib/db.ts'); // migrasi skema
const G = await import('../src/lib/gajiOtomatis.ts');
// Data uji minimal (tanpa akun pengguna dsb.): kunci asing tidak relevan untuk rutin gaji.
db.pragma('foreign_keys = OFF');

/** Sisipkan baris dengan kolom wajib terisi otomatis (skema lengkap tidak perlu ditulis di test). */
function sisip(tabel: string, isi: Record<string, unknown>) {
  const kolom = db.prepare(`PRAGMA table_info(${tabel})`).all() as { name: string; notnull: number; dflt_value: unknown; type: string }[];
  const baris: Record<string, unknown> = { ...isi };
  for (const k of kolom) {
    if (k.name in baris || !k.notnull || k.dflt_value !== null) continue;
    baris[k.name] = /INT|REAL|NUM/i.test(k.type) ? 0 : k.name.endsWith('_at') ? new Date().toISOString() : `${k.name}-${Math.random().toString(36).slice(2, 8)}`;
  }
  const n = Object.keys(baris);
  db.prepare(`INSERT INTO ${tabel} (${n.join(',')}) VALUES (${n.map((x) => '@' + x).join(',')})`).run(baris);
}
const org = (id: string, zona: string, nonaktif = false) => sisip('organizations', { id, name: `PT ${id}`, zona, nonaktif_at: nonaktif ? '2026-01-01T00:00:00Z' : null });
const karyawan = (id: string, o: string, gaji: number, tunjangan: number, opsi: { nonaktif?: boolean; mulai?: string } = {}) =>
  sisip('karyawan', { id, organization_id: o, nama_lengkap: `Karyawan ${id}`, gaji, tunjangan, nonaktif_at: opsi.nonaktif ? '2026-01-01T00:00:00Z' : null, tanggal_mulai: opsi.mulai ?? null });
const baris = (o: string, bulan: string) => db.prepare('SELECT * FROM gaji_bulanan WHERE organization_id=? AND bulan=? ORDER BY karyawan_id').all(o, bulan) as any[];
const jumlahSemua = () => (db.prepare('SELECT count(*) n FROM gaji_bulanan').get() as { n: number }).n;
const T = (iso: string) => new Date(iso);

org('wib', 'Asia/Jakarta'); org('wita', 'Asia/Makassar'); org('wit', 'Asia/Jayapura'); org('mati', 'Asia/Jakarta', true);
karyawan('j1', 'wib', 5_000_000, 500_000); karyawan('j2', 'wib', 4_000_000, 0); karyawan('j3', 'wib', 3_000_000, 250_000);
karyawan('jx', 'wib', 9_000_000, 0, { nonaktif: true }); karyawan('jbaru', 'wib', 1_000_000, 0, { mulai: '2027-03-10' });
karyawan('a1', 'wita', 6_000_000, 100_000); karyawan('t1', 'wit', 7_000_000, 0); karyawan('m1', 'mati', 1, 1);

// 31/01/2027 15:04 UTC = 01/02 00.04 WIT · 31/01 23.04 WITA · 31/01 22.04 WIB
test('periode dihitung dari zona kantor, bukan UTC/zona server', () => {
  const wit = G.periodeDi('Asia/Jayapura', T('2027-01-31T15:04Z'));
  assert.deepEqual([wit.bulan, wit.sudahWaktunya], ['2027-02', false]);
  assert.equal(G.periodeDi('Asia/Jayapura', T('2027-01-31T15:05Z')).sudahWaktunya, true);
  assert.equal(G.periodeDi('Asia/Makassar', T('2027-01-31T15:05Z')).bulan, '2027-01');
  assert.equal(G.periodeDi('Asia/Makassar', T('2027-01-31T16:05Z')).bulan, '2027-02');
  assert.equal(G.periodeDi('Asia/Jakarta', T('2027-01-31T17:04Z')).sudahWaktunya, false);
  assert.equal(G.periodeDi('Asia/Jakarta', T('2027-01-31T17:05Z')).sudahWaktunya, true);
});

test('01/02 00.04 WIT: belum waktunya — tidak ada baris Februari, Januari WIT tidak dibuat (sudah lewat)', () => {
  // Januari WIB/WITA (periode berjalan mereka saat itu) ditandai sudah dibuat supaya uji fokus ke Februari.
  for (const o of ['wib', 'wita']) db.prepare("INSERT INTO gaji_otomatis_log (id,organization_id,bulan,zona,pemicu,mulai_at,selesai_at) VALUES (?,?,'2027-01','-','uji','x','x')").run('log-' + o, o);
  const r = G.jalankanGajiOtomatis({ pemicu: 'uji', kini: T('2027-01-31T15:04Z') });
  assert.equal(r.dibuat, 0);
  assert.equal(jumlahSemua(), 0);
});

test('01/02 00.05 WIT: hanya perusahaan WIT yang mendapat Februari', () => {
  const r = G.jalankanGajiOtomatis({ pemicu: 'jadwal', kini: T('2027-01-31T15:05Z') });
  assert.equal(r.dijalankan, 1);
  assert.equal(baris('wit', '2027-02').length, 1);
  assert.equal(baris('wita', '2027-02').length, 0);
  assert.equal(baris('wib', '2027-02').length, 0);
  assert.equal(baris('wit', '2027-01').length, 0);
});

test('pemanggilan kedua (jadwal, cron, halaman, langsung) tidak menggandakan apa pun', () => {
  const sebelum = jumlahSemua();
  assert.equal(G.jalankanGajiOtomatis({ pemicu: 'cron', kini: T('2027-01-31T15:30Z') }).dijalankan, 0);
  assert.equal(G.buatGajiPeriode('wit', { pemicu: 'uji', kini: T('2027-01-31T15:30Z') }).status, 'sudah');
  assert.equal(G.pastikanGajiPeriode('wit', T('2027-01-31T15:30Z')), null);
  assert.equal(jumlahSemua(), sebelum);
});

test('01/02 00.05 WITA lalu WIB: dari gaji & tunjangan terakhir; baris manual & dibayar tidak tertimpa', () => {
  G.jalankanGajiOtomatis({ pemicu: 'jadwal', kini: T('2027-01-31T16:05Z') });
  assert.equal(baris('wita', '2027-02').length, 1);
  assert.equal(baris('wib', '2027-02').length, 0, 'WIB masih 31/01 23.05');

  // Sebelum giliran WIB: baris j1 sudah diubah manual, j2 sudah ditandai dibayar.
  sisip('gaji_bulanan', { id: 'manual-j1', organization_id: 'wib', karyawan_id: 'j1', bulan: '2027-02', nama: 'Diubah manual', gaji: 1234, tunjangan: 5, bonus: 777, status: 'belum', created_at: 'x', updated_at: 'manual' });
  sisip('gaji_bulanan', { id: 'bayar-j2', organization_id: 'wib', karyawan_id: 'j2', bulan: '2027-02', nama: 'Sudah dibayar', gaji: 4321, tunjangan: 0, status: 'dibayar', dibayar_at: '2027-02-01T00:00:00Z', created_at: 'x', updated_at: 'bayar' });
  const awal = baris('wib', '2027-02').map((g) => JSON.stringify(g));

  const r = G.jalankanGajiOtomatis({ pemicu: 'jadwal', kini: T('2027-01-31T17:05Z') });
  const h = r.hasil.find((x) => x.org === 'wib')!;
  assert.equal(h.dibuat, 1); assert.equal(h.dilewati, 2);
  const kini = baris('wib', '2027-02');
  assert.deepEqual(kini.filter((g) => g.karyawan_id !== 'j3').map((g) => JSON.stringify(g)), awal, 'baris manual & dibayar identik');
  const j3 = kini.find((g) => g.karyawan_id === 'j3');
  assert.equal(j3.gaji, 3_000_000); assert.equal(j3.tunjangan, 250_000); assert.equal(j3.status, 'belum');
  assert.ok(!kini.some((g) => g.karyawan_id === 'jx'), 'karyawan nonaktif tidak ikut');
  assert.ok(!kini.some((g) => g.karyawan_id === 'jbaru'), 'belum mulai kerja di periode ini');
  assert.equal(baris('mati', '2027-02').length, 0, 'perusahaan nonaktif dilewati');
});

test('karyawan baru setelah proses berjalan ikut periode berikutnya', () => {
  karyawan('j4', 'wib', 2_000_000, 0);
  G.jalankanGajiOtomatis({ pemicu: 'jadwal', kini: T('2027-02-10T03:00Z') });
  assert.equal(G.pastikanGajiPeriode('wib', T('2027-02-10T03:00Z')), null);
  assert.ok(!baris('wib', '2027-02').some((g) => g.karyawan_id === 'j4'));
  G.jalankanGajiOtomatis({ pemicu: 'jadwal', kini: T('2027-02-28T17:05Z') }); // 01/03 00.05 WIB
  assert.ok(baris('wib', '2027-03').some((g) => g.karyawan_id === 'j4'));
});

test('jaring pengaman: penjadwal terlewat → halaman membuat periode berjalan sekali', () => {
  // Perusahaan WITA yang penjadwalnya tidak pernah sempat berjalan (Februari & Maret terlewat).
  // Halaman gaji dibuka 03/04/2027 09.00 WITA.
  org('wita2', 'Asia/Makassar'); karyawan('b1', 'wita2', 3_500_000, 0);
  const r = G.pastikanGajiPeriode('wita2', T('2027-04-03T01:00Z'))!;
  assert.equal(r.status, 'dibuat'); assert.equal(r.bulan, '2027-04'); assert.equal(r.dibuat, 1);
  assert.equal((db.prepare("SELECT pemicu FROM gaji_otomatis_log WHERE organization_id='wita2'").get() as any).pemicu, 'halaman');
  // Penjadwal menyusul: tidak menggandakan.
  G.jalankanGajiOtomatis({ pemicu: 'jadwal', kini: T('2027-04-03T01:01Z') });
  assert.equal(baris('wita2', '2027-04').length, 1);
  assert.equal(baris('wita2', '2027-03').length + baris('wita2', '2027-02').length, 0, 'periode yang terlewat tidak dibuat (sudah lewat)');
});

test('log eksekusi: waktu, perusahaan, jumlah dibuat/dilewati; tanpa nominal gaji', () => {
  const log = db.prepare("SELECT * FROM gaji_otomatis_log WHERE organization_id='wib' AND bulan='2027-02'").get() as any;
  assert.equal(log.dibuat, 1); assert.equal(log.dilewati, 2); assert.equal(log.pemicu, 'jadwal'); assert.equal(log.galat, null);
  assert.ok(log.mulai_at && log.selesai_at);
  const kolom = (db.prepare('PRAGMA table_info(gaji_otomatis_log)').all() as { name: string }[]).map((k) => k.name);
  assert.ok(!kolom.some((k) => /gaji|tunjangan|nominal|total/.test(k)));
});

test.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
