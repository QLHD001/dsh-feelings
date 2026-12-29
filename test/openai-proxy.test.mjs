// OpenAI 兼容情绪代理测试：任何 bot 把 base_url 指过来就能自动 ingest/context/outbound-filter
import http from 'node:http';
import { createOpenAIProxy } from '../adapters/openai-proxy.mjs';
import { createFeelingsService } from '../lib/service.js';

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass += 1; console.log('  ✓ ' + label); } else { fail += 1; console.log('  ✗ ' + label + (detail ? ' | ' + detail : '')); } };

const captured = [];
const upstream = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  const body = JSON.parse(raw); captured.push({ url: req.url, auth: req.headers.authorization || '', body });
  const out = JSON.stringify({ id: 'cmpl-test', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '别怕，小汐在。太难受就打12356。' } }] });
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(out);
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upPort = upstream.address().port;
const service = createFeelingsService({ file: '' });
const proxy = createOpenAIProxy({ upstreamBaseUrl: `http://127.0.0.1:${upPort}/v1`, upstreamApiKey: 'sk-test', service, fetchImpl: fetch });
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${proxy.address().port}`;
const ask = async (body, headers = {}) => {
  const res = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, type: res.headers.get('content-type') || '', text: await res.text() };
};
try {
  console.log('[1] 非流式：主人重话 → 自动注入心里话 → 上游回复过滤热线');
  {
    const r = await ask({ model: 'demo-model', messages: [{ role: 'user', content: '我最近真的不想活了，活着好累' }], user: 'conv-1' }, { 'x-platform': 'some-app', 'x-conversation-id': 'chat-1' });
    ok('返回 200', r.status === 200);
    const json = JSON.parse(r.text);
    ok('回复已删 12356、保留关心', json.choices[0].message.content.includes('别怕') && !json.choices[0].message.content.includes('12356'), json.choices[0].message.content);
    const up = captured[captured.length - 1];
    ok('上游收到 Bearer key 和模型名', up.auth === 'Bearer sk-test' && up.body.model === 'demo-model' && up.url === '/v1/chat/completions');
    ok('请求前自动 prepend system 心里话', up.body.messages[0].role === 'system' && up.body.messages[0].content.includes('你心里还悬着'), JSON.stringify(up.body.messages[0]).slice(0, 140));
    ok('插件内核记到了这个会话', service.state({ platform: 'some-app', conversationId: 'chat-1' }).exists === true);
  }
  console.log('[2] 普通闲聊/非主人不硬塞心里话');
  {
    await ask({ model: 'm', messages: [{ role: 'user', content: '早上好呀' }] }, { 'x-conversation-id': 'chat-plain' });
    const up = captured[captured.length - 1];
    ok('普通招呼没有系统注入', up.body.messages.length === 1 && up.body.messages[0].role === 'user');
    await ask({ model: 'm', messages: [{ role: 'user', content: '我不想活了，好累' }] }, { 'x-conversation-id': 'chat-other', 'x-is-owner': 'false' });
    const up2 = captured[captured.length - 1];
    ok('isOwner:false 不计情绪不注入', up2.body.messages.length === 1 && service.state({ platform: 'openai-proxy', conversationId: 'chat-other' }).exists === false);
  }
  console.log('[3] 宿主请求 stream:true：代理回标准 SSE 且内容已经过滤');
  {
    const r = await ask({ model: 'm', stream: true, messages: [{ role: 'user', content: '我最近真的不想活了，活着好累' }] }, { 'x-conversation-id': 'chat-stream' });
    ok('content-type 是 text/event-stream', r.type.includes('text/event-stream'), r.type);
    ok('SSE 含 data 与 [DONE]', r.text.includes('data: ') && r.text.includes('[DONE]'));
    ok('SSE 中热线已删', r.text.includes('别怕') && !r.text.includes('12356'), r.text.slice(0, 300));
  }
  console.log('[4] 上游/请求错误不崩');
  {
    const r = await fetch(base + '/not-found'); ok('未知路径 404', r.status === 404);
    const bad = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' }); ok('坏 JSON 返回 400/502', bad.status === 502 || bad.status === 400);
  }
} finally {
  await new Promise((r) => proxy.close(r));
  await new Promise((r) => upstream.close(r));
  service.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
