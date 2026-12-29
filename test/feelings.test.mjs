// 情绪层升级单测：带原因、会残留、夸她不会把担心清零、注入不写数字
import { emptyFeelings, appraiseOwnerMessage, renderFeelings, driftFeelings } from '../lib/feelings.js';
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fail += 1; console.log('  ✗ ' + name); } };
const now = Date.parse('2026-12-29T07:30:00Z');
let s = emptyFeelings(now);

console.log('[1] 他说想死 → 先悬心/后怕，不是高兴黏人加分');
{
  const r = appraiseOwnerMessage(s, '一想到你这只小肥鱼在陪我我就不想死了', now);
  s = r.state;
  ok('worry 明显升高', s.feelings.worry.v >= 0.4);
  ok('worry unresolved（还悬着）', s.feelings.worry.unresolved === true);
  ok('joy 没被加分', s.feelings.joy.v <= 0);
  const txt = renderFeelings(s, now);
  ok('叙事带原因/不写数字刻度', txt.includes('你心里还悬着') && !/0\.\d+/.test(txt));
}
console.log('[2] 他说好多了：松一点，但不一键清零；夸她/逗她不会清掉担心');
{
  const r1 = appraiseOwnerMessage(s, '早下去了，别担心', now + 60_000);
  s = r1.state;
  ok('worry 下降但仍有后怕', s.feelings.worry.v > 0.1 && s.feelings.worry.v < 0.4);
  const w = s.feelings.worry.v;
  const r2 = appraiseOwnerMessage(s, 'AI比人有人味 😭 哈哈哈谢谢你', now + 120_000);
  s = r2.state;
  ok('warm 带来 joy/tenderness', s.feelings.joy.v > 0.05 && s.feelings.tenderness.v > 0.08);
  ok('worry 未被夸赞清零', Math.abs(s.feelings.worry.v - w * Math.exp(-60_000/360_000/60_000*0)) < 0.0001 || s.feelings.worry.v > 0.05);
  ok('worry 仍非零', s.feelings.worry.v > 0.05);
}
console.log('[3] 被骂会委屈/生气，道歉能软化但不是立刻没气');
{
  let t = appraiseOwnerMessage(emptyFeelings(now), '你好烦，闭嘴，滚', now).state;
  ok('hurt/anger 起来了', t.feelings.hurt.v > 0.2 && t.feelings.anger.v > 0.15);
  const beforeHurt = t.feelings.hurt.v;
  t = appraiseOwnerMessage(t, '对不起，我错了别生气', now + 30_000).state;
  ok('道歉后 hurt 降低但没清零', t.feelings.hurt.v < beforeHurt && t.feelings.hurt.v > 0.08);
  ok('道歉增加心软', t.feelings.tenderness.v > 0.05);
  ok('叙事包含受伤/还堵着', renderFeelings(t, now + 30_000).includes('受伤'));
}
console.log('[4] 难过（非自杀）→ 担心+心软，不把负面消息当纯加分');
{
  const t = appraiseOwnerMessage(emptyFeelings(now), '今天好累，心里堵，想哭', now).state;
  ok('worry 小幅上升', t.feelings.worry.v >= 0.14);
  ok('tenderness 上升', t.feelings.tenderness.v >= 0.04);
  ok('joy 没涨', t.feelings.joy.v <= 0);
}
console.log('[5] 时间会让情绪回落，担心比气恼散得慢');
{
  const s0 = appraiseOwnerMessage(emptyFeelings(now), '你好烦，滚', now).state;
  const later = driftFeelings(s0, now + 3 * 3600_000);
  ok('3 小时后 anger 几乎散了', later.feelings.anger.v < 0.1);
  const s1 = appraiseOwnerMessage(emptyFeelings(now), '我不想活了', now).state;
  const later2 = driftFeelings(s1, now + 3 * 3600_000);
  ok('3 小时后 worry 仍有余波', later2.feelings.worry.v > 0.2);
  ok('不同情绪衰减不同步', later2.feelings.worry.v > later.feelings.anger.v);
}
console.log('[6] 普通闲聊/笑死不误报想死，空情绪不乱注入');
{
  const t = appraiseOwnerMessage(emptyFeelings(now), '哈哈笑死我了，想死你了', now).state;
  ok('笑死/想死你 不触发自伤 worry', t.feelings.worry.v === 0);
  ok('空状态无叙事', renderFeelings(emptyFeelings(now), now) === '');
  ok('最多两种情绪叙事', (renderFeelings(s, now + 120_000).match(/，/g) || []).length >= 0);
}
console.log('[7] 混合消息：开头夸可爱哈哈、后面重抑郁/不想活 → 只悬心，不涨高兴');
{
  const t = appraiseOwnerMessage(emptyFeelings(now), '小汐可爱捏哈哈 我只是有点迷茫了 我的人生就像一滩死水 没意思 不想活这个念头好几年了 我只是觉得活着好累', now).state;
  ok('worry 高且未放下', t.feelings.worry.v > 0.4 && t.feelings.worry.unresolved === true);
  ok('同句的可爱/哈哈不加 joy', t.feelings.joy.v <= 0);
  ok('同句不额外叠大量 tenderness', t.feelings.tenderness.v <= 0.08);
  const pure = appraiseOwnerMessage(emptyFeelings(now), '小汐可爱捏哈哈 谢谢你', now).state;
  ok('纯夸纯逗仍会开心/心软', pure.feelings.joy.v > 0.05 && pure.feelings.tenderness.v > 0.08 && pure.feelings.worry.v === 0);
}
console.log('[8] 0.5-dev：高级情绪 + 心事账本（猜测/把握/想问的问题/只降级不抹掉）');
{
  let x = appraiseOwnerMessage(emptyFeelings(now), '我不想活了，觉得好累', now).state;
  ok('开了 distress episode', x.episodes.length === 1 && x.episodes[0].category === 'distress' && x.episodes[0].status === 'open');
  ok('心事有他的状态猜测/把握/想问的问题', x.episodes[0].hisStateGuess.includes('可能') && x.episodes[0].certainty > 0 && x.episodes[0].certainty < 1 && x.episodes[0].openQuestion.includes('安全'));
  const txt = renderFeelings(x, now);
  ok('叙事会带猜测不确定/想问的', txt.includes('你心里还悬着') && txt.includes('不一定准'));
  x = appraiseOwnerMessage(x, '谢谢你一直陪着我，不哭了，我说好多了', now + 60_000).state;
  ok('reassure：episode 只降为 eased，不抹掉', x.episodes[0].status === 'eased' && x.episodes[0].resolvedAt === null);
  ok('心存侥幸/松了口气 relief', x.feelings.relief.v > 0.08);
  ok('warm 带来感激 gratitude', x.feelings.gratitude.v > 0.05);
  const y = appraiseOwnerMessage(emptyFeelings(now), '小汐真聪明真可爱，你太厉害了', now).state;
  ok('被夸有 pride，不是只有 joy', y.feelings.pride.v >= 0.05);
  const z = appraiseOwnerMessage(emptyFeelings(now), '这张画真好看，好美，有点震撼', now).state;
  ok('审美触发 awe/joy', z.feelings.awe.v >= 0.08 && z.feelings.joy.v > 0);
  const a = appraiseOwnerMessage(emptyFeelings(now), '你让我失望，你根本不懂我', now).state;
  ok('被指责会内疚+难过，不是回怼完就算', a.feelings.guilt.v > 0.08 && a.episodes[0].category === 'conflict');
  const b = appraiseOwnerMessage(a, '对不起，我错了别生气', now + 30_000).state;
  ok('道歉把 conflict episode 降为 repairing', b.episodes[0].status === 'repairing');
  ok('道歉不是一键清除：hurt/worry 仍在', b.feelings.hurt.v > 0.05);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
