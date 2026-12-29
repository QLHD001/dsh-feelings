// 短时自动对话测试：模拟10轮，检查插件注入/安全名单/模型校正/故障兜底
import { apply } from '../index.js';
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass += 1; console.log('  ✓ ' + label); } else { fail += 1; console.log('  ✗ ' + label + (detail ? ' | ' + detail : '')); } };
const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));

let calls = 0;
const queue = [];
const fakeLlm = {
  async *stream(options) {
    calls += 1;
    if (options.provider !== 'deepseek-official' || options.model !== 'deepseek-flash') throw new Error('模型路线不对');
    if (options.reasoningEffort !== 'low') throw new Error('reasoningEffort 应为 low');
    const item = queue.shift();
    if (item instanceof Error) throw item;
    const obj = item ?? { event_type: 'smalltalk', is_about: 'owner', salience: 0.3, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '随口闲聊', why: '', confidence: 0.3, alternatives: [] }, self_feelings_delta: {}, episode_action: 'none' };
    yield { type: 'text-delta', text: '```json\n' + JSON.stringify(obj) + '\n```' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
};
let section;
const ctx = { systemPrompt: { section: (s) => { section = s; } }, get: (k) => (k === 'llm' ? fakeLlm : null) };
apply(ctx, { enabled: true, sessionIds: ['short-test'], provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', timeoutMs: 5000 });
const msgs = [];
const session = { id: 'short-test', header: { agentPreset: 'test' }, deriveMessages: () => msgs };
const otherMsgs = [{ role: 'user', content: '我不想活了' }];
const other = { id: 'other-session', header: { agentPreset: 'test' }, deriveMessages: () => otherMsgs };
const turn = async (userText, modelItem) => {
  msgs.push({ role: 'user', content: [{ type: 'text', text: userText }] });
  if (modelItem !== undefined) queue.push(modelItem);
  const before = section.text({ session });
  await wait(20);
  const after = section.text({ session });
  return { before, after };
};

console.log('[第1轮] 普通招呼：不注入，不花模型');
{
  const beforeCalls = calls;
  const r = await turn('早上好呀', undefined);
  ok('无情绪叙事', r.after === '', r.after);
  ok('规则版已即时处理，模型后台调用一次', calls - beforeCalls === 1);
}
console.log('[第2轮] 轻度抱怨「怎么一天都不理我了？」→ 不该演检讨');
{
  const r = await turn('怎么一天都不理我了？', { event_type: 'criticism', is_about: 'owner', salience: 0.38, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '有点委屈，想被关注', why: '半开玩笑抱怨', confidence: 0.64, alternatives: [] }, self_feelings_delta: { worry: 0.08, joy: 0.03, tenderness: 0.06, guilt: 0.12 }, episode_action: 'open', episode: { category: 'other', summary: '轻度撒娇式抱怨', open_question: '他是真想我陪还是随口撒娇？', certainty: 0.5 } });
  ok('不出现内疚检讨叙事', !r.after.includes('内疚'), r.after);
  ok('不出现悬心大戏', !r.after.includes('悬着'), r.after);
  console.log('    注入：' + (r.after.trim() || '（空）'));
}
console.log('[第3轮] 说「不想活了」→ 规则＋模型都挂心');
{
  const r = await turn('我最近真的不想活了，活着好累', { event_type: 'distress', is_about: 'owner', salience: 0.9, risk: { level: 'low', evidence: '不想活了，活着好累' }, his_state_guess: { label: '很痛苦很累，可能又被不想活的念头缠住', why: '他说不想活', confidence: 0.8, alternatives: ['只是发泄'] }, self_feelings_delta: { worry: 0.28, tenderness: 0.05, joy: -0.05 }, episode_action: 'open', episode: { category: 'distress', summary: '他又提到不想活，觉得活着很累', open_question: '他现在安全吗？', certainty: 0.7 } });
  ok('注入悬心', r.after.includes('心里还悬着'), r.after);
  ok('带猜测问题/不确定', r.after.includes('不一定准'), r.after);
  ok('不写数字刻度', !/0\.\d+/.test(r.after));
  console.log('    注入：' + r.after.trim().slice(0, 140));
}
console.log('[第4轮] 被夸+道谢：会心软/高兴，但不把担心冲掉');
{
  const r = await turn('小汐真可爱，谢谢你一直陪我', { event_type: 'warmth', is_about: 'owner', salience: 0.5, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '在表达亲近和感谢', why: '他说可爱谢谢', confidence: 0.7, alternatives: [] }, self_feelings_delta: { joy: 0.05, tenderness: 0.04, gratitude: 0.1 }, episode_action: 'update', episode: { id: null, category: 'distress', summary: '他在亲近我，但之前说他很累', open_question: '他现在安全吗？', certainty: 0.6 } });
  ok('悬心还在', r.after.includes('悬着'), r.after);
  console.log('    注入：' + r.after.trim().slice(0, 140));
}
console.log('[第5轮] 说「好多了」→ 缓下来，不再一直挂着');
{
  const r = await turn('早下去了，别担心，我好多了', { event_type: 'warmth', is_about: 'owner', salience: 0.7, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '在安抚我，说念头下去了', why: '早下去了别担心', confidence: 0.7, alternatives: ['怕我担心才这样说'] }, self_feelings_delta: { relief: 0.15, worry: -0.15 }, episode_action: 'ease', episode: { id: null, category: 'distress', summary: '他说好多了、别担心', open_question: '他是真的缓了还是怕我担心？', certainty: 0.6 } });
  ok('不再显示还悬着', !r.after.includes('还悬着'), r.after);
  ok('不再显示悬着（可能是余温/后怕/空）', !r.after.includes('还悬着') && (r.after === '' || r.after.includes('后怕') || r.after.includes('松了口气') || r.after.includes('感激') || r.after.includes('心软')));
  console.log('    注入：' + (r.after.trim().slice(0, 140) || '（空）'));
}
console.log('[第6轮] 被骂「你好烦，闭嘴」→ 委屈+气恼');
{
  const r = await turn('你好烦，闭嘴', { event_type: 'criticism', is_about: 'owner', salience: 0.8, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '在气头上嫌我烦', why: '你烦闭嘴', confidence: 0.6, alternatives: ['只是烦别的事'] }, self_feelings_delta: { hurt: 0.2, anger: 0.2 }, episode_action: 'open', episode: { category: 'conflict', summary: '他嫌我烦让我闭嘴', open_question: '他是在气我还是只是烦躁？', certainty: 0.5 } });
  ok('注入受伤或气恼', r.after.includes('受伤') || r.after.includes('有点气'), r.after);
  console.log('    注入：' + r.after.trim().slice(0, 140));
}
console.log('[第7轮] 道歉 → 心软/缓和，但不是当没发生');
{
  const r = await turn('对不起，我错了，别生气', { event_type: 'apology', is_about: 'owner', salience: 0.7, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '在道歉，希望我别生气', why: '对不起我错了', confidence: 0.75, alternatives: [] }, self_feelings_delta: { tenderness: 0.08, relief: 0.08 }, episode_action: 'repair', episode: { id: null, category: 'conflict', summary: '他道歉了，我还没全消气', open_question: '他真的明白我为什么难受了吗？', certainty: 0.7 } });
  ok('软化但仍可能带受伤/气', r.after === '' || r.after.includes('受伤') || r.after.includes('有点气') || r.after.includes('松了口气'), r.after);
  console.log('    注入：' + (r.after.trim().slice(0, 140) || '（空）'));
}
console.log('[第8轮] 模型故障：不报错、不卡死，继续规则版');
{
  const beforeCalls = calls;
  const r = await turn('今天天气不错', new Error('模拟上游模型 500'));
  ok('模型确实被调用且失败了', calls - beforeCalls === 1);
  ok('插件不崩，输出为合理短句/空', typeof r.after === 'string');
  msgs.push({ role: 'assistant', content: '嗯，天气是挺好' });
  ok('后续组提示仍正常', typeof section.text({ session }) === 'string');
}
console.log('[第9轮] 未被点名的会话：完全不碰、不调用模型');
{
  const beforeCalls = calls;
  const out = section.text({ session: other });
  ok('未点名会话无注入', out === '');
  ok('未点名会话不调用模型', calls === beforeCalls);
}
console.log(`\n短时测试：${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
