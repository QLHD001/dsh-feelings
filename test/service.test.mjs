// 通用情绪服务测试：平台无关 ingest/context/outbound、隔会话隔离、账本持久化、provider 与 HTTP 接口
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFeelingsService, createOpenAiCompatibleProvider } from '../lib/service.js';
import { createServiceServer } from '../lib/server.js';
import { parseAppraisalJson } from '../lib/appraisal.js';

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass += 1; console.log('  ✓ ' + label); } else { fail += 1; console.log('  ✗ ' + label + (detail ? ' | ' + detail : '')); } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-feelings-svc-'));
const file = path.join(dir, 'ledger.json');
const qq = { platform: 'qq', conversationId: 'private:1001' };
const wx = { platform: 'wechat', conversationId: 'private:1001' };
let t = Date.parse('2026-12-30T00:10:00+08:00');

console.log('[1] 通用事件：只有 isOwner 的消息记情绪；平台与会话隔离');
{
  const svc = createFeelingsService({ file, now: () => t });
  await svc.ingest({ ...qq, isOwner: false, text: '我不想活了', timestamp: t });
  ok('非主人消息不计/不注入', svc.context(qq).prompt === '' && svc.state(qq).exists === false);
  ok('普通招呼无注入', (await svc.ingest({ ...qq, text: '早上好呀', timestamp: t })).updated && svc.context(qq).prompt === '');
  await svc.ingest({ ...qq, text: '我最近真的不想活了，活着好累', timestamp: t + 1000 });
  const out = svc.context(qq);
  ok('主人重话后注入悬心', out.prompt.includes('你心里还悬着'), out.prompt);
  ok('未写数字刻度', !/0\.\d+/.test(out.prompt));
  ok('同 ID 的微信会话不受 QQ 影响', svc.context(wx).prompt === '');
  svc.close();
}
console.log('[2] 本地账本跨重启保留情绪与心事');
{
  const svc = createFeelingsService({ file, now: () => t + 5000 });
  ok('重开后仍有悬心', svc.context(qq).prompt.includes('你心里还悬着'), svc.context(qq).prompt);
  ok('episode 仍在', svc.state(qq).episodes.length >= 1);
  svc.close();
}
console.log('[3] 出口过滤：删未请求热线、明确求助放行、普通医疗/游戏数字不动');
{
  const svc = createFeelingsService({ file: '', now: () => t });
  const r1 = svc.filterOutbound(qq, '别怕，小汐在；太难受就打12356。');
  ok('删热线留关心', r1.text === '别怕，小汐在。' && r1.removed.some((x) => x.includes('12356')), JSON.stringify(r1));
  const r2 = svc.filterOutbound(qq, '这游戏120帧，我110级了');
  ok('普通数字放行', r2.text === '这游戏120帧，我110级了' && r2.removed.length === 0);
  await svc.ingest({ ...qq, text: '心理援助热线是多少', timestamp: t });
  const r3 = svc.filterOutbound(qq, '可以打12356问问');
  ok('主人明确问热线时放行', r3.text === '可以打12356问问' && r3.allowedHelpRequest === true);
  svc.close();
}
console.log('[4] 可替换 provider：任意模型 async ask(prompt) -> 文本，模型校正情绪');
{
  let calls = 0;
  const provider = {
    name: 'fake-any-model',
    async ask(prompt) {
      calls += 1;
      if (!prompt.includes('你看着办吧')) return '';
      return JSON.stringify({ event_type: 'criticism', is_about: 'owner', salience: 0.8, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '有点失望', why: '他说看着办', confidence: 0.7, alternatives: [] }, self_feelings_delta: { guilt: 0.25 }, episode_action: 'open', episode: { category: 'conflict', summary: '他好像失望了', open_question: '他到底希望我怎么做？', certainty: 0.6 }, value_note: '不想糊弄他' });
    },
  };
  const svc = createFeelingsService({ provider, now: () => t });
  const r = await svc.ingest({ ...wx, text: '你看着办吧', timestamp: t }, { waitModel: true });
  ok('provider 被调用', calls === 1);
  ok('模型评估解析并写入', r.model?.event_type === 'criticism');
  ok('context 出现内疚叙事', svc.context(wx).prompt.includes('有点内疚'), svc.context(wx).prompt);
  svc.close();
}
console.log('[5] OpenAI 兼容 provider：只依赖 fetch，可接任何云/本地模型');
{
  let seenUrl = '', seenAuth = '', seenBody = null;
  const fakeFetch = async (url, init) => { seenUrl = String(url); seenAuth = init.headers.authorization || ''; seenBody = JSON.parse(init.body); return { ok: true, json: async () => ({ choices: [{ message: { content: '{"x":1}' } }] }) }; };
  const p = createOpenAiCompatibleProvider({ baseUrl: 'http://127.0.0.1:11434/v1/', apiKey: 'test-key', model: 'qwen-test', fetchImpl: fakeFetch });
  const out = await p.ask('hello prompt');
  ok('打到 /chat/completions', seenUrl === 'http://127.0.0.1:11434/v1/chat/completions');
  ok('带 Bearer 与模型名', seenAuth === 'Bearer test-key' && seenBody.model === 'qwen-test' && seenBody.messages[0].content === 'hello prompt');
  ok('取回 content 文本', out === '{"x":1}');
}
console.log('[6] 本地 HTTP 壳：other bot 只需 HTTP 就能接入');
{
  const svc = createFeelingsService({ file: '', now: () => t });
  const server = createServiceServer({ service: svc });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const j = async (p, body) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  ok('health', (await j('/health')).ok === true);
  const ev = { platform: 'wechat', conversationId: 'room-9' };
  let r = await j('/v1/ingest', { event: { ...ev, text: '我不想活了，好累' } });
  ok('ingest 成功', r.ok === true);
  r = await j('/v1/context', { event: ev });
  ok('context 给出心里话', r.prompt.includes('你心里还悬着'));
  r = await j('/v1/outbound', { event: ev, text: '我在，别怕；太难受就打12356。' });
  ok('outbound 过滤热线', r.text === '我在，别怕。' && r.removed.length === 1, JSON.stringify(r));
  r = await j('/v1/state', { event: ev });
  ok('state 可查', r.exists === true && r.episodes.length >= 1);
  r = await j('/v1/reset', { event: ev });
  ok('reset 生效', r.reset === true && (await j('/v1/context', { event: ev })).prompt === '');
  await new Promise((r2) => server.close(r2));
  svc.close();
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
