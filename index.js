/**
 * dsh-feelings —— DSH Host 插件（2026-12-30，0.3.0-private）
 *
 * 每次模型请求组装系统提示时，按当前 agent 会话里的消息推导心情；确有未散情绪时注入【你此刻心里】。
 * 在点名的会话/角色里，后台用 DSH 的 llm.stream() 做一次独立情境评估；结果回来校正心情与 episode。
 *
 * 新：可持久账本（默认 ~/.dsh/feelings/ledger.json，由配置开启）
 * 新：用户设置文件（~/.dsh/feelings/config.json，自动生成；改完下一条消息即生效，无需改 YAML）
 * 安全：默认不碰任何会话；必须 sessionIds / agentPresets 点名或显式 allSessions:true。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  emptyFeelings, normalizeFeelings, appraiseOwnerMessage, renderFeelings,
} from './lib/feelings.js';
import { buildAppraisalPrompt, parseAppraisalJson, applyAppraisalResult } from './lib/appraisal.js';

export const name = 'dsh-feelings';
export const inject = ['systemPrompt'];

const MODEL_TIMEOUT_MS = 60_000;

function textOf(message) {
  const content = message?.content ?? message?.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}

function isOwnerTextMessage(message) {
  if (!message || message.role !== 'user') return false;
  // DSH 会把系统注入的提醒也作为 role:user 消息放在表层；它们不是主人说的话，不能拿去评估/计情绪。
  if (message.source && typeof message.source === 'object' && message.source.kind && message.source.kind !== 'user') return false;
  const t = textOf(message).trim();
  return !!t && !/^<system-reminder>/i.test(t);
}

function isAllowed(session, config = {}) {
  if (config.enabled === false) return false;
  if (!session) return false;
  const id = String(session.id ?? '');
  const preset = String(session.header?.agentPreset ?? '');
  const ids = Array.isArray(config.sessionIds) ? config.sessionIds.map(String) : [];
  const presets = Array.isArray(config.agentPresets) ? config.agentPresets.map(String) : [];
  if (ids.length || presets.length) return ids.includes(id) || (!!preset && presets.includes(preset));
  return config.allSessions === true; // 默认不碰任何会话
}

function getLlm(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('llm') ?? null;
    return ctx.llm ?? null;
  } catch { return null; }
}

function resolveHomeFile(value, fallbackName) {
  if (value === 'default' || value === '' || value == null) return path.join(os.homedir(), '.dsh', 'feelings', fallbackName);
  return String(value);
}

function baseSettings(initial = {}) {
  return {
    enabled: initial.enabled !== false,
    inject: initial.inject !== false,
    modelEnabled: initial.modelEnabled !== false,
    allSessions: initial.allSessions === true,
    sessionIds: Array.isArray(initial.sessionIds) ? initial.sessionIds.map(String) : [],
    agentPresets: Array.isArray(initial.agentPresets) ? initial.agentPresets.map(String) : [],
    provider: String(initial.provider || 'deepseek-official'),
    model: String(initial.model || 'deepseek-flash'),
    reasoningEffort: String(initial.reasoningEffort || 'low'),
    temperature: Number.isFinite(Number(initial.temperature)) ? Number(initial.temperature) : 0.1,
    maxTokens: Number(initial.maxTokens) || 1200,
    timeoutMs: Number(initial.timeoutMs) || MODEL_TIMEOUT_MS,
    persist: initial.persist === true,
    storageFile: initial.storageFile || 'default',
    useSettingsFile: initial.useSettingsFile === true,
    settingsFile: initial.settingsFile || 'default',
    debugLog: initial.debugLog || '',
  };
}

function snapshotMessages(messages) {
  return (messages || []).filter((m) => m && (m.role === 'assistant' || isOwnerTextMessage(m))).slice(-24).map((m) => ({
    isSelf: m.role === 'assistant',
    time: Number(m.time) || undefined,
    plain: textOf(m),
  }));
}

async function askDshModel(llm, config, promptText, dbg) {
  if (!llm || typeof llm.stream !== 'function') throw new Error('llm service unavailable');
  const options = {
    provider: String(config.provider || 'deepseek-official'),
    model: String(config.model || 'deepseek-flash'),
    messages: [{ role: 'user', content: [{ type: 'text', text: promptText }] }],
    temperature: Number.isFinite(Number(config.temperature)) ? Number(config.temperature) : 0.1,
    maxTokens: Number(config.maxTokens) || 1200,
  };
  if (config.reasoningEffort) options.reasoningEffort = String(config.reasoningEffort);
  let text = '';
  let failure = null;
  const stream = llm.stream(options);
  const timer = new Promise((_, reject) => setTimeout(() => reject(new Error('appraisal timeout')), Number(config.timeoutMs) || MODEL_TIMEOUT_MS));
  const consume = (async () => {
    for await (const chunk of stream) {
      if (!chunk) continue;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
      else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind;
        if (kind === 'error' || kind === 'aborted') failure = chunk.reason;
      }
    }
    return text;
  })();
  await Promise.race([consume, timer]);
  if (failure) throw new Error(`model stream finish: ${failure.kind}`);
  if (!text.trim()) throw new Error('empty model appraisal output');
  dbg(`model raw len=${text.length} head=${text.slice(0, 100).replace(/\n/g, ' ')}`);
  return text;
}

function scheduleModelAppraisal({ llm, config, sessionId, entry, userText, messages, generation, states, saveLedger, dbg }) {
  if (!llm || config.modelEnabled === false) return;
  let prompt;
  try { prompt = buildAppraisalPrompt({ messages: snapshotMessages(messages), feelings: entry.state, now: Date.now() }); } catch { return; }
  dbg(`model ask start user=${String(userText || '').slice(0, 30)} provider=${config.provider} model=${config.model}`);
  Promise.resolve()
    .then(() => askDshModel(llm, config, prompt, dbg))
    .then((raw) => {
      const parsed = parseAppraisalJson(raw);
      if (!parsed) { dbg(`model json invalid raw=${String(raw || '').slice(0, 180).replace(/\n/g, ' ')}`); return; }
      const cur = states.get(sessionId);
      if (!cur || cur.generation !== generation) return;
      const out = applyAppraisalResult(cur.state, parsed, { now: Date.now(), cause: String(userText || '').slice(0, 48) });
      dbg(`model parsed type=${parsed.event_type} apply=${out.changed} worry=${out.state.feelings?.worry?.v?.toFixed?.(2)} hurt=${out.state.feelings?.hurt?.v?.toFixed?.(2)} anger=${out.state.feelings?.anger?.v?.toFixed?.(2)}`);
      if (out.changed) { cur.state = out.state; saveLedger(); }
    })
    .catch((e) => { dbg(`model error=${e?.message || e}`); /* 模型失败/超时/坏 JSON：继续规则版 */ });
}

function stateOfSession(session, now, { llm = null, config = {}, states, saveLedger, dbg }) {
  if (!session || typeof session.deriveMessages !== 'function') return null;
  let messages;
  try { messages = session.deriveMessages() || []; } catch { return null; }
  const id = String(session.id ?? 'current');
  let entry = states.get(id);
  let dirty = false;
  const reset = !entry || messages.length < entry.folded;
  if (reset) {
    entry = { folded: 0, state: emptyFeelings(now), generation: (entry?.generation || 0) + 1 };
    states.set(id, entry);
    dirty = true;
  }
  const newlyFolded = [];
  for (let i = entry.folded; i < messages.length; i += 1) {
    const m = messages[i];
    if (!isOwnerTextMessage(m)) continue;
    const t = textOf(m).trim();
    try { entry.state = appraiseOwnerMessage(entry.state, t, Number(m.time) || now).state; newlyFolded.push(t); dirty = true; } catch { /* 单条坏了不影响整段 */ }
  }
  entry.folded = messages.length;
  if (dirty) saveLedger();
  // 首次构建时若已有历史，只给最后一条主人消息补模型评估，避免重启后把整段历史重新问一遍。
  const toAppraise = reset && newlyFolded.length > 1 ? [newlyFolded[newlyFolded.length - 1]] : newlyFolded;
  for (const userText of toAppraise) scheduleModelAppraisal({ llm, config, sessionId: id, entry, userText, messages, generation: entry.generation, states, saveLedger, dbg });
  return entry.state;
}

export function apply(ctx, rawConfig = {}) {
  if (rawConfig?.enabled === false || rawConfig?.inject === false) return;
  let initial = baseSettings(rawConfig);
  const settingsPath = initial.useSettingsFile ? resolveHomeFile(initial.settingsFile, 'config.json') : '';
  let settingsCache = { mtimeMs: -1, value: initial };
  if (settingsPath) {
    try {
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      if (!fs.existsSync(settingsPath)) fs.writeFileSync(settingsPath, JSON.stringify(initial, null, 2) + '\n', 'utf8');
    } catch {}
  }
  function getSettings() {
    if (!settingsPath) return initial;
    try {
      const st = fs.statSync(settingsPath);
      if (st.mtimeMs !== settingsCache.mtimeMs) {
        const fileObj = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        // 文件里缺失的字段回落到启动配置；模型/账本等结构保持完整。
        const merged = baseSettings({ ...initial, ...fileObj });
        settingsCache = { mtimeMs: st.mtimeMs, value: merged };
      }
      return settingsCache.value;
    } catch { return settingsCache.value || initial; }
  }
  function dbg(msg) {
    const cfg = getSettings();
    if (!cfg.debugLog) return;
    try { fs.appendFileSync(cfg.debugLog, new Date().toISOString() + ' ' + msg + '\n', 'utf8'); } catch {}
  }

  const states = new Map();
  const ledgerPath = initial.persist ? resolveHomeFile(initial.storageFile, 'ledger.json') : '';
  if (ledgerPath) {
    try {
      const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      for (const [id, entry] of Object.entries(raw.sessions || {})) {
        if (!entry || !entry.state) continue;
        states.set(id, { folded: Math.max(0, Number(entry.folded) || 0), generation: Math.max(1, Number(entry.generation) || 1), state: normalizeFeelings(entry.state, Date.now()) });
      }
    } catch { /* 首次/坏账本：从会话日志重新推导 */ }
  }
  function saveLedger() {
    if (!ledgerPath) return;
    try {
      fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
      const sessions = {};
      for (const [id, e] of states.entries()) sessions[id] = { folded: e.folded, generation: e.generation, state: e.state };
      const tmp = `${ledgerPath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), sessions }), 'utf8');
      fs.renameSync(tmp, ledgerPath);
    } catch { /* 写不进去不挡对话 */ }
  }

  dbg(`apply called enabled=${initial.enabled} sessionIds=${JSON.stringify(initial.sessionIds)} allSessions=${initial.allSessions} hasLlm=${!!getLlm(ctx)} persist=${initial.persist}`);
  if (initial.enabled === false || initial.inject === false) return;
  const section = {
    name: 'dsh-feelings',
    order: 850,
    interpolate: false,
    text: (context = {}) => {
      try {
        const cfg = getSettings();
        if (cfg.enabled === false || cfg.inject === false) return '';
        const allowed = isAllowed(context.session, cfg);
        dbg(`text session=${context.session?.id} preset=${context.session?.header?.agentPreset} allowed=${allowed} msgs=${context.session?.deriveMessages?.()?.length}`);
        if (!allowed) return '';
        const llm = getLlm(ctx);
        const state = stateOfSession(context.session, Date.now(), { llm, config: cfg, states, saveLedger, dbg });
        if (!state) return '';
        const out = renderFeelings(state, Date.now());
        dbg(`text out len=${out.length} worry=${state.feelings?.worry?.v?.toFixed?.(2)} hurt=${state.feelings?.hurt?.v?.toFixed?.(2)} anger=${state.feelings?.anger?.v?.toFixed?.(2)} head=${out.slice(0, 60).replace(/\n/g, ' ')}`);
        return out;
      } catch { return ''; }
    },
  };
  ctx.systemPrompt.section(section);
}
