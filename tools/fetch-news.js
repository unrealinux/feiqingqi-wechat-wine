#!/usr/bin/env node
'use strict';

/**
 * 新闻抓取 -> 引擎草稿
 * ====================
 * 把第一代流水线的「抓取能力」重新接入当前主线的数据结构：
 * 抓 RSS 信息源，转成 engine/ 可直接校验/渲染的 `articles/_incoming/*.json` 草稿，
 * 由人补充/编辑后再走 `engine/cli.js` 渲染发布。
 *
 * 为什么不直接发布：
 *   新闻原文不适合直接发公众号（版权、事实核对、文风）。本工具只做「素材入库」，
 *   产出的是合法草稿，人工编辑后再渲染 —— 与 engine「数据即内容」的模型一致。
 *
 * 与第一代流水线的关系：
 *   这里是**重新实现**的窄接口（只做 RSS -> 草稿），不复活旧流水线的
 *   aggregator/generator/publisher。信息源清单在 tools/news-sources.js。
 *
 * 用法
 * ----
 *   node tools/fetch-news.js                     # 抓取全部源，最多 5 条草稿
 *   node tools/fetch-news.js --source Decanter   # 只抓名称含 Decanter 的源
 *   node tools/fetch-news.js --limit 10          # 最多写 10 条
 *   node tools/fetch-news.js --dry-run           # 只打印，不写文件
 *   node tools/fetch-news.js --allow-off-topic   # 不过滤烈酒/啤酒题材（默认过滤）
 *   node tools/fetch-news.js --prune             # 归档已用过 / 超 30 天的素材（不抓取）
 *   node tools/fetch-news.js --prune --vacuum    # 顺便删掉 _used/ 里超 90 天的归档
 *   node tools/fetch-news.js --json              # 机器可读输出
 *
 * 草稿目录 articles/_incoming/ 是子目录，`engine/cli.js --all` 不会扫描，
 * 因此不会误发布未编辑的草稿。
 *
 * 退出码：0 正常 ｜ 1 所有信息源均失败 ｜ 2 参数错误
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { getAxiosProxyConfig } = require('../proxy');
const { SOURCES, selectSources } = require('./news-sources');
const { validateSpec } = require('../engine/article');

const ROOT = path.resolve(__dirname, '..');
const ARTICLES_DIR = path.join(ROOT, 'articles');
const DEFAULT_OUT = path.join(ARTICLES_DIR, '_incoming');
const DEFAULT_LIMIT = 5;

/**
 * 烈酒 / 啤酒 / 鸡尾酒题材：这些源里混着非葡萄酒内容（VinePair 尤其多），
 * 进了草稿就会被写成跑题稿。默认过滤，需要时加 --allow-off-topic。
 */
const OFF_TOPIC = /(whiskey|whisky|威士忌|bourbon|波本|scotch|beer|啤酒|sake|清酒|gin|金酒|vodka|伏特加|rum|朗姆|tequila|龙舌兰|mezcal|鸡尾酒|cocktail|negroni|martini|aperol|spritz|mojito|margarita|hard seltzer)/i;
const MAX_DIGEST = 120;
const UA = 'Mozilla/5.0 (compatible; wine-article-fetcher/1.0)';

/**
 * 分类推断规则。按顺序命中，默认 wine-knowledge。
 * 关键词中英混排，覆盖两类信息源。
 */
const CATEGORY_RULES = [
  {
    category: 'market-trends',
    keywords: ['market', 'investment', 'auction', 'price', 'index', 'liv-ex', 'trend',
      'business', 'company', 'acquisition', 'merger', 'lawsuit', 'bribery', 'doj',
      'distribution', 'tariff', 'sales', 'revenue', 'retailer',
      '投资', '市场', '拍卖', '价格', '行情', '指数', '涨幅', '交易', '收藏', '关税',
      '集团', '收购', '并购', '诉讼', '上市', '经销商']
  },
  {
    category: 'wine-food',
    keywords: ['food', 'pairing', 'recipe', 'cheese', 'bbq', 'dish', 'menu',
      '配餐', '搭配', '美食', '餐', '菜', '烧烤', '奶酪', '甜点', '下酒']
  },
  {
    category: 'wine-health',
    keywords: ['health', 'healthy', 'resveratrol', 'heart', 'moderation',
      '健康', '养生', '适量', '心脏', '抗氧化']
  },
  {
    category: 'practical-guide',
    keywords: ['guide', 'how to', 'tips', 'storage', 'decant', 'glassware', 'gift', 'beginners',
      '入门', '指南', '选购', '储存', '保存', '开瓶', '醒酒', '器具', '送礼', '温度', '技巧']
  },
  {
    category: 'wine-myth',
    keywords: ['myth', 'mistake', 'misconception', 'debunk', 'wrong',
      '误区', '谣言', '真相', '误解', '别再', '辟谣']
  },
  {
    category: 'lifestyle',
    keywords: ['travel', 'holiday', 'festival', 'season', 'summer', 'winter', 'party', 'wedding',
      '旅行', '节日', '季节', '生活', '度假', '场景', '圣诞', '新年', '婚礼', '派对']
  },
  {
    category: 'wine-culture',
    keywords: ['culture', 'history', 'story', 'tradition', 'chateau', 'estate', 'terroir',
      '文化', '历史', '故事', '传统', '酒庄', '产区', '传奇', '风土', '酿造']
  }
];

/** 分类的中文标签（用作兜底 tag） */
const CATEGORY_LABELS = {
  'wine-knowledge': '葡萄酒知识',
  'wine-myth': '误区',
  'wine-food': '配餐',
  'practical-guide': '实用指南',
  'wine-health': '健康',
  'market-trends': '行业动态',
  lifestyle: '生活方式',
  'wine-culture': '酒文化'
};

/** 信息源 type 的中文标签 */
const TYPE_LABELS = {
  news: '资讯',
  business: '商业',
  education: '科普',
  price: '行情',
  market: '市场',
  industry: '行业',
  blog: '博客',
  rating: '评分',
  regional: '产区'
};

/** 解码常见 HTML 实体（含数字实体） */
function decodeEntities(input) {
  return String(input || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, '\'')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

/** 去标签 + 解码 + 折叠空白 */
function stripHtml(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 清理文本：折叠空白、去首尾 */
function cleanText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/** 截断到 max 长度，超长补省略号 */
function truncate(text, max) {
  const str = String(text ?? '');
  if (str.length <= max) {return str;}
  return `${str.slice(0, Math.max(0, max - 1))}…`;
}

/** 本地日期 YYYYMMDD */
function formatDate(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/** 把文件名安全片段（仅 ASCII 字母数字，最长 20） */
function safeSegment(name) {
  const s = String(name || '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return (s || 'src').slice(0, 20);
}

/**
 * 生成草稿 name（同时决定文件名）。含日期、源名与内容哈希，保证稳定且不碰撞。
 */
function slugFor(source, title, now = Date.now()) {
  const hash = crypto.createHash('sha1').update(`${source.name}|${title}`).digest('hex').slice(0, 8);
  return `news_${formatDate(now)}_${safeSegment(source.name)}_${hash}`;
}

/** 把 HTML 正文拆成 { type:'p', text } 内容块 */
function htmlToBlocks(html, options = {}) {
  const maxParagraphs = options.maxParagraphs || 12;
  const maxChars = options.maxChars || 4000;

  let text = String(html || '');
  // 块级闭合标签 -> 换行，避免整段被粘成一句
  text = text.replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote)\s*\/?\s*>/gi, '\n');
  text = decodeEntities(text.replace(/<[^>]*>/g, ''));

  const lines = text
    .split(/\r?\n+/)
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((l) => l.length >= 2);

  const blocks = [];
  let total = 0;
  for (const line of lines) {
    if (blocks.length >= maxParagraphs) {break;}
    if (total + line.length > maxChars) {break;}
    blocks.push({ type: 'p', text: truncate(line, 2000) });
    total += line.length;
  }
  return blocks;
}

/** 关键词 -> 分类（白名单内） */
function inferCategory(text) {
  const t = String(text || '').toLowerCase();
  for (const rule of CATEGORY_RULES) {
    if (rule.keywords.some((k) => t.includes(k.toLowerCase()))) {return rule.category;}
  }
  return 'wine-knowledge';
}

/** 由来源与正文推断标签（最多 5 个） */
function inferTags(text, source = {}, category = 'wine-knowledge') {
  const t = String(text || '').toLowerCase();
  const tags = [];
  if (source.name) {tags.push(source.name);}
  if (source.type && TYPE_LABELS[source.type]) {tags.push(TYPE_LABELS[source.type]);}

  for (const rule of CATEGORY_RULES) {
    for (const k of rule.keywords) {
      if (k.length >= 2 && t.includes(k.toLowerCase()) && !tags.includes(k)) {
        tags.push(k);
        if (tags.length >= 5) {break;}
      }
    }
    if (tags.length >= 5) {break;}
  }

  if (tags.length < 2) {tags.push(CATEGORY_LABELS[category] || category);}
  return [...new Set(tags)].slice(0, 5);
}

/**
 * 把一条 RSS item 转成引擎草稿。
 * 返回对象的顶层字段满足 engine/article.js 的 validateSpec；
 * 额外的 source 字段仅用于溯源（buildArticle 只取白名单字段，不会进产物）。
 */
function buildDraft(item, source, options = {}) {
  const now = options.now || Date.now();
  const rawHtml = item['content:encoded'] || item.content || item.summary || item.description || '';
  const title = cleanText(item.title) || '（无标题）';
  const snippet = cleanText(item.contentSnippet || item.summary || stripHtml(rawHtml));

  let blocks = htmlToBlocks(rawHtml, options);
  if (blocks.length === 0) {
    blocks = [{ type: 'p', text: truncate(snippet || title, 2000) }];
  }

  const haystack = `${title} ${snippet}`;
  const category = inferCategory(haystack);
  const plainFromBlocks = blocks.map((b) => b.text).join(' ');

  return {
    name: options.name || slugFor(source, title, now),
    title,
    author: source.author || source.name || '红酒顾问',
    digest: truncate(snippet || plainFromBlocks || title, MAX_DIGEST - 2),
    category,
    tags: inferTags(haystack, source, category),
    publishDate: formatDate(now),
    theme: { name: 'rich' },
    content: blocks,
    source: {
      name: source.name,
      url: item.link || item.guid || source.url,
      publishedAt: item.isoDate || item.pubDate || null,
      fetchedAt: new Date(now).toISOString()
    }
  };
}

/**
 * 判定「响应体其实是 HTML 页面」。
 * 反爬、需登录、feed 地址失效时，服务器常返回 200 + HTML（甚至跳转到首页/captcha），
 * 若直接交给 XML 解析器，会得到“Attribute without value”这类误导性错误。
 */
function looksLikeHtml(body, contentType = '') {
  if (/text\/html/i.test(contentType)) {return true;}
  const head = String(body || '').replace(/^\uFEFF/, '').trimStart().slice(0, 300).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

/**
 * 清理畸形 XML，使其能被严格解析器接受。
 * 只做「安全、可逆性损失极小」的修正，避免把正文改坏：
 *   1. 去掉 XML 1.0 不允许的控制字符（保留 \t \n \r）；
 *   2. 转义 CDATA 之外的裸 &（保留 &amp; / &#39; / &#x27; 等合法实体）；
 *   CDATA 段整体保护，避免误改其中的 & 。
 */
function sanitizeXml(xml) {
  let s = String(xml || '');

  // 1) 非法控制字符（保留 \t \n \r）—— 清理它们正是本函数职责
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

  // 2) 保护 CDATA 段（哨兵用私有区字符，避免与正文冲突）
  const cdata = [];
  s = s.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (m) => {
    cdata.push(m);
    return `\uE000CDATA${cdata.length - 1}\uE000`;
  });

  // 3) 裸 & -> &amp;
  s = s.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#[0-9]+|#x[0-9a-fA-F]+);)/g, '&amp;');

  // 4) 还原 CDATA
  s = s.replace(/\uE000CDATA(\d+)\uE000/g, (_, i) => cdata[Number(i)]);
  return s;
}

/** 把网络/HTTP 错误翻译成可操作的提示 */
function describeFetchError(err, source = {}) {
  const status = err && err.response && err.response.status;
  const msg = (err && err.message) || String(err);
  const res = err && err.response && err.response.request && err.response.request.res;
  const finalUrl = res && res.responseUrl;
  const at = finalUrl && finalUrl !== source.url ? `（final=${finalUrl}）` : '';

  if (status === 403) {return `HTTP 403（被拒绝，可能反爬）${at}｜ ${source.url}`;}
  if (status === 404 || status === 410) {return `HTTP ${status}（URL 已失效，请更新源）${at}｜ ${source.url}`;}
  if (status === 406) {return `HTTP 406（内容协商被拒，可能要求特定 UA）${at}｜ ${source.url}`;}
  if (/certificate|self.signed|unable to verify|altnames/i.test(msg)) {
    return `TLS 证书校验失败（${msg}）｜ ${source.url}`;
  }
  if (/timeout/i.test(msg)) {return `请求超时（${msg}）｜ ${source.url}`;}
  if (status) {return `HTTP ${status}${at}｜ ${source.url}`;}
  return `${msg}${at}`;
}

const USED_DIR = path.join(DEFAULT_OUT, '_used');
const PRUNE_MAX_AGE_DAYS = 30;

/**
 * 决定哪些素材该归档（纯函数，便于测试）。
 *   used  —— generate-state 里登记过「已用过」的（无论多新）
 *   stale —— 没用过但已经太旧（新闻类素材一周就过期，30 天纯粹是上限）
 * @param {Array<{name: string, mtimeMs: number}>} entries
 */
function planPrune(entries, { used = new Set(), now = Date.now(), maxAgeDays = PRUNE_MAX_AGE_DAYS } = {}) {
  const result = { used: [], stale: [], keep: [] };
  const maxAgeMs = maxAgeDays * 86400000;
  for (const e of entries) {
    if (used.has(e.name)) {result.used.push(e.name);} else if (now - e.mtimeMs > maxAgeMs) {result.stale.push(e.name);} else {result.keep.push(e.name);}
  }
  return result;
}

/** 抓取单个信息源并解析 RSS（含容错） */
async function fetchSource(source, deps = {}) {
  const axios = deps.axios || require('axios');
  const timeout = deps.timeout || source.timeout || 15000;
  const Parser = deps.Parser || require('rss-parser');
  const parser = deps.parser || new Parser({ timeout });

  let res;
  try {
    res = await axios.get(source.url, {
      ...getAxiosProxyConfig(),
      timeout,
      responseType: 'text',
      headers: {
        'User-Agent': UA,
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
      }
    });
  } catch (err) {
    throw new Error(describeFetchError(err, source));
  }

  const contentType = (res.headers && res.headers['content-type']) || '';
  const xml = typeof res.data === 'string' ? res.data : String(res.data);
  const finalUrl = (res.request && res.request.res && res.request.res.responseUrl) || source.url;

  // 先分清「不是 feed」与「feed 解析失败」，否则反爬页面会被报成 XML 语法错误
  if (looksLikeHtml(xml, contentType)) {
    throw new Error(`返回的是 HTML 而非 RSS（可能被反爬 / 需登录 / 链接已失效）｜ final=${finalUrl}`);
  }

  try {
    const feed = await parser.parseString(xml);
    return { source, feedTitle: feed.title || source.name, items: feed.items || [], sanitized: false };
  } catch (firstErr) {
    const fixed = sanitizeXml(xml);
    if (fixed === xml) {
      throw new Error(`RSS 解析失败：${firstErr.message}｜ ${source.url}`);
    }
    try {
      const feed = await parser.parseString(fixed);
      return { source, feedTitle: feed.title || source.name, items: feed.items || [], sanitized: true };
    } catch (secondErr) {
      throw new Error(`RSS 解析失败（容错重试后仍失败）：${secondErr.message}｜ ${source.url}`);
    }
  }
}

/** 收集已存在的标题/链接，用于跨运行去重 */
function collectSeen(dir = ARTICLES_DIR) {
  const urls = new Set();
  const titles = new Set();
  const dirs = [dir, path.join(dir, '_incoming')];

  for (const d of dirs) {
    if (!fs.existsSync(d)) {continue;}
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.json')) {continue;}
      try {
        const spec = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
        if (spec.title) {titles.add(cleanText(spec.title));}
        if (spec.source && spec.source.url) {urls.add(spec.source.url);}
      } catch {
        // 损坏文件不影响抓取
      }
    }
  }
  return { urls, titles };
}

/**
 * 由抓取结果构建草稿列表（含去重）。
 * @param {Array<{source: object, items: Array}>} fetched
 */
function buildDrafts(fetched, options = {}) {
  const seen = options.seen || { urls: new Set(), titles: new Set() };
  const urls = new Set(seen.urls);
  const titles = new Set(seen.titles);
  const limit = options.limit || DEFAULT_LIMIT;
  const drafts = [];
  const skipped = [];
  const cursors = fetched.map(() => 0);

  // 按源轮转取稿。不轮转的话，排在第一的源（Decanter）会一口气吃满 limit，
  // 后面 6 个源永远进不了稿 —— 选题口味被单一家媒体垄断。
  let progressed = true;
  while (drafts.length < limit && progressed) {
    progressed = false;
    for (let i = 0; i < fetched.length && drafts.length < limit; i += 1) {
      const entry = fetched[i];
      while (cursors[i] < entry.items.length) {
        const item = entry.items[cursors[i]];
        cursors[i] += 1;
        progressed = true;

        const title = cleanText(item.title);
        const url = item.link || item.guid || '';

        if (!title) {
          skipped.push({ source: entry.source.name, title: '', reason: 'no-title' });
          continue;
        }
        if (!options.allowOffTopic && OFF_TOPIC.test(title)) {
          skipped.push({ source: entry.source.name, title, reason: 'off-topic' });
          continue;
        }
        if (url && urls.has(url)) {
          skipped.push({ source: entry.source.name, title, reason: 'dup-url' });
          continue;
        }
        if (titles.has(title)) {
          skipped.push({ source: entry.source.name, title, reason: 'dup-title' });
          continue;
        }

        drafts.push(buildDraft(item, entry.source, options));
        if (url) {urls.add(url);}
        titles.add(title);
        break;   // 本轮该源只取 1 条，下一轮再来
      }
    }
  }
  return { drafts, skipped };
}

/** 写出草稿，返回文件路径列表 */
function writeDrafts(drafts, outDir = DEFAULT_OUT) {
  fs.mkdirSync(outDir, { recursive: true });
  const paths = [];
  for (const draft of drafts) {
    const file = path.join(outDir, `${draft.name}.json`);
    fs.writeFileSync(file, `${JSON.stringify(draft, null, 2)}\n`, 'utf8');
    paths.push(file);
  }
  return paths;
}

function parseArgs(argv) {
  const opts = { source: '', limit: DEFAULT_LIMIT, out: DEFAULT_OUT, dryRun: false, json: false, help: false, allowOffTopic: false, prune: false, vacuum: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
    case '--source': opts.source = argv[++i] || ''; break;
    case '--limit': opts.limit = Math.max(1, Number(argv[++i]) || DEFAULT_LIMIT); break;
    case '--out': opts.out = path.resolve(ROOT, argv[++i] || DEFAULT_OUT); break;
    case '--dry-run': opts.dryRun = true; break;
    case '--allow-off-topic': opts.allowOffTopic = true; break;
    case '--prune': opts.prune = true; break;
    case '--vacuum': opts.vacuum = true; break;
    case '--json': opts.json = true; break;
    case '-h':
    case '--help': opts.help = true; break;
    default:
      throw new Error(`未知选项: ${arg}`);
    }
  }
  return opts;
}

function usage() {
  const src = fs.readFileSync(__filename, 'utf8');
  const m = src.match(/\/\*\*([\s\S]*?)\*\//);
  console.log(m ? m[1].replace(/^\s*\* ?/gm, '').trim() : '(无帮助文本)');
}

function log(opts, ...args) {
  if (!opts.json) {console.log(...args);}
}

const GENERATE_STATE = path.join(ROOT, 'logs', 'generate-state.json');

function loadGenerateState() {
  try {return JSON.parse(fs.readFileSync(GENERATE_STATE, 'utf8')) || {};} catch (err) {return {};}
}

/**
 * 归档已用过 / 过期的素材（不删除，移到 _incoming/_used/）。
 * 不清理的话每天净增 4 条，_incoming 会变成垃圾场。
 */
function pruneMaterials(opts = {}) {
  const dir = opts.out || DEFAULT_OUT;
  const target = path.join(dir, '_used');
  const counts = { used: 0, stale: 0, moved: 0, keep: 0 };
  if (!fs.existsSync(dir)) {return counts;}

  const entries = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ name: path.basename(f, '.json'), file: f, mtimeMs: fs.statSync(path.join(dir, f)).mtimeMs }));

  const used = new Set(Object.keys((loadGenerateState().materials) || {}));
  const plan = planPrune(entries, { used, maxAgeDays: opts.maxAgeDays || PRUNE_MAX_AGE_DAYS });

  fs.mkdirSync(target, { recursive: true });
  const doomed = new Set([...plan.used, ...plan.stale]);
  for (const e of entries) {
    if (!doomed.has(e.name)) {continue;}
    try {
      fs.renameSync(path.join(dir, e.file), path.join(target, e.file));
      counts.moved += 1;
    } catch (err) { /* 单个文件失败不阻断其余归档 */ }
  }

  counts.used = plan.used.length;
  counts.stale = plan.stale.length;
  counts.keep = plan.keep.length;
  return counts;
}

/**
 * 清理归档区里太旧的素材（默认 90 天）。
 * 归档只增不减的话，_used/ 一年会攒几百 MB；新闻素材放 90 天也没人会回看。
 * @returns {number} 删除的文件数
 */
function vacuumUsed({ dir = USED_DIR, days = 90, now = Date.now() } = {}) {
  if (!fs.existsSync(dir)) {return 0;}
  let removed = 0;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    try {
      if (now - fs.statSync(p).mtimeMs > days * 86400000) {
        fs.unlinkSync(p);
        removed += 1;
      }
    } catch (err) { /* 单个文件删不掉不影响其余 */ }
  }
  return removed;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    usage();
    process.exit(2);
  }

  if (opts.help) {usage(); process.exit(0);}

  if (opts.prune) {
    const counts = pruneMaterials(opts);
    log(opts, `🧹 归档 ${counts.moved} 条（已用过 ${counts.used} ｜ 超 30 天 ${counts.stale}），保留 ${counts.keep} 条`);
    log(opts, `   归档目录：${path.relative(ROOT, USED_DIR)}`);
    if (opts.vacuum) {
      const removed = vacuumUsed({ dir: path.join(opts.out || DEFAULT_OUT, '_used') });
      log(opts, `🗑  已删除 ${removed} 条超过 90 天的归档素材`);
    }
    process.exit(0);
  }

  const sources = selectSources(opts.source);
  if (sources.length === 0) {
    console.error(`❌ 没有匹配的信息源: "${opts.source}"（可用：${SOURCES.map((s) => s.name).join(' / ')}）`);
    process.exit(2);
  }

  log(opts, `📡 抓取 ${sources.length} 个信息源${opts.dryRun ? '（dry-run）' : ''}`);

  // 并发抓取；单个源失败不影响其它源
  const settled = await Promise.allSettled(sources.map((s) => fetchSource(s, opts)));
  const fetched = [];
  const failures = [];

  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      fetched.push(r.value);
      const mark = r.value.sanitized ? '⚠️ ' : '✅';
      const note = r.value.sanitized ? '（XML 已容错清洗）' : '';
      log(opts, `   ${mark} ${sources[i].name}：${r.value.items.length} 条${note}`);
    } else {
      failures.push({ source: sources[i].name, error: r.reason && r.reason.message ? r.reason.message : String(r.reason) });
      log(opts, `   ❌ ${sources[i].name}：${failures[failures.length - 1].error}`);
    }
  });

  if (fetched.length === 0) {
    const msg = `所有信息源均抓取失败（${failures.length} 个）`;
    if (opts.json) {console.log(JSON.stringify({ ok: false, error: msg, failures }, null, 2));}
    else {console.error(`❌ ${msg}`);}
    process.exit(1);
  }

  const seen = opts.dryRun ? { urls: new Set(), titles: new Set() } : collectSeen(ARTICLES_DIR);
  const { drafts, skipped } = buildDrafts(fetched, { limit: opts.limit, seen, ...opts });

  // 生成的草稿必须能过引擎校验，否则说明转换逻辑有 bug
  const invalid = drafts
    .map((d) => ({ name: d.name, errors: validateSpec(d) }))
    .filter((x) => x.errors.length > 0);

  let written = [];
  if (!opts.dryRun) {
    written = writeDrafts(drafts.filter((d) => !invalid.some((x) => x.name === d.name)), opts.out);
  }

  if (opts.json) {
    console.log(JSON.stringify({
      ok: invalid.length === 0,
      fetched: fetched.length,
      sanitized: fetched.filter((f) => f.sanitized).map((f) => f.source.name),
      failures,
      drafts: drafts.map((d) => ({ name: d.name, title: d.title, category: d.category, blocks: d.content.length })),
      skipped,
      invalid,
      written
    }, null, 2));
  } else {
    log(opts, `\n${'─'.repeat(46)}`);
    log(opts, `草稿 ${drafts.length} 条 ｜ 跳过重复/无效 ${skipped.length} 条 ｜ 失败源 ${failures.length} 个`);
    for (const d of drafts) {
      log(opts, `   📝 ${d.name}  [${d.category}]  ${truncate(d.title, 40)}`);
    }
    if (invalid.length) {
      log(opts, `\n⚠️  ${invalid.length} 条草稿未通过引擎校验（未写出）：`);
      invalid.forEach((x) => log(opts, `   - ${x.name}: ${x.errors.join('; ')}`));
    }
    log(opts, opts.dryRun
      ? '\n（dry-run：未写入任何文件）'
      : `\n💾 已写入 ${written.length} 个草稿到 ${path.relative(ROOT, opts.out)}/`);
    log(opts, '   下一步：编辑草稿后运行 `node engine/cli.js <文件> --check`');
  }

  return invalid.length > 0 ? 1 : 0;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('❌ 抓取异常:', err && err.stack ? err.stack : err);
      process.exit(1);
    });
}

module.exports = {
  decodeEntities,
  stripHtml,
  cleanText,
  truncate,
  formatDate,
  safeSegment,
  slugFor,
  htmlToBlocks,
  inferCategory,
  inferTags,
  buildDraft,
  looksLikeHtml,
  sanitizeXml,
  describeFetchError,
  fetchSource,
  collectSeen,
  buildDrafts,
  writeDrafts,
  parseArgs,
  planPrune,
  pruneMaterials,
  vacuumUsed
};
