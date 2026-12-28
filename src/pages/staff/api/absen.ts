import { aksiPortal, sukses, jalurLokal } from '../../../lib/portal';
import { absenGps, bacaTitik, labelLokasiAbsen, keteranganJarak, ajukanAbsenTanpaLokasi, pengajuanAbsenMenunggu } from '../../../lib/staff';
import { hariIniDi, zonaKaryawan } from '../../../lib/karyawan';
import { kabarAbsen, kabarPengajuanBaru } from '../../../lib/akunStaff';
import { money } from '../../../lib/format';

/**
 * Absen masuk / pulang dari HP maupun laptop.
 *
 *   mode=gps (bawaan)   wajib titik lokasi yang sah (dicek di server). Jam dari server; label
 *                       Kantor/Lapangan dari jarak ke kantor; akurasi GPS > radius kantor
 *                       ditandai "akurasi rendah" — tidak ditolak.
 *   mode=tanpa_lokasi   lokasi gagal dibaca: wajib keterangan tempat, menjadi pengajuan yang
 *                       menunggu persetujuan admin (belum dihitung hadir).
 *
 * Konfirmasi WhatsApp (template perusahaan) dikirim bila perusahaan & karyawan menyalakannya.
 */
export const POST = aksiPortal('/', ({ k, form }) => {
  const aksi = String(form.get('aksi') || '');
  if (aksi !== 'masuk' && aksi !== 'pulang') throw new Error('Aksi tidak dikenal');
  const kembali = jalurLokal(form.get('kembali'), '/');

  if (String(form.get('mode') || '') === 'tanpa_lokasi') {
    const r = ajukanAbsenTanpaLokasi(k, aksi, { keterangan: form.get('keterangan'), sebab: form.get('sebab') });
    kabarPengajuanBaru(k.organization_id, `Absen ${aksi} TANPA LOKASI dari ${k.nama_lengkap} pukul ${r.jam} ${r.zonaLabel}: ${String(form.get('keterangan') || '').trim()}`);
    return sukses(kembali, `Absen ${aksi} tanpa lokasi pukul ${r.jam} ${r.zonaLabel} terkirim — menunggu persetujuan admin`);
  }

  const titik = bacaTitik(form);
  // Absen masuk hari ini masih menunggu persetujuan: pulang ber-GPS ikut menjadi pengajuan.
  if (aksi === 'pulang' && pengajuanAbsenMenunggu(k.id, hariIniDi(zonaKaryawan(k)), 'masuk')) {
    const r = ajukanAbsenTanpaLokasi(k, 'pulang', { keterangan: 'Absen pulang ber-GPS; absen masuk masih menunggu persetujuan' }, titik);
    return sukses(kembali, `Absen pulang pukul ${r.jam} ${r.zonaLabel} tercatat sebagai pengajuan — menunggu persetujuan bersama absen masuk Anda`);
  }
  const r = absenGps(k, aksi, titik);
  const label = r.lokasi ? labelLokasiAbsen(r.lokasi, r.kantor) : null;
  // WhatsApp setelah absen: tidak ditunggu dan tidak bisa menggagalkan absen (lihat kabarAbsen).
  kabarAbsen(k, { absensiId: r.id, jenis: aksi, waktu: r.waktu, zona: r.zona, lokasi: r.lokasi, kantor: r.kantor, lat: r.lat, lng: r.lng, bonus: r.bonus });
  const jarak = keteranganJarak(r);
  const bonus = r.bonus ? ` Bonus absen ${money(r.bonus.nominal)} tercatat — dibayarkan bersama gaji bulanan.` : '';
  return sukses(kembali, `Absen ${aksi} tercatat pukul ${r.jam} ${r.zonaLabel}${label ? ` · lokasi ${label}` : ''}${jarak ? `. ${jarak}` : ''}${bonus}`);
});
