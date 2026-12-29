/** 平台无关情绪服务的本地 HTTP 壳（2026-12-30）。供桥接/微信 bot/代理用，默认只监听 127.0.0.1。 */
import http from 'node:http';

function send(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length });
  res.end(buf);
}
async function readJson(req, limit = 1_000_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('body too large'); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('invalid json'); }
}

export function createServiceServer({ service, token = '' } = {}) {
  if (!service) throw new Error('service required');
  return http.createServer(async (req, res) => {
    try {
      if (token && req.headers.authorization !== `Bearer ${token}`) return send(res, 401, { ok: false, error: 'unauthorized' });
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && u.pathname === '/health') return send(res, 200, { ok: true, service: 'dsh-feelings', version: '1' });
      if (req.method !== 'POST') return send(res, 404, { ok: false, error: 'not found' });
      const body = await readJson(req);
      if (u.pathname === '/v1/ingest') return send(res, 200, await service.ingest(body.event || body, { waitModel: body.waitModel === true }));
      if (u.pathname === '/v1/context') return send(res, 200, service.context(body.event || body, body.options || {}));
      if (u.pathname === '/v1/outbound') return send(res, 200, service.filterOutbound(body.event || body, body.text ?? '', { ownerText: body.ownerText }));
      if (u.pathname === '/v1/state') return send(res, 200, service.state(body.event || body));
      if (u.pathname === '/v1/reset') return send(res, 200, service.reset(body.event || body));
      if (u.pathname === '/v1/flush') { await service.flush(); return send(res, 200, { ok: true }); }
      return send(res, 404, { ok: false, error: 'not found' });
    } catch (e) {
      return send(res, 400, { ok: false, error: String(e?.message || e) });
    }
  });
}
