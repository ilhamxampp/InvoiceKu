import './env';
import bcrypt from 'bcryptjs';
import { db } from './sqlite';
import {
  addDays, createOrganization, buatPengguna, createCustomer, createInvoice, createBankAccount, createQuote, createRecurring,
  recordPayment, verifikasiPembayaran, tolakPembayaran, cancelInvoice, runAutomation,
  queueJob, markJob, updateKop, isoDay, uid, now, ingestMutation,
} from './db';
import { buatCicilan, sinkronCicilanGaji } from './cicilan';
import { buatGajiPeriode } from './gajiOtomatis';
import { nomorTiketBaru } from './tiket';

/**
 * DATA DEMO — seluruhnya fiktif.
 *
 * Nama perusahaan, orang, pelanggan, alamat, NPWP, NIB, rekening, dan nominal di bawah ini
 * karangan. Semua email memakai domain .test (dicadangkan, tidak pernah bisa menerima surat).
 *
 * Nomor telepon & WhatsApp sengaja TIDAK VALID:
 *   - pelanggan & perusahaan memakai format telepon tetap (0274-555-xxxx);
 *   - karyawan & admin platform memakai awalan 0000- (mis. 0000-1000-0101).
 * Keduanya ditolak normalisasi WhatsApp (lib/notify.ts → normalizePhone), sehingga walau
 * seseorang menyalakan NOTIFY_MODE=live, tidak ada pesan yang bisa terkirim ke nomor orang lain.
 *
 * Nomor rekening karangan diawali 000 / 999 (mis. 000-111-2222, 0001000101).
 *
 * Akun demo (kata sandinya tertulis di README, tersimpan sebagai hash bcrypt) ada di AKUN_DEMO.
 * Pelanggan tidak punya akun; ia membuka tagihan lewat tautan portal bertoken.
 */

const SANDI_KARYAWAN = 'Karyawan#2026';

export const AKUN_DEMO = {
  // Portal platform (/admin)
  superAdminUtama: { email: 'superadmin@invoiceku.test', sandi: 'Super#2026', peran: 'Super admin utama (platform)' },
  superAdmin: { email: 'platform.admin@invoiceku.test', sandi: 'Platform#2026', peran: 'Super admin (platform)' },
  ownerPlatform: { email: 'platform.owner@invoiceku.test', sandi: 'Owner#2026', peran: 'Owner (platform, lihat saja)' },
  // Aplikasi penagihan — PT Contoh Sejahtera
  master: { email: 'master@contohsejahtera.test', sandi: 'Master#2026', peran: 'Super admin perusahaan (master utama)' },
  pemilik: { email: 'pemilik@contohsejahtera.test', sandi: 'Pemilik#2026', peran: 'Pemilik' },
  admin: { email: 'admin@contohsejahtera.test', sandi: 'Admin#2026', peran: 'Admin' },
  staf: { email: 'staf@contohsejahtera.test', sandi: 'Staf#2026', peran: 'Staf (hanya portal staff)' },
  noc: { email: 'noc@contohsejahtera.test', sandi: 'Noc#2026', peran: 'NOC (lihat saja)' },
  teknisi: { email: 'teknisi@contohsejahtera.test', sandi: 'Teknisi#2026', peran: 'Teknisi (lihat saja)' },
  // Pemilik dua perusahaan lain
  pemilikB: { email: 'pemilik@rekaanmandiri.test', sandi: 'Pemilik#2026', peran: 'Pemilik CV Rekaan Mandiri' },
  pemilikC: { email: 'pemilik@fiktifnusantara.test', sandi: 'Pemilik#2026', peran: 'Pemilik PT Fiktif Nusantara Jaya' },
  // Contoh karyawan biasa (semua karyawan lain memakai sandi yang sama)
  karyawan: { email: 'dewi.lestari@contohsejahtera.test', sandi: SANDI_KARYAWAN, peran: 'Karyawan (portal staff)' },
};
/** Token portal tetap untuk satu pelanggan demo, supaya tautannya bisa ditulis di README. */
export const TOKEN_PORTAL_DEMO = 'demo-pt-nusantara-demo';

const kosong = () => !db.prepare('SELECT 1 FROM organizations LIMIT 1').get();

/** Seed otomatis hanya di mode pengembangan, pada basis data kosong, dan bila tidak dimatikan. */
let sudahDicek = false;
export function pastikanDataDemo() {
  if (sudahDicek) return;
  sudahDicek = true;
  if (process.env.SEED_DEMO === 'false') return;
  if (process.env.NODE_ENV === 'production' && process.env.SEED_DEMO !== 'true') return;
  if (kosong()) isiDataDemo();
}

/* ---------- bantuan tanggal (WIB) ---------- */

const ZONA = 'Asia/Jakarta';
/** Tanggal kalender WIB n hari dari hari ini, 'YYYY-MM-DD'. */
const tgl = (n: number) => addDays(new Date(), n);
/** Cap waktu ISO (UTC) untuk jam WIB pada tanggal tertentu. */
const jamWib = (tanggal: string, jam: number, menit: number) =>
  new Date(`${tanggal}T${String(jam).padStart(2, '0')}:${String(menit).padStart(2, '0')}:00+07:00`).toISOString();
const hariDalamMinggu = (tanggal: string) => new Date(`${tanggal}T12:00:00+07:00`).getUTCDay();
/** Bilangan semu-acak yang stabil (sama setiap seed dijalankan) dari sebuah teks. */
const acak = (teks: string) => {
  let h = 2166136261;
  for (const c of teks) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) / 4294967295;
};
const bulanLalu = (bulan: string) => {
  const [y, m] = bulan.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

export function isiDataDemo() {
  if (!kosong()) throw new Error('Basis data sudah berisi data. Jalankan "npm run seed -- --reset" untuk mengosongkannya dulu.');

  const hasil = db.transaction(() => {
    const platform = isiPlatform();
    const a = isiPerusahaanUtama();
    const b = isiPerusahaanLain({
      name: 'CV Rekaan Mandiri', singkatan: 'CRM', email: 'kantor@rekaanmandiri.test', phone: '022-555-0300',
      address: 'Jl. Rekaan No. 12, Bandung, Jawa Barat 40000', letterCity: 'Bandung',
      nib: '0000000000002', npwp: '00.000.000.0-000.002', prefix: ['CRM', 'CRMP', 'CRMK'],
      pemilik: { name: 'Hendra Wiryawan (Contoh)', ...AKUN_DEMO.pemilikB }, kantor: { nama: 'Kantor Bandung (Contoh)', lat: -6.9175, lng: 107.6191 },
    });
    const c = isiPerusahaanLain({
      name: 'PT Fiktif Nusantara Jaya', singkatan: 'FNJ', email: 'halo@fiktifnusantara.test', phone: '031-555-0400',
      address: 'Jl. Fiktif Raya No. 3, Surabaya, Jawa Timur 60000', letterCity: 'Surabaya',
      nib: '0000000000003', npwp: '00.000.000.0-000.003', prefix: ['FNJ', 'FNJP', 'FNJK'],
      pemilik: { name: 'Ratna Kusuma (Contoh)', ...AKUN_DEMO.pemilikC }, kantor: { nama: 'Kantor Surabaya (Contoh)', lat: -7.2575, lng: 112.7521 },
    });

    // 15 karyawan: 7 di PT Contoh Sejahtera, 5 di CV Rekaan Mandiri, 3 di PT Fiktif Nusantara Jaya.
    const karyawanA = isiKaryawan(a.org.id, a.master.id, a.kantorId, a.divisi, [
      { nama: 'Dewi Lestari (Contoh)', email: AKUN_DEMO.karyawan.email, jabatan: 'Admin', jk: 'P', gaji: 5_500_000, tunjangan: 750_000 },
      { nama: 'Andi Saputra (Contoh)', email: AKUN_DEMO.teknisi.email, jabatan: 'Teknisi', jk: 'L', gaji: 4_800_000, tunjangan: 600_000, akunAda: a.teknisi.id },
      { nama: 'Rudi Hartono (Contoh)', email: AKUN_DEMO.noc.email, jabatan: 'NOC', jk: 'L', gaji: 5_000_000, tunjangan: 600_000, akunAda: a.noc.id },
      { nama: 'Fitri Handayani (Contoh)', email: AKUN_DEMO.staf.email, jabatan: 'Admin', jk: 'P', gaji: 4_500_000, tunjangan: 500_000, akunAda: a.staf.id },
      { nama: 'Bayu Pratama (Contoh)', email: 'bayu.pratama@contohsejahtera.test', jabatan: 'Teknisi', jk: 'L', gaji: 4_600_000, tunjangan: 550_000 },
      { nama: 'Maya Anggraini (Contoh)', email: 'maya.anggraini@contohsejahtera.test', jabatan: 'Direktur', jk: 'P', gaji: 12_000_000, tunjangan: 2_000_000 },
      { nama: 'Joko Susilo (Contoh)', email: 'joko.susilo@contohsejahtera.test', jabatan: 'Teknisi', jk: 'L', gaji: 4_300_000, tunjangan: 500_000, kontrak: true },
    ]);
    const karyawanB = isiKaryawan(b.org.id, b.pemilik.id, b.kantorId, b.divisi, [
      { nama: 'Agus Wibowo (Contoh)', email: 'agus.wibowo@rekaanmandiri.test', jabatan: 'Direktur', jk: 'L', gaji: 9_000_000, tunjangan: 1_500_000 },
      { nama: 'Lina Marlina (Contoh)', email: 'lina.marlina@rekaanmandiri.test', jabatan: 'Admin', jk: 'P', gaji: 4_200_000, tunjangan: 400_000 },
      { nama: 'Eko Prasetyo (Contoh)', email: 'eko.prasetyo@rekaanmandiri.test', jabatan: 'Teknisi', jk: 'L', gaji: 4_100_000, tunjangan: 450_000 },
      { nama: 'Nina Kartika (Contoh)', email: 'nina.kartika@rekaanmandiri.test', jabatan: 'NOC', jk: 'P', gaji: 4_700_000, tunjangan: 500_000 },
      { nama: 'Doni Setiawan (Contoh)', email: 'doni.setiawan@rekaanmandiri.test', jabatan: 'Teknisi', jk: 'L', gaji: 4_000_000, tunjangan: 400_000, kontrak: true },
    ]);
    const karyawanC = isiKaryawan(c.org.id, c.pemilik.id, c.kantorId, c.divisi, [
      { nama: 'Wahyu Nugroho (Contoh)', email: 'wahyu.nugroho@fiktifnusantara.test', jabatan: 'Direktur', jk: 'L', gaji: 10_000_000, tunjangan: 1_750_000 },
      { nama: 'Sri Wulandari (Contoh)', email: 'sri.wulandari@fiktifnusantara.test', jabatan: 'Admin', jk: 'P', gaji: 4_400_000, tunjangan: 450_000 },
      { nama: 'Yusuf Hidayat (Contoh)', email: 'yusuf.hidayat@fiktifnusantara.test', jabatan: 'Teknisi', jk: 'L', gaji: 4_250_000, tunjangan: 500_000 },
    ]);

    for (const [org, daftar] of [[a.org.id, karyawanA], [b.org.id, karyawanB], [c.org.id, karyawanC]] as const) {
      isiAbsensiSebulan(org, daftar);
    }
    isiCuti(a.org.id, karyawanA, a.master.id);
    isiCuti(b.org.id, karyawanB, b.pemilik.id);
    isiPinjaman(a.org.id, karyawanA, a.master.id);
    isiPinjaman(b.org.id, karyawanB.slice(0, 2), b.pemilik.id);
    isiTiketDanTugas(a.org.id, karyawanA, a.master, a.pelanggan, a.divisi);
    isiTiketDanTugas(b.org.id, karyawanB, b.pemilik, [], b.divisi);
    isiPengumuman(a.org.id, a.master.id);
    isiPengumuman(b.org.id, b.pemilik.id);
    isiMutasi(a.org.id);

    // Gaji bulan lalu (sudah dibayar) dan bulan berjalan (belum), lewat pembuat gaji bawaan aplikasi.
    const bulanIni = isoDay().slice(0, 7);
    const pertengahanBulanLalu = new Date(`${bulanLalu(bulanIni)}-15T12:00:00+07:00`);
    for (const org of [a.org.id, b.org.id, c.org.id]) {
      buatGajiPeriode(org, { pemicu: 'cron', kini: pertengahanBulanLalu });
      buatGajiPeriode(org, { pemicu: 'cron' });
    }
    sinkronCicilanGaji({});
    db.prepare("UPDATE gaji_bulanan SET status='dibayar', dibayar_at=?, dibayar_oleh=? WHERE bulan=?")
      .run(jamWib(`${bulanIni}-01`, 9, 0), a.master.id, bulanLalu(bulanIni));

    return { platform, org: a.org, master: a.master, admin: a.admin };
  })();

  console.log(`[invoiceku] data demo dibuat per ${isoDay()}: 3 perusahaan, 15 karyawan, 12 pelanggan, 20 invoice`);
  return hasil;
}

/* ---------- portal platform (/admin) ---------- */

function isiPlatform() {
  const tambah = (a: { name: string; email: string; sandi: string; peran: string; utama: number; phone: string }) => {
    const id = uid('pla');
    db.prepare('INSERT INTO platform_admins (id,name,email,password_hash,utama,active,created_by,created_at,peran,phone) VALUES (?,?,?,?,?,1,?,?,?,?)')
      .run(id, a.name, a.email, bcrypt.hashSync(a.sandi, 10), a.utama, 'seed', now(), a.peran, a.phone);
    return id;
  };
  const utama = tambah({ name: 'Super Admin Contoh', email: AKUN_DEMO.superAdminUtama.email, sandi: AKUN_DEMO.superAdminUtama.sandi, peran: 'admin', utama: 1, phone: '0000-9000-0001' });
  tambah({ name: 'Admin Platform Contoh', email: AKUN_DEMO.superAdmin.email, sandi: AKUN_DEMO.superAdmin.sandi, peran: 'admin', utama: 0, phone: '0000-9000-0002' });
  tambah({ name: 'Owner Platform Contoh', email: AKUN_DEMO.ownerPlatform.email, sandi: AKUN_DEMO.ownerPlatform.sandi, peran: 'owner', utama: 0, phone: '0000-9000-0003' });
  // Dua template pesan massal contoh (halaman /admin/wa).
  for (const [nama, isi] of [
    ['Pengingat rapat bulanan (contoh)', 'Halo $nama, rapat bulanan $perusahaan diadakan Jumat pukul 09.00 WIB di ruang rapat. Terima kasih.'],
    ['Info libur nasional (contoh)', 'Halo $nama, kantor $perusahaan libur pada tanggal merah minggu ini. Absensi tidak diperlukan.'],
  ]) {
    db.prepare('INSERT INTO wa_template (id,nama,isi,dibuat_oleh,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(uid('wat'), nama, isi, utama, now(), now());
  }
  return { utama };
}

/* ---------- perusahaan utama: penagihan lengkap ---------- */

function kantorDanDivisi(org: string, kantor: { nama: string; lat: number; lng: number }, divisi: string[]) {
  const kantorId = uid('ktr');
  db.prepare('INSERT INTO kantor_lokasi (id,organization_id,nama,lat,lng,radius,created_at,zona) VALUES (?,?,?,?,?,?,?,?)')
    .run(kantorId, org, kantor.nama, kantor.lat, kantor.lng, 150, now(), ZONA);
  const ids: Record<string, string> = {};
  for (const nama of divisi) {
    ids[nama] = uid('div');
    db.prepare('INSERT INTO divisi (id,organization_id,nama,created_at) VALUES (?,?,?,?)').run(ids[nama], org, nama, now());
  }
  return { kantorId, divisi: ids };
}

function isiPerusahaanUtama() {
  const org = createOrganization({
    name: 'PT Contoh Sejahtera', email: 'keuangan@contohsejahtera.test', phone: '0274-555-0100',
    address: 'Jl. Contoh Raya No. 1, Sleman, D.I. Yogyakarta 55281', letterCity: 'Yogyakarta',
    nib: '0000000000001', npwp: '00.000.000.0-000.001', taxStatus: 'pkp',
    invoicePrefix: 'INV', quotePrefix: 'PNW', paymentPrefix: 'KWT', paymentTerms: 14,
    signerName: 'Budi Contoh', signerTitle: 'Direktur',
  } as any, 'seed');
  const master = buatPengguna({ organizationId: org.id, name: 'Rina Master (Contoh)', email: AKUN_DEMO.master.email, password: AKUN_DEMO.master.sandi, role: 'master', jobTitle: 'Direktur Keuangan', masterUtama: true, actorId: 'seed' });
  updateKop(org.id, { name: org.name, email: org.email, phone: org.phone, address: org.address, letterCity: 'Yogyakarta', nib: org.nib, npwp: org.npwp, taxStatus: 'pkp' } as any, master.id);
  db.prepare("UPDATE organizations SET singkatan='PCS' WHERE id=?").run(org.id);
  const pemilik = buatPengguna({ organizationId: org.id, name: 'Budi Contoh', email: AKUN_DEMO.pemilik.email, password: AKUN_DEMO.pemilik.sandi, role: 'owner', jobTitle: 'Pemilik', actorId: master.id });
  const admin = buatPengguna({ organizationId: org.id, name: 'Dodi Admin (Contoh)', email: AKUN_DEMO.admin.email, password: AKUN_DEMO.admin.sandi, role: 'admin', jobTitle: 'Staf Penagihan', actorId: master.id });
  const staf = buatPengguna({ organizationId: org.id, name: 'Fitri Handayani (Contoh)', email: AKUN_DEMO.staf.email, password: AKUN_DEMO.staf.sandi, role: 'staf', actorId: master.id });
  const noc = buatPengguna({ organizationId: org.id, name: 'Rudi Hartono (Contoh)', email: AKUN_DEMO.noc.email, password: AKUN_DEMO.noc.sandi, role: 'noc', actorId: master.id });
  const teknisi = buatPengguna({ organizationId: org.id, name: 'Andi Saputra (Contoh)', email: AKUN_DEMO.teknisi.email, password: AKUN_DEMO.teknisi.sandi, role: 'teknisi', actorId: master.id });
  const { kantorId, divisi } = kantorDanDivisi(org.id, { nama: 'Kantor Pusat (Contoh)', lat: -7.7156, lng: 110.3556 }, ['Jaringan', 'Administrasi', 'Lapangan']);

  const bca = createBankAccount({ organizationId: org.id, bankName: 'Bank Contoh', accountNumber: '000-111-2222', accountHolder: 'PT Contoh Sejahtera', actorId: master.id });
  createBankAccount({ organizationId: org.id, bankName: 'Bank Demo Syariah', accountNumber: '999-000-1111', accountHolder: 'PT Contoh Sejahtera', actorId: master.id });

  const pelanggan = [
    ['PT Nusantara Demo', 'company', 'keuangan@nusantarademo.test', '0274-555-0201', 'Jl. Demo No. 2, Yogyakarta'],
    ['CV Mitra Demo', 'company', 'admin@mitrademo.test', '0274-555-0202', 'Jl. Contoh No. 3, Sleman'],
    ['PT Sinar Fiktif Abadi', 'company', 'finance@sinarfiktif.test', '0274-555-0203', 'Jl. Karangan No. 4, Bantul'],
    ['CV Data Rekaan', 'company', 'billing@datarekaan.test', '0274-555-0204', 'Jl. Ilustrasi No. 5, Yogyakarta'],
    ['Toko Contoh Makmur', 'company', 'toko@contohmakmur.test', '0274-555-0205', 'Jl. Percobaan No. 6, Kulon Progo'],
    ['Budi Santoso (Contoh)', 'person', 'budi@contoh.test', '0274-555-0206', 'Jl. Sampel No. 7, Sleman'],
    ['Siti Rahma (Contoh)', 'person', 'siti@contoh.test', '0274-555-0207', 'Jl. Uji Coba No. 8, Yogyakarta'],
    ['PT Demo Teknologi Indonesia', 'company', 'ap@demoteknologi.test', '0274-555-0208', 'Jl. Fiktif No. 9, Sleman'],
    ['Klinik Sehat Contoh', 'company', 'admin@klinikcontoh.test', '0274-555-0209', 'Jl. Sehat No. 10, Yogyakarta'],
    ['Sekolah Harapan Rekaan', 'company', 'tu@harapanrekaan.test', '0274-555-0210', 'Jl. Pendidikan No. 11, Bantul'],
    ['Hotel Fiktif Asri', 'company', 'akunting@hotelfiktif.test', '0274-555-0211', 'Jl. Wisata No. 12, Sleman'],
    ['Andini Putri (Contoh)', 'person', 'andini@contoh.test', '0274-555-0212', 'Jl. Melati No. 13, Yogyakarta'],
  ].map(([name, type, email, phone, address]) =>
    createCustomer({ organizationId: org.id, name: name!, type: type as 'company' | 'person', email, phone, address, actorId: admin.id }));
  // Token portal tetap untuk PT Nusantara Demo (lihat README).
  db.prepare('UPDATE customers SET portal_token=? WHERE id=?').run(TOKEN_PORTAL_DEMO, pelanggan[0]!.id);

  const ppn = { enabled: true, rate: 11 };
  type Baris = { d: string; k: 'barang' | 'jasa'; q: number; u: string; h: number };
  const baris = (x: Baris) => ({ description: x.d, category: x.k, quantity: x.q, unit: x.u, unitPrice: x.h });
  const buat = (i: number, items: Baris[], terbit: number, tempo: number, status: 'draft' | 'sent' = 'sent', pakaiPpn = true) =>
    createInvoice({
      organizationId: org.id, customerId: pelanggan[i]!.id, issueDate: tgl(terbit), dueDate: tgl(tempo), status, bankAccountId: bca.id,
      ppn: pakaiPpn ? ppn : { enabled: false, rate: 11 }, notes: 'Pembayaran melalui transfer ke rekening yang tertera pada invoice.',
      items: items.map(baris), actorId: admin.id,
    } as any);

  // 20 invoice dengan status beragam.
  const inv = [
    buat(0, [{ d: 'Perangkat router contoh tipe A', k: 'barang', q: 2, u: 'unit', h: 1_250_000 }, { d: 'Jasa instalasi jaringan kantor', k: 'jasa', q: 1, u: 'lot', h: 1_500_000 }], -40, -26),  // 0 lunas (PPh)
    buat(1, [{ d: 'Langganan internet dedicated 20 Mbps', k: 'jasa', q: 1, u: 'bulan', h: 850_000 }], -35, -21, 'sent', false),                                                                    // 1 lunas
    buat(2, [{ d: 'Switch 24 port (contoh)', k: 'barang', q: 3, u: 'unit', h: 1_100_000 }, { d: 'Jasa penarikan kabel UTP', k: 'jasa', q: 1, u: 'lot', h: 2_000_000 }], -30, -16),            // 2 sebagian, jatuh tempo
    buat(3, [{ d: 'Maintenance jaringan bulanan', k: 'jasa', q: 1, u: 'bulan', h: 2_500_000 }], -20, -5),                                                                                         // 3 jatuh tempo
    buat(4, [{ d: 'Access point contoh tipe B', k: 'barang', q: 2, u: 'unit', h: 1_850_000 }], -10, 4),                                                                                          // 4 pembayaran menunggu
    buat(5, [{ d: 'Jasa konfigurasi CCTV rumah', k: 'jasa', q: 1, u: 'lot', h: 750_000 }], -6, 8, 'sent', false),                                                                                 // 5 pembayaran ditolak
    buat(6, [{ d: 'Paket desain kartu nama (contoh)', k: 'jasa', q: 2, u: 'pcs', h: 150_000 }], -3, 3, 'sent', false),                                                                           // 6 jatuh tempo 3 hari lagi
    buat(7, [{ d: 'Server rak contoh 1U', k: 'barang', q: 1, u: 'unit', h: 18_500_000 }, { d: 'Jasa instalasi server', k: 'jasa', q: 1, u: 'lot', h: 3_000_000 }], -2, 12),                       // 7 sebagian + menunggu
    buat(0, [{ d: 'Langganan internet dedicated 50 Mbps', k: 'jasa', q: 1, u: 'bulan', h: 1_900_000 }], 0, 14),                                                                                  // 8 baru terkirim
    buat(1, [{ d: 'Kabel fiber optik contoh', k: 'barang', q: 2, u: 'rol', h: 2_400_000 }], 0, 14, 'draft'),                                                                                     // 9 draf
    buat(2, [{ d: 'Pekerjaan yang dibatalkan (contoh)', k: 'jasa', q: 1, u: 'lot', h: 1_200_000 }], -15, -1),                                                                                    // 10 dibatalkan
    buat(4, [{ d: 'Sewa perangkat contoh', k: 'barang', q: 1, u: 'bulan', h: 600_000 }], -50, -36, 'sent', false),                                                                               // 11 lunas, kelebihan bayar
    buat(8, [{ d: 'Instalasi jaringan klinik (contoh)', k: 'jasa', q: 1, u: 'lot', h: 4_500_000 }], -25, -11),                                                                                    // 12 lunas
    buat(8, [{ d: 'Langganan internet klinik 30 Mbps', k: 'jasa', q: 1, u: 'bulan', h: 1_200_000 }], -5, 9, 'sent', false),                                                                       // 13 belum dibayar
    buat(9, [{ d: 'Laptop contoh untuk laboratorium', k: 'barang', q: 5, u: 'unit', h: 6_750_000 }], -45, -31),                                                                                  // 14 jatuh tempo lama
    buat(9, [{ d: 'Pelatihan jaringan dasar (contoh)', k: 'jasa', q: 2, u: 'hari', h: 2_250_000 }], -12, 2, 'sent', false),                                                                       // 15 sebagian
    buat(10, [{ d: 'Wi-Fi tamu hotel (contoh)', k: 'jasa', q: 1, u: 'bulan', h: 3_300_000 }], -18, -4),                                                                                          // 16 lunas
    buat(10, [{ d: 'Access point outdoor contoh', k: 'barang', q: 6, u: 'unit', h: 1_450_000 }], 0, 21, 'draft'),                                                                                // 17 draf
    buat(11, [{ d: 'Pemasangan CCTV rumah 4 kamera', k: 'jasa', q: 1, u: 'lot', h: 2_800_000 }], -8, 6, 'sent', false),                                                                           // 18 menunggu verifikasi
    buat(3, [{ d: 'Upgrade bandwidth (contoh)', k: 'jasa', q: 1, u: 'bulan', h: 950_000 }], -1, 13, 'sent', false),                                                                               // 19 baru terkirim
  ];

  const bayar = (i: number, amount: number, opt: { pph?: number; ref: string; hariLalu: number; verifikasi?: boolean; tolak?: string }) => {
    const pph = opt.pph ? { mode: 'persen' as const, rate: opt.pph, amount: Math.round(amount * opt.pph / 100) } : undefined;
    const r = recordPayment({ organizationId: org.id, customerId: inv[i]!.customer_id, invoiceId: inv[i]!.id, amount, pph, allowOverpayment: true, method: 'transfer', reference: opt.ref, signerName: admin.name, signerTitle: admin.job_title, actorId: admin.id });
    const waktu = new Date(Date.now() - opt.hariLalu * 864e5).toISOString();
    db.prepare('UPDATE payments SET paid_at=?, created_at=? WHERE id=?').run(waktu, waktu, r.paymentId);
    if (opt.verifikasi) verifikasiPembayaran({ paymentId: r.paymentId, organizationId: org.id, actorId: master.id });
    if (opt.tolak) tolakPembayaran({ paymentId: r.paymentId, organizationId: org.id, alasan: opt.tolak, actorId: master.id });
  };
  bayar(0, inv[0]!.total, { pph: 2, ref: 'TRF-DEMO-0001', hariLalu: 25, verifikasi: true });
  bayar(1, inv[1]!.total, { ref: 'TRF-DEMO-0002', hariLalu: 22, verifikasi: true });
  bayar(2, 3_000_000, { ref: 'TRF-DEMO-0003', hariLalu: 14, verifikasi: true });
  bayar(4, inv[4]!.total, { ref: 'TRF-DEMO-0004', hariLalu: 1 });
  bayar(5, inv[5]!.total, { ref: 'TRF-DEMO-0005', hariLalu: 2, tolak: 'Dana belum ditemukan di mutasi rekening (contoh)' });
  bayar(7, 10_000_000, { ref: 'TRF-DEMO-0006', hariLalu: 1, verifikasi: true });
  bayar(7, 5_000_000, { ref: 'TRF-DEMO-0007', hariLalu: 0 });
  bayar(11, inv[11]!.total + 25_000, { ref: 'TRF-DEMO-0008', hariLalu: 35, verifikasi: true });
  bayar(12, inv[12]!.total, { ref: 'TRF-DEMO-0009', hariLalu: 12, verifikasi: true });
  bayar(15, 2_000_000, { ref: 'TRF-DEMO-0010', hariLalu: 3, verifikasi: true });
  bayar(16, inv[16]!.total, { pph: 2, ref: 'TRF-DEMO-0011', hariLalu: 6, verifikasi: true });
  bayar(18, inv[18]!.total, { ref: 'TRF-DEMO-0012', hariLalu: 0 });

  cancelInvoice(inv[10]!.id, org.id, admin.id);
  runAutomation(org.id, 'seed');

  // Catatan pengingat (log pengiriman) dalam mode simulasi.
  for (const i of [2, 3, 6, 14]) {
    const tujuan = db.prepare('SELECT c.email, c.phone FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(inv[i]!.id) as any;
    markJob(queueJob(inv[i]!.id, 'email', 'reminder'), 'mock', `SIMULASI (tidak dikirim) → ${tujuan.email} · data demo`);
    markJob(queueJob(inv[i]!.id, 'whatsapp', 'reminder'), 'mock', `SIMULASI (tidak dikirim) → ${tujuan.phone} · data demo`);
  }
  markJob(queueJob(inv[8]!.id, 'whatsapp', 'invoice'), 'mock', 'SIMULASI (tidak dikirim) → 0274-555-0201 · data demo');

  // Penawaran & invoice berulang (contoh).
  createQuote({ organizationId: org.id, customerId: pelanggan[7]!.id, subject: 'Penawaran jaringan kantor baru (contoh)', expiryDate: tgl(20), ppn,
    items: [baris({ d: 'Router inti contoh', k: 'barang', q: 1, u: 'unit', h: 7_500_000 }), baris({ d: 'Jasa desain topologi', k: 'jasa', q: 1, u: 'lot', h: 2_500_000 })], actorId: admin.id } as any);
  createQuote({ organizationId: org.id, customerId: pelanggan[10]!.id, subject: 'Penawaran Wi-Fi seluruh kamar (contoh)', expiryDate: tgl(10), ppn,
    items: [baris({ d: 'Access point indoor contoh', k: 'barang', q: 20, u: 'unit', h: 950_000 })], actorId: admin.id } as any);
  createRecurring({ organizationId: org.id, customerId: pelanggan[0]!.id, name: 'Langganan internet bulanan (contoh)', frequency: 'monthly', nextRunAt: tgl(16), dueDays: 14, autoSend: false,
    items: [baris({ d: 'Langganan internet dedicated 50 Mbps', k: 'jasa', q: 1, u: 'bulan', h: 1_900_000 })], ppn, actorId: admin.id } as any);

  return { org, master, pemilik, admin, staf, noc, teknisi, kantorId, divisi, pelanggan };
}

/* ---------- dua perusahaan lain: kepegawaian saja ---------- */

function isiPerusahaanLain(p: {
  name: string; singkatan: string; email: string; phone: string; address: string; letterCity: string; nib: string; npwp: string;
  prefix: [string, string, string]; pemilik: { name: string; email: string; sandi: string }; kantor: { nama: string; lat: number; lng: number };
}) {
  const org = createOrganization({
    name: p.name, email: p.email, phone: p.phone, address: p.address, letterCity: p.letterCity, nib: p.nib, npwp: p.npwp, taxStatus: 'non_pkp',
    invoicePrefix: p.prefix[0], quotePrefix: p.prefix[1], paymentPrefix: p.prefix[2], paymentTerms: 14,
  } as any, 'seed');
  db.prepare('UPDATE organizations SET singkatan=? WHERE id=?').run(p.singkatan, org.id);
  const pemilik = buatPengguna({ organizationId: org.id, name: p.pemilik.name, email: p.pemilik.email, password: p.pemilik.sandi, role: 'owner', jobTitle: 'Pemilik', actorId: 'seed' });
  const { kantorId, divisi } = kantorDanDivisi(org.id, p.kantor, ['Operasional', 'Administrasi']);
  createBankAccount({ organizationId: org.id, bankName: 'Bank Contoh', accountNumber: `000-${p.nib.slice(-3)}-3333`, accountHolder: p.name, actorId: pemilik.id });
  return { org, pemilik, kantorId, divisi };
}

/* ---------- karyawan ---------- */

type BarisKaryawan = { nama: string; email: string; jabatan: string; jk: 'L' | 'P'; gaji: number; tunjangan: number; kontrak?: boolean; akunAda?: string };
type KaryawanDemo = { id: string; userId: string; nama: string; email: string };

function isiKaryawan(org: string, aktor: string, kantorId: string, divisi: Record<string, string>, daftar: BarisKaryawan[]): KaryawanDemo[] {
  const namaDivisi = Object.keys(divisi);
  const nomorOrg = (db.prepare('SELECT count(*) c FROM organizations').get() as { c: number }).c;
  return daftar.map((k, i) => {
    let userId = k.akunAda;
    if (!userId) {
      userId = buatPengguna({ organizationId: org, name: k.nama, email: k.email, password: SANDI_KARYAWAN, role: 'staf', actorId: aktor }).id as string;
    }
    const id = uid('kry');
    const urut = String(i + 1).padStart(2, '0');
    db.prepare(`INSERT INTO karyawan (id,organization_id,user_id,nama_lengkap,nama_panggilan,no_hp,tanggal_lahir,tanggal_mulai,jabatan,npwp_ktp,
        gaji,tunjangan,bonus_absensi,akses_invoiceku,created_at,updated_at,bank_nama,bank_nomor,divisi_id,kode,status_kerja,kantor_id,jenis_kelamin)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, org, userId, k.nama, k.nama.split(' ')[0], `0000-${nomorOrg}000-01${urut}`, `199${i % 10}-0${(i % 9) + 1}-1${i % 9}`, tgl(-400 - i * 37),
        k.jabatan, `00000000000000${urut}`.slice(-16), k.gaji, k.tunjangan, 150_000, k.akunAda ? 1 : 0, now(), now(),
        i % 2 ? 'Bank Demo Syariah' : 'Bank Contoh', `000${nomorOrg}0001${urut}`, divisi[namaDivisi[i % namaDivisi.length]!], `K-${urut}`,
        k.kontrak ? 'kontrak' : 'tetap', kantorId, k.jk);
    return { id, userId, nama: k.nama, email: k.email };
  });
}

/* ---------- absensi satu bulan ---------- */

function isiAbsensiSebulan(org: string, daftar: readonly KaryawanDemo[]) {
  const kantor = db.prepare('SELECT * FROM kantor_lokasi WHERE organization_id=? LIMIT 1').get(org) as any;
  const simpan = db.prepare(`INSERT INTO absensi (id,organization_id,karyawan_id,tanggal,masuk_at,pulang_at,sumber,created_at,
      masuk_lat,masuk_lng,masuk_akurasi,masuk_jarak,masuk_lokasi,masuk_kantor,pulang_lat,pulang_lng,pulang_akurasi,pulang_jarak,pulang_lokasi,pulang_kantor,zona)
    VALUES (?,?,?,?,?,?,'karyawan',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (let n = -30; n <= 0; n++) {
    const tanggal = tgl(n);
    const hari = hariDalamMinggu(tanggal);
    if (hari === 0 || hari === 6) continue; // Sabtu & Minggu libur
    for (const k of daftar) {
      const r = acak(`${k.id}${tanggal}`);
      if (r < 0.06) continue; // sesekali tidak hadir
      const lapangan = r > 0.9;
      const telat = r > 0.8 && r <= 0.9;
      const masuk = jamWib(tanggal, telat ? 8 : 7, telat ? 20 + Math.floor(r * 30) : 40 + Math.floor(r * 19));
      const pulang = n === 0 ? null : jamWib(tanggal, 17, Math.floor(r * 40));
      const lat = kantor.lat + (lapangan ? 0.03 : 0.0002), lng = kantor.lng + (lapangan ? 0.02 : 0.0001);
      const jarak = lapangan ? 3900 : 25;
      const lokasi = lapangan ? 'lapangan' : 'kantor';
      simpan.run(uid('abs'), org, k.id, tanggal, masuk, pulang, masuk,
        lat, lng, 12, jarak, lokasi, lapangan ? null : kantor.nama,
        pulang ? lat : null, pulang ? lng : null, pulang ? 15 : null, pulang ? jarak : null, pulang ? lokasi : null, pulang && !lapangan ? kantor.nama : null, ZONA);
    }
  }
}

/* ---------- cuti / izin ---------- */

function isiCuti(org: string, daftar: KaryawanDemo[], penyetuju: string) {
  const simpan = db.prepare(`INSERT INTO izin (id,organization_id,karyawan_id,jenis,mulai,selesai,alasan,status,catatan_putusan,diputus_oleh,diputus_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const contoh: [number, string, number, number, string, 'menunggu' | 'disetujui' | 'ditolak' | 'dibatalkan', string | null][] = [
    [0, 'cuti', 5, 7, 'Cuti tahunan — acara keluarga (contoh)', 'menunggu', null],
    [1, 'sakit', -12, -11, 'Demam, istirahat sesuai saran dokter (contoh)', 'disetujui', 'Semoga lekas sembuh'],
    [2, 'cuti', -20, -18, 'Cuti tahunan — mudik (contoh)', 'disetujui', 'Disetujui'],
    [3, 'cuti', 10, 14, 'Liburan keluarga (contoh)', 'ditolak', 'Bentrok dengan jadwal proyek, mohon geser tanggal'],
    [4, 'menikah', 25, 27, 'Pernikahan sendiri (contoh)', 'menunggu', null],
    [0, 'cuti', -40, -39, 'Keperluan pribadi (contoh)', 'dibatalkan', null],
  ];
  for (const [i, jenis, dari, sampai, alasan, status, catatan] of contoh) {
    const k = daftar[i % daftar.length]!;
    const diputus = status === 'disetujui' || status === 'ditolak';
    simpan.run(uid('izn'), org, k.id, jenis, tgl(dari), tgl(sampai), alasan, status, catatan,
      diputus ? penyetuju : null, diputus ? new Date(Date.now() - 2 * 864e5).toISOString() : null, new Date(Date.now() - 5 * 864e5).toISOString());
  }
}

/* ---------- pinjaman & cicilan ---------- */

function isiPinjaman(org: string, daftar: KaryawanDemo[], penyetuju: string) {
  const simpan = db.prepare(`INSERT INTO pinjaman (id,organization_id,karyawan_id,jenis,nominal,tenor_bulan,keterangan,status,catatan_putusan,diputus_oleh,diputus_at,created_at,metode_bayar)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const contoh: [number, 'pinjaman' | 'kasbon', number, number, string, 'diajukan' | 'disetujui' | 'ditolak', number, string][] = [
    [0, 'pinjaman', 6_000_000, 6, 'Renovasi rumah (contoh)', 'disetujui', -75, 'potong_gaji'],
    [1, 'kasbon', 1_000_000, 1, 'Keperluan mendesak (contoh)', 'disetujui', -10, 'transfer'],
    [2, 'pinjaman', 3_000_000, 3, 'Biaya sekolah anak (contoh)', 'diajukan', -2, 'potong_gaji'],
    [3, 'pinjaman', 15_000_000, 12, 'Pembelian kendaraan (contoh)', 'ditolak', -20, 'potong_gaji'],
  ];
  for (const [i, jenis, nominal, tenor, ket, status, hari, metode] of contoh) {
    const k = daftar[i % daftar.length]!;
    const id = uid('pjm');
    const diputusAt = status === 'diajukan' ? null : new Date(Date.now() + hari * 864e5).toISOString();
    simpan.run(id, org, k.id, jenis, nominal, tenor, ket, status, status === 'ditolak' ? 'Nominal melebihi batas kebijakan (contoh)' : null,
      diputusAt ? penyetuju : null, diputusAt, new Date(Date.now() + (hari - 1) * 864e5).toISOString(), metode);
    if (status === 'disetujui') buatCicilan({ id, organization_id: org, karyawan_id: k.id, nominal, tenor_bulan: tenor, diputus_at: diputusAt });
  }
  // Cicilan yang jatuh di bulan-bulan yang sudah lewat dianggap lunas (dipotong gaji).
  db.prepare("UPDATE pinjaman_cicilan SET status='lunas', lunas_at=? WHERE organization_id=? AND bulan<? AND status='belum'")
    .run(now(), org, isoDay().slice(0, 7));
}

/* ---------- tiket, penugasan, aktivitas ---------- */

function isiTiketDanTugas(org: string, daftar: KaryawanDemo[], pembuat: { id: string; name: string }, pelanggan: { id: string }[], divisi: Record<string, string>) {
  const divisiPertama = Object.values(divisi)[0]!;
  const tiket: { id: string; judul: string }[] = [];
  const isiTiket: [string, string, 'rendah' | 'sedang' | 'tinggi', 'terbuka' | 'diproses' | 'selesai' | 'dibatalkan', number][] = [
    ['Internet putus di lantai 2 (contoh)', 'Pelanggan melaporkan koneksi terputus sejak pagi.', 'tinggi', 'diproses', -2],
    ['Permintaan tambah titik Wi-Fi (contoh)', 'Butuh satu access point tambahan di ruang rapat.', 'sedang', 'terbuka', -1],
    ['Kamera CCTV buram (contoh)', 'Lensa kamera depan perlu dibersihkan / diganti.', 'rendah', 'selesai', -9],
    ['Pindah lokasi router (contoh)', 'Pelanggan pindah ruangan, router ikut dipindah.', 'sedang', 'dibatalkan', -15],
  ];
  for (const [i, [judul, deskripsi, prioritas, status, hari]] of isiTiket.entries()) {
    const id = uid('tkt');
    const waktu = new Date(Date.now() + hari * 864e5).toISOString();
    db.prepare(`INSERT INTO tiket (id,organization_id,nomor,judul,customer_id,deskripsi,prioritas,status,dibuat_oleh,dibuat_nama,created_at,updated_at,selesai_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, org, nomorTiketBaru(org), judul, pelanggan[i]?.id ?? null, deskripsi, prioritas, status, pembuat.id, pembuat.name, waktu, waktu, status === 'selesai' ? now() : null);
    tiket.push({ id, judul });
  }

  const simpanTugas = db.prepare(`INSERT INTO tugas (id,organization_id,divisi_id,judul,deskripsi,prioritas,deadline,status,karyawan_id,progres,dibuat_oleh,diambil_at,selesai_at,created_at,updated_at,tiket_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const isiTugas: [string, 'rendah' | 'sedang' | 'tinggi', number, 'tersedia' | 'dikerjakan' | 'selesai', number | null, number, number | null][] = [
    ['Perbaiki koneksi lantai 2 (contoh)', 'tinggi', 1, 'dikerjakan', 0, 60, 0],
    ['Survei titik Wi-Fi ruang rapat (contoh)', 'sedang', 4, 'tersedia', null, 0, 1],
    ['Ganti lensa CCTV depan (contoh)', 'rendah', -8, 'selesai', 1, 100, 2],
    ['Perbarui firmware router pelanggan (contoh)', 'sedang', 7, 'dikerjakan', 2, 30, null],
    ['Rapikan kabel rak server kantor (contoh)', 'rendah', 10, 'tersedia', null, 0, null],
  ];
  const tugasIds: { id: string; k: KaryawanDemo | null; status: string }[] = [];
  for (const [judul, prioritas, deadline, status, ki, progres, ti] of isiTugas) {
    const id = uid('tgs');
    const k = ki === null ? null : daftar[ki % daftar.length]!;
    const dibuat = new Date(Date.now() - 6 * 864e5).toISOString();
    simpanTugas.run(id, org, divisiPertama, judul, `${judul} — rincian pekerjaan contoh.`, prioritas, tgl(deadline), status, k?.id ?? null, progres, pembuat.id,
      k ? new Date(Date.now() - 4 * 864e5).toISOString() : null, status === 'selesai' ? new Date(Date.now() - 864e5).toISOString() : null, dibuat, dibuat,
      ti === null ? null : tiket[ti]?.id ?? null);
    tugasIds.push({ id, k, status });
    if (k && progres > 0) {
      db.prepare('INSERT INTO tugas_update (id,organization_id,tugas_id,karyawan_id,progres,catatan,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(uid('tgu'), org, id, k.id, progres, progres === 100 ? 'Pekerjaan selesai, sudah dicek bersama pelanggan (contoh)' : 'Sedang dikerjakan, menunggu suku cadang (contoh)', now());
    }
  }

  // Aktivitas harian lima hari kerja terakhir untuk setiap karyawan.
  const kegiatan = ['Cek rutin perangkat jaringan kantor', 'Kunjungan pelanggan untuk perbaikan', 'Rekap laporan mingguan', 'Konfigurasi perangkat baru', 'Pendampingan pelanggan baru'];
  for (const k of daftar) {
    let hariKerja = 0;
    for (let n = -1; hariKerja < 5 && n > -14; n--) {
      const tanggal = tgl(n);
      const h = hariDalamMinggu(tanggal);
      if (h === 0 || h === 6) continue;
      hariKerja++;
      const isi = `${kegiatan[Math.floor(acak(k.id + tanggal) * kegiatan.length) % kegiatan.length]} (contoh).`;
      db.prepare('INSERT INTO aktivitas (id,organization_id,karyawan_id,tanggal,isi,created_at) VALUES (?,?,?,?,?,?)').run(uid('akt'), org, k.id, tanggal, isi, jamWib(tanggal, 16, 30));
    }
  }
  for (const t of tugasIds.filter((x) => x.k && x.status !== 'tersedia')) {
    db.prepare('INSERT OR IGNORE INTO aktivitas_tugas (id,organization_id,karyawan_id,tanggal,tugas_id,jenis,catatan,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(uid('akg'), org, t.k!.id, tgl(-1), t.id, 'ambil', 'Mengambil tugas ini (contoh)', now());
  }
}

/* ---------- pengumuman ---------- */

function isiPengumuman(org: string, oleh: string) {
  for (const [judul, isi, hari] of [
    ['Jadwal piket akhir pekan (contoh)', 'Piket akhir pekan dibagi bergiliran per divisi. Cek daftar di grup internal.', -3],
    ['Pembaruan kebijakan cuti (contoh)', 'Pengajuan cuti tahunan paling lambat tujuh hari sebelum tanggal mulai.', -10],
  ] as const) {
    db.prepare('INSERT INTO pengumuman (id,organization_id,judul,isi,tanggal,dibuat_oleh,created_at) VALUES (?,?,?,?,?,?,?)').run(uid('pgm'), org, judul, isi, tgl(hari), oleh, now());
  }
}

/* ---------- mutasi rekening (seolah dari webhook Moota, tanpa memanggil Moota) ---------- */

function isiMutasi(org: string) {
  const rekening = db.prepare('SELECT * FROM bank_accounts WHERE organization_id=? ORDER BY created_at LIMIT 1').get(org) as any;
  const contoh: ['CR' | 'DB', number, string, number][] = [
    ['CR', 3_000_000, 'TRF DARI PT SINAR FIKTIF ABADI (CONTOH)', -14],
    ['CR', 943_500, 'TRF DARI CV MITRA DEMO (CONTOH)', -22],
    ['DB', 250_000, 'BIAYA ADMIN & PAJAK (CONTOH)', -20],
    ['CR', 4_995_000, 'TRF DARI KLINIK SEHAT CONTOH', -12],
    ['DB', 1_750_000, 'PEMBAYARAN LISTRIK KANTOR (CONTOH)', -7],
    ['CR', 2_000_000, 'TRF DARI SEKOLAH HARAPAN REKAAN', -3],
    ['CR', 3_108_000, 'TRF DARI ANDINI PUTRI (CONTOH)', 0],
  ];
  let saldo = 25_000_000;
  for (const [i, [type, amount, description, hari]] of contoh.entries()) {
    saldo += type === 'CR' ? amount : -amount;
    ingestMutation(org, {
      mutationId: `demo-mutasi-${String(i + 1).padStart(3, '0')}`, bankId: null, accountNumber: rekening.account_number,
      type, amount, description, balance: saldo, mutationAt: new Date(Date.now() + hari * 864e5).toISOString(),
      raw: { contoh: true, sumber: 'data demo, bukan dari Moota' },
    });
  }
  // Mutasi lama dianggap sudah dilihat; dua terbaru tampil sebagai "uang masuk baru".
  db.prepare("UPDATE bank_mutations SET dilihat_at=? WHERE organization_id=? AND moota_mutation_id NOT IN ('demo-mutasi-006','demo-mutasi-007')").run(now(), org);
}
