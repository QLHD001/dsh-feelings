/**
 * service.js —— 平台无关的情绪服务核心（2026-12-30）
 *
 * 设计目标：让 qq-bridge、DSH、微信 bot、OpenAI 兼容代理都只做薄转接头。
 * 它只认抽象事件：
 *   conversationId（平台:会话，如 qq:private:123 / wx:room@chatroom / dsh:session-uuid）
 *   platform、senderId、isOwner、text、messageId、timestamp
 *
 * 对外的核心动作：
 *   ingest(event)        主人/其他人说了一句 → 规则即时更新 + 可选模型评估
 *   context(conv, opts)  要回话前取一段“你此刻心里……”（没有就空字符串）
 *   filterOutbound(conv, text, opts) 发送前过滤未请求的求助热线播报
 *   state(conv) / reset(conv) / flush() / save() / close()
 *
 * provider 接口保持可替换：createAppraiser({ name, ask(prompt) })（见 lib/appraisal.js）。
 * 状态可选持久化到 JSON 文件（建议放在宿主自己的数据目录，默认不写文件）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  emptyFeelings, normalizeFeelings, driftFeelings, appraiseOwnerMessage, renderFeelings, FEELING_AXES,
} from './feelings.js';
import { buildAppraisalPrompt, parseAppraisalJson, applyAppraisalResult, createAppraiser } from './appraisal.js';
import { filterCrisisHotlines, isExplicitHelpRequest } from './outbound-filter.js';

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const short = (s, n = 160) => clean(s).slice(0, n);

function convKey(platform, conversationId) {
  const p = clean(platform) || 'generic';
  const c = clean(conversationId);
  if (!c) throw new Error('conversationId is required');
  return `${p}:${c}`;
}

export function createFeelingsService({ file = '', provider = null, now = () => Date.now(), modelTimeoutMs = 30_000 } = {}) {
  const appraiser = provider ? createAppraiser(provider) : null;
  const conversations = new Map();
  const pending = new Map(); // key -> Promise[]
  let saveTimer = null;

  function load() {
    if (!file || !fs.existsSync(file)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, st] of Object.entries(raw.conversations || {})) conversations.set(k, normalizeFeelings(st, now()));
    } catch { /* 坏账本从空开始，不阻断聊天 */ }
  }
  function serialize() {
    const out = {};
    for (const [k, st] of conversations.entries()) out[k] = st;
    return { version: 1, updatedAt: now(), conversations: out };
  }
  function saveNow() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(serialize()), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* 持久化失败不影响当前进程内陪伴 */ }
  }
  function scheduleSave() {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 200);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
  }
  function getEntry(key) {
    let entry = conversations.get(key);
    if (!entry) { entry = emptyFeelings(now()); conversations.set(key, entry); }
    return entry;
  }
  load();

  /** 收到一条消息。默认规则即时更新、模型异步；waitModel:true 会等模型（最多 modelTimeoutMs）回来再返回。 */
  async function ingest(event = {}, opts = {}) {
    const key = convKey(event.platform, event.conversationId);
    const t = Number(event.timestamp) || now();
    const text = clean(event.text);
    if (!text) return { ok: true, conversationKey: key, updated: false };
    const isOwner = event.isOwner !== false; // 只有显式 isOwner:false 才忽略
    if (!isOwner) return { ok: true, conversationKey: key, updated: false };
    const entry = getEntry(key);
    const ruleResult = appraiseOwnerMessage(entry, text, t);
    let state = ruleResult.state;
    state.lastOwnerText = short(text, 300);
    state.lastOwnerAt = t;
    conversations.set(key, state);
    scheduleSave();
    let modelResult = null;
    if (appraiser) {
      const prompt = buildAppraisalPrompt({ messages: [{ isSelf: false, time: t, plain: text }], feelings: state, now: t });
      const job = (async () => {
        try {
          const rawPromise = appraiser.appraise({ messages: [{ isSelf: false, time: t, plain: text }], feelings: state, now: t });
          const raw = await Promise.race([rawPromise, new Promise((_, rej) => setTimeout(() => rej(new Error('appraisal timeout')), modelTimeoutMs))]);
          const parsed = raw && typeof raw === 'object' ? raw : parseAppraisalJson(String(raw || ''));
          if (!parsed) return null;
          const cur = getEntry(key);
          const out = applyAppraisalResult(cur, parsed, { now: now(), cause: text.slice(0, 48) });
          if (out.changed) { conversations.set(key, out.state); scheduleSave(); }
          return parsed;
        } catch { return null; }
      })();
      const arr = pending.get(key) || [];
      arr.push(job);
      pending.set(key, arr);
      job.finally(() => { const a = pending.get(key) || []; const i = a.indexOf(job); if (i >= 0) a.splice(i, 1); if (!a.length) pending.delete(key); });
      if (opts.waitModel === true) { try { modelResult = await job; } catch {} }
    }
    return { ok: true, conversationKey: key, updated: true, events: ruleResult.events, model: modelResult };
  }

  /** 在拼下一次请求前调用：返回“你此刻心里……”文本（没有就空字符串）。 */
  function context(event = {}, opts = {}) {
    const key = convKey(event.platform, event.conversationId);
    const entry = conversations.get(key);
    if (!entry) return { ok: true, conversationKey: key, prompt: '' };
    const st = driftFeelings(entry, Number(opts.now) || now());
    // driftFeelings 返回新对象；只在装配时读取，不回写，避免读取副作用。
    return { ok: true, conversationKey: key, prompt: renderFeelings(st, Number(opts.now) || now()) };
  }

  /** 发送前过滤未请求的求助热线播报；主人明确问求助渠道则原样放行。 */
  function filterOutbound(event = {}, text = '', opts = {}) {
    const key = convKey(event.platform, event.conversationId);
    const entry = conversations.get(key);
    const asked = clean(opts.ownerText ?? entry?.lastOwnerText ?? '');
    if (asked && isExplicitHelpRequest(asked)) return { ok: true, conversationKey: key, text: String(text ?? ''), removed: [], allowedHelpRequest: true };
    const fr = filterCrisisHotlines(text);
    let out = fr.text;
    if (!out && String(text ?? '').trim()) out = '嗯，我在。';
    return { ok: true, conversationKey: key, text: out, removed: fr.removed, allowedHelpRequest: false };
  }

  function state(event = {}) {
    const key = convKey(event.platform, event.conversationId);
    const st = conversations.get(key);
    if (!st) return { ok: true, conversationKey: key, exists: false, feelings: null, episodes: [] };
    return { ok: true, conversationKey: key, exists: true, feelings: st.feelings, episodes: st.episodes || [] };
  }
  function reset(event = {}) {
    const key = convKey(event.platform, event.conversationId);
    conversations.delete(key);
    for (const k of [...pending.keys()]) if (k === key) pending.delete(k);
    scheduleSave();
    return { ok: true, conversationKey: key, reset: true };
  }
  async function flush() {
    const jobs = [...pending.values()].flat();
    await Promise.allSettled(jobs);
  }
  /** 立刻把待写状态落盘；close 还清定时器。 */
  function save() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } saveNow(); }
  function close() { save(); }

  return { ingest, context, filterOutbound, state, reset, flush, save, close };
}

/** 可选的 OpenAI 兼容评估 provider：任何支持 /chat/completions 的云/本地模型都可接。 */
export function createOpenAiCompatibleProvider({ baseUrl, apiKey = '', model, fetchImpl = globalThis.fetch, maxTokens = 1200, temperature = 0.1, timeoutMs = 30_000 } = {}) {
  if (!baseUrl || !model) throw new Error('createOpenAiCompatibleProvider 需要 baseUrl 和 model');
  const url = String(baseUrl).replace(/\/+$/, '') + '/chat/completions';
  return {
    name: 'openai-compatible',
    async ask(promptText) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, {
          method: 'POST', signal: ac.signal,
          headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify({ model, temperature, max_tokens: maxTokens, messages: [{ role: 'user', content: promptText }] }),
        });
        if (!res.ok) throw new Error(`provider HTTP ${res.status}`);
        const j = await res.json();
        return j?.choices?.[0]?.message?.content ?? '';
      } finally { clearTimeout(timer); }
    },
  };
}

export { convKey, FEELING_AXES };
