// Host 插件入口测试：注册 systemPrompt section、按会话消息推导心情并注入；不依赖真实 DSH 进程
import { apply, name, inject } from '../index.js';
let pass = 0, fail = 0;
const ok = (label, cond) => { if (cond) { pass += 1; console.log('  ✓ ' + label); } else { fail += 1; console.log('  ✗ ' + label); } };

console.log('[1] 激活时注册 section；可关闭');
{
  let section = null;
  const ctx = { systemPrompt: { section: (s) => { section = s; return () => {}; } } };
  apply(ctx, { enabled: true });
  ok('导出名/inject 正确', name === 'dsh-feelings' && inject.includes('systemPrompt'));
  ok('section 名/order/text 正确', section && section.name === 'dsh-feelings' && typeof section.text === 'function' && section.order === 850);
  let called = 0;
  apply({ systemPrompt: { section: () => { called += 1; } } }, { enabled: false });
  ok('enabled:false 不注册', called === 0);
}
console.log('[2] 按会话消息即时推导：空→悬心→缓和');
{
  let section;
  apply({ systemPrompt: { section: (s) => { section = s; } } }, { allSessions: true });
  const msgs = [];
  const session = { id: 'test-session', deriveMessages: () => msgs };
  ok('空会话不注入', section.text({ session }) === '');
  msgs.push({ role: 'user', content: [{ type: 'text', text: '我不想活了，觉得好累' }] });
  const out1 = section.text({ session });
  ok('他说想死 → 注入悬心', out1.includes('你心里还悬着'));
  ok('不写数字刻度', !/0\.\d+/.test(out1));
  msgs.push({ role: 'assistant', content: [{ type: 'text', text: '我在' }] });
  const out2 = section.text({ session });
  ok('她的回复不重复计分', out2 === out1);
  msgs.push({ role: 'user', content: [{ type: 'text', text: '早下去了，别担心' }] });
  const out3 = section.text({ session });
  ok('他说好多了 → 悬心降下去，不再挂着', out3 === '' || out3.includes('松了口气') || out3.includes('后怕'));
  ok('不是原样重复悬心', out3 !== out1);
  msgs.push({ role: 'user', content: [{ type: 'text', text: '其实我还是有点难受' }] });
  ok('余波还在，后来一句难受又挂起', section.text({ session }).includes('你心里还悬着'));
}
console.log('[3] 会话日志变短/清空时缓存重建，不残留旧账');
{
  let section;
  apply({ systemPrompt: { section: (s) => { section = s; } } }, { allSessions: true });
  const msgs = [{ role: 'user', content: '我不想活了' }];
  const session = { id: 'reset-session', deriveMessages: () => msgs };
  ok('先有悬心', section.text({ session }).includes('你心里还悬着'));
  msgs.length = 0;
  ok('清空后回到空', section.text({ session }) === '');
}
console.log('[4] 安全开关：默认不生效，点名会话/角色才生效');
{
  let section;
  apply({ systemPrompt: { section: (s) => { section = s; } } }, { enabled: true, sessionIds: ['allowed-session'] });
  const msgs = [{ role: 'user', content: '我不想活了' }];
  const denied = { id: 'other-session', deriveMessages: () => msgs };
  const allowed = { id: 'allowed-session', deriveMessages: () => msgs };
  ok('未点名会话不注入', section.text({ session: denied }) === '');
  ok('点名会话才注入', section.text({ session: allowed }).includes('你心里还悬着'));
  let section2;
  apply({ systemPrompt: { section: (s) => { section2 = s; } } }, { enabled: true });
  ok('没点名也没 allSessions 时默认关', section2.text({ session: allowed }) === '');
}
console.log('[5] DSH 模型评估：规则先兜底，模型 JSON 回来后校正情绪');
{
  let section;
  let calls = 0;
  const fakeLlm = {
    async *stream(options) {
      calls += 1;
      if (options.provider !== 'deepseek-official' || options.model !== 'deepseek-flash') throw new Error('wrong model route');
      yield { type: 'text-delta', text: JSON.stringify({
        event_type: 'criticism', is_about: 'owner', salience: 0.8, risk: { level: 'none', evidence: '' },
        his_state_guess: { label: '有点失望', why: '他说看着办', confidence: 0.7, alternatives: ['只是随口'] },
        self_feelings_delta: { guilt: 0.25, worry: 0.05 },
        episode_action: 'open',
        episode: { category: 'conflict', summary: '他好像失望了', open_question: '他到底希望我怎么做？', certainty: 0.6 },
        value_note: '不想糊弄他',
      }) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const fakeCtx = { systemPrompt: { section: (s) => { section = s; } }, get: (k) => (k === 'llm' ? fakeLlm : null) };
  apply(fakeCtx, { allSessions: true, reasoningEffort: 'low' });
  const msgs = [{ role: 'user', content: '你看着办吧' }];
  const session = { id: 'llm-session', deriveMessages: () => msgs };
  ok('规则版对普通句不注入', section.text({ session }) === '');
  await new Promise((r) => setTimeout(r, 20));
  ok('llm.stream 被调用一次', calls === 1);
  const out = section.text({ session });
  ok('模型校正后出现内疚叙事', out.includes('有点内疚'));
  ok('仍不写数字刻度', !/0\.\d+/.test(out));
  msgs.push({ role: 'user', content: '随便吧' });
  section.text({ session });
  await new Promise((r) => setTimeout(r, 20));
  ok('每条新主人消息各触发一次评估，不重复', calls === 2);
}
console.log('[6] DSH 注入的 system-reminder 不算主人消息、不触发模型');
{
  let section; let calls = 0;
  const fakeLlm = { async *stream() { calls += 1; yield { type: 'text-delta', text: '{}' }; yield { type: 'finish', reason: { kind: 'stop' } }; } };
  const ctx = { systemPrompt: { section: (s) => { section = s; } }, get: (k) => (k === 'llm' ? fakeLlm : null) };
  apply(ctx, { allSessions: true });
  const msgs = [{ role: 'user', content: [{ type: 'text', text: '<system-reminder>\n2026-12-29,星期二,,Web,中文\n</system-reminder>' }], source: { kind: 'latest-reminder' } }];
  const session = { id: 'reminder-session', deriveMessages: () => msgs };
  ok('提醒不注入', section.text({ session }) === '');
  await new Promise((r) => setTimeout(r, 10));
  ok('提醒不调用模型', calls === 0);
  msgs.push({ role: 'user', content: [{ type: 'text', text: '我不想活了' }], source: { kind: 'user' } });
  ok('真实主人消息仍正常挂心', section.text({ session }).includes('你心里还悬着'));
  await new Promise((r) => setTimeout(r, 10));
  ok('只为真实主人消息调用模型', calls === 1);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
