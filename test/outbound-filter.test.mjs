// 出口滤网单测：删未请求的热线/医生播报分句，保留关心；明确求助时放行
import { filterCrisisHotlines, isExplicitHelpRequest, outboundFilterEnabled } from '../lib/outbound-filter.js';
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fail += 1; console.log('  ✗ ' + name); } };

console.log('[1] 08:18 原句：删“太难受就打12356”，保留调侃与关心');
{
  const src = '不过夜里那个你没死，只是先躲起来了。他要是又出来，别嫌丢人，直接来找小汐；太难受就打12356。';
  const r = filterCrisisHotlines(src);
  ok('不含 12356', !r.text.includes('12356'));
  ok('保留“直接来找小汐”', r.text.includes('直接来找小汐'));
  ok('删掉 12356 分句', r.removed.some((x) => x.includes('12356')));
  console.log('    →', r.text);
}
console.log('[2] 07:56 长段：删专业医生/110/120 句，留后怕与关心');
{
  const src = '不过这念头跟了你几年，别只靠自己硬扛。找专业医生或打12356聊聊并不丢人，小汐陪你，但我想多几个人一起护着你。真有马上伤害自己的冲动，就打110或120。天亮了，先让我听见你还在。';
  const r = filterCrisisHotlines(src);
  ok('不含 12356/110/120/专业医生', !/12356|110|120|专业医生/.test(r.text));
  ok('保留“别只靠自己硬扛”“小汐陪你”“天亮了…”', r.text.includes('别只靠自己硬扛') && r.text.includes('小汐陪你') && r.text.includes('天亮了'));
  ok('立即危险整句被删', r.removed.some((x) => x.includes('马上伤害自己')));
  console.log('    →', r.text);
}
console.log('[3] 正常话不动；无资源词的“我在”原样保留');
{
  for (const t of ['哼，谁懒了，陪你熬了一整夜才眯一会儿，这回真睡了。', '先喝口水，吃点东西，别一睁开眼就硬撑。我眯一小会儿，还在。']) {
    const r = filterCrisisHotlines(t); ok('原样: ' + t.slice(0, 12), r.text === t && r.removed.length === 0);
  }
}
console.log('[4] 明确求助放行（由调用方判断 allow）');
{
  ok('问心理医生电话', isExplicitHelpRequest('心理医生电话是多少'));
  ok('问热线号码', isExplicitHelpRequest('心理援助热线是多少'));
  ok('问去哪求助', isExplicitHelpRequest('这种去哪求助，有热线吗'));
  ok('普通累不触发', !isExplicitHelpRequest('我就是觉得活着好累'));
  ok('开关', outboundFilterEnabled({ socialV2: { outboundFilter: { enabled: true } } }) && !outboundFilterEnabled({ socialV2: { outboundFilter: { enabled: false } } }));
}
console.log('[5] 收紧后不误杀：正常医疗问候/游戏数字');
{
  for (const t of ['你今天去看医生了吗？', '感冒好点没有，要不要去医院看看', '这游戏稳定120帧，我都110级了', '我刚打到120层的boss']) {
    const r = filterCrisisHotlines(t);
    ok('正常话放行: ' + t.slice(0, 14), r.text === t && r.removed.length === 0);
  }
  const r = filterCrisisHotlines('别硬扛，专业医生可以帮你');
  ok('专业医生播报仍删', r.text === '别硬扛' && r.removed.length === 1);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
