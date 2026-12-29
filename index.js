/**
 * dsh-feelings —— 私有 DSH Host 插件第一版（2026-12-29）
 *
 * 只做一件事：每次模型请求组装系统提示时，按当前 agent 会话里的消息即时推导她的心情，
 * 若确有未散的情绪，就注入一段非命令式的【你此刻心里】；心平气和时不注入。
 * 这版是规则版即时推导；DSH 模型异步评估 provider 留在 lib/appraisal.js，下一步接。
 */
import { emptyFeelings, appraiseOwnerMessage, renderFeelings } from './lib/feelings.js';

export const name = 'dsh-feelings';
export const inject = ['systemPrompt'];

// 按会话保存推导缓存；会话日志是源，缓存只是加速。重启/归档/消息变短时自动重建。
const sessionStates = new Map();

function textOf(message) {
  const content = message?.content ?? message?.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}

function stateOfSession(session, now) {
  if (!session || typeof session.deriveMessages !== 'function') return null;
  let messages;
  try { messages = session.deriveMessages() || []; } catch { return null; }
  const id = String(session.id ?? 'current');
  let entry = sessionStates.get(id);
  if (!entry || messages.length < entry.folded) {
    entry = { folded: 0, state: emptyFeelings(now) };
    sessionStates.set(id, entry);
  }
  for (let i = entry.folded; i < messages.length; i += 1) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    const t = textOf(m).trim();
    if (!t) continue;
    try { entry.state = appraiseOwnerMessage(entry.state, t, Number(m.time) || now).state; } catch { /* 单条坏了不影响整段 */ }
  }
  entry.folded = messages.length;
  return entry.state;
}

export function apply(ctx, config = {}) {
  if (config?.enabled === false || config?.inject === false) return;
  const section = {
    name: 'dsh-feelings',
    order: 850,
    interpolate: false,
    text: (context = {}) => {
      try {
        const state = stateOfSession(context.session, Date.now());
        if (!state) return '';
        return renderFeelings(state, Date.now());
      } catch { return ''; }
    },
  };
  ctx.systemPrompt.section(section);
}
