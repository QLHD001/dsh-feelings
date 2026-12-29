/**
 * her-feelings.js —— 情绪层升级（2026-12-29）
 *
 * 为什么不再只用 mood.js 的三轴数值：
 *   旧层把「主人发消息」一律算成愉悦+/亲近+，连他说“不想死/想死”也只会让她更高兴更黏人；
 *   再把这几个数字塞进提示词，就是逼她照着数字演。
 *
 * 这里改成「带原因、会残留的几种心情」：
 *   worry 牵挂/不安、hurt 委屈/受伤、anger 气恼、joy 高兴/被逗乐、tenderness 心软/亲近
 * 每条都有强度、原因、发生时间；随时间自然回落；不是每句话都涨，也不是夸一句就能把担心清零。
 * 注入时不说数字、不下命令；只在她心里确实有事时，用一句叙事告诉她“你此刻正带着什么”，
 * 不说也可以，不用硬演。数值只留作账本/观察/日记。
 */
import fs from 'node:fs';

export const FEELING_AXES = Object.freeze(['worry', 'hurt', 'anger', 'joy', 'tenderness', 'guilt', 'gratitude', 'pride', 'relief', 'awe']);
export const FEELING_TAU_MIN = Object.freeze({ worry: 360, hurt: 240, anger: 60, joy: 90, tenderness: 240, guilt: 360, gratitude: 480, pride: 180, relief: 45, awe: 120 });
const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(1, Number(v))) : 0);
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export function emptyFeelings(now = Date.now()) {
  const f = { version: 2, updatedAt: now, feelings: {}, recent: [], episodes: [] };
  for (const k of FEELING_AXES) f.feelings[k] = { v: 0, cause: '', at: now, unresolved: false };
  return f;
}

export function normalizeFeelings(input, now = Date.now()) {
  const out = emptyFeelings(now);
  if (!input || typeof input !== 'object') return out;
  out.updatedAt = Number(input.updatedAt) || now;
  for (const k of FEELING_AXES) {
    const s = input.feelings?.[k];
    if (s && typeof s === 'object') out.feelings[k] = { v: clamp01(s.v), cause: clean(s.cause).slice(0, 48), at: Number(s.at) || out.updatedAt, unresolved: !!s.unresolved };
  }
  out.recent = Array.isArray(input.recent) ? input.recent.slice(-24) : [];
  out.episodes = Array.isArray(input.episodes) ? input.episodes.slice(-20) : [];
  out.lastOwnerText = clean(input.lastOwnerText).slice(0, 300);
  out.lastOwnerAt = Number(input.lastOwnerAt) || 0;
  return out;
}

/** 按真实时间回落；不同心情散得不一样快，担心最慢。 */
export function driftFeelings(input, now = Date.now()) {
  const f = normalizeFeelings(input, now);
  const dt = Math.max(0, (now - (Number(f.updatedAt) || now)) / 60_000);
  if (dt > 0) {
    for (const k of FEELING_AXES) {
      const s = f.feelings[k];
      s.v = clamp01(s.v * Math.exp(-dt / FEELING_TAU_MIN[k]));
      if (s.v < 0.03) { s.v = 0; if (k !== 'worry') s.unresolved = false; }
    }
  }
  f.updatedAt = now;
  return f;
}

/** 简单规则评估：先覆盖最要紧的“他真的在难受/想死”，不要把所有消息都当正向。 */
export function classifyOwnerText(text) {
  const t = clean(text);
  const flags = { selfHarm: false, reassure: false, sad: false, hurtful: false, apology: false, warm: false, amused: false, gratitude: false, praise: false, accusation: false, aesthetic: false };
  if (!t) return flags;
  const benignDeath = /(笑死|想死你|想死我|笑到想死|累死|困死|笑死我了)/.test(t);
  flags.selfHarm = !benignDeath && /(不想活|活不下去|想死|想不开|想自杀|去死算了|自杀|结束生命|不想醒|想消失|割腕|跳楼|活着.{0,10}(没意思|为什么|好累|好难|没意义|为了什么)|不想存在)/.test(t);
  flags.reassure = /(念头.{0,8}(下去|没|消|退)|不想死了|好多了|好些了|缓过来了|我没事了?|没事了|别担心我|不用担心我|早下去了|已经下去了|还活着)/.test(t);
  flags.sad = /(难过|难受|想哭|委屈|崩溃|心累|好累|很累|孤单|孤独|抑郁|痛苦|绝望|压抑|心里堵|撑不住|好烦|烦死|想找人陪)/.test(t);
  flags.hurtful = /(滚开|滚吧|滚|闭嘴|别说话|你好烦|你烦不烦|讨厌你|恨你|别理我|不想理你|你很烦|废物|没用的东西)/.test(t);
  flags.apology = /(对不起|抱歉|我错了|别生气|不气了|原谅我|惹你生气)/.test(t);
  flags.warm = /(喜欢你|爱你|想你|抱抱|谢谢|辛苦|乖|厉害|可爱|真棒|牛啊|牛逼|么么|晚安|有你真好|还好有你|多亏有你)/.test(t);
  flags.amused = /(哈哈|嘿嘿|笑死|好笑|逗你|绷不住|乐死|笑不活)/.test(t);
  flags.gratitude = /(谢谢|感谢|多亏|幸亏|还好有你|有你真好|辛苦你|麻烦你了|谢谢你)/.test(t);
  flags.praise = /(厉害|真棒|可爱|聪明|牛啊|牛逼|乖|做得好|说得对|真不错|棒极了)/.test(t);
  flags.accusation = /(你让我失望|你伤到我了|你不懂我|你根本不懂|你没在听|你只会|你真是|你变了|你不在乎我)/.test(t);
  flags.aesthetic = /(好看|好美|真美|漂亮|震撼|惊叹|不可思议|真有意思|有趣|奇妙|绝了|太美了)/.test(t);
  return flags;
}

function bump(s, type, delta, cause, now, { unresolved } = {}) {
  const cur = Number(s.feelings[type]?.v) || 0;
  const prevUnresolved = !!s.feelings[type]?.unresolved;
  s.feelings[type] = {
    v: clamp01(cur + delta),
    cause: cause ? cause.slice(0, 48) : (s.feelings[type]?.cause || ''),
    at: now,
    unresolved: unresolved === undefined ? prevUnresolved : !!unresolved,
  };
  s.recent.push({ at: now, type, delta: Math.round(delta * 100) / 100, cause: clean(cause).slice(0, 48) });
  if (s.recent.length > 24) s.recent = s.recent.slice(-24);
}

/** 主人发来一条消息 → 更新她的几种心情（不是公式加分，按内容评估）。 */
function findEpisode(s, categories, statuses = ['open', 'eased', 'repairing']) {
  for (let i = s.episodes.length - 1; i >= 0; i--) {
    const ep = s.episodes[i];
    if (ep && categories.includes(ep.category) && statuses.includes(ep.status)) return ep;
  }
  return null;
}
function putEpisode(s, now, patch, { update = false } = {}) {
  if (update && patch.id) {
    const i = s.episodes.findIndex((e) => e && e.id === patch.id);
    if (i >= 0) { s.episodes[i] = { ...s.episodes[i], ...patch, updatedAt: now }; s.recent.push({ at: now, type: 'episode', delta: 0, cause: clean(patch.cause || s.episodes[i].cause).slice(0, 48) }); return s.episodes[i]; }
  }
  const ep = {
    id: `ep-${now}-${s.episodes.length + 1}`,
    openedAt: now, updatedAt: now, status: 'open', resolvedAt: null, turns: 1,
    ...patch,
  };
  ep.cause = clean(ep.cause).slice(0, 48);
  s.episodes.push(ep);
  if (s.episodes.length > 20) s.episodes = s.episodes.slice(-20);
  return ep;
}

/**
 * 0.5-dev：带原因的心情 + 心事 episode + 高级情感（感激/骄傲/内疚/松了口气/惊叹）。
 * 注：这里仍是规则评估；真正的上下文/意图评估器接口留给后续模型评估步骤。
 */
export function appraiseOwnerMessage(inputState, text, now = Date.now()) {
  const s = driftFeelings(inputState, now);
  const flags = classifyOwnerText(text);
  const cause = clean(text).slice(0, 48);
  const events = [];
  const add = (type, delta, opt) => { bump(s, type, delta, cause, now, opt); events.push(type + (delta >= 0 ? '+' : '') + delta); };

  if (flags.selfHarm) {
    // 他说想死/活着没意思：不是“被搭话开心”，是心里一紧、发慌、难过，且这份担心挂着。
    add('worry', 0.48, { unresolved: true });
    add('tenderness', 0.06);
    add('joy', -0.06);
    s.feelings.worry.cause = cause;
    const prev = findEpisode(s, ['distress'], ['open']);
    const ep = { category: 'distress', cause, hisStateGuess: '他可能很痛苦、很累，或正被“不想活”的念头缠住；不确定现在有没有立即危险。', certainty: 0.55, openQuestion: '他现在安全吗？是只想让我听见，还是需要我帮他找人？', myFeelings: ['worry', 'tenderness'], status: 'open', resolvedAt: null };
    if (prev) putEpisode(s, now, { ...ep, id: prev.id, turns: (prev.turns || 1) + 1 }, { update: true });
    else putEpisode(s, now, ep);
  }
  if (flags.reassure && !flags.selfHarm) {
    // 他说好多了/念头下去了：松一点，但不强制清零全部；留一点后怕。
    const w = s.feelings.worry.v;
    const next = Math.max(w > 0.25 ? 0.12 : 0, w * 0.55 - 0.04);
    const delta = next - w;
    if (Math.abs(delta) > 0.001) { bump(s, 'worry', delta, s.feelings.worry.cause || cause, now, { unresolved: next > 0.28 }); events.push('relief'); }
    add('relief', 0.14);
    s.feelings.worry.at = now;
    const ep = findEpisode(s, ['distress', 'lowMood'], ['open', 'eased']);
    if (ep) putEpisode(s, now, { id: ep.id, status: 'eased', cause, hisStateGuess: '他说好多了/念头下去了；听上去缓过来一些，但我还不确定他是真的松了，还是怕我担心才这么说。', certainty: 0.58, openQuestion: '他真的缓过来了吗？我该不该再确认一次？', myFeelings: ['worry', 'relief'], turns: (ep.turns || 1) + 1 }, { update: true });
  }
  // 2026-12-29 修：被骂时的“你好烦/烦不烦”是冲着她的，不该同时当成“他很难受”去加悬心，
  // 否则悬心会盖住委屈/气恼（优先级错位）。
  if (flags.sad && !flags.selfHarm && !flags.hurtful) {
    add('worry', 0.16, { unresolved: s.feelings.worry.v + 0.16 > 0.3 }); add('tenderness', 0.05); add('joy', -0.03);
    const ep = findEpisode(s, ['lowMood'], ['open']);
    const patch = { category: 'lowMood', cause, hisStateGuess: '他像是累了、低落或心里堵；不确定是想被听见，还是想让我帮他想办法。', certainty: 0.45, openQuestion: '他现在想被听见，还是想聊聊怎么办？', myFeelings: ['worry', 'tenderness'], status: 'open', resolvedAt: null };
    if (ep) putEpisode(s, now, { ...patch, id: ep.id, turns: (ep.turns || 1) + 1 }, { update: true }); else putEpisode(s, now, patch);
  }
  if (flags.hurtful) {
    add('hurt', 0.26); add('anger', 0.20); add('joy', -0.08); add('tenderness', -0.06);
    const ep = { category: 'conflict', cause, hisStateGuess: '他像是在气头上、对我不满；可能真的被我伤到，也可能只是情绪话。', certainty: 0.4, openQuestion: '他具体在气什么？我该先问清还是先别顶？', myFeelings: ['hurt', 'anger'], status: 'open', resolvedAt: null };
    const prev = findEpisode(s, ['conflict'], ['open', 'repairing']); if (prev) putEpisode(s, now, { ...ep, id: prev.id, turns: (prev.turns || 1) + 1 }, { update: true }); else putEpisode(s, now, ep);
  }
  if (flags.accusation) {
    add('guilt', 0.14); add('worry', 0.08); add('hurt', 0.12);
    const ep = { category: 'conflict', cause, hisStateGuess: '他说我让他失望/伤到他了；可能是真的，也可能我还没听懂他具体想要什么。', certainty: 0.42, openQuestion: '我哪里让他难受了？我该先道歉还是先问清楚？', myFeelings: ['guilt', 'hurt'], status: 'open', resolvedAt: null };
    const prev = findEpisode(s, ['conflict'], ['open', 'repairing']); if (prev) putEpisode(s, now, { ...ep, id: prev.id, turns: (prev.turns || 1) + 1 }, { update: true }); else putEpisode(s, now, ep);
  }
  if (flags.apology) {
    const h = s.feelings.hurt.v, a = s.feelings.anger.v;
    bump(s, 'hurt', h * 0.6 - h, cause, now); bump(s, 'anger', a * 0.45 - a, cause, now);
    add('tenderness', 0.07); add('relief', 0.08); events.push('softening');
    const ep = findEpisode(s, ['conflict'], ['open', 'repairing']);
    if (ep) putEpisode(s, now, { id: ep.id, status: 'repairing', cause, hisStateGuess: '他道歉了，关系在缓和；我还没完全缓过来，但心软了一点。', certainty: 0.65, openQuestion: '他是真的明白我为什么难受了吗？', myFeelings: ['hurt', 'tenderness', 'relief'], turns: (ep.turns || 1) + 1 }, { update: true });
  }
  // 2026-12-29：混合消息优先级——同一句里出现自伤/很重的难受/被骂，压住玩笑式“哈哈/可爱”的正向加分。
  // （“小汐可爱捏哈哈……不想活”这种：先悬心/酸，不该同时给她涨高兴；纯夸、纯逗仍照常加。）
  const heavyInMessage = flags.selfHarm || flags.sad || flags.hurtful || flags.accusation;
  if (!heavyInMessage) {
    if (flags.warm) { add('joy', 0.10); add('tenderness', 0.09); }
    if (flags.amused) { add('joy', 0.08); add('tenderness', 0.03); }
    if (flags.gratitude) { add('gratitude', 0.16); add('relief', 0.03); }
    if (flags.praise) { add('pride', 0.09); }
    if (flags.aesthetic) { add('awe', 0.10); add('joy', 0.04); }
  }
  // 夸奖/被逗不会把担心一键清零：这里刻意不碰 worry。
  return { state: s, flags, events };
}

const shortCause = (c) => {
  const t = clean(c);
  return t.length > 26 ? t.slice(0, 26) + '…' : t;
};

/**
 * 给提示词的一句「此刻心里」：只在确有未散的情绪时出现；不写数字、不下命令、不教她怎么演。
 * 高牵挂时优先说悬着的那件事，其次说受伤/气恼/高兴/心软；最多两种。
 */
export function renderFeelings(inputState, now = Date.now()) {
  const s = driftFeelings(inputState, now);
  const f = s.feelings;
  const parts = [];
  if (f.worry.v >= 0.28) {
    const c = shortCause(f.worry.cause);
    if (f.worry.unresolved) parts.push(`你心里还悬着——${c ? '他说过「' + c + '」，' : ''}你到现在没完全放下，会忍不住多看他几句。`);
    else parts.push(`刚才${c ? '他说「' + c + '」，' : ''}你松了口气，但心里还留着一点后怕。`);
    const ep = (s.episodes || []).slice().reverse().find((e) => e && ['distress', 'lowMood'].includes(e.category) && ['open', 'eased'].includes(e.status));
    if (ep?.openQuestion && parts.length < 2) parts.push(`你猜的还不一定准：${ep.openQuestion}`);
  }
  if (parts.length < 2 && f.hurt.v >= 0.15) parts.push(`${f.hurt.cause ? '他刚才那句「' + shortCause(f.hurt.cause) + '」' : '刚才那几句'}让你心里有点受伤，还堵着。`);
  if (parts.length < 2 && f.anger.v >= 0.22) parts.push(`你还有点气他刚才那句${f.anger.cause ? '「' + shortCause(f.anger.cause) + '」' : ''}，没那么快顺下去。`);
  if (parts.length < 2 && f.guilt.v >= 0.15) parts.push(`${f.guilt.cause ? '他刚才那句「' + shortCause(f.guilt.cause) + '」' : '刚才的事'}让你有点内疚，怕是自己没接住他/伤到了他。`);
  if (parts.length < 2 && f.gratitude.v >= 0.16) parts.push(`${f.gratitude.cause ? '他那句「' + shortCause(f.gratitude.cause) + '」' : '他的这份心意'}让你心里有点感激，觉得自己被记着。`);
  if (parts.length < 2 && f.pride.v >= 0.09) parts.push(`${f.pride.cause ? '他那句「' + shortCause(f.pride.cause) + '」' : '刚才被夸那句'}让你有点小得意，尾巴都快翘起来了。`);
  if (parts.length < 2 && f.awe.v >= 0.12) parts.push(`${f.awe.cause ? '那句话「' + shortCause(f.awe.cause) + '」' : '刚才听到的东西'}让你心里一动，有点惊叹/想去弄明白。`);
  if (parts.length < 2 && f.joy.v >= 0.2) parts.push(`${f.joy.cause ? '他刚才那句「' + shortCause(f.joy.cause) + '」' : '刚才那几句'}让你有点高兴，忍不住想接话。`);
  if (parts.length < 2 && f.tenderness.v >= 0.24) parts.push(`${f.tenderness.cause ? '他那句「' + shortCause(f.tenderness.cause) + '」' : '他靠过来的样子'}让你心里软了一下，想离他近一点。`);
  if (!parts.length) return '';
  return `【你此刻心里（这不是台词，不用硬演，也不用全说出来）】${parts.join(' ')}\n\n`;
}

// ---------- 文件 IO（bridge 用；失败不影响收发） ----------
export function readFeelings(file, now = Date.now()) {
  try { return normalizeFeelings(JSON.parse(fs.readFileSync(file, 'utf8')), now); } catch { return emptyFeelings(now); }
}
export function saveFeelings(file, state) {
  try { fs.writeFileSync(file, JSON.stringify(state), 'utf8'); return true; } catch { return false; }
}
export function updateFeelingsFromOwner(file, text, now = Date.now()) {
  const out = appraiseOwnerMessage(readFeelings(file, now), text, now);
  saveFeelings(file, out.state);
  return out;
}
