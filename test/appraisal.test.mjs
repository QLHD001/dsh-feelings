// 情境评估器接口测试：prompt 上下文、JSON 解析/清洗、应用到情绪与 episode
import { buildAppraisalPrompt, parseAppraisalJson, sanitizeAppraisal, applyAppraisalResult, createAppraiser } from '../lib/appraisal.js';
import { emptyFeelings } from '../lib/feelings.js';
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fail += 1; console.log('  ✗ ' + name); } };
const now = Date.parse('2026-12-29T08:45:00Z');

console.log('[1] prompt 带上下文/已有心事，要求只出 JSON');
{
  const s = emptyFeelings(now);
  const p = buildAppraisalPrompt({ messages: [{ isSelf: false, time: now, plain: '我就是觉得活着好累' }, { isSelf: true, time: now + 1000, plain: '我在' }], feelings: s, now });
  ok('含最后一条原话', p.includes('我就是觉得活着好累'));
  ok('含 schema/JSON 指令', p.includes('self_feelings_delta') && p.includes('只输出 JSON'));
  ok('要求反话/引用/转述注意', p.includes('反话') && p.includes('引用'));
}
console.log('[2] 解析代码围栏/前后废话 & 清洗 clamp');
{
  const raw = '```json\n{"event_type":"criticism","is_about":"owner","salience":3,"risk":{"level":"low","evidence":"你说我只会..."},"his_state_guess":{"label":"有点委屈","why":"他说我只会…","confidence":0.7,"alternatives":["只是撒娇"]},"self_feelings_delta":{"guilt":0.12,"hurt":0.8,"unknown_axis":9},"episode_action":"open","episode":{"category":"conflict","summary":"他觉得我只会说套话","open_question":"他到底气哪一句？","certainty":0.6},"value_note":"她在乎不糊弄他"}\n```';
  const r = parseAppraisalJson(raw);
  ok('清洗成功', !!r && r.event_type === 'criticism' && r.risk.level === 'low');
  ok('salience/情绪 delta clamp 到范围', r.salience === 1 && r.self_feelings_delta.hurt === 0.35 && r.self_feelings_delta.guilt === 0.12 && !('unknown_axis' in r.self_feelings_delta));
  ok('猜测量置信度/问题保留', r.his_state_guess.confidence === 0.7 && r.episode.open_question.includes('气哪一句'));
  ok('垃圾 JSON 返回 null', parseAppraisalJson('我觉得他很难过，不是 JSON') === null && parseAppraisalJson('') === null);
}
console.log('[3] 应用到情绪账本/episode：open→ease→resolve，不抹掉');
{
  let s = emptyFeelings(now);
  const r1 = sanitizeAppraisal({ event_type: 'distress', is_about: 'owner', salience: 0.8, risk: { level: 'low', evidence: '活着好累' }, his_state_guess: { label: '有点累', why: '他说好累', confidence: 0.65, alternatives: ['只是随口'] }, self_feelings_delta: { worry: 0.3, tenderness: 0.08, joy: -0.05 }, episode_action: 'open', episode: { category: 'lowMood', summary: '他感到累和低落', open_question: '想被听见还是要办法？', certainty: 0.5 }, value_note: '她在乎陪着他' });
  const a = applyAppraisalResult(s, r1, { now, cause: '我就是觉得活着好累' });
  ok('worry 被模型校正上升，joy 没被抬高', a.changed && a.state.feelings.worry.v > 0.25 && a.state.feelings.joy.v === 0);
  ok('开了 lowMood episode 带猜测/问题', a.state.episodes.length === 1 && a.state.episodes[0].status === 'open' && a.state.episodes[0].openQuestion.includes('被听见'));
  s = a.state;
  const r2 = sanitizeAppraisal({ event_type: 'warmth', is_about: 'owner', salience: .5, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '缓和些了', why: '他说好多了', confidence: .6, alternatives: [] }, self_feelings_delta: { relief: .15, worry: -.1 }, episode_action: 'ease', episode: { id: s.episodes[0].id, category: 'lowMood', summary: '他说好多了，我还留点后怕', open_question: '是真的缓了还是怕我担心？', certainty: .6 }, value_note: '' });
  const b = applyAppraisalResult(s, r2, { now: now + 60000, cause: '好多了' });
  ok('ease 后不删除，只降为 eased', b.changed && b.state.episodes[0].status === 'eased' && b.state.episodes[0].resolvedAt === null);
  ok('relief 上升，worry 不归零', b.state.feelings.relief.v > 0.1 && b.state.feelings.worry.v > 0.1);
}
console.log('[4] provider 插槽：任意模型只要能 async ask(prompt) => text 即可替换 DSH');
{
  let called = 0;
  const appraiser = createAppraiser({ name: 'fake-other-model', async ask(prompt) { called += 1; return JSON.stringify({ event_type: 'smalltalk', is_about: 'owner', salience: 0.2, risk: { level: 'none', evidence: '' }, his_state_guess: { label: '随口说说', why: '', confidence: 0.3, alternatives: [] }, self_feelings_delta: {}, episode_action: 'none' }); } });
  const r = await appraiser.appraise({ messages: [{ isSelf: false, plain: '吃了吗', time: now }], feelings: emptyFeelings(now), now });
  ok('provider 被调用并返回结果', called === 1 && r && r.event_type === 'smalltalk' && appraiser.name === 'fake-other-model');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
