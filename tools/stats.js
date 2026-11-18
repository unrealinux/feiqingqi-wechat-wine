#!/usr/bin/env node
'use strict';

/**
 * 图文数据复盘（阅读量）
 * ======================
 * 拉微信「图文分析 → 图文群发每日数据」，与本地文章对齐，回答两个问题：
 *   1. 这段时间到底有没有**群发**？没有群发就没有推送，阅读量必然低——
 *      工具只建草稿，群发要在后台做，这是最容易被忽略的原因。
 *   2. 有群发的话，哪类标题 / 分类 / 时段读得多。
 *
 * 注意
 * ----
 *   · 接口只统计群发过的文章；「发表」不算，协作者、搜一搜的访问也在这里体现。
 *   · 单次查询跨度最多 1 天（微信限制），这里按天循环。
 *   · 需要已认证公众号 + 数据分析权限，否则报 [48001]。
 *
 * 用法
 * ----
 *   node tools/stats.js                  # 最近 7 天（需要已认证 + 数据分析权限）
 *   node tools/stats.js --days 14
 *   node tools/stats.js --date 2026-11-15
 *   node tools/stats.js --from 导出.csv   # 未认证公众号：用后台导出的 CSV
 *   node tools/stats.js --no-save        # 不写 logs/stats.json
 *   node tools/stats.js --json           # 机器可读
 *
 * 未认证订阅号拿不到 datacube 接口（[48001]），退路是：
 *   公众号后台 → 内容分析 → 图文分析 → 导出 Excel（另存为 CSV）→ --from
 *
 * 退出码：0 正常 ｜ 1 拉取失败 ｜ 2 参数错误
 */

const fs = require('fs');
const path = require('path');

try {
  require('dotenv').config();
} catch (err) { /* 没有 dotenv 时仍可用真实环境变量 */ }

const { WeChatClient } = require('../engine/wechat');

const ROOT = path.resolve(__dirname, '..');
const ARTICLES_DIR = path.join(ROOT, 'articles');
const STATE_PATH = path.join(ROOT, 'logs', 'publish-state.json');
const OUT_PATH = path.join(ROOT, 'logs', 'stats.json');
const HISTORY_PATH = path.join(ROOT, 'logs', 'stats-history.json');

function parseArgs(argv = process.argv.slice(2)) {
  const out = { days: 7, date: '', json: false, save: true, help: false, from: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--from') {
      out.from = String(argv[++i] || '');
    } else if (a === '--days') {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) {out.days = Math.floor(n);}
    } else if (a === '--date') {
      const v = String(argv[++i] || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {throw new Error(`--date 需要 YYYY-MM-DD，收到 "${v}"`);}
      out.date = v;
    } else if (a === '--json') {out.json = true;} else if (a === '--no-save') {out.save = false;} else if (a === '-h' || a === '--help') {out.help = true;} else {throw new Error(`未知参数: ${a}`);}
  }
  return out;
}

/** 极简 CSV 解析：支持双引号包字段、字段内逗号与换行 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') { quoted = false; } else { cell += c; }
    } else if (c === '"') { quoted = true; } else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') { i += 1; }
      row.push(cell);
      if (row.some((v) => v !== '')) { rows.push(row); }
      row = [];
      cell = '';
    } else { cell += c; }
  }
  row.push(cell);
  if (row.some((v) => v !== '')) { rows.push(row); }
  return rows;
}

/**
 * 把后台导出的 CSV 转成统一行（列名按关键词匹配，兼容「阅读人数/阅读次数」两种口径）。
 * @param {string} text CSV 文本
 * @returns {Array<{date:string,title:string,uv:number,pv:number,share:number,fav:number}>}
 */
function rowsFromCsv(text) {
  const table = parseCsv(String(text || '').replace(/^\uFEFF/, ''));
  if (!table.length) {return [];}

  const header = table[0].map((h) => String(h).trim());
  const find = (re) => header.findIndex((h) => re.test(h));
  const titleAt = find(/标题/);
  if (titleAt < 0) {throw new Error('CSV 里找不到「标题」列');}
  const dateAt = find(/时间|日期/);
  const uvAt = find(/阅读.*人数|阅读人数/);
  const pvAt = find(/阅读.*次数/);
  const shareAt = find(/分享/);
  const favAt = find(/收藏/);

  const num = (v) => {
    const n = Number(String(v === null || v === undefined ? '' : v).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };

  return table.slice(1).map((r) => ({
    date: dateAt >= 0 ? String(r[dateAt] || '').slice(0, 10) : '',
    title: String(r[titleAt] || '').trim(),
    uv: uvAt >= 0 ? num(r[uvAt]) : 0,
    pv: pvAt >= 0 ? num(r[pvAt]) : 0,
    share: shareAt >= 0 ? num(r[shareAt]) : 0,
    fav: favAt >= 0 ? num(r[favAt]) : 0,
    target: 0
  })).filter((r) => r.title);
}

/** 生成要查询的日期列表（含首尾） */
function windowDates(days, endDate = new Date()) {
  const dates = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(endDate.getTime() - i * 86400000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${day}`);
  }
  return dates;
}

/** 本地文章索引：title -> { name, category, chars } */
function loadArticleIndex(dir = ARTICLES_DIR) {
  const index = new Map();
  if (!fs.existsSync(dir)) {return index;}
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    try {
      const spec = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!spec.title) {continue;}
      const chars = (spec.content || [])
        .map((b) => [b.text, b.heading, ...(b.items || [])].filter(Boolean).join(''))
        .join('').length;
      index.set(spec.title, { name: path.basename(f, '.json'), category: spec.category || '', chars });
    } catch (err) { /* 单篇坏文件不影响复盘 */ }
  }
  return index;
}

function loadState(statePath = STATE_PATH) {
  try {return JSON.parse(fs.readFileSync(statePath, 'utf8')) || {};} catch (err) {return {};}
}

/** 微信接口的一行 -> 统一行（字段名历史上改过几次，这里做兼容） */
function normalizeRow(raw) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    date: raw.ref_date || '',
    title: raw.title || '',
    uv: num(raw.int_page_read_user),
    pv: num(raw.int_page_read_count),
    share: num(raw.share_count),
    fav: num(raw.add_to_fav_count),
    target: num(raw.target_user)
  };
}

/** 标题长度分桶：短标题到底更香还是更水，用数据说话 */
function titleBucket(title) {
  const n = [...String(title)].length;
  if (n <= 10) {return '≤10 字';}
  if (n <= 16) {return '11–16 字';}
  return '>16 字';
}

/** 标题特征：用来回答「哪类标题真的有人点」，没有数据之前只能靠它做取舍 */
const TITLE_FEATURES = [
  { key: '疑问句', test: (t) => /[？?]/.test(t) },
  { key: '含数字', test: (t) => /\d/.test(t) },
  { key: '反差/避坑词', test: (t) => /翻车|坑|不值|真相|别再|其实|错了|没想到|后悔/.test(t) },
  { key: '场景/人群词', test: (t) => /月薪|新手|打工人|送礼|约会|聚餐|家宴|预算|感恩|圣诞|春节|中秋|新年|周末/.test(t) }
];

/**
 * 按标题特征分组算平均阅读（同一篇可以命中多个特征）。
 * @returns {Array<{feature: string, n: number, avgUv: number}>}
 */
function featureStats(rows) {
  const groups = TITLE_FEATURES.map((f) => {
    const hit = rows.filter((r) => f.test(String(r.title || '')));
    const uv = hit.reduce((sum, r) => sum + r.uv, 0);
    return { feature: f.key, n: hit.length, avgUv: hit.length ? Math.round(uv / hit.length) : 0 };
  });

  const plain = rows.filter((r) => !TITLE_FEATURES.some((f) => f.test(String(r.title || ''))));
  const plainUv = plain.reduce((sum, r) => sum + r.uv, 0);
  groups.push({ feature: '都没有（对照）', n: plain.length, avgUv: plain.length ? Math.round(plainUv / plain.length) : 0 });
  return groups.sort((a, b) => b.avgUv - a.avgUv);
}

/**
 * 汇总：总量、分类均值、标题长度均值、时段分布。
 * @returns {{total: object, byCategory: Array, byTitleLen: Array, byHour: Array}}
 */
function summarize(rows, { index = new Map(), state = {} } = {}) {
  const total = { titles: rows.length, uv: 0, pv: 0, share: 0, fav: 0 };
  const groups = { byCategory: new Map(), byTitleLen: new Map(), byHour: new Map() };

  const push = (map, key) => {
    if (!map.has(key)) {map.set(key, { key, n: 0, uv: 0, pv: 0, share: 0, fav: 0 });}
    return map.get(key);
  };

  for (const r of rows) {
    total.uv += r.uv; total.pv += r.pv; total.share += r.share; total.fav += r.fav;

    const meta = index.get(r.title) || {};
    const cat = push(groups.byCategory, meta.category || '未匹配到本地文章');
    const len = push(groups.byTitleLen, titleBucket(r.title));
    const at = meta.name && state[meta.name] && state[meta.name].publishedAt;
    const hour = push(groups.byHour, at ? `${String(new Date(at).getHours()).padStart(2, '0')}:00` : '未知');

    [cat, len, hour].forEach((g) => { g.n += 1; g.uv += r.uv; g.pv += r.pv; g.share += r.share; g.fav += r.fav; });
  }

  const finish = (map) =>
    [...map.values()]
      .map((g) => ({ ...g, avgUv: g.n ? Math.round(g.uv / g.n) : 0 }))
      .sort((a, b) => b.avgUv - a.avgUv);

  return {
    total,
    byCategory: finish(groups.byCategory),
    byTitleLen: finish(groups.byTitleLen),
    byHour: finish(groups.byHour),
    byFeature: featureStats(rows)
  };
}

async function main() {
  let cli;
  try { cli = parseArgs(); } catch (err) {
    console.error(`❌ ${err.message}`);
    return 2;
  }
  if (cli.help) {
    const src = fs.readFileSync(__filename, 'utf8');
    const m = src.match(/\/\*\*([\s\S]*?)\*\//);
    console.log(m ? m[1].replace(/^\s*\* ?/gm, '').trim() : '(无帮助文本)');
    return 0;
  }

  const dates = cli.date ? [cli.date] : windowDates(cli.days);
  let rows;

  if (cli.from) {
    try {
      rows = rowsFromCsv(fs.readFileSync(path.resolve(cli.from), 'utf8'));
    } catch (err) {
      console.error(`❌ 读取 ${cli.from} 失败：${err.message}`);
      return 2;
    }
    if (!cli.json) {console.log(`   ${path.basename(cli.from)}  读到 ${rows.length} 行`);}
  } else {
    const client = new WeChatClient();
    rows = [];
    try {
      for (const d of dates) {
        const list = await client.getArticleSummary(d, d);
        list.forEach((raw) => rows.push(normalizeRow(raw)));
        if (!cli.json) {process.stdout.write(`   ${d}  群发文章 ${list.length} 篇\n`);}
      }
    } catch (err) {
      console.error(`❌ 拉取失败：${String(err.message)}`);
      if (/48001/.test(err.message)) {
        console.error('   这个接口需要「已认证公众号 + 数据分析权限」；未认证订阅号拿不到图文分析数据。');
        console.error('   退路：后台「内容分析 → 图文分析」导出 Excel（另存为 CSV）后：');
        console.error('     node tools/stats.js --from 导出.csv');
      }
      return 1;
    }
  }

  const index = loadArticleIndex();
  const state = loadState();
  const summary = summarize(rows, { index, state });

  if (cli.save) {
    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, `${JSON.stringify({ generatedAt: new Date().toISOString(), dates, rows, summary }, null, 2)}\n`, 'utf8');
    // 每周一次，攒成历史后就能看趋势，而不是每次都是孤立的快照
    try {
      const hist = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
      hist.push({ at: new Date().toISOString(), dates, total: summary.total, byFeature: summary.byFeature });
      fs.writeFileSync(HISTORY_PATH, `${JSON.stringify(hist.slice(-52), null, 2)}\n`, 'utf8');
    } catch (err) {
      fs.writeFileSync(HISTORY_PATH, `${JSON.stringify([{ at: new Date().toISOString(), dates, total: summary.total, byFeature: summary.byFeature }], null, 2)}\n`, 'utf8');
    }
  }

  if (cli.json) {
    console.log(JSON.stringify({ dates, rows, summary }, null, 2));
    return 0;
  }

  console.log(`\n${'─'.repeat(60)}`);
  console.log(`窗口 ${dates[0]} ~ ${dates[dates.length - 1]} ｜ 群发文章 ${summary.total.titles} 篇`);
  console.log(`总阅读 ${summary.total.uv}（人均 ${summary.total.titles ? (summary.total.uv / summary.total.titles).toFixed(0) : 0}）｜ 分享 ${summary.total.share} ｜ 收藏 ${summary.total.fav}`);

  if (!rows.length) {
    console.log('\n⛔ 这段时间没有任何群发记录。');
    console.log('   工具只建草稿，粉丝收到推送必须走后台「群发」（订阅号每天 1 次）。');
    console.log('   如果文章是「发表」出去的，它只能被搜到/转发，不会推给粉丝——阅读量低是结构性的，不是内容问题。');
  } else {
    const table = (title, list, keyName) => {
      if (!list.length) {return;}
      console.log(`\n${title}`);
      list.slice(0, 8).forEach((g) => {
        console.log(`  ${String(g[keyName]).padEnd(18)} ${String(g.n).padStart(3)} 篇 ｜ 均阅读 ${String(g.avgUv).padStart(5)} ｜ 均分享 ${(g.n ? g.share / g.n : 0).toFixed(1)}`);
      });
    };
    table('按分类', summary.byCategory, 'key');
    table('按标题长度', summary.byTitleLen, 'key');
    table('按推送到点（草稿创建时间）', summary.byHour, 'key');
    table('按标题特征', summary.byFeature.map((g) => ({ ...g, key: g.feature })), 'key');

    const top = [...rows].sort((a, b) => b.uv - a.uv).slice(0, 5);
    console.log('\n阅读最高 5 篇');
    top.forEach((r) => console.log(`  ${String(r.uv).padStart(5)}  ${r.date}  ${r.title}`));
  }

  if (cli.save) {console.log(`\n💾 ${path.relative(ROOT, OUT_PATH)}`);}
  return 0;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('❌ stats 异常:', err && err.message ? err.message : err);
      process.exit(1);
    });
}

module.exports = { parseArgs, parseCsv, rowsFromCsv, windowDates, loadArticleIndex, normalizeRow, titleBucket, featureStats, summarize };
