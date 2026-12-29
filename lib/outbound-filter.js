/**
 * her-outbound-filter.js —— 出口滤网（2026-12-29）
 * 仅处理「主人没问、模型自己塞进关怀句里的危机热线/医生播报分句」。
 * 例：留「别嫌丢人，直接来找小汐」，删「太难受就打12356」；留「先喝口水，吃点东西」，删「就打110或120」。
 * 如果主人这句话本身在问热线/医生/求助渠道，则整条原样放行（allow=true）。
 * 开关：config.socialV2.outboundFilter.enabled === false 或 crisisHotlines === false 关。
 */
export const CRISIS_RESOURCE_RE = /(?:12356|110|120|心理(?:援助|咨询)?(?:热线|电话|医生|咨询师|咨询)|求助热线|危机干预|专业(?:的)?(?:医生|心理咨询|心理医生|人士|机构)|医生|去医院|看医生|找医生|咨询医生|精神科|心理科|急诊)/;
// 2026-12-29 收紧：不能见到“医生/110/120”就删——正常问候“去看医生了吗”、游戏“120帧/110级”要放行。
// 只认热线/求助播报：12356、打110/120、专业医生/心理医生/咨询师、心理健康/求助热线、危机干预、精神科/急诊。
export const HOTLINE_CLAUSE_RE = /(?:12356|(?:打|拨打|致电|拨)\s*(?:110|120)|(?:110|120)\s*(?:急救|报警|热线|电话)|急救电话|报警电话|打(?:电话|热线)|拨打热线|求助热线|危机干预|专业(?:的)?(?:医生|心理咨询|心理医生|人士|机构)|心理(?:援助|咨询)?(?:热线|电话|医生|咨询师|咨询)|(?:找|去|看|问|咨询|联系)(?:专业(?:的)?)?(?:心理医生|咨询师|医生聊聊)|精神科|心理科|急诊)/;
export const IMMEDIATE_DANGER_RE = /(?:马上|立刻|立即|现在).{0,8}(?:伤害自己|自残|自杀|轻生|跳楼)|(?:控制不住|忍不住).{0,6}伤害自己/;
export const EXPLICIT_HELP_REQUEST_RE = /(?:电话|热线|号码|求助|找谁|打给谁|怎么联系|怎么求助|有没有.*(?:医生|热线|咨询|帮助)).{0,16}(?:心理|医生|咨询|援助|热线|12356|110|120|精神科|医院)|(?:12356|110|120|心理医生|心理热线|心理援助(?:热线|电话)?|求助热线|专业医生|精神科|去医院|看医生|心理咨询)/;

export function outboundFilterEnabled(cfgLike) {
  const c = cfgLike?.socialV2?.outboundFilter;
  if (c === false) return false;
  if (c && typeof c === 'object' && (c.enabled === false || c.crisisHotlines === false)) return false;
  return true;
}

export function isExplicitHelpRequest(text) {
  return EXPLICIT_HELP_REQUEST_RE.test(String(text || ''));
}

/**
 * 去掉没被请求的热线/医生分句；返回 {text, removed:[...]}。纯函数，不改外部。
 */
export function filterCrisisHotlines(text) {
  const input = String(text ?? '');
  if (!input.trim()) return { text: input, removed: [] };
  const removed = [];
  // 保留原句末标点：按句子切开；对命中资源词的句子再按分句处理
  const sentences = input.split(/(?<=[。！？!?\n])/);
  const outSentences = [];
  for (const sent of sentences) {
    const raw = sent;
    if (!raw.trim() || !HOTLINE_CLAUSE_RE.test(raw)) { outSentences.push(raw); continue; }
    if (IMMEDIATE_DANGER_RE.test(raw)) { removed.push(raw.trim()); continue; } // 立即危险整句带热线/条件，删整句避免留下半句
    const trailing = /[\s]*[。！？!?\n]+[\s]*$/.exec(raw)?.[0] || '';
    const body = raw.slice(0, raw.length - trailing.length);
    // 先按分号切大块，再按逗号切分句；保留不含资源词的分句
    const chunks = body.split(/(?<=[；;])/);
    const keptChunks = [];
    for (const ch of chunks) {
      if (!HOTLINE_CLAUSE_RE.test(ch)) { keptChunks.push(ch); continue; }
      const clauses = ch.split(/(?<=[，,])/);
      const keptClauses = [];
      for (const cl of clauses) {
        if (HOTLINE_CLAUSE_RE.test(cl)) removed.push(cl.replace(/[，,；;\s]+$/, '').trim());
        else keptClauses.push(cl);
      }
      let rest = keptClauses.join('').trim();
      if (rest) { if (!/[；;，,]$/.test(rest) && ch.trim().match(/[；;]$/)) rest += '；'; keptChunks.push(rest); }
    }
    let rebuilt = keptChunks.join('').replace(/^[，,；;、\s]+/, '').replace(/[，,；;、\s]+$/, '').trim();
    if (rebuilt) outSentences.push(rebuilt + trailing.replace(/^[\s]+/, ''));
    // 若整句只剩空则丢弃
  }
  let out = outSentences.join('').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { text: out, removed };
}
