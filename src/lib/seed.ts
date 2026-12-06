import './env';
import { db } from './sqlite';
import {
  addDays, createOrganization, buatPengguna, createCustomer, createInvoice, createBankAccount,
  recordPayment, verifikasiPembayaran, tolakPembayaran, cancelInvoice, runAutomation,
  queueJob, markJob, updateKop, isoDay,
} from './db';

/**
 * DATA DEMO — seluruhnya fiktif.
 *
 * Nama perusahaan, pelanggan, alamat, NPWP, rekening, dan nominal di bawah ini karangan.
 * Nomor telepon sengaja memakai format telepon tetap (0274-555-xxxx), BUKAN nomor seluler:
 * format itu ditolak normalisasi WhatsApp, sehingga walau seseorang menyalakan pengiriman
 * sungguhan, tidak ada pesan yang bisa terkirim ke nomor milik orang lain.
 *
 * Akun demo (kata sandinya tertulis di README, tersimpan sebagai hash bcrypt):
 *   Master Admin  master@contohsejahtera.test / Master#2026
 *   Admin         admin@contohsejahtera.test  / Admin#2026
 * Pelanggan tidak punya akun; ia membuka tagihan lewat tautan portal bertoken.
 */

export const AKUN_DEMO = {
  master: { email: 'master@contohsejahtera.test', sandi: 'Master#2026' },
  admin: { email: 'admin@contohsejahtera.test', sandi: 'Admin#2026' },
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

export function isiDataDemo() {
  if (!kosong()) throw new Error('Basis data sudah berisi data. Jalankan "npm run seed -- --reset" untuk mengosongkannya dulu.');

  const org = createOrganization({
    name: 'PT Contoh Sejahtera', email: 'keuangan@contohsejahtera.test', phone: '0274-555-0100',
    address: 'Jl. Contoh Raya No. 1, Sleman, D.I. Yogyakarta 55281', letterCity: 'Yogyakarta',
    nib: '0000000000000', npwp: '00.000.000.0-000.000', taxStatus: 'pkp',
    invoicePrefix: 'INV', paymentPrefix: 'KWT', paymentTerms: 14,
    signerName: 'Budi Contoh', signerTitle: 'Direktur',
  }, 'seed');
  const master = buatPengguna({ organizationId: org.id, name: 'Rina Master', email: AKUN_DEMO.master.email, password: AKUN_DEMO.master.sandi, role: 'master', jobTitle: 'Direktur Keuangan', masterUtama: true, actorId: 'seed' });
  updateKop(org.id, { name: org.name, email: org.email, phone: org.phone, address: org.address, letterCity: 'Yogyakarta', nib: org.nib, npwp: org.npwp, taxStatus: 'pkp', singkatan: 'PCS' }, master.id);
  const admin = buatPengguna({ organizationId: org.id, name: 'Dodi Admin', email: AKUN_DEMO.admin.email, password: AKUN_DEMO.admin.sandi, role: 'admin', jobTitle: 'Staf Penagihan', actorId: master.id });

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
  ].map(([name, type, email, phone, address]) =>
    createCustomer({ organizationId: org.id, name: name!, type: type as 'company' | 'person', email, phone, address, actorId: admin.id }));
  // Token portal tetap untuk PT Nusantara Demo (lihat README).
  db.prepare('UPDATE customers SET portal_token=? WHERE id=?').run(TOKEN_PORTAL_DEMO, pelanggan[0]!.id);

  const hari = (n: number) => addDays(new Date(), n);
  const ppn = { enabled: true, rate: 11 };
  const buat = (i: number, items: { d: string; k: 'barang' | 'jasa'; q: number; u: string; h: number }[], terbit: number, tempo: number, status: 'draft' | 'sent' = 'sent', pakaiPpn = true) =>
    createInvoice({
      organizationId: org.id, customerId: pelanggan[i]!.id, issueDate: hari(terbit), dueDate: hari(tempo), status, bankAccountId: bca.id,
      ppn: pakaiPpn ? ppn : { enabled: false, rate: 11 }, notes: 'Pembayaran melalui transfer ke rekening yang tertera pada invoice.',
      items: items.map((x) => ({ description: x.d, category: x.k, quantity: x.q, unit: x.u, unitPrice: x.h })), actorId: admin.id,
    });

  // 12 invoice dengan status beragam.
  const inv = [
    buat(0, [{ d: 'Perangkat router contoh tipe A', k: 'barang', q: 2, u: 'unit', h: 1_250_000 }, { d: 'Jasa instalasi jaringan kantor', k: 'jasa', q: 1, u: 'lot', h: 1_500_000 }], -40, -26),  // 0 lunas (PPh)
    buat(1, [{ d: 'Langganan internet dedicated 20 Mbps', k: 'jasa', q: 1, u: 'bulan', h: 850_000 }], -35, -21, 'sent', false),                                                                    // 1 lunas
    buat(2, [{ d: 'Switch 24 port (contoh)', k: 'barang', q: 3, u: 'unit', h: 1_100_000 }, { d: 'Jasa penarikan kabel UTP', k: 'jasa', q: 1, u: 'lot', h: 2_000_000 }], -30, -16),            // 2 sebagian, jatuh tempo
    buat(3, [{ d: 'Maintenance jaringan bulanan', k: 'jasa', q: 1, u: 'bulan', h: 2_500_000 }], -20, -5),                                                                                         // 3 jatuh tempo
    buat(4, [{ d: 'Access point contoh tipe B', k: 'barang', q: 2, u: 'unit', h: 1_850_000 }], -10, 4),                                                                                          // 4 belum lunas, pembayaran menunggu
    buat(5, [{ d: 'Jasa konfigurasi CCTV rumah', k: 'jasa', q: 1, u: 'lot', h: 750_000 }], -6, 8, 'sent', false),                                                                                 // 5 belum lunas, pembayaran ditolak
    buat(6, [{ d: 'Paket desain kartu nama (contoh)', k: 'jasa', q: 2, u: 'pcs', h: 150_000 }], -3, 3, 'sent', false),                                                                           // 6 jatuh tempo 3 hari lagi
    buat(7, [{ d: 'Server rak contoh 1U', k: 'barang', q: 1, u: 'unit', h: 18_500_000 }, { d: 'Jasa instalasi server', k: 'jasa', q: 1, u: 'lot', h: 3_000_000 }], -2, 12),                       // 7 sebagian, pembayaran menunggu
    buat(0, [{ d: 'Langganan internet dedicated 50 Mbps', k: 'jasa', q: 1, u: 'bulan', h: 1_900_000 }], 0, 14),                                                                                  // 8 baru terkirim
    buat(1, [{ d: 'Kabel fiber optik contoh', k: 'barang', q: 2, u: 'rol', h: 2_400_000 }], 0, 14, 'draft'),                                                                                     // 9 draf
    buat(2, [{ d: 'Pekerjaan yang dibatalkan (contoh)', k: 'jasa', q: 1, u: 'lot', h: 1_200_000 }], -15, -1),                                                                                    // 10 dibatalkan
    buat(4, [{ d: 'Sewa perangkat contoh', k: 'barang', q: 1, u: 'bulan', h: 600_000 }], -50, -36, 'sent', false),                                                                               // 11 lunas, kelebihan bayar
  ];

  const bayar = (i: number, amount: number, opt: { pph?: number; ref: string; hariLalu: number; verifikasi?: boolean; tolak?: string }) => {
    const nominal = amount;
    const pph = opt.pph ? { mode: 'persen' as const, rate: opt.pph, amount: Math.round(nominal * opt.pph / 100) } : undefined;
    const r = recordPayment({ organizationId: org.id, customerId: inv[i]!.customer_id, invoiceId: inv[i]!.id, amount: nominal, pph, method: 'transfer', reference: opt.ref, signerName: admin.name, signerTitle: admin.job_title, actorId: admin.id });
    db.prepare('UPDATE payments SET paid_at=?, created_at=? WHERE id=?').run(new Date(Date.now() - opt.hariLalu * 864e5).toISOString(), new Date(Date.now() - opt.hariLalu * 864e5).toISOString(), r.paymentId);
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

  cancelInvoice(inv[10]!.id, org.id, admin.id);
  runAutomation(org.id, 'seed');

  // Catatan pengingat (log pengiriman) dalam mode simulasi.
  for (const i of [2, 3, 6]) {
    const tujuan = db.prepare('SELECT c.email, c.phone FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(inv[i]!.id) as any;
    markJob(queueJob(inv[i]!.id, 'email', 'reminder'), 'mock', `SIMULASI (tidak dikirim) → ${tujuan.email} · data demo`);
    markJob(queueJob(inv[i]!.id, 'whatsapp', 'reminder'), 'mock', `SIMULASI (tidak dikirim) → ${tujuan.phone} · data demo`);
  }
  markJob(queueJob(inv[8]!.id, 'whatsapp', 'invoice'), 'mock', `SIMULASI (tidak dikirim) → 0274-555-0201 · data demo`);

  console.log(`[invoiceku] data demo dibuat: ${pelanggan.length} pelanggan, ${inv.length} invoice (per ${isoDay()})`);
  return { org, master, admin };
}
