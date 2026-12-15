import { endpointV1, ambilAbsensi } from '../../../lib/apiV1';

/** GET /api/v1/absensi — daftar absensi. Read-only; lihat docs/API-NOC.md. */
const r = endpointV1((scope, s) => ambilAbsensi(scope, s, false));
export const GET = r.GET;
export const POST = r.POST;
export const PUT = r.PUT;
export const PATCH = r.PATCH;
export const DELETE = r.DELETE;
