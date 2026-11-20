#!/usr/bin/env node
'use strict';

/**
 * 发布未发布的文章（幂等）
 * ==========================
 * 扫描 articles/ 顶层，把「尚未建过草稿」的文章渲染 + 封面 + 建草稿，
 * 并把结果写入 logs/publish-state.json。重复运行不会重复建草稿 ——
 * 这样定时任务才能安全地「每天检查有没有新文章要发」。
 *
 * 为什么不直接定时跑 `engine/cli.js --all --publish`：
 *   那会每天为同一批文章重复创建草稿，草稿箱很快就被塞满。
 *
 * 首次运行的语义（重要）：
 *   状态文件不存在时，只把当前 articles/ 里的文章记为「基线」，**不建任何草稿**，
 *   避免第一次定时执行就把全部历史文章发成草稿。
 *   若确实要把现有文章全部建库，显式加 --include-existing。
 *
 * 用法：
 *   node tools/publish-pending.js --dry-run            # 只列出会发什么
 *   node tools/publish-pending.js                      # 发布全部待发布（单次最多 5 篇）
 *   node tools/publish-pending.js --limit 8            # 改单次上限
 *   node tools/publish-pending.js --include-existing   # 连现有文章一起发
 *   node tools/publish-pending.js --file articles/x.json [--file ...]
 *   node tools/publish-pending.js --force              # 忽略状态与安全阀，全部重发
 *   node tools/publish-pending.js --draft-check        # 核对状态表里的草稿是否还在草稿箱
 *   node tools/publish-pending.js --fix-newspic        # 列出「图片消息」草稿及其正文
 *   node tools/publish-pending.js --fix-newspic --set "文案"  # 批量替换图片消息正文
 *   node tools/publish-pending.js --fix-newspic --caption-auto      # 用文章里存好的文案
 *   node tools/publish-pending.js --fix-newspic --caption-from articles/x.json
 *                                        # 由文章自动生成一段 200~400 字贴图文案
 *   node tools/publish-pending.js --baseline           # 把当前所有文章记为「已处理」，不发草稿
 *
 * 安全阀（为什么不是「有几篇发几篇」）：
 *   logs/publish-state.json 一旦丢失/被重置，所有历史文章都会变成「待发布」。
 *   一次给草稿箱灌 100+ 篇的代价远大于晚发几天，因此：
 *     · 待发 > 10 篇且没有 --force → 直接拒绝，提示先核对状态文件；
 *     · 正常情况单次只发 5 篇，剩下的下一次继续。
 *
 * 退出码：0 正常（含「无待发布」）｜ 1 有失败 ｜ 2 参数/环境错误（含撞安全阀）
 */

const fs = require('fs');
const path = require('path');

const { parseArgs, processOne } = require('../engine/cli');
const { resolveStatePath, loadState, saveState, recordPublished } = require('../engine/publish-state');
const { alert } = require('./notifier');
const { buildCaptionFromArticle } = require('../engine/wine-writer');

const ROOT = path.resolve(__dirname, '..');
const ARTICLES_DIR = path.join(ROOT, 'articles');
const REVIEW_DIR = path.join(ARTICLES_DIR, '_review');

/** 正常情况单次最多发几篇（防止一次给草稿箱灌一堆） */
const DEFAULT_LIMIT = 5;
/** 待发超过这个数量且没有 --force，视为状态文件异常，直接拒绝 */
const MAX_UNGUARDED = 10;

// loadState / saveState 由 engine/publish-state.js 统一提供（引擎侧 --publish 也要写同一个
// 文件，两份实现会漂移）；这里重新导出，保持本模块对外的既有接口不变。

/** 列出 articles/ 顶层的文章文件（与 engine --all 一致：不递归） */
function listArticleFiles(articlesDir = ARTICLES_DIR) {
  if (!fs.existsSync(articlesDir)) {return [];}
  return fs
    .readdirSync(articlesDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => path.join(articlesDir, f));
}

const nameOf = (file) => path.basename(file, '.json');

/**
 * 计算本轮要处理的文章。
 * @returns {{baseline: string[], pending: string[]}}
 *   baseline —— 首次运行时要记为基线（不发布）的文件
 *   pending  —— 要真正发布的文件
 */
function planPublishing({ articlesDir = ARTICLES_DIR, state = {}, files = [], includeExisting = false, force = false } = {}) {
  // 显式指定文件时，语义就是「发这篇」，不做首次运行的基线处理
  if (files.length) {
    const targets = files.map((f) => path.resolve(ROOT, f));
    return { baseline: [], pending: force ? targets : targets.filter((f) => !state[nameOf(f)]) };
  }

  const all = listArticleFiles(articlesDir);
  if (force) {return { baseline: [], pending: all };}

  const isFirstRun = Object.keys(state).length === 0;
  if (isFirstRun && !includeExisting) {
    return { baseline: all, pending: [] };
  }
  return { baseline: [], pending: all.filter((f) => !state[nameOf(f)]) };
}

/**
 * 逐篇发布并记录状态（可注入 processOne 以便测试）。
 * 失败的篇目不会写入状态，因此下次运行会自动重试。
 */
async function publishPending({ pending, state, statePath, opts, processOne: run, log = () => {}, now = () => new Date().toISOString() }) {
  const results = [];

  for (const file of pending) {
    const name = nameOf(file);
    try {
      const r = await run(file, opts);
      results.push({ name, status: r.status, mediaId: r.draftMediaId || null });
      if (r.status === 'published' || r.status === 'updated') {
        // 条目形状统一由 engine/publish-state.js 决定（引擎侧 --publish 也写同一份文件）
        state[name] = recordPublished(
          statePath,
          name,
          { mediaId: r.draftMediaId || null, status: r.status },
          now
        );
        log(`   ✅ ${name} -> 草稿 ${r.draftMediaId}`);
      } else {
        results[results.length - 1].status = 'unexpected';
        log(`   ⚠️  ${name} 返回了非预期状态：${r.status}`);
      }
    } catch (err) {
      results.push({ name, status: 'failed', error: err.message });
      log(`   ❌ ${name} 失败：${String(err.message).split('\n')[0]}`);
    }
  }

  return results;
}

function parseCliArgs(argv) {
  const files = [];
  let limit = DEFAULT_LIMIT;
  let setText = '';
  let mediaId = '';
  let captionFrom = '';
  let captionAuto = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file') {files.push(argv[++i]);}
    if (argv[i] === '--limit') {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) {limit = Math.floor(n);}
    }
    if (argv[i] === '--set') {setText = String(argv[++i] || '');}
    if (argv[i] === '--media-id') {mediaId = String(argv[++i] || '');}
    if (argv[i] === '--caption-from') {captionFrom = String(argv[++i] || '');}
    if (argv[i] === '--caption-auto') {captionAuto = true;}
  }
  return {
    dryRun: argv.includes('--dry-run'),
    force: argv.includes('--force'),
    includeExisting: argv.includes('--include-existing'),
    draftCheck: argv.includes('--draft-check'),
    baseline: argv.includes('--baseline'),
    quiet: argv.includes('--quiet'),
    help: argv.includes('-h') || argv.includes('--help'),
    limit,
    setText,
    mediaId,
    captionFrom,
    captionAuto,
    fixNewspic: argv.includes('--fix-newspic'),
    files: files.filter(Boolean)
  };
}

/**
 * 本轮到底发哪几篇（安全阀）。
 * @returns {{ok: boolean, batch: string[], rest: string[], reason?: string}}
 */
function planBatch({ pending = [], limit = DEFAULT_LIMIT, force = false } = {}) {
  if (force) {return { ok: true, batch: pending.slice(), rest: [] };}
  if (pending.length > MAX_UNGUARDED) {
    return {
      ok: false,
      batch: [],
      rest: pending.slice(),
      reason: `待发布 ${pending.length} 篇，超过安全上限 ${MAX_UNGUARDED} 篇`
    };
  }
  return { ok: true, batch: pending.slice(0, limit), rest: pending.slice(limit) };
}

function usage() {
  const src = fs.readFileSync(__filename, 'utf8');
  const m = src.match(/\/\*\*([\s\S]*?)\*\//);
  console.log(m ? m[1].replace(/^\s*\* ?/gm, '').trim() : '(无帮助文本)');
}

/**
 * 用草稿箱里实际存在的 id 更新状态表。
 * 在后台「发表」过的草稿会从草稿箱消失，状态表里的 mediaId 就此失效。
 * @returns {number} 状态发生变化的条数
 */
function markDraftStatus(state, aliveIds, now = new Date().toISOString()) {
  const alive = new Set(aliveIds || []);
  let changed = 0;
  for (const [name, entry] of Object.entries(state)) {
    if (!entry || typeof entry !== 'object' || !entry.mediaId) {continue;}
    const status = alive.has(entry.mediaId) ? 'alive' : 'removed';
    if (entry.draftStatus !== status) {changed += 1;}
    state[name] = { ...entry, draftStatus: status, draftCheckedAt: now };
  }
  return changed;
}

/** _review/ 里躺太久没人处理的稿子（它们不会被 publish-pending 扫到，永远发不出去） */
function staleReviewFiles({ dir = REVIEW_DIR, days = 14, now = Date.now() } = {}) {
  if (!fs.existsSync(dir)) {return [];}
  const maxAge = days * 86400000;
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && now - fs.statSync(path.join(dir, f)).mtimeMs > maxAge);
}

/**
 * 由草稿箱返回的 news_item 组装 newspic 更新对象。
 * 微信要求提交完整对象——只传 content 会得到 [40007] invalid media_id。
 * @param {object} newsItem draft/batchget 返回的 news_item[0]
 * @param {string} content 新正文
 */
function buildNewspicUpdate(newsItem, content) {
  const item = newsItem || {};
  if (item.article_type !== 'newspic') {
    throw new Error('只能更新 article_type=newspic 的草稿');
  }
  return {
    article_type: 'newspic',
    title: item.title || '',
    content: String(content || ''),
    image_info: item.image_info || { image_list: [] },
    need_open_comment: item.need_open_comment === undefined ? 1 : item.need_open_comment,
    only_fans_can_comment: item.only_fans_can_comment || 0
  };
}

/** 拉全量草稿（含正文），贴图草稿数量少，一次翻 10 页足够 */
async function listAllDrafts(client) {
  const items = [];
  let offset = 0;
  let total = 0;
  for (let page = 0; page < 10; page += 1) {
    const r = await client.listDrafts({ offset, count: 20, noContent: 0 });
    total = r.total;
    items.push(...r.items);
    offset += r.items.length;
    if (!r.items.length || offset >= total) {break;}
  }
  return { total, items };
}

/**
 * 贴图草稿的标题被平台截到 20 字，用「前缀匹配」把草稿对回本地文章。
 * @param {string} draftTitle 草稿标题（可能被截断）
 * @param {Array<{file: string, title: string, caption?: string}>} articles
 */
function matchCaptionByTitle(draftTitle, articles) {
  const t = String(draftTitle || '').trim();
  if (!t) {return null;}
  const norm = (x) => String(x || '').replace(/\s+/g, '');
  const hit = (articles || []).find((a) => {
    const at = norm(a.title);
    return at && (at.startsWith(norm(t)) || norm(t).startsWith(at.slice(0, 20)));
  });
  return hit && hit.caption ? hit.caption : null;
}

/** 读本地文章里的 wechatPicCaption，供 --caption-auto 使用 */
function loadArticleCaptions(dir = ARTICLES_DIR) {
  const out = [];
  if (!fs.existsSync(dir)) {return out;}
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    try {
      const spec = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (spec.title && spec.wechatPicCaption) {
        out.push({ file: f, title: spec.title, caption: spec.wechatPicCaption });
      }
    } catch (err) { /* 单篇读坏不影响匹配 */ }
  }
  return out;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {usage(); return 0;}

  const statePath = resolveStatePath();
  const state = loadState(statePath);
  const { baseline, pending } = planPublishing({
    articlesDir: ARTICLES_DIR,
    state,
    files: cli.files,
    includeExisting: cli.includeExisting,
    force: cli.force
  });

  const say = cli.quiet ? () => {} : (...a) => console.log(...a);

  if (cli.fixNewspic) {
    const { WeChatClient } = require('../engine/wechat');
    const client = new WeChatClient();
    let items;
    try {
      ({ items } = await listAllDrafts(client));
    } catch (err) {
      console.error(`❌ 读取草稿列表失败：${String(err.message).split('\n')[0]}`);
      return 1;
    }

    const targets = items
      .filter((it) => {
        const ni = (it.content && it.content.news_item && it.content.news_item[0]) || {};
        if (ni.article_type !== 'newspic') {return false;}
        return !cli.mediaId || it.media_id === cli.mediaId;
      });

    if (!targets.length) {
      say('✅ 草稿箱里没有图片消息草稿（newspic）');
      return 0;
    }

    let setText = cli.setText;
    if (!setText && cli.captionAuto) {
      const articles = loadArticleCaptions();
      const matched = targets.filter((it) => matchCaptionByTitle(it.content.news_item[0].title, articles));
      if (!matched.length) {
        say('⚠️  本地文章里没有可用的 wechatPicCaption，回退到 --caption-from 或 --set');
      } else {
        say(`📝 用文章里存好的文案（${matched.length} 篇匹配）`);
      }
      // 逐条用匹配到的文案更新
      let okAuto = 0;
      let failAuto = 0;
      for (const it of matched) {
        try {
          const caption = matchCaptionByTitle(it.content.news_item[0].title, articles);
          await client.updateNewspic({ mediaId: it.media_id, article: buildNewspicUpdate(it.content.news_item[0], caption) });
          okAuto += 1;
          say(`   ✅ ${it.media_id.slice(0, 16)}… ${[...caption].length} 字`);
        } catch (err) {
          failAuto += 1;
          say(`   ❌ ${it.media_id.slice(0, 16)}… ${String(err.message).split('\n')[0]}`);
        }
      }
      say(`\n完成：成功 ${okAuto} ｜ 失败 ${failAuto}`);
      return failAuto ? 1 : 0;
    }

    if (!setText && cli.captionFrom) {
      try {
        const spec = JSON.parse(fs.readFileSync(path.resolve(cli.captionFrom), 'utf8'));
        setText = buildCaptionFromArticle(spec);
        say(`📝 由 ${path.basename(cli.captionFrom)} 生成文案 ${[...setText].length} 字：\n${setText}\n`);
      } catch (err) {
        console.error(`❌ 生成文案失败：${String(err.message).split('\n')[0]}`);
        return 2;
      }
    }

    const show = (it) => {
      const ni = it.content.news_item[0];
      say(`   ${it.media_id.slice(0, 16)}… ｜ ${ni.title}`);
      say(`      正文：${JSON.stringify(ni.content || '')}`);
    };

    if (!setText) {
      say(`🔎 图片消息草稿 ${targets.length} 篇：`);
      targets.forEach(show);
      say('\n   替换正文：--fix-newspic --set "新文案"（可加 --media-id 只改一条）');
      return 0;
    }

    let ok = 0;
    let failed = 0;
    for (const it of targets) {
      try {
        const article = buildNewspicUpdate(it.content.news_item[0], setText);
        await client.updateNewspic({ mediaId: it.media_id, article });
        ok += 1;
        say(`   ✅ ${it.media_id.slice(0, 16)}… 正文已替换`);
      } catch (err) {
        failed += 1;
        say(`   ❌ ${it.media_id.slice(0, 16)}… ${String(err.message).split('\n')[0]}`);
      }
    }
    say(`\n完成：成功 ${ok} ｜ 失败 ${failed}`);
    return failed ? 1 : 0;
  }

  if (cli.draftCheck) {
    const { WeChatClient } = require('../engine/wechat');
    const client = new WeChatClient();
    const items = [];
    let total = 0;
    try {
      let offset = 0;
      for (let page = 0; page < 10; page += 1) {
        const r = await client.listDrafts({ offset, count: 20 });
        total = r.total;
        items.push(...r.items);
        offset += r.items.length;
        if (!r.items.length || offset >= total) {break;}
      }
    } catch (err) {
      console.error(`❌ 读取草稿列表失败：${String(err.message).split('\n')[0]}`);
      return 1;
    }

    const changed = markDraftStatus(state, items.map((i) => i.media_id));
    saveState(statePath, state);
    const entries = Object.values(state).filter((v) => v && v.draftStatus);
    const alive = entries.filter((v) => v.draftStatus === 'alive').length;
    const removed = entries.filter((v) => v.draftStatus === 'removed').length;
    say(`🔎 草稿箱现有 ${total} 篇 ｜ 状态表：仍在 ${alive} 篇 ｜ 已不在草稿箱 ${removed} 篇${changed ? '（已更新）' : ''}`);
    if (removed) {
      say('   已不在草稿箱 = 大概率已在后台发表过；对它们 --update-draft 会失败，重新出稿用 --publish。');
    }
    return 0;
  }

  // _review/ 不在发布扫描范围内，躺太久的稿子永远不会被发出去
  const staleReview = staleReviewFiles();
  if (staleReview.length) {
    say(`⚠️  articles/_review/ 里有 ${staleReview.length} 篇超过 14 天没人处理（不会自动发布）：`);
    staleReview.slice(0, 5).forEach((f) => say(`     ${f}`));
    await alert({
      title: `${staleReview.length} 篇审稿稿已搁置超 14 天`,
      level: 'warn',
      lines: [staleReview.slice(0, 3).join('、'), '满意就 mv 到 articles/，不要就删掉']
    });
  }

  if (cli.baseline) {
    const at = new Date().toISOString();
    for (const f of pending) {state[nameOf(f)] = { baseline: true, recordedAt: at };}
    saveState(statePath, state);
    say(`📌 已把 ${pending.length} 篇文章标为基线（不建草稿）；以后新出现的文章才会进队列。`);
    return 0;
  }

  const plan = planBatch({ pending, limit: cli.limit, force: cli.force });

  if (cli.dryRun) {
    say(`🧪 dry-run：待发布 ${pending.length} 篇（本次会发 ${plan.batch.length} 篇），基线 ${baseline.length} 篇`);
    plan.batch.forEach((f) => say(`   将发布  ${nameOf(f)}`));
    plan.rest.forEach((f) => say(`   留待下次 ${nameOf(f)}`));
    baseline.forEach((f) => say(`   记基线  ${nameOf(f)}`));
    if (!pending.length && baseline.length) {
      say('   （首次运行：只会记录基线，不建草稿）');
    }
    if (!plan.ok) {say(`   ⛔ ${plan.reason}`);}
    return 0;
  }

  if (!plan.ok) {
    say(`⛔ ${plan.reason}，已中止（未建任何草稿）。`);
    say(`   多半是 ${path.relative(ROOT, statePath)} 丢了或被重置。先核对状态：`);
    say('     node tools/publish-pending.js --dry-run');
    say('   确认无误要一次发完，请加 --force；只想发某几篇用 --file。');
    return 2;
  }

  if (!pending.length && baseline.length) {
    baseline.forEach((f) => {
      state[nameOf(f)] = { baseline: true, recordedAt: new Date().toISOString() };
    });
    saveState(statePath, state);
    say(`📌 首次运行：已把 ${baseline.length} 篇现有文章记为基线（未创建草稿）。`);
    say(`   状态文件：${path.relative(ROOT, statePath)}`);
    say('   如需把现有文章全部建为草稿，请加 --include-existing');
    return 0;
  }

  if (!pending.length) {
    say('✅ 没有待发布的新文章');
    return 0;
  }

  const opts = parseArgs([]);   // 取引擎默认值（输出目录等）
  opts.publish = true;
  opts.quiet = cli.quiet;

  say(`🚀 发布待发布文章 · ${plan.batch.length} 篇${plan.rest.length ? `（另有 ${plan.rest.length} 篇留待下次）` : ''}`);
  const results = await publishPending({
    pending: plan.batch,
    state,
    statePath,
    opts,
    processOne,
    log: say
  });

  const failed = results.filter((r) => r.status === 'failed');
  say(`\n${'─'.repeat(46)}`);
  say(`完成：成功 ${results.length - failed.length} ｜ 失败 ${failed.length}`);
  if (failed.length) {
    // 定时任务里没人盯日志，失败必须能叫到人
    await alert({
      title: '补发失败',
      level: 'error',
      lines: failed.map((r) => `${r.name}：${String(r.error || '').split('\n')[0]}`)
    });
  }
  return failed.length ? 1 : 0;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('❌ publish-pending 异常:', err && err.message ? err.message : err);
      process.exit(2);
    });
}

module.exports = {
  loadState,
  saveState,
  listArticleFiles,
  planPublishing,
  planBatch,
  buildNewspicUpdate,
  buildCaptionFromArticle,
  matchCaptionByTitle,
  loadArticleCaptions,
  listAllDrafts,
  markDraftStatus,
  staleReviewFiles,
  publishPending,
  parseCliArgs,
  DEFAULT_LIMIT,
  MAX_UNGUARDED
};
