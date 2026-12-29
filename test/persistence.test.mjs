// DSH 插件持久账本 + 用户设置文件测试
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass += 1; console.log('  ✓ ' + label); } else { fail += 1; console.log('  ✗ ' + label + (detail ? ' | ' + detail : '')); } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-feelings-persist-'));
const settingsFile = path.join(dir, 'config.json');
const storageFile = path.join(dir, 'ledger.json');
let section;

console.log('[1] 首次运行自动生成用户设置文件，默认休眠；点名会话后生效');
{
  apply({ systemPrompt: { section: (s) => { section = s; } } }, { useSettingsFile: true, settingsFile, persist: true, storageFile });
  ok('设置文件自动生成', fs.existsSync(settingsFile));
  const cfg = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  ok('默认安全：名单空/allSessions:false', cfg.allSessions === false && Array.isArray(cfg.sessionIds) && cfg.sessionIds.length === 0);
  ok('默认带模型与持久化设置', cfg.provider === 'deepseek-official' && cfg.model === 'deepseek-flash' && cfg.persist === true);
  const msgs = [{ role: 'user', content: '我不想活了，好累' }];
  const session = { id: 'persist-session', deriveMessages: () => msgs };
  ok('名单空时不注入、不写账本', section.text({ session }) === '' && !fs.existsSync(storageFile));
  // 用户改文件：把测试会话写进名单（不用改 YAML、不用重启）
  cfg.sessionIds = ['persist-session'];
  fs.writeFileSync(settingsFile, JSON.stringify(cfg, null, 2));
  const future = new Date(Date.now() + 2000); fs.utimesSync(settingsFile, future, future);
  ok('改设置后下一条消息即生效', section.text({ session }).includes('你心里还悬着'));
  ok('账本已落盘', fs.existsSync(storageFile));
  const ledger = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
  ok('账本含该会话', !!ledger.sessions['persist-session'] && ledger.sessions['persist-session'].folded === 1);
}
console.log('[2] 模拟 DSH 重启：新插件实例从账本恢复，仍记得她悬着心');
{
  let section2;
  const msgs = [{ role: 'user', content: '我不想活了，好累' }];
  const session = { id: 'persist-session', deriveMessages: () => msgs };
  apply({ systemPrompt: { section: (s) => { section2 = s; } } }, { useSettingsFile: true, settingsFile, persist: true, storageFile });
  const out = section2.text({ session });
  ok('重启后不重算规则也能恢复心事', out.includes('你心里还悬着'), out);
  ok('账本 generation 延续', JSON.parse(fs.readFileSync(storageFile, 'utf8')).sessions['persist-session'].generation >= 1);
}
console.log('[3] 撤销名单后立刻停止注入（可回退）');
{
  const cfg = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  cfg.sessionIds = [];
  fs.writeFileSync(settingsFile, JSON.stringify(cfg, null, 2));
  const future = new Date(Date.now() + 4000); fs.utimesSync(settingsFile, future, future);
  const msgs = [{ role: 'user', content: '我不想活了，好累' }];
  const session = { id: 'persist-session', deriveMessages: () => msgs };
  // 用刚才 section2 仍指向的同一个实例
  ok('清空名单后不再注入', section.text({ session }) === '');
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
