'use strict';

/**
 * 红酒号写稿规则（提示词 + 守门）
 * ==============================
 * 全部是纯函数，不碰网络 —— 网络调用在 engine/llm.js，编排在 tools/generate-article.js。
 * 这样「提示词怎么写」「什么样的稿子算不合格」可以被 jest 直接测，不需要真的调模型。
 *
 * 为什么守门要这么严（对比 AI 号那套 src/editorial_template.py 的做法）：
 *   红酒稿里的年份、价格、评分、产区、酒庄名都是**可被读者核实**的硬事实，
 *   编错一次就是公开的信任损失。所以：
 *     1. 提示词里明确「素材里没有的数字一律不写」；
 *     2. 生成后做数字溯源，素材里查不到的数字逐个告警；
 *     3. 表格（数字图表）里的数字查不到出处时**整行删掉**，不上图；
 *     4. 译名雷区命中则整篇重生成（body=身体、nose=鼻子 这类错译比空稿更伤号）。
 *
 * 与 engine/blocks.js 的契约：
 *   生成的 content 只能使用 blocks.js 支持的类型，否则 validateSpec 会直接拒稿。
 *   这里把允许的类型与「推荐用法」写进提示词，减少无效重试。
 */

const { CATEGORIES, DEFAULT_AUTHOR } = require('./article');
const { BLOCK_SPEC } = require('./blocks');

/** 渲染主题：rich 是第二代模板（有主题色、丢块问题已修），新稿一律用它。 */
const DEFAULT_THEME = 'rich';

/** 允许的内容块类型 + 用途说明（喂给模型，避免它发明 block） */
const BLOCK_GUIDE = [
  'title     —— 正文大标题（必填，通常 1 个）',
  'subtitle  —— 副标题/一句话导语（1 个）',
  'lead      —— 开篇导语段（1 个，比 p 更醒目）',
  'h2        —— 一级小标题（3~6 个，构成文章骨架）',
  'h3        —— 二级小标题（可选）',
  'p         —— 正文段落（主力，每段 80~180 字）',
  'tip       —— 实用提示框（可选 heading）',
  'box       —— 重点提示框（可选 heading）',
  'info      —— 补充信息框（可选 heading）',
  'card      —— 要点卡片（可选 heading）',
  'quote     —— 引用/金句（1 个以内）',
  'list      —— 无序清单（items 为字符串数组）',
  'table     —— 表格（headers: string[]，rows: string[][]，最多 5 行）',
  'item      —— 酒款条目（text，可选 info/price/tag）',
  'ri        —— 推荐条目（text，可选 heading）',
  'sep       —— 分隔符（可空）',
  'end       —— 结尾落款句（1 个，放最后）',
].join('\n  ');

/** 译名雷区：命中即整篇重生成（pattern 用中文语境锁定，避免误伤正常用词） */
const TERM_GUARD = [
  { pattern: /酒的身体|身体的?单宁|身体(?:很|较)?饱满/, term: 'body', suggest: '酒体' },
  { pattern: /酒的鼻子|用鼻子(?:闻|嗅)/, term: 'nose', suggest: '香气' },
  { pattern: /(?:酒|葡萄)(?:的)?腿(?!部)/, term: 'legs/tears', suggest: '酒泪（挂杯）' },
  { pattern: /上(?:颚|腭)(?:的)?(?:感觉|风味)/, term: 'palate', suggest: '口感 / 口腔' },
  { pattern: /葡萄的?皮肤/, term: 'skin', suggest: '葡萄皮' },
  { pattern: /酒的?骨架(?!感)/, term: 'structure', suggest: '结构 / 骨架感' },
  { pattern: /软木(?:塞)?(?:的)?味道/, term: 'corked', suggest: '软木塞污染（corked）' },
];

/**
 * 常见葡萄品种的英文 / 中文对照。
 * 模型最容易在这里张冠李戴：10-21 那篇素材是 Sauvignon Blanc，正文全写成了「霞多丽」。
 */
/**
 * 常见葡萄品种：中文名可多个写法，英文名也要覆盖别名。
 * 素材里只写别名（Chenin、Garnacha、Cabernet）时不能误判成张冠李戴。
 */
const WINE_REGIONS = [
  '波尔多', '勃艮第', '香槟', '纳帕', '里奥哈', '托斯卡纳', '皮埃蒙特', '阿尔萨斯', '卢瓦尔',
  '罗讷', '摩泽尔', '华盛顿', '智利', '阿根廷', '新西兰', '马尔堡', '弗留利', '西西里',
  '西班牙', '意大利', '法国', '德国', '葡萄牙', '南非', '澳大利亚', '加州', '巴罗洛',
  '基安蒂', '教皇新堡', '博若莱', '撒丁岛', '希腊', '奥地利', '匈牙利',
  '夏布利', '桑塞尔', '普伊', '希侬', '武弗雷', '波美侯', '圣埃美隆', '梅多克', '玛歌',
  '波雅克', '格拉夫', '苏玳', '巴巴莱斯科', '蒙塔奇诺', '布鲁奈罗', '阿玛罗尼',
  '瓦坡里切拉', '苏瓦韦', '杜埃罗', '普里奥拉托', '雪莉', '杜罗', '绿酒', '莱茵',
  '索诺玛', '俄勒冈', '威拉米特', '哥伦比亚谷', '巴罗萨', '麦克拉伦', '库纳瓦拉',
  '玛格丽特河', '猎人谷', '霍克斯湾', '中奥塔哥', '门多萨', '斯泰伦博斯', '波特'
];

const GRAPES = [
  { zh: ['长相思'], en: ['Sauvignon Blanc', 'Fume Blanc'] },
  { zh: ['赤霞珠'], en: ['Cabernet Sauvignon', 'Cabernet', 'Cab Sauv'] },
  { zh: ['品丽珠'], en: ['Cabernet Franc'] },
  { zh: ['霞多丽'], en: ['Chardonnay'] },
  { zh: ['梅洛'], en: ['Merlot'] },
  { zh: ['黑皮诺'], en: ['Pinot Noir', 'Spatburgunder', 'Pinot Nero'] },
  { zh: ['雷司令'], en: ['Riesling'] },
  { zh: ['西拉'], en: ['Shiraz', 'Syrah'] },
  { zh: ['丹魄'], en: ['Tempranillo', 'Tinta Roriz', 'Tinto Fino'] },
  { zh: ['桑娇维塞'], en: ['Sangiovese'] },
  { zh: ['内比奥罗'], en: ['Nebbiolo'] },
  { zh: ['歌海娜'], en: ['Grenache', 'Garnacha', 'Cannonau'] },
  { zh: ['马尔贝克'], en: ['Malbec'] },
  { zh: ['仙粉黛'], en: ['Zinfandel'] },
  { zh: ['普里米蒂沃'], en: ['Primitivo'] },
  { zh: ['白诗南'], en: ['Chenin Blanc', 'Chenin'] },
  { zh: ['维欧尼'], en: ['Viognier'] },
  { zh: ['灰皮诺', '灰比诺'], en: ['Pinot Gris', 'Pinot Grigio', 'Grauburgunder'] },
  { zh: ['白皮诺'], en: ['Pinot Blanc', 'Weissburgunder'] },
  { zh: ['莫尼耶皮诺'], en: ['Pinot Meunier', 'Meunier'] },
  { zh: ['琼瑶浆'], en: ['Gewurztraminer', 'Gewürztraminer', 'Traminer'] },
  { zh: ['麝香', '莫斯卡托'], en: ['Muscat', 'Moscato', 'Moscatel'] },
  { zh: ['佳丽酿'], en: ['Carignan', 'Carinena', 'Carignano'] },
  { zh: ['神索'], en: ['Cinsault', 'Cinsaut'] },
  { zh: ['慕合怀特', '莫纳斯特雷尔'], en: ['Mourvedre', 'Mourvèdre', 'Monastrell', 'Mataro'] },
  { zh: ['小维多'], en: ['Petit Verdot'] },
  { zh: ['佳美娜'], en: ['Carmenere', 'Carménère'] },
  { zh: ['佳美'], en: ['Gamay'] },
  { zh: ['格雷拉'], en: ['Glera', 'Prosecco'] },
  { zh: ['阿尔巴利诺'], en: ['Albarino', 'Albariño', 'Alvarinho'] },
  { zh: ['维蒙蒂诺'], en: ['Vermentino', 'Rolle'] },
  { zh: ['菲亚诺'], en: ['Fiano'] },
  { zh: ['格雷克'], en: ['Greco', 'Greco di Tufo'] },
  { zh: ['阿格丽亚尼科'], en: ['Aglianico'] },
  { zh: ['巴贝拉'], en: ['Barbera'] },
  { zh: ['多切托'], en: ['Dolcetto'] },
  { zh: ['玛珊'], en: ['Marsanne'] },
  { zh: ['胡珊'], en: ['Roussanne'] },
  { zh: ['绿维特利纳'], en: ['Gruner Veltliner', 'Grüner Veltliner'] },
  { zh: ['特浓情'], en: ['Torrontes', 'Torrontés'] },
  { zh: ['阿斯提可'], en: ['Assyrtiko'] },
  { zh: ['富尔民特'], en: ['Furmint'] },
  { zh: ['黑达沃拉'], en: ['Nero d Avola', 'Nero d\'Avola'] },
  { zh: ['蓝佛朗克'], en: ['Blaufrankisch', 'Blaufränkisch', 'Lemberger'] },
  { zh: ['茨威格'], en: ['Zweigelt'] },
  { zh: ['萨佩拉维'], en: ['Saperavi'] },
  { zh: ['门西亚'], en: ['Mencia', 'Mencía'] },
  { zh: ['巴加'], en: ['Baga'] },
  { zh: ['国产多瑞加'], en: ['Touriga Nacional'] },
  { zh: ['帕洛米诺'], en: ['Palomino'] },
  { zh: ['白玉霓', '特雷比奥罗'], en: ['Ugni Blanc', 'Trebbiano'] },
  { zh: ['卡尔卡耐卡'], en: ['Garganega'] },
  { zh: ['维蒂奇诺'], en: ['Verdicchio'] },
  { zh: ['西万尼'], en: ['Silvaner'] },
  { zh: ['玛尔维萨'], en: ['Malvasia'] },
  { zh: ['萨瓦涅'], en: ['Savagnin'] },
  { zh: ['普萨'], en: ['Poulsard', 'Ploussard'] },
  { zh: ['特卢梭'], en: ['Trousseau'] },
  { zh: ['马瑟兰'], en: ['Marselan'] },
  { zh: ['丹娜'], en: ['Tannat'] },
  { zh: ['小西拉'], en: ['Petite Sirah', 'Durif'] },
  { zh: ['米勒图高'], en: ['Muller-Thurgau', 'Müller-Thurgau'] },
  { zh: ['阿里高特'], en: ['Aligote', 'Aligoté'] },
  { zh: ['勃艮第香瓜'], en: ['Melon de Bourgogne', 'Melon B'] },
];

/** 兼容旧接口：扁平的 [英文, 中文] 列表 */
const GRAPE_NAMES = GRAPES.flatMap((g) => g.en.flatMap((en) => g.zh.map((zh) => [en, zh])));

/** 文本里出现的、素材完全不支持的品种名 */
function unsupportedGrapes(text, materialText) {
  const pool = String(materialText || '').toLowerCase();

  // 先收集命中的中文名。短名会被长名吞掉（如「佳美」之于「佳美娜」），避免重复判。
  const hits = [];
  for (const grape of GRAPES) {
    const zh = grape.zh.find((z) => text.includes(z));
    if (!zh) {continue;}
    const pos = text.indexOf(zh);
    const swallowed = GRAPES.some((other) => other !== grape
      && other.zh.some((z) => z.length > zh.length && z.includes(zh) && text.indexOf(z) === pos));
    if (swallowed) {continue;}

    const supported = grape.zh.some((z) => pool.includes(z.toLowerCase()))
      || grape.en.some((en) => pool.includes(en.toLowerCase()));
    if (!supported) {hits.push(`${zh}（${grape.en[0]}）`);}
  }
  return hits;
}

/**
 * 品种核对。
 * 标题/摘要/标签是文章的「主语」，写错就是张冠李戴 -> error（触发重生成）。
 * 正文里提到素材没有的品种多为举例/类比，误报成本高 -> 只告警，留给人工判断。
 */
function checkGrapes(spec, materialText) {
  const head = [spec && spec.title, spec && spec.digest, ...((spec && spec.tags) || [])].filter(Boolean).join('\n');
  const body = specTexts(spec).join('\n');
  const errors = unsupportedGrapes(head, materialText);
  const warnings = unsupportedGrapes(body, materialText).filter((x) => !errors.includes(x));
  return { errors, warnings };
}

/**
 * 标题评分：同一批候选里挑最有「点开理由」的那个。
 * 规则刻意保守——数字/疑问/反差各有加分，教材式标题直接扣分。
 */
function scoreTitle(title) {
  const t = String(title || '').trim();
  const len = [...t].length;
  let score = 0;
  if (len >= 12 && len <= 22) {score += 2;} else if (len > 22) {score -= 2;} else {score -= 1;}
  if (/\d/.test(t)) {score += 2;}
  if (/[？?]/.test(t)) {score += 2;}
  if (/翻车|坑|不值|真相|其实|别再|错了|没想到|后悔|真香/.test(t)) {score += 3;}
  if (/月薪|新手|打工人|送礼|约会|聚餐|家宴|预算|感恩|圣诞|春节|中秋|新年|周末|夏天|冬天/.test(t)) {score += 2;}
  // 「酒圈 / 行业」这类词把读者推远，往行业视角跑的标题降权
  if (/酒圈|行业|业内|从业者/.test(t)) {score -= 2;}
  if (/^[^，。！？：:]{2,7}[：:]/.test(t)) {score -= 3;}
  // 读者身份 / 利益词：普通人不认识品种产区，但认识「便宜」「送礼」「新手」
  if (/新手|第一次|入门|送礼|聚餐|家宴|便宜|省钱|避坑|超市|餐厅|酒单|打工人|工资|月薪/.test(t)) {score += 3;}
  // 以品种名或产区名开头（前 8 个字）→ 划走率高，降权
  const head = t.slice(0, 8);
  const zhGrapes = GRAPES.flatMap((g) => g.zh);
  if (zhGrapes.some((z) => head.startsWith(z)) || WINE_REGIONS.some((r) => head.startsWith(r))) {score -= 3;}
  if ((t.match(/！/g) || []).length >= 2) {score -= 2;}
  return score;
}

/**
 * 从 titleCandidates 里挑得分最高的当 title（同分取靠前的）。
 * 模型只给单个 title 时原样保留，兼容旧输出。
 */
function pickTitle(spec) {
  const list = Array.isArray(spec && spec.titleCandidates)
    ? spec.titleCandidates.map((t) => String(t || '').trim()).filter(Boolean)
    : [];
  if (!list.length) {return { title: spec && spec.title, candidates: [] };}

  const scored = list.map((title, i) => ({ title, score: scoreTitle(title), i }));
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const best = scored[0].title;
  spec.title = best;
  delete spec.titleCandidates;
  return { title: best, candidates: list, scores: scored };
}

/**
 * 由文章 JSON 生成图片消息的正文（不是短文，200~400 字）。
 * 结构：钩子句 + 摘要 + 3 条要点 + 收尾，去掉「关注/在看/留言」这类只在图文里有效的引导。
 * @param {object} spec articles/*.json
 */
function buildCaptionFromArticle(spec) {
  if (!spec || typeof spec !== 'object') {throw new Error('需要文章 JSON 对象');}
  const blocks = Array.isArray(spec.content) ? spec.content : [];
  const lead = (blocks.find((b) => b.type === 'lead') || {}).text || '';
  const digest = String(spec.digest || '').trim();

  const points = [];
  blocks.forEach((b) => {
    if (!b) {return;}
    if (b.type === 'list' && Array.isArray(b.items)) {points.push(...b.items);}
    if (b.type === 'tip' && b.text) {points.push(`${b.heading ? `${b.heading}：` : ''}${b.text}`);}
  });

  const tail = (blocks.filter((b) => b.type === 'end').pop() || {}).text || '';
  const clean = (t) => String(t || '').replace(/[^。！？]*(关注|在看|留言|转发|点赞)[^。！？]*[。！？]?/g, '').trim();

  const parts = [];
  if (lead) {parts.push(clean(lead));} else if (digest) {parts.push(digest);}
  const picked = points.slice(0, 3).map((p) => `· ${String(p).trim()}`);
  if (picked.length) {parts.push(picked.join('\n'));}
  const closing = clean(tail);
  if (closing) {parts.push(closing);}

  const text = parts.filter(Boolean).join('\n\n');
  // 太长就截到句子边界，微信图片消息的正文会被折叠，留 400 字以内更好读
  if ([...text].length <= 400) {return text;}
  const cut = [...text].slice(0, 400).join('');
  const at = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
  return at > 120 ? cut.slice(0, at + 1) : cut;
}

/**
 * 模型偶尔会给内容块多塞一两个无关字段（例如 list 带 text / heading），
 * engine 的块契约不允许，会白跑一次重试。这里直接按 BLOCK_SPEC 把
 * 未声明的字段剔掉；未知块类型保留原样，交给 validateSpec 明确报错。
 */
function normalizeBlocks(spec) {
  if (!spec || !Array.isArray(spec.content)) {return spec;}
  for (const block of spec.content) {
    if (!block || typeof block !== 'object') {continue;}
    const contract = BLOCK_SPEC[block.type];
    if (!contract) {continue;}
    const allowed = new Set(['type', ...(contract.required || []), ...(contract.optional || [])]);
    for (const field of Object.keys(block)) {
      if (!allowed.has(field)) {delete block[field];}
    }
  }
  return spec;
}

/** 分类白名单（来自 engine/article.js，新增类别请先去那边登记） */
const ALLOWED_CATEGORIES = CATEGORIES;

/** 期望的篇幅区间（字符数，按纯文本算） */
const LENGTH = { min: 1200, max: 4000 };

function todayString(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { iso: `${y}-${m}-${d}`, compact: `${y}${m}${d}`, cn: `${y}年${m}月${d}日` };
}

/** 素材文本（fetch-news 产出的草稿：title + content[].text） */
function materialToText(material) {
  if (!material) {return '';}
  if (typeof material === 'string') {return material;}
  const parts = [];
  if (material.title) {parts.push(`标题：${material.title}`);}
  if (material.source) {parts.push(`来源：${material.source}`);}
  if (material.digest) {parts.push(`摘要：${material.digest}`);}
  for (const block of material.content || []) {
    const t = typeof block === 'string' ? block : block && block.text;
    if (t) {parts.push(String(t));}
  }
  return parts.join('\n');
}

/** 素材清单 -> 提示词里的素材段落 */
function formatMaterials(materials) {
  return materials
    .map((m, i) => {
      const meta = [m.source ? `来源：${m.source}` : null, m.link ? `链接：${m.link}` : null]
        .filter(Boolean)
        .join(' ｜ ');
      return `【素材 ${i + 1}】${meta ? `\n${meta}` : ''}\n${materialToText(m)}`;
    })
    .join('\n\n');
}

function buildSystemPrompt() {
  return (
    '你是《红酒顾问》公众号的资深葡萄酒编辑，写有观点、有出处、可直接发布的原创文章。' +
    '你只能使用给定的新闻素材里出现过的事实、数字、机构名、酒庄名与人物名，禁止编造。' +
    '禁止模板句式与空话（如「总而言之机遇与挑战并存」「不是……而是……」）。' +
    '禁止把葡萄酒术语按字面硬译（body=酒体，不是身体；nose=香气，不是鼻子）。'
  );
}

/**
 * 生成用户提示词。
 * @param {object} opts
 * @param {Array} opts.materials 素材（fetch-news 草稿对象或纯文本）
 * @param {string} [opts.category] 指定分类（不指定由模型自选）
 * @param {Date}   [opts.now]
 * @param {string[]} [opts.avoidTitles] 已发过的标题（避免重复选题）
 */
function buildUserPrompt({ materials = [], category = '', now = new Date(), avoidTitles = [], column = null, topic = null } = {}) {
  const today = todayString(now);
  const avoid = avoidTitles.length
    ? `\n\n【已发布过的标题，禁止重复选题】\n${avoidTitles.slice(0, 150).map((t) => `- ${t}`).join('\n')}`
    : '';

  return `基于下面的葡萄酒素材，写一篇中文公众号文章，并**只输出一个 JSON 对象**（不要 Markdown 围栏、不要任何解释文字）。

JSON 结构（字段名与类型必须完全一致）：
{
  "titleCandidates": ["候选标题 1", "候选标题 2", "候选标题 3"],
  "digest": "摘要，不超过 100 字，会显示在公众号推送卡片上",
  "category": "${category || `从这些里选一个最贴切的：${ALLOWED_CATEGORIES.join(' / ')}`}",
  "tags": ["3~8 个中文标签"],
  "content": [ { "type": "块类型", "text": "内容" }, ... ]
}

content 只能使用下面这些块类型（type 字段写英文原名）：
  ${BLOCK_GUIDE}

${
  column
    ? `【今日栏目】${column.name}（${column.structure}）：${column.hint}\n只要素材能支撑，就按这个栏目写；撑不住就换最贴合素材的写法，不要硬凑。\n\n`
    : ''
}${
  topic
    ? `【常青选题】${topic.angle}（${topic.structure || '清单型'}）\n围绕这个问题组织素材；素材只沾一部分就只写沾得上的那部分，不要编造事实。\n\n`
    : ''
}写作要求：
1. 读者是「想买酒、想配菜、怕被坑」的普通人，不是行业从业者。
   从素材里提炼的必须是一个**读者能直接用的结论**（怎么选、怎么配、怎么存、值不值、什么时候喝），
   而不是产区科普或行业观察；素材是行业新闻时，找一个与消费者有关的切面来写。
   如果几条素材彼此不相干，就只选跟主线最相关的那一条写透，其余不要往正文里塞；
   标题也只能描述主线那一件事，不得把第二个素材并列到标题里。
2. 给 3 个**角度不同**的标题候选（12~22 字）：分别走「具体场景」「反差/避坑」「疑问」。
   用「场景 / 利益点 + 反差或疑问」给人点开的理由；反差必须落在同一件事上，不要把两条不相干的素材硬拼；
   标题必须带**读者身份或利益词**之一（新手/第一次/送礼/聚餐/家宴/便宜/省钱/避坑/超市/餐厅/酒单/打工人），
   并且**不得以品种名或产区名开头**；不要「品种名：」的教材式标题，不要「盘点/速递/日报」，不要 emoji 堆砌；标题里的数字必须来自素材。
   系统会按规则从 3 个里挑 1 个，不需要你自己选。
3. 结构：title -> subtitle -> lead -> 3~6 个 h2（每个 h2 下 2~4 个 p，可用 list/tip/table 增强）-> end。
   lead 第一句直接说读者的事（出现「你」或明确的场景），**禁止**以「据…报道」「最近」「每年」开头，来源标注放到第二段。
   从四种结构里选一个来写：清单型（照着买）、对比型（反常识结论）、避坑型（我踩过的坑）、测评型（具体结论），
   并且**至少包含一个 list 或 table**——读者会截图保存，转发主要靠它。
   end 必须是「一句自然收尾」+「一句引导」（从「关注公众号」「点个在看」「留言说说」里选一个，口语化），不要写成「本文完」这种模板腔。
4. 全文 **不少于 ${LENGTH.min} 字**（硬要求，不足会被打回重写）：3~6 个 h2，每个 h2 下至少 3 个 p，全文 content 数组不少于 20 个块。
5. 内容要写实、写满：每段 80~180 字，讲成因、讲场景、讲怎么选怎么喝；每个小节至少给一条可执行的建议（买什么价位、配什么菜、放多久）。
6. 主题必须是葡萄酒（含起泡酒、加强酒）。素材以烈酒、啤酒、鸡尾酒为主时，只取其中与葡萄酒相关的部分；实在没有就换一条素材，不要写烈酒推荐。
7. **素材里没有出现的数字（年份、价格、评分、百分比、销量）一律不要写**；宁少勿编。
8. 涉及产区/酒庄/葡萄品种的表述必须与素材一致；素材用的是英文原名时，中文译名后括注原名。
9. 不要出现「本文」「以上」「作为AI」这类自称，不要在正文里写链接或 Markdown 语法（**加粗** 也不要）。
10. 观点必须前后一致，不得自相矛盾；不确定的地方用「据……报道」限定。
11. 专业但口语化，像一个懂酒的朋友在讲，而不是翻译腔。

今天的日期：${today.cn}（文章发布日期会用系统当天日期，正文里不要写具体日期）${avoid}

葡萄酒素材：

${formatMaterials(materials)}`;
}

/**
 * 给字符串值里的裸双引号补转义。
 * 模型写正文时常把「文化景观」的引号直接写成英文 "，导致 JSON 解析失败。
 * 判断依据：合法的字符串结尾后面只能跟 , } ] :，否则就是正文里的引号。
 */
function escapeStrayQuotes(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inString) {
      out += ch;
      if (ch === '"') {inString = true;}
      continue;
    }
    if (ch === '\\') {
      out += ch + (text[i + 1] || '');
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) {j++;}
      const next = text[j];
      if (next === ',' || next === '}' || next === ']' || next === ':') {
        out += ch;
        inString = false;
      } else {
        out += '\\"';
      }
      continue;
    }
    out += ch;
  }
  return out;
}

/** 转义字符串值里未转义的换行/制表符等控制字符。 */
function escapeControlCharsInStrings(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inString) {
      out += ch;
      if (ch === '"') {inString = true;}
      continue;
    }
    if (ch === '\\') {
      out += ch + (text[i + 1] || '');
      i++;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inString = false;
      continue;
    }
    if (ch === '\n') {out += '\\n'; continue;}
    if (ch === '\r') {out += '\\r'; continue;}
    if (ch === '\t') {out += '\\t'; continue;}
    if (ch.charCodeAt(0) < 0x20) {
      out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * 修复模型高频 JSON 语法错误：漏逗号、尾逗号、字符串里裸换行。
 * 只做结构性小修，不猜内容；截断/严重损坏仍交给 JSON.parse 报错（fail-closed）。
 */
function repairJsonSyntax(text) {
  const src = escapeControlCharsInStrings(text);
  let out = '';
  let inString = false;
  let prev = 'other'; // 'valueEnd' | 'other'
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += src[i + 1] || '';
        i++;
      } else if (ch === '"') {
        inString = false;
        prev = 'valueEnd';
      }
      continue;
    }
    if (/\s/.test(ch)) {out += ch; continue;}
    if (ch === '"') {
      if (prev === 'valueEnd') {out += ',';}
      out += ch;
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      if (prev === 'valueEnd') {out += ',';}
      out += ch;
      prev = 'other';
      continue;
    }
    if (ch === '}' || ch === ']') {
      // 去掉闭括号前的尾逗号
      out = out.replace(/,\s*$/, '');
      out += ch;
      prev = 'valueEnd';
      continue;
    }
    if (ch === ',') {
      out += ch;
      prev = 'other';
      continue;
    }
    if (ch === ':') {
      out += ch;
      prev = 'other';
      continue;
    }
    // 数字 / true / false / null 等字面量：整段读取，避免逐字符误插逗号
    const m = src.slice(i).match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|^(?:true|false|null)/);
    if (m) {
      if (prev === 'valueEnd') {out += ',';}
      out += m[0];
      i += m[0].length - 1;
      prev = 'valueEnd';
      continue;
    }
    out += ch;
    prev = 'other';
  }
  return out;
}

/** 去掉 Markdown 围栏、截取第一个完整 JSON 对象。 */
function extractJson(raw) {
  let text = String(raw || '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    throw new Error('模型输出里找不到 JSON 对象');
  }
  const json = text.slice(start, end + 1);
  try {
    return JSON.parse(json);
  } catch (err) {
    // 只修常见语法问题；修不好仍抛原始错误，保持 fail-closed
    const candidates = [
      escapeStrayQuotes(json),
      repairJsonSyntax(json),
      repairJsonSyntax(escapeStrayQuotes(json)),
    ];
    for (const candidate of candidates) {
      try {
        return JSON.parse(candidate);
      } catch { /* 试下一种修法 */ }
    }
    throw err;
  }
}

/** 全角数字/字母 -> 半角，便于数字溯源比较。 */
function normalizeDigits(s) {
  return String(s || '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/** 抽出文本里所有数字（含小数、百分比），返回去重数组。 */
function numbersIn(text) {
  const found = normalizeDigits(text).match(/\d+(?:\.\d+)?%?/g) || [];
  return [...new Set(found)];
}

/** 收集 spec 里除 meta 之外的全部可读文本 */
function specTexts(spec, { includeTables = true } = {}) {
  const out = [];
  for (const block of (spec && spec.content) || []) {
    if (!block || typeof block !== 'object') {continue;}
    for (const key of ['text', 'heading']) {
      if (typeof block[key] === 'string' && block[key]) {out.push(block[key]);}
    }
    if (Array.isArray(block.items)) {out.push(...block.items.filter((x) => typeof x === 'string'));}
    if (includeTables && Array.isArray(block.rows)) {
      out.push(...block.rows.flat().filter((x) => typeof x === 'string'));
    }
    if (includeTables && Array.isArray(block.headers)) {
      out.push(...block.headers.filter((x) => typeof x === 'string'));
    }
  }
  return out;
}

/** 命中译名雷区，返回可读描述列表（空数组表示通过）。 */
function checkTerms(spec) {
  const text = (specTexts(spec) || []).join('\n');
  const hits = [];
  for (const rule of TERM_GUARD) {
    if (rule.pattern.test(text)) {
      hits.push(`${rule.term} 被误译（建议：${rule.suggest}）`);
    }
  }
  return hits;
}

/**
 * 表格行的数字溯源：素材里找不到的数字 -> 整行删掉。
 * 与 AI 号 src/editorial_template.ground_numeric_blocks 同思路：数字图表最招质疑，
 * 宁可少一行，也不要上一张查不到出处的表。
 * @returns {string[]} 被删行的描述
 */
function groundTableRows(spec, materialText) {
  const dropped = [];
  const pool = normalizeDigits(materialText);
  for (const block of (spec && spec.content) || []) {
    if (!block || block.type !== 'table' || !Array.isArray(block.rows)) {continue;}
    block.rows = block.rows.filter((row) => {
      const nums = numbersIn((row || []).join(' '));
      const bad = nums.filter((n) => !pool.includes(n));
      if (bad.length) {
        dropped.push(`表格行「${(row || []).join(' / ')}」（素材无此数据：${bad.join('、')}）`);
        return false;
      }
      return true;
    });
  }
  return dropped;
}

/** 正文里素材查不到的数字，只告警不删（可能是常识性年份等） */
function findUngroundedNumbers(spec, materialText) {
  const pool = normalizeDigits(materialText);
  const out = [];
  for (const t of specTexts(spec, { includeTables: false })) {
    for (const n of numbersIn(t)) {
      // 1~2 位小整数（1 杯、30 分钟这类量词）不追究，避免噪音淹没真问题
      if (n.length <= 2 && !n.includes('%')) {continue;}
      if (!pool.includes(n)) {out.push(n);}
    }
  }
  return [...new Set(out)];
}

/**
 * 标题/摘要里的数字必须能在素材里找到。
 * 与正文分开算：标题是展示位，编一个「3 个真相」比正文写错更难发现，也不该放过。
 */
function findUngroundedHeadNumbers(spec, materialText) {
  const pool = normalizeDigits(materialText);
  const out = [];
  for (const t of [spec && spec.title, spec && spec.digest]) {
    if (typeof t !== 'string' || !t) {continue;}
    for (const n of numbersIn(t)) {
      if (n.length <= 2 && !n.includes('%')) {continue;}
      if (!pool.includes(n)) {out.push(n);}
    }
  }
  return [...new Set(out)];
}

/** 结构自查：硬门槛进 errors（会触发重生成），其余只告警。 */
function checkStructure(spec) {
  const warnings = [];
  const errors = [];
  const blocks = (spec && spec.content) || [];
  const count = (type) => blocks.filter((b) => b && b.type === type).length;
  const plain = specTexts(spec).join('');

  // 硬门槛：这几条是「机器写出不合格稿」的主要形态，必须重写而不是放行
  if (!blocks.some((b) => b && b.type === 'title')) {errors.push('缺少 title 块（正文大标题）');}
  if (plain.length < LENGTH.min) {
    errors.push(`正文只有 ${plain.length} 字，必须 >=${LENGTH.min} 字（请把每一节写足 3~4 段）`);
  }
  if (count('h2') < 3) {errors.push(`h2 小标题只有 ${count('h2')} 个，必须 >=3 个（文章要有 3~6 节）`);}
  if (spec && spec.category && !ALLOWED_CATEGORIES.includes(spec.category)) {
    errors.push(`category 不在白名单（${spec.category}）；可用：${ALLOWED_CATEGORIES.join(' / ')}`);
  }

  // 以下只告警：偏长、标签少、空表格等不足以拒稿
  if (plain.length > LENGTH.max) {warnings.push(`正文偏长（${plain.length} 字，建议 <=${LENGTH.max}）`);}
  if (spec && spec.title && spec.title.length > 30) {warnings.push(`标题偏长（${spec.title.length} 字，建议 <=24）`);}
  if (spec && spec.digest && spec.digest.length > 100) {warnings.push(`摘要偏长（${spec.digest.length} 字，建议 <=100）`);}
  // 「本文/以上/作为AI」这类自称在提示词里已经禁过，但摘要与标题最容易漏，
  // 只告警不改稿：这是观感问题，不值得为它多跑一轮模型
  const shell = [spec && spec.title, spec && spec.digest].filter(Boolean).join(' ');
  const selfRef = shell.match(/本文|以上|作为AI|作为人工智能/);
  if (selfRef) {warnings.push(`标题/摘要出现自称「${selfRef[0]}」，建议改成人话`);}
  if (spec && (!Array.isArray(spec.tags) || spec.tags.length < 3)) {warnings.push('标签少于 3 个');}
  const leadBlock = blocks.find((b) => b && b.type === 'lead');
  if (leadBlock) {
    const head = String(leadBlock.text || '').slice(0, 30);
    if (!/你/.test(head) && /^(据|根据|最近|每年)/.test(head)) {
      warnings.push('导语像媒体摘要：开头没有读者处境，建议改写成「你的场景 + 冲突」');
    }
  }
  const endBlock = blocks.filter((b) => b && b.type === 'end').pop();
  if (endBlock && !/关注|在看|留言|点赞|转发/.test(String(endBlock.text || ''))) {
    warnings.push('结尾缺引导（关注 / 在看 / 留言），白丢一次传播机会');
  }
  if (count('table') && blocks.some((b) => b.type === 'table' && (!b.rows || !b.rows.length))) {
    warnings.push('有空的 table 块');
  }
  return { errors, warnings };
}

/** 文件名安全的 slug（ASCII，避免中文文件名在 cmd/VBS 链路上出问题） */
function slugify(input, fallback = 'wine') {
  const s = String(input || '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return (s || fallback).slice(0, 40);
}

/** 补齐模型不该管的字段（name/theme/cover/source/publishDate/author）。 */
function finalizeSpec(spec, { name, date, source = 'generate-article', author } = {}) {
  const out = { ...spec };
  out.name = name || out.name || `ai_wine_${Date.now()}`;
  out.author = author || out.author || DEFAULT_AUTHOR;
  out.theme = { name: DEFAULT_THEME };
  out.cover = null;
  out.source = source;
  out.publishDate = String(date || out.publishDate || todayString().compact).replace(/-/g, '');
  if (Array.isArray(out.tags)) {
    out.tags = out.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8);
  }
  return out;
}

/**
 * 完整守门：译名 -> 表格溯源 -> 结构硬门槛。不改判 blocks.js 的格式校验（交给 validateSpec）。
 * @returns {{spec: object, errors: string[], warnings: string[]}}
 */
function guardSpec(spec, { material = '', strict = true } = {}) {
  const materialText = typeof material === 'string' ? material : formatMaterials(material);
  const errors = [];
  const warnings = [];

  const badTerms = checkTerms(spec);
  if (badTerms.length && strict) {errors.push(`译名错误: ${badTerms.join('、')}`);}

  const badGrapes = checkGrapes(spec, materialText);
  if (badGrapes.errors.length && strict) {errors.push(`品种与素材不符（标题/摘要/标签）: ${badGrapes.errors.join('、')}`);}
  if (badGrapes.warnings.length) {warnings.push(`正文提到素材未出现的品种（请人工复核）: ${badGrapes.warnings.join('、')}`);}

  // 复制一份再改，避免调用方拿到的对象被就地修改
  const working = JSON.parse(JSON.stringify(spec));
  const dropped = groundTableRows(working, materialText);
  if (dropped.length) {warnings.push(`剔除无出处的表格行: ${dropped.join('; ')}`);}

  const ungrounded = findUngroundedNumbers(working, materialText);
  if (ungrounded.length) {
    warnings.push(`正文含素材未出现的数字（请人工复核）: ${ungrounded.join('、')}`);
  }

  const headNumbers = findUngroundedHeadNumbers(working, materialText);
  if (headNumbers.length) {
    const msg = `标题/摘要含素材未出现的数字: ${headNumbers.join('、')}`;
    if (strict) {errors.push(msg);} else {warnings.push(msg);}
  }

  const struct = checkStructure(working);
  errors.push(...struct.errors);
  warnings.push(...struct.warnings);
  return { spec: working, errors, warnings };
}

module.exports = {
  DEFAULT_THEME,
  BLOCK_GUIDE,
  TERM_GUARD,
  GRAPE_NAMES,
  checkGrapes,
  ALLOWED_CATEGORIES,
  LENGTH,
  todayString,
  materialToText,
  formatMaterials,
  buildSystemPrompt,
  buildUserPrompt,
  extractJson,
  normalizeDigits,
  numbersIn,
  specTexts,
  checkTerms,
  groundTableRows,
  findUngroundedNumbers,
  findUngroundedHeadNumbers,
  scoreTitle,
  pickTitle,
  normalizeBlocks,
  buildCaptionFromArticle,
  WINE_REGIONS,
  checkStructure,
  slugify,
  finalizeSpec,
  guardSpec,
};
