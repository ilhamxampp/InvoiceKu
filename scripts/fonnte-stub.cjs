/**
 * Endpoint tiruan Fonnte untuk pengujian lokal.
 *
 * Log permintaan dibaca lewat HTTP, bukan lewat berkas, supaya skrip bash (path POSIX)
 * dan node (path Windows) tidak perlu menyepakati lokasi berkas yang sama.
 *
 *   POST /send        catat permintaan, jawab sesuai mode yang sedang aktif
 *   GET  /log         seluruh permintaan yang tercatat
 *   POST /reset       kosongkan log
 *   POST /mode/ok     jawab sukses
 *   POST /mode/fail   jawab HTTP 200 tetapi status:false, seperti Fonnte saat device mati
 */
const http = require('http');

const PORT = Number(process.env.FONNTE_STUB_PORT || 4399);
let log = [];
let mode = 'ok';

const json = (res, code, value) => {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(value));
};

http
  .createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/log') return json(res, 200, log);
    if (req.method === 'POST' && req.url === '/reset') { log = []; return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && req.url === '/mode/ok') { mode = 'ok'; return json(res, 200, { mode }); }
    if (req.method === 'POST' && req.url === '/mode/fail') { mode = 'fail'; return json(res, 200, { mode }); }

    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      log.push({
        url: req.url,
        method: req.method,
        authorization: req.headers['authorization'] ?? null,
        contentType: req.headers['content-type'] ?? null,
        body,
      });
      if (mode === 'fail') return json(res, 200, { status: false, reason: 'device not connected' });
      json(res, 200, { status: true, detail: 'success', id: ['stub-msg-1'] });
    });
  })
  .listen(PORT, () => console.log(`stub Fonnte siap di http://localhost:${PORT}/send`));
