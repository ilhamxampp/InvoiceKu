/**
 * "Form pintar": form yang dikirim lewat fetch (lihat src/components/FormPintar.astro) supaya
 * isian TIDAK hilang saat validasi gagal.
 *
 * Browser mengirim header `X-Form-Pintar: 1`. Pembungkus endpoint (formHandler, aksiAdmin,
 * aksiPortal, aksiPantau) lalu menjawab JSON, bukan redirect:
 *   sukses → { ok: true, ke: '<alamat tujuan>' }        browser pindah ke alamat itu
 *   gagal  → { ok: false, pesan, kolom? }               pesan tampil di kolom `kolom` (name
 *                                                       input) atau di atas form; isian tetap
 * Tanpa JavaScript, endpoint tetap bekerja seperti biasa (redirect + flash).
 */

/** Galat yang menunjuk satu kolom form (nilai atribut `name` input-nya). */
export class GalatKolom extends Error {
  constructor(public kolom: string, pesan: string) {
    super(pesan);
  }
}

export const mintaJson = (request: Request) => request.headers.get('x-form-pintar') === '1';

/** Ubah jawaban sukses (biasanya redirect 303) menjadi JSON untuk form pintar. */
export function jsonSukses(response: Response): Response {
  const lokasi = response.headers.get('location') || '';
  // Pesan sukses dibawa di alamat tujuan (?success=...), jadi cukup kirim alamatnya.
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
  for (const c of response.headers.getSetCookie?.() || []) h.append('Set-Cookie', c);
  return new Response(JSON.stringify({ ok: true, ke: lokasi || null }), { status: 200, headers: h });
}

export function jsonGalat(error: unknown): Response {
  const pesan = error instanceof Error ? error.message : String(error);
  const kolom = error instanceof GalatKolom ? error.kolom : undefined;
  return Response.json({ ok: false, pesan, kolom }, { status: 400 });
}

/** Jalankan handler; bila diminta JSON, ubah hasil/galatnya. Selain itu kembalikan apa adanya. */
export async function jawabForm(request: Request, jalankan: () => Promise<Response>, gagal: (error: unknown) => Response): Promise<Response> {
  const json = mintaJson(request);
  try {
    const res = await jalankan();
    return json && res.status >= 300 && res.status < 400 ? jsonSukses(res) : res;
  } catch (error) {
    return json ? jsonGalat(error) : gagal(error);
  }
}
