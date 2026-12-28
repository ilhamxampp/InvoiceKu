import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { currentSessionId } from '../../../lib/auth';
import { switchOrganization, updateKop, updateOperasional, setOrganizationLogo } from '../../../lib/db';
import { adaBerkas, checkbox, logoDataUri } from '../../../lib/validate';
import { wajib, boleh } from '../../../lib/akses';
import { aturNotifAbsenPerusahaan } from '../../../lib/akunStaff';
import { setRekeningCicilan } from '../../../lib/cicilan';
import { simpanKuotaCuti, ringkasKuota } from '../../../lib/divisi';
import { simpanBonusHarian } from '../../../lib/bonusAktivitas';
import { simpanNominalBonusAbsen } from '../../../lib/bonusAbsen';
import { money } from '../../../lib/format';

/**
 * Tiga aksi pada satu perusahaan:
 *
 *   switch       berpindah ke perusahaan itu (anggotanya, atau master utama)
 *   kop          kop surat — khusus admin master
 *   operasional  penomoran, tempo, penanda tangan bawaan — admin master dan pemilik
 *   notif-absen  saklar & template WhatsApp setelah absen — pengelola karyawan
 *   rekening-cicilan  rekening penerima transfer cicilan pinjaman karyawan — admin master dan pemilik
 *   kuota-cuti   kuota cuti karyawan tingkat perusahaan — super admin perusahaan dan pemilik (lainnya 403)
 *   bonus-aktivitas  nominal bonus aktivitas harian — HANYA super admin perusahaan (lainnya 403)
 *   bonus-absen  nominal bonus per absen (dibayar bersama gaji) — super admin perusahaan & Pemilik (lainnya 403)
 *
 * Perubahan hanya boleh menyasar perusahaan yang SEDANG AKTIF pada sesi. Role pengguna
 * dihitung untuk perusahaan aktif itu; menerima id lain dari URL berarti memakai role di
 * perusahaan A untuk mengubah perusahaan B.
 */
export const POST: APIRoute = formHandler('/pengaturan', async ({ user, form, params, request }) => {
  const id = String(params.id || '');
  const action = String(form.get('action') || '');

  if (action === 'switch') {
    const sessionId = currentSessionId(request);
    if (!sessionId) throw new Error('Sesi tidak ditemukan, silakan masuk kembali');
    const org = switchOrganization(sessionId, user.id, id);
    const back = String(form.get('back') || '/');
    return ok(/^\/[^/\\]/.test(back) ? back : '/', `Berpindah ke "${org.name}"`);
  }

  // Pengaturan hanya untuk perusahaan milik sesi; id perusahaan lain di URL = 403 (pengelolaan
  // lintas perusahaan hanya di dashboard admin).
  if (id !== user.organization_id) return new Response('Pengaturan hanya untuk perusahaan Anda sendiri', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const teks = (nama: string) => String(form.get(nama) || '');

  if (action === 'kop') {
    wajib(user, 'kop.ubah');
    // Berkas diperiksa sebelum apa pun disimpan. Kalau logo ditolak setelah identitas
    // tersimpan, pengguna melihat pesan gagal padahal separuh perubahannya sudah masuk.
    const berkas = form.get('logo');
    const logoBaru = adaBerkas(berkas) ? await logoDataUri(berkas) : null;
    const org = updateKop(id, {
      name: teks('name'),
      email: teks('email'),
      phone: teks('phone'),
      address: teks('address'),
      letterCity: teks('letterCity'),
      nib: teks('nib'),
      npwp: teks('npwp'),
      taxStatus: teks('taxStatus') || 'pkp',
      singkatan: form.has('singkatan') ? teks('singkatan') : undefined,
      zona: form.has('zona') ? teks('zona') : undefined,
    }, user.id);
    if (logoBaru) setOrganizationLogo(id, logoBaru, user.id);
    else if (checkbox(form, 'hapusLogo')) setOrganizationLogo(id, null, user.id);
    return ok('/pengaturan', `Kop "${org.name}" disimpan`);
  }

  if (action === 'operasional') {
    wajib(user, 'pengaturan.operasional');
    const org = updateOperasional(id, {
      invoicePrefix: teks('invoicePrefix'),
      quotePrefix: teks('quotePrefix'),
      paymentPrefix: teks('paymentPrefix'),
      paymentTerms: Number(form.get('paymentTerms') || 14),
      signerName: teks('signerName'),
      signerTitle: teks('signerTitle'),
      lokasiBawaan: form.has('lokasiBawaan') ? teks('lokasiBawaan') : undefined,
    }, user.id);
    return ok('/pengaturan', `Pengaturan operasional "${org.name}" disimpan`);
  }

  if (action === 'rekening-cicilan') {
    wajib(user, 'pengaturan.operasional');
    const r = setRekeningCicilan(id, form.get('rekeningCicilan'));
    return ok('/pengaturan', r ? 'Rekening penerima cicilan disimpan' : 'Rekening penerima cicilan kembali ke bawaan (rekening aktif pertama)');
  }

  if (action === 'notif-absen') {
    wajib(user, 'karyawan.kelola');
    aturNotifAbsenPerusahaan({ id: user.id }, id, checkbox(form, 'aktif'), form.get('template'));
    return ok('/pengaturan#notif-absen', 'Notifikasi WhatsApp absen disimpan');
  }

  if (action === 'kuota-cuti') {
    // Peran lain yang mengirim langsung ke endpoint ditolak 403, bukan sekadar disembunyikan di tampilan.
    if (!boleh(user, 'cuti.kuota')) return new Response('Hanya Super admin perusahaan dan Pemilik yang boleh mengubah kuota cuti', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const k = simpanKuotaCuti({ id: user.id }, id, (n) => form.get(n));
    return ok('/pengaturan#kuota-cuti', `Kuota cuti disimpan: ${ringkasKuota(k)}`);
  }

  if (action === 'bonus-aktivitas') {
    if (!boleh(user, 'bonus.aktivitas')) return new Response('Hanya Super admin perusahaan yang boleh mengatur bonus aktivitas harian', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const r = simpanBonusHarian({ id: user.id, name: (user as any).name }, id, form.get('bonusHarian'));
    return ok('/pengaturan#bonus-aktivitas', r.berubah ? `Bonus aktivitas harian diubah dari ${money(r.lama)} menjadi ${money(r.baru)} — berlaku mulai hari berikutnya yang tercatat` : 'Nominal bonus tidak berubah');
  }

  if (action === 'bonus-absen') {
    if (!boleh(user, 'bonus.absen')) return new Response('Hanya Super admin perusahaan dan Pemilik yang boleh mengatur bonus absen', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const r = simpanNominalBonusAbsen({ id: user.id, nama: (user as any).name ?? null }, id, form.get('bonusAbsen'));
    return ok('/pengaturan#bonus-absen', r.berubah
      ? (r.baru ? `Bonus absen diubah dari ${money(r.lama)} menjadi ${money(r.baru)} per absen — berlaku untuk absen berikutnya` : 'Bonus absen dinonaktifkan (Rp 0) — absen berikutnya tidak lagi mencatat bonus')
      : 'Nominal bonus absen tidak berubah');
  }

  throw new Error('Aksi tidak dikenal');
});
