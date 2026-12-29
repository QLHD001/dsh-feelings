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
  apply({ systemPrompt: { section: (s) => { section = s; } } }, {});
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
  apply({ systemPrompt: { section: (s) => { section = s; } } }, {});
  const msgs = [{ role: 'user', content: '我不想活了' }];
  const session = { id: 'reset-session', deriveMessages: () => msgs };
  ok('先有悬心', section.text({ session }).includes('你心里还悬着'));
  msgs.length = 0;
  ok('清空后回到空', section.text({ session }) === '');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
