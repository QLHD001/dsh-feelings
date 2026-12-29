/**
 * dsh-feelings —— 私有 DSH Host 插件（2026-12-29，0.2.0）
 *
 * 两件事：
 * 1) 每次模型请求组装系统提示时，按当前 agent 会话里的消息推导心情；确有未散情绪时注入【你此刻心里】。
 * 2) 在点名的会话/角色里，后台用 DSH 的 llm.stream() 单独问一次情境评估（不带角色、只出 JSON），
 *    结果回来再校正心情与 episode；规则版即时先算，模型失败/超时/坏 JSON 就继续用规则版。
 *
 * 安全开关：默认不生效；必须 config.sessionIds 或 config.agentPresets 点名，或显式 allSessions:true。
 */
import {
  emptyFeelings, appraiseOwnerMessage, renderFeelings,
} from './lib/feelings.js';
import { buildAppraisalPrompt, parseAppraisalJson, applyAppraisalResult } from './lib/appraisal.js';
import fs from 'node:fs';

export const name = 'dsh-feelings';
export const inject = ['systemPrompt'];

// 按会话保存推导缓存；会话日志是源，缓存只是加速。重启/归档/消息变短时自动重建。
const sessionStates = new Map();
const MODEL_TIMEOUT_MS = 60_000;
function dbg(config, msg) {
  if (!config?.debugLog) return;
  try { fs.appendFileSync(config.debugLog, new Date().toISOString() + ' ' + msg + '\n', 'utf8'); } catch {}
}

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
  return config.allSessions === true; // 默认不碰任何会话，必须显式点名或 allSessions
}

function getLlm(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('llm') ?? null;
    return ctx.llm ?? null;
  } catch { return null; }
}

async function askDshModel(llm, config, promptText, sessionId) {
  if (!llm || typeof llm.stream !== 'function') throw new Error('llm service unavailable');
  const provider = String(config.provider || 'deepseek-official');
  const model = String(config.model || 'deepseek-flash');
  const options = {
    provider,
    model,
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
  dbg(config, `model raw len=${text.length} head=${text.slice(0, 100).replace(/\n/g, ' ')}`);
  return text;
}

function snapshotMessages(messages) {
  return (messages || []).filter((m) => m && (m.role === 'assistant' || isOwnerTextMessage(m))).slice(-24).map((m) => ({
    isSelf: m.role === 'assistant',
    time: Number(m.time) || undefined,
    plain: textOf(m),
  }));
}

function scheduleModelAppraisal({ llm, config, sessionId, entry, userText, messages, generation }) {
  if (!llm || config.modelEnabled === false) return;
  let prompt;
  try { prompt = buildAppraisalPrompt({ messages: snapshotMessages(messages), feelings: entry.state, now: Date.now() }); } catch { return; }
  dbg(config, `model ask start user=${String(userText || '').slice(0, 30)} provider=${config.provider || 'deepseek-official'} model=${config.model || 'deepseek-flash'}`);
  Promise.resolve()
    .then(() => askDshModel(llm, config, prompt, sessionId))
    .then((raw) => {
      const parsed = parseAppraisalJson(raw);
      if (!parsed) { dbg(config, `model json invalid raw=${String(raw || '').slice(0, 180).replace(/\n/g, ' ')}`); return; }
      const cur = sessionStates.get(sessionId);
      if (!cur || cur.generation !== generation) return;
      const out = applyAppraisalResult(cur.state, parsed, { now: Date.now(), cause: String(userText || '').slice(0, 48) });
      dbg(config, `model parsed type=${parsed.event_type} apply=${out.changed} worry=${out.state.feelings?.worry?.v?.toFixed?.(2)} hurt=${out.state.feelings?.hurt?.v?.toFixed?.(2)} anger=${out.state.feelings?.anger?.v?.toFixed?.(2)}`);
      if (out.changed) cur.state = out.state;
    })
    .catch((e) => { dbg(config, `model error=${e?.message || e}`); /* 模型失败/超时/坏 JSON：继续用规则版，不打断对话 */ });
}

function stateOfSession(session, now, { llm = null, config = {} } = {}) {
  if (!session || typeof session.deriveMessages !== 'function') return null;
  let messages;
  try { messages = session.deriveMessages() || []; } catch { return null; }
  const id = String(session.id ?? 'current');
  let entry = sessionStates.get(id);
  const reset = !entry || messages.length < entry.folded;
  if (reset) {
    entry = { folded: 0, state: emptyFeelings(now), generation: (entry?.generation || 0) + 1 };
    sessionStates.set(id, entry);
  }
  const newlyFolded = [];
  for (let i = entry.folded; i < messages.length; i += 1) {
    const m = messages[i];
    if (!isOwnerTextMessage(m)) continue;
    const t = textOf(m).trim();
    try { entry.state = appraiseOwnerMessage(entry.state, t, Number(m.time) || now).state; newlyFolded.push(t); } catch { /* 单条坏了不影响整段 */ }
  }
  entry.folded = messages.length;
  // 首次构建时若已有历史，只给最后一条主人消息补模型评估，避免重启后把整段历史重新问一遍。
  const toAppraise = reset && newlyFolded.length > 1 ? [newlyFolded[newlyFolded.length - 1]] : newlyFolded;
  for (const userText of toAppraise) scheduleModelAppraisal({ llm, config, sessionId: id, entry, userText, messages, generation: entry.generation });
  return entry.state;
}

export function apply(ctx, config = {}) {
  dbg(config, `apply called enabled=${config?.enabled} sessionIds=${JSON.stringify(config?.sessionIds || [])} allSessions=${config?.allSessions} hasLlm=${!!getLlm(ctx)}`);
  if (config?.enabled === false || config?.inject === false) return;
  const section = {
    name: 'dsh-feelings',
    order: 850,
    interpolate: false,
    text: (context = {}) => {
      try {
        // 只处理被点名的会话/角色；默认完全不碰任何会话。
        const allowed = isAllowed(context.session, config);
        dbg(config, `text session=${context.session?.id} preset=${context.session?.header?.agentPreset} allowed=${allowed} msgs=${context.session?.deriveMessages?.()?.length}`);
        if (!allowed) return '';
        const llm = getLlm(ctx);
        const state = stateOfSession(context.session, Date.now(), { llm, config });
        if (!state) return '';
        const out = renderFeelings(state, Date.now());
        dbg(config, `text out len=${out.length} worry=${state.feelings?.worry?.v?.toFixed?.(2)} hurt=${state.feelings?.hurt?.v?.toFixed?.(2)} anger=${state.feelings?.anger?.v?.toFixed?.(2)} head=${out.slice(0, 60).replace(/\n/g, ' ')}`);
        return out;
      } catch { return ''; }
    },
  };
  ctx.systemPrompt.section(section);
}
