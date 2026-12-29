/**
 * openai-proxy.mjs —— 通用 OpenAI 兼容情绪代理（2026-12-30）
 *
 * 任何支持自定义 OpenAI base_url 的宿主/机器人，把地址指到这里即可，不改宿主源码：
 *   宿主 → POST /v1/chat/completions → 本代理：取最后一条 user 文本喂 feelings.ingest，
 *   若 context 有“此刻心里”就 prepend 一条 system 消息 → 转发上游模型 →
 *   回复内容过 feelings.filterOutbound（删未请求的求助播报）→ 返回给宿主。
 *
 * 兼容性取舍：上游统一用非流式调用，若宿主请求 stream:true，就把完整结果合成成 SSE 分片发回
 * （宿主照常能读，但响应不是逐字实时，而是模型答完后一次到达）。
 * 环境变量见 adapters/README.md；也可在代码里 createOpenAIProxy({ upstreamBaseUrl, service })。
 */
import http from 'node:http';
import { createFeelingsService } from '../lib/service.js';

function sendJson(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length });
  res.end(buf);
}
async function readBody(req, limit = 8_000_000) {
  let n = 0; const chunks = [];
  for await (const c of req) { n += c.length; if (n > limit) throw new Error('body too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new Error('invalid json'); }
}
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}
function normalizeUpstream(url) {
  const base = String(url || '').replace(/\/+$/, '');
  if (!base) throw new Error('upstreamBaseUrl required');
  if (/\/chat\/completions$/.test(base)) return base;
  if (/\/v1$/.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

export function createOpenAIProxy({ upstreamBaseUrl, upstreamApiKey = '', upstreamModel = '', service = null, fetchImpl = globalThis.fetch, dataFile = '', defaultConversationId = 'default' } = {}) {
  const upstream = normalizeUpstream(upstreamBaseUrl);
  const feelings = service || createFeelingsService({ file: dataFile });
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && u.pathname === '/health') return sendJson(res, 200, { ok: true, service: 'dsh-feelings-openai-proxy', upstream });
      if (req.method !== 'POST' || u.pathname !== '/v1/chat/completions') return sendJson(res, 404, { error: { message: 'not found', type: 'invalid_request_error' } });
      const body = await readBody(req);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const platform = String(req.headers['x-platform'] || 'openai-proxy');
      const conversationId = String(req.headers['x-conversation-id'] || body.user || defaultConversationId);
      const isOwner = String(req.headers['x-is-owner'] || 'true').toLowerCase() !== 'false';
      const lastUser = [...messages].reverse().find((m) => m && m.role === 'user');
      const text = lastUser ? contentText(lastUser.content) : '';
      if (text.trim()) {
        try { await feelings.ingest({ platform, conversationId, text, isOwner, timestamp: Date.now() }); } catch {}
      }
      let prompt = '';
      try { prompt = feelings.context({ platform, conversationId }).prompt || ''; } catch {}
      const outMessages = prompt ? [{ role: 'system', content: prompt }, ...messages] : messages.slice();
      const wantStream = body.stream === true;
      const upstreamBody = { ...body, model: upstreamModel || body.model, messages: outMessages, stream: false };
      delete upstreamBody.stream_options;
      const headers = { 'content-type': 'application/json' };
      if (upstreamApiKey) headers.authorization = `Bearer ${upstreamApiKey}`;
      else if (req.headers.authorization) headers.authorization = String(req.headers.authorization);
      const up = await fetchImpl(upstream, { method: 'POST', headers, body: JSON.stringify(upstreamBody) });
      const raw = await up.text();
      let data;
      try { data = JSON.parse(raw); } catch { data = null; }
      if (!up.ok || !data) return sendJson(res, up.status || 502, data || { error: { message: raw.slice(0, 500) || 'upstream error', type: 'upstream_error' } });
      for (const ch of (data.choices || [])) {
        const original = ch?.message?.content;
        if (typeof original !== 'string') continue;
        try {
          const fr = feelings.filterOutbound({ platform, conversationId }, original);
          ch.message.content = fr.text;
        } catch {}
      }
      if (!wantStream) return sendJson(res, 200, data);
      // 宿主请求流式：上游已是完整响应，合成标准 SSE 分片发回。
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const id = data.id || `chatcmpl-${Date.now()}`;
      const created = data.created || Math.floor(Date.now() / 1000);
      const model = data.model || upstreamBody.model || 'unknown';
      for (const ch of (data.choices || [])) {
        const idx = Number.isInteger(ch.index) ? ch.index : 0;
        const content = ch?.message?.content ?? '';
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: idx, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: idx, delta: {}, finish_reason: ch.finish_reason || 'stop' }] })}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (e) {
      try { if (!res.headersSent) sendJson(res, 502, { error: { message: String(e?.message || e), type: 'proxy_error' } }); else res.end(); } catch {}
    }
  });
  server.feelingsService = feelings;
  return server;
}
