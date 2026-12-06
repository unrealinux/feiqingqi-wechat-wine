#!/usr/bin/env node
'use strict';

/**
 * 渲染引擎 CLI
 * ============
 * 一条命令完成：校验数据 -> 渲染 HTML -> 生成封面 -> 写产物 -> (可选) 发布草稿。
 *
 * 用法
 * ----
 *   node engine/cli.js articles/bbq_pairing.json            # 渲染并写产物
 *   node engine/cli.js --all                                # 处理 articles/ 下全部
 *   node engine/cli.js articles/bbq_pairing.json --check    # 只校验，不写文件
 *   node engine/cli.js articles/bbq_pairing.json --cover    # 额外生成封面 PNG
 *   node engine/cli.js articles/bbq_pairing.json --publish  # 发布为公众号草稿
 *   node engine/cli.js --all --cover --publish-cover        # 批量：封面入草稿
 *
 * 选项
 * ----
 *   --all              处理 articles/ 目录下所有 *.json
 *   --out <dir>        产物输出目录（默认 output/）
 *   --date <YYYYMMDD>  覆盖发布日期
 *   --author <name>    覆盖作者
 *   --check            仅校验
 *   --cover            生成封面 PNG 到输出目录
 *   --cover-ai         强制用图像大模型生成写实封面（默认：已配置 Key 时自动启用）
 *   --no-cover-ai      强制使用矢量封面（不调大模型）
 *   --cover-ai-provider <name>  指定图像提供商：glm / zimage / gemini
 *   --cover-title      把文章标题叠在封面上（默认不叠：标题在正文列表里已显示）
 *   --cover-category   把分类标签叠在封面上（默认不显示）
 *   --html             额外输出 HTML 预览
 *   --publish          发布到微信公众号草稿箱
 *   --update-draft <media_id>  更新已有的某篇草稿（不新建）
 *   --no-mark-published 发布成功后不登记发布状态（默认会自动登记，见下）
 *   --quiet            精简输出
 *
 * 发布状态登记
 * ------------
 *   发布/更新成功后，默认把「这篇文章已有草稿」写进 logs/publish-state.json
 *   （engine/publish-state.js）。不写的话，tools/publish-pending.js 每天 11:00
 *   仍会把它当成新文章，再建一个重复草稿。要临时关闭用 --no-mark-published。
 */

// dotenv 为可选依赖：纯渲染/校验流程不需要它时不应阻塞启动
try {
  require('dotenv').config();
} catch (err) {
  // 未安装 dotenv 时静默跳过，发布前会由 wechat.js 给出明确提示
}

const fs = require('fs');
const path = require('path');

const { buildArticle, articleStats } = require('./article');
const { renderCoverPng } = require('./cover');

const ROOT = path.resolve(__dirname, '..');
const ARTICLES_DIR = path.join(ROOT, 'articles');

function parseArgs(argv) {
  const opts = {
    files: [],
    all: false,
    out: path.join(ROOT, 'output'),
    date: '',
    author: '',
    check: false,
    cover: false,
    coverAi: undefined,
    coverAiProvider: '',
    coverTitle: undefined,
    sectionImages: false,
    coverCategory: false,
    html: false,
    publish: false,
    updateDraft: '',
    markPublished: true,
    quiet: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
    case '--all': opts.all = true; break;
    case '--out': opts.out = path.resolve(ROOT, argv[++i]); break;
    case '--date': opts.date = argv[++i]; break;
    case '--author': opts.author = argv[++i]; break;
    case '--check': opts.check = true; break;
    case '--cover': opts.cover = true; break;
    case '--cover-ai': opts.coverAi = true; break;
    case '--no-cover-ai': opts.coverAi = false; break;
    case '--cover-ai-provider': opts.coverAiProvider = argv[++i] || ''; break;
    case '--cover-title': opts.coverTitle = true; break;
    case '--no-cover-title': opts.coverTitle = false; break;
    case '--section-images': opts.sectionImages = true; break;
    case '--cover-category': opts.coverCategory = true; break;
    case '--html': opts.html = true; break;
    case '--publish': opts.publish = true; break;
    case '--update-draft': opts.updateDraft = argv[++i] || ''; break;
    case '--mark-published': opts.markPublished = true; break;
    case '--no-mark-published': opts.markPublished = false; break;
    case '--quiet': opts.quiet = true; break;
    case '-h':
    case '--help': opts.help = true; break;
    default:
      if (arg.startsWith('--')) {throw new Error(`未知选项: ${arg}`);}
      opts.files.push(arg);
    }
  }
  return opts;
}

function usage() {
  // 不用 split('*/')：文件开头的 '/**' 自身不含 '*/'，会把 'use strict' 一并带入
  const src = fs.readFileSync(__filename, 'utf8');
  const match = src.match(/\/\*\*([\s\S]*?)\*\//);
  const doc = match ? match[1].replace(/^\s*\* ?/gm, '').trim() : '(无帮助文本)';
  console.log(doc);
}

function log(opts, ...args) {
  if (!opts.quiet) {console.log(...args);}
}

/** 解析待处理的数据文件列表。 */
function resolveInputs(opts) {
  if (opts.all) {
    if (!fs.existsSync(ARTICLES_DIR)) {throw new Error(`数据目录不存在: ${ARTICLES_DIR}`);}
    return fs
      .readdirSync(ARTICLES_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => path.join(ARTICLES_DIR, f));
  }
  return opts.files.map((f) => path.resolve(ROOT, f));
}

/** 生成 HTML 预览（本地排查用，不投递）。 */
function buildPreviewHtml(article) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${article.title}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
         max-width: 700px; margin: 0 auto; padding: 24px 18px 60px; background: #fafafa; color: #333; }
  .meta { color: #999; font-size: 13px; margin-bottom: 24px; }
  .meta code { background: #eee; padding: 2px 6px; border-radius: 4px; }
  .preview-note { background: #fff8e1; border-left: 4px solid #ffd54f; padding: 10px 14px;
                  border-radius: 0 6px 6px 0; font-size: 13px; color: #795548; margin-bottom: 24px; }
</style>
</head>
<body>
  <div class="preview-note">本地预览 · 模拟微信正文宽度 · 该文件不参与发布</div>
  <h1 style="font-size:22px;line-height:1.4;">${article.title}</h1>
  <div class="meta">
    作者：${article.author} ｜ 分类：<code>${article.category}</code> ｜ 日期：${article.publishDate}<br>
    标签：${article.tags.join(' / ')}
  </div>
  ${article.content}
</body>
</html>
`;
}

/**
 * 生成封面：优先调用图像大模型（写实图像），未配置 Key 或调用失败时回退矢量封面。
 * --cover-ai 强制启用；--no-cover-ai 强制关闭。
 */
/**
 * 封面上要不要叠标题。
 * 默认自动：疑问句、反差词、清单数字这三类叠字能提高列表里的点击率；
 * 其余保持纯图片（标题在列表里本来就显示，烧进图里只是重复）。
 * --cover-title / --no-cover-title 可强制开关。
 */
function shouldOverlayTitle(title) {
  const t = String(title || '');
  if (/[？?]/.test(t)) {return true;}
  if (/翻车|坑|不值|真相|别再|其实|错了|没想到|后悔/.test(t)) {return true;}
  if (/\d/.test(t) && /个|件|种|招|步|瓶|款/.test(t)) {return true;}
  return false;
}

/** 把 opts 的三态（true/false/undefined）与标题特征合成最终决定 */
function resolveShowTitle(opts, title) {
  if (opts.coverTitle === true) {return true;}
  if (opts.coverTitle === false) {return false;}
  return shouldOverlayTitle(title);
}

async function buildCoverBuffer(spec, article, opts) {
  const { hasImageProvider, generateAiCover } = require('./ai-cover');

  const useAi = opts.coverAi === false ? false : (opts.coverAi === true || hasImageProvider());
  if (useAi) {
    // 一次偶发失败（DNS 抖动、接口超时）不值得丢掉 AI 封面，重试一次再退回矢量
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const r = await generateAiCover(
          {
            name: spec.name,
            title: article.title,
            digest: article.digest,
            category: article.category,
            tags: article.tags,
            cover: spec.cover
          },
          {
            provider: opts.coverAiProvider || '',
            showTitle: resolveShowTitle(opts, article.title),
            showCategory: opts.coverCategory === true
          }
        );
        log(opts, `   🎨 AI 封面 · ${r.provider} (${r.model})`);
        return r.buffer;
      } catch (err) {
        // 完整错误必须落盘：只留第一行会永远查不出为什么退成矢量图
        const detail = String(err.message).split('\n').map((s) => s.trim()).filter(Boolean).join(' | ');
        const label = attempt === 1 ? 'AI 封面失败，重试一次' : 'AI 封面失败，改用矢量封面';
        log(opts, `   ⚠️  ${label}：${detail}`);
      }
    }
  }

  // 矢量兜底：封面色优先取文章自带的 cover.color，其次取主题主色
  const themePrimary = typeof spec.theme === 'object' && spec.theme ? spec.theme.primary : null;
  const themeSecondary = typeof spec.theme === 'object' && spec.theme ? spec.theme.secondary : null;
  const coverColor = (spec.cover && spec.cover.color) || themePrimary;

  return renderCoverPng(
    { title: article.title, subtitle: article.digest, category: article.category },
    {
      showTitle: resolveShowTitle(opts, article.title),
      showCategory: opts.coverCategory === true,
      ...(coverColor ? { colorTo: coverColor } : {}),
      ...(themeSecondary ? { accent: themeSecondary } : {}),
    }
  );
}

/** 处理单篇文章。 */
/**
 * 往正文里插一张图：优先生成正文专用图，失败/关闭时复用封面图（保证有图）。
 * 图片必须上传到微信换 mmbiz URL，插在 lead 之后。
 * @returns {Promise<string>} 微信侧图片 URL
 */
async function insertBodyImage(spec, article, coverBuffer, client, opts) {
  const { hasImageProvider, generateBodyImage, normalizeBodyImage } = require('./ai-cover');
  let buffer = null;

  if (opts.coverAi !== false && hasImageProvider()) {
    try {
      const r = await generateBodyImage(
        {
          name: spec.name,
          title: article.title,
          category: article.category,
          tags: article.tags,
          cover: spec.cover
        },
        { provider: opts.coverAiProvider || '' }
      );
      buffer = r.buffer;
      log(opts, `   🎨 正文配图 · ${r.provider} (${r.model})`);
    } catch (err) {
      log(opts, `   ⚠️  正文配图生成失败，改用封面图：${String(err.message).split('\n')[0]}`);
    }
  }

  const src = await client.uploadContentImage(await normalizeBodyImage(buffer || coverBuffer), 'body.jpg');
  const blocks = Array.isArray(spec.content) ? spec.content : [];
  const lead = blocks.findIndex((b) => b && b.type === 'lead');
  const subtitle = blocks.findIndex((b) => b && b.type === 'subtitle');
  const at = lead >= 0 ? lead + 1 : (subtitle >= 0 ? subtitle + 1 : 1);
  blocks.splice(at, 0, { type: 'img', src });
  return src;
}

/**
 * 分节配图（--section-images，默认关闭）：每个 h2 后面插一张，最多 3 张。
 * 图片来源与正文图相同（失败就复用封面），成本随图片数线性增长。
 */
async function insertSectionImages(spec, article, coverBuffer, client, opts, max = 3) {
  const { normalizeBodyImage } = require('./ai-cover');
  const blocks = Array.isArray(spec.content) ? spec.content : [];
  const heads = [];
  blocks.forEach((b, i) => { if (b && b.type === 'h2') {heads.push(i);} });

  const targets = heads.slice(0, max);
  let inserted = 0;
  // 从后往前插，避免下标错位
  for (let n = targets.length - 1; n >= 0; n -= 1) {
    const at = targets[n] + 1;
    try {
      const src = await client.uploadContentImage(await normalizeBodyImage(coverBuffer), `section-${n}.jpg`);
      blocks.splice(at, 0, { type: 'img', src });
      inserted += 1;
    } catch (err) {
      log(opts, `   ⚠️  第 ${n + 1} 节配图跳过：${String(err.message).split('\n')[0]}`);
    }
  }
  return inserted;
}

/**
 * 草稿箱里是否已有同标题草稿。
 *
 * draft/add 不幂等：同一天跑两次写稿（或补跑），模型面对同一批素材会选出
 * 同一句标题，草稿箱里就多一条完全一样的稿子。这里按标题比对，命中就跳过。
 * @returns {Promise<string|null>} 已有草稿的 media_id
 */
async function findDraftByTitle(client, title) {
  const want = String(title || '').trim();
  if (!want) {return null;}
  let offset = 0;
  for (let page = 0; page < 10; page += 1) {
    const { total, items } = await client.listDrafts({ offset, count: 20, noContent: 0 });
    for (const it of items) {
      const newsItem = (it.content && it.content.news_item && it.content.news_item[0]) || {};
      if (String(newsItem.title || '').trim() === want) {return it.media_id;}
    }
    offset += items.length;
    if (!items.length || offset >= total) {break;}
  }
  return null;
}

async function processOne(file, opts) {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const name = spec.name || path.basename(file, '.json');

  let article = buildArticle(spec, { author: opts.author, date: opts.date });
  const stats = articleStats(spec, article);

  log(opts, `\n📄 ${name}`);
  log(opts, `   标题   ${article.title}`);
  log(opts, `   内容块 ${stats.blocks} 个 ｜ HTML ${stats.htmlLength} 字符 ｜ 正文约 ${stats.plainChars} 字（约 ${stats.approxReadingMinutes} 分钟）`);

  if (opts.check) {
    log(opts, '   ✅ 校验通过（--check 模式，未写文件）');
    return { name, status: 'checked', stats };
  }

  fs.mkdirSync(opts.out, { recursive: true });
  const datePart = article.publishDate || new Date().toISOString().slice(0, 10).replace(/-/g, '');

  const jsonPath = path.join(opts.out, `${name}_${datePart}.json`);
  fs.writeFileSync(jsonPath, `${JSON.stringify(article, null, 2)}\n`, 'utf8');
  log(opts, `   💾 ${path.relative(ROOT, jsonPath)}`);

  const result = { name, status: 'rendered', jsonPath, stats };

  if (opts.html) {
    const htmlPath = path.join(opts.out, `${name}_${datePart}.preview.html`);
    fs.writeFileSync(htmlPath, buildPreviewHtml(article), 'utf8');
    log(opts, `   💾 ${path.relative(ROOT, htmlPath)}`);
    result.htmlPath = htmlPath;
  }

  let coverBuffer = null;
  if (opts.cover || opts.publish || opts.updateDraft) {
    coverBuffer = await buildCoverBuffer(spec, article, opts);
    if (opts.cover) {
      const coverPath = path.join(opts.out, article.coverImage);
      fs.writeFileSync(coverPath, coverBuffer);
      log(opts, `   🖼  ${path.relative(ROOT, coverPath)} (${(coverBuffer.length / 1024).toFixed(0)} KB)`);
      result.coverPath = coverPath;
    }
  }

  if (opts.publish || opts.updateDraft) {
    const { WeChatClient } = require('./wechat');
    const client = new WeChatClient();

    // 前置检查：先确认凭据与 IP 白名单可用，再动任何上传。
    // getAccessToken 会缓存结果，后面的 uploadThumb 直接复用，不产生额外请求。
    try {
      await client.getAccessToken();
      log(opts, '   🔑 微信凭据与 IP 白名单校验通过');
    } catch (err) {
      throw new Error(
        `发布前置检查未通过，已中止（未上传任何内容）:\n  ${err.message.split('\n').join('\n  ')}`
      );
    }

    // 在后台「发表」过的草稿会从草稿箱消失，updateDraft 对它只会报 40007。
    // 先查一次，把「草稿已不在」翻译成可理解的错误，而不是一个错误码。
    if (opts.updateDraft) {
      const alive = await client.draftExists(opts.updateDraft);
      if (!alive) {
        throw new Error(
          `草稿 ${opts.updateDraft} 不在草稿箱（可能已在后台发表或删除）。\n` +
          '  更新已发表的稿件请到后台操作；要重新生成一篇用 --publish（会新建草稿）。'
        );
      }
    }

    const material = await client.uploadThumb(coverBuffer, article.coverImage.replace(/\.png$/i, '.png'));
    log(opts, `   ⬆️  封面素材 media_id=${material.media_id}`);

    // 正文配图：公众号正文里的图必须是微信自己的 URL，外部链接会被过滤。
    // 所以先把图传上去换 url，再插块重建正文（排版仍由主题决定）。
    try {
      await insertBodyImage(spec, article, coverBuffer, client, opts);
      article = buildArticle(spec, { author: opts.author, date: opts.date });
      log(opts, '   🖼  正文配图已插入');

      if (opts.sectionImages) {
        const inserted = await insertSectionImages(spec, article, coverBuffer, client, opts);
        if (inserted) {
          article = buildArticle(spec, { author: opts.author, date: opts.date });
          log(opts, `   🖼  分节配图 ${inserted} 张`);
        }
      }
    } catch (err) {
      log(opts, `   ⚠️  正文配图跳过：${String(err.message).split('\n')[0]}`);
    }

    const payload = {
      title: article.title,
      author: article.author,
      digest: article.digest,
      content: article.content,
      thumbMediaId: material.media_id,
    };

    if (opts.updateDraft) {
      await client.updateDraft({ mediaId: opts.updateDraft, index: 0, article: payload });
      log(opts, `   ✅ 草稿已更新 media_id=${opts.updateDraft}`);
      result.status = 'updated';
      result.draftMediaId = opts.updateDraft;
    } else {
      // 同标题已有草稿就不再建（补跑/一天两跑会把同一句标题发两遍）
      const existing = await findDraftByTitle(client, article.title);
      if (existing) {
        log(opts, `   ⏭  跳过：草稿箱已有同标题草稿 media_id=${existing}（要重建先删掉那条）`);
        result.status = 'duplicate';
        result.draftMediaId = existing;
        return result;
      }
      const draft = await client.addDraft(payload);
      log(opts, `   ✅ 草稿已创建 media_id=${draft.media_id}`);
      result.status = 'published';
      result.draftMediaId = draft.media_id;
    }

    // 登记发布状态：草稿已经建好，这一步只是让定时任务不再重复发同一篇。
    // 写失败不能反过来把已经成功的发布判为失败，因此只告警。
    if (opts.markPublished === false) {
      log(opts, '   ℹ️  --no-mark-published：未登记状态，定时任务可能重复建草稿');
    } else {
      try {
        const { recordPublished, resolveStatePath } = require('./publish-state');
        const statePath = resolveStatePath();
        recordPublished(statePath, name, {
          mediaId: result.draftMediaId,
          status: result.status === 'updated' ? 'updated' : 'published'
        });
        result.statePath = statePath;
        log(opts, `   📝 已登记发布状态 -> ${path.relative(ROOT, statePath)}（定时任务不会重复建草稿）`);
      } catch (err) {
        const first = String(err.message).split('\n')[0];
        log(opts, `   ⚠️  发布状态登记失败（草稿已建好，不影响）：${first}`);
      }
    }
  }

  return result;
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

  if (opts.help || (!opts.all && opts.files.length === 0)) {
    usage();
    process.exit(opts.help ? 0 : 2);
  }

  const files = resolveInputs(opts);
  if (files.length === 0) {
    console.error('❌ 没有找到要处理的数据文件');
    process.exit(2);
  }

  log(opts, `🚀 渲染引擎启动 · ${files.length} 篇文章${opts.publish ? ' · 发布模式' : ''}${opts.updateDraft ? ' · 更新草稿模式' : ''}`);

  const results = [];
  let failed = 0;

  for (const file of files) {
    try {
      results.push(await processOne(file, opts));
    } catch (err) {
      failed += 1;
      const name = path.basename(file, '.json');
      console.error(`\n❌ ${name} 处理失败:\n${err.message}`);
      results.push({ name, status: 'failed', error: err.message });
    }
  }

  const ok = results.length - failed;
  log(opts, `\n${'─'.repeat(46)}`);
  log(opts, `完成：成功 ${ok} ｜ 失败 ${failed}`);
  if (failed) {process.exit(1);}
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ 未捕获异常:', err);
    process.exit(1);
  });
}

module.exports = { parseArgs, processOne, buildPreviewHtml, buildCoverBuffer, insertBodyImage, insertSectionImages, shouldOverlayTitle, resolveShowTitle, findDraftByTitle };
