/**
 * tools/publish-pending.js 测试
 *
 * 定时发布的关键是**幂等**：不能重复建草稿，也不能第一次执行就把全部历史文章
 * 发成草稿。测试围绕这两条不变量，外加失败不记状态（以便下次重试）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  loadState,
  saveState,
  listArticleFiles,
  planPublishing,
  planBatch,
  buildNewspicUpdate,
  buildCaptionFromArticle,
  matchCaptionByTitle,
  markDraftStatus,
  staleReviewFiles,
  publishPending,
  parseCliArgs,
  DEFAULT_LIMIT
} = require('../tools/publish-pending');

let tmpDir;
let articlesDir;

const writeArticle = (name) => {
  const file = path.join(articlesDir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify({ name, title: name, theme: {}, tags: [], content: [] }));
  return file;
};

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-pending-'));
  articlesDir = path.join(tmpDir, 'articles');
  fs.mkdirSync(articlesDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('loadState / saveState', () => {
  test('缺失或损坏都视为空状态', () => {
    const p = path.join(tmpDir, 'nope.json');
    expect(loadState(p)).toEqual({});
    fs.writeFileSync(p, '{ broken');
    expect(loadState(p)).toEqual({});
  });

  test('往返读写并自动建目录', () => {
    const p = path.join(tmpDir, 'nested', 'state.json');
    saveState(p, { a: { mediaId: 'M' } });
    expect(loadState(p)).toEqual({ a: { mediaId: 'M' } });
  });

  test('覆盖前留一份 .bak（状态丢失会把全部历史文章变成待发布）', () => {
    const p = path.join(tmpDir, 'state.json');
    saveState(p, { a: { mediaId: 'A' } });
    saveState(p, { a: { mediaId: 'A' }, b: { mediaId: 'B' } });
    expect(JSON.parse(fs.readFileSync(`${p}.bak`, 'utf8'))).toEqual({ a: { mediaId: 'A' } });
    expect(loadState(p)).toEqual({ a: { mediaId: 'A' }, b: { mediaId: 'B' } });
  });
});

describe('listArticleFiles', () => {
  test('只取顶层 *.json 且排序', () => {
    writeArticle('b');
    writeArticle('a');
    fs.writeFileSync(path.join(articlesDir, 'note.md'), 'x');
    fs.mkdirSync(path.join(articlesDir, '_incoming'));
    fs.writeFileSync(path.join(articlesDir, '_incoming', 'draft.json'), '{}');

    const files = listArticleFiles(articlesDir).map((f) => path.basename(f));
    expect(files).toEqual(['a.json', 'b.json']); // 非递归、不含 md 与子目录
  });

  test('目录不存在时返回空数组', () => {
    expect(listArticleFiles(path.join(tmpDir, 'missing'))).toEqual([]);
  });
});

describe('planPublishing', () => {
  test('首次运行只建基线，不发布（避免一次发 100 篇）', () => {
    const a = writeArticle('a');
    const b = writeArticle('b');
    const { baseline, pending } = planPublishing({ articlesDir, state: {} });
    expect(pending).toEqual([]);
    expect(baseline.sort()).toEqual([a, b].sort());
  });

  test('--include-existing 时首次运行就发布全部', () => {
    writeArticle('a');
    const { baseline, pending } = planPublishing({ articlesDir, state: {}, includeExisting: true });
    expect(baseline).toEqual([]);
    expect(pending).toHaveLength(1);
  });

  test('已有状态时只发布未记录的', () => {
    const a = writeArticle('a');
    writeArticle('b');
    const { pending } = planPublishing({ articlesDir, state: { a: { mediaId: 'M' } } });
    expect(pending.map((f) => path.basename(f))).toEqual(['b.json']);
    expect(pending).not.toContain(a);
  });

  test('--force 忽略状态，全部重发', () => {
    writeArticle('a');
    const { pending } = planPublishing({ articlesDir, state: { a: {} }, force: true });
    expect(pending).toHaveLength(1);
  });

  test('显式 --file 时按指定文件，且不受首次运行基线影响', () => {
    const a = writeArticle('a');
    writeArticle('b');
    const { baseline, pending } = planPublishing({ articlesDir, state: {}, files: [a] });
    expect(baseline).toEqual([]);
    expect(pending).toEqual([a]);
  });

  test('显式 --file 已发布过则跳过（除非 force）', () => {
    const a = writeArticle('a');
    const state = { a: { mediaId: 'M' } };
    expect(planPublishing({ articlesDir, state, files: [a] }).pending).toEqual([]);
    expect(planPublishing({ articlesDir, state, files: [a], force: true }).pending).toEqual([a]);
  });
});

describe('publishPending', () => {
  const opts = { publish: true, quiet: true };

  test('成功时记录状态并落盘', async () => {
    const statePath = path.join(tmpDir, 'state.json');
    const state = {};
    const run = jest.fn().mockResolvedValue({ status: 'published', draftMediaId: 'MEDIA_1' });

    const results = await publishPending({
      pending: [path.join(articlesDir, 'a.json')],
      state,
      statePath,
      opts,
      processOne: run,
      now: () => '2026-09-14T00:00:00.000Z'
    });

    expect(results).toEqual([{ name: 'a', status: 'published', mediaId: 'MEDIA_1' }]);
    expect(state.a).toEqual({ mediaId: 'MEDIA_1', publishedAt: '2026-09-14T00:00:00.000Z' });
    expect(loadState(statePath).a.mediaId).toBe('MEDIA_1');
  });

  test('失败时不写状态（下次会自动重试）', async () => {
    const statePath = path.join(tmpDir, 'state.json');
    const state = {};
    const run = jest.fn().mockRejectedValue(new Error('IP 白名单阻断\n第二行'));

    const results = await publishPending({
      pending: [path.join(articlesDir, 'a.json')],
      state,
      statePath,
      opts,
      processOne: run
    });

    expect(results[0]).toMatchObject({ name: 'a', status: 'failed' });
    expect(state).toEqual({});
    expect(fs.existsSync(statePath)).toBe(false);
  });

  test('幂等：同一批文章第二次不会被再次发布', async () => {
    const statePath = path.join(tmpDir, 'state.json');
    const state = {};
    const files = [path.join(articlesDir, 'a.json')];
    const run = jest.fn().mockResolvedValue({ status: 'published', draftMediaId: 'M' });

    await publishPending({ pending: files, state, statePath, opts, processOne: run });
    expect(run).toHaveBeenCalledTimes(1);

    // 第二次：状态里已有 a，规划阶段就不会再选它
    const { pending } = planPublishing({ articlesDir, state });
    await publishPending({ pending, state, statePath, opts, processOne: run });
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('非预期状态会被标记出来', async () => {
    const statePath = path.join(tmpDir, 'state.json');
    const state = {};
    const run = jest.fn().mockResolvedValue({ status: 'checked' });

    const results = await publishPending({
      pending: [path.join(articlesDir, 'a.json')],
      state,
      statePath,
      opts,
      processOne: run
    });

    expect(results[0].status).toBe('unexpected');
    expect(state).toEqual({});
  });
});

describe('buildNewspicUpdate（图片消息草稿）', () => {
  const newsItem = {
    article_type: 'newspic',
    title: '感恩节开一瓶加州霞多丽',
    content: '暂无相关信息。',
    image_info: { image_list: [{ image_media_id: 'M1' }, { image_media_id: 'M2' }] },
    need_open_comment: 1,
    only_fans_can_comment: 0
  };

  test('必须带完整对象：article_type / title / image_info 缺一不可', () => {
    const article = buildNewspicUpdate(newsItem, '新文案');
    expect(article).toMatchObject({
      article_type: 'newspic',
      title: newsItem.title,
      content: '新文案',
      image_info: newsItem.image_info
    });
  });

  test('非 newspic 草稿直接拒绝（避免误改图文）', () => {
    expect(() => buildNewspicUpdate({ article_type: 'news', title: 'T' }, 'x')).toThrow('newspic');
  });

  test('--fix-newspic / --set / --media-id 可解析', () => {
    const o = parseCliArgs(['--fix-newspic', '--set', '文案', '--media-id', 'MID']);
    expect(o).toMatchObject({ fixNewspic: true, setText: '文案', mediaId: 'MID' });
    expect(parseCliArgs([]).fixNewspic).toBe(false);
  });
});

describe('buildCaptionFromArticle（自动贴图文案）', () => {
  const spec = {
    title: 'T',
    digest: '摘要',
    content: [
      { type: 'lead', text: '如果你在饭局上开一瓶加州霞多丽，大概率会听到两种反应。' },
      { type: 'list', items: ['配烤禽更稳', '空口喝选清爽型'] },
      { type: 'tip', heading: '小贴士', text: '先分清自己想要哪一种' },
      { type: 'end', text: '酒没有好坏。喜欢就点个在看，留言说说。' }
    ]
  };

  test('带导语、要点与收尾，去掉只在图文里有效的引导', () => {
    const c = buildCaptionFromArticle(spec);
    expect(c).toContain('如果你在饭局上');
    expect(c).toContain('· 配烤禽更稳');
    expect(c).toContain('小贴士：先分清');
    expect(c).not.toContain('在看');
    expect(c).not.toContain('留言');
  });

  test('上限 400 字，截在句号处', () => {
    const long = { ...spec, content: [{ type: 'lead', text: '句子。'.repeat(400) }] };
    const c = buildCaptionFromArticle(long);
    expect([...c].length).toBeLessThanOrEqual(400);
    expect(c.endsWith('。')).toBe(true);
  });

  test('没有导语时退回摘要', () => {
    expect(buildCaptionFromArticle({ digest: '只有摘要', content: [] })).toBe('只有摘要');
  });
});

describe('matchCaptionByTitle（贴图草稿对回本地文章）', () => {
  const articles = [
    { file: 'a.json', title: '感恩节开一瓶加州霞多丽，为什么有人爱有人嫌？', caption: '长文案' }
  ];

  test('平台截断到 20 字也能匹配上', () => {
    expect(matchCaptionByTitle('感恩节开一瓶加州霞多丽，为什么有人爱有人', articles)).toBe('长文案');
  });

  test('完整标题、空标题、无匹配分别处理', () => {
    expect(matchCaptionByTitle('感恩节开一瓶加州霞多丽，为什么有人爱有人嫌？', articles)).toBe('长文案');
    expect(matchCaptionByTitle('', articles)).toBeNull();
    expect(matchCaptionByTitle('完全不相干的标题', articles)).toBeNull();
  });

  test('文章没有存文案时返回 null（调用方回退 --caption-from）', () => {
    expect(matchCaptionByTitle('感恩节开一瓶加州霞多丽', [{ title: '感恩节开一瓶加州霞多丽' }])).toBeNull();
  });
});

describe('markDraftStatus（草稿是否还在草稿箱）', () => {
  test('存活记 alive，消失记 removed，只动有 mediaId 的条目', () => {
    const state = {
      a: { mediaId: 'M1', publishedAt: 'x' },
      b: { mediaId: 'M2', publishedAt: 'x' },
      c: { baseline: true }
    };
    const changed = markDraftStatus(state, ['M1'], '2026-11-17T00:00:00.000Z');
    expect(changed).toBe(2);
    expect(state.a).toMatchObject({ mediaId: 'M1', draftStatus: 'alive', draftCheckedAt: '2026-11-17T00:00:00.000Z' });
    expect(state.b.draftStatus).toBe('removed');
    expect(state.c).toEqual({ baseline: true });
  });

  test('重复检查不重复计入变更', () => {
    const state = { a: { mediaId: 'M1' } };
    markDraftStatus(state, ['M1'], 't1');
    expect(markDraftStatus(state, ['M1'], 't2')).toBe(0);
  });
});

describe('staleReviewFiles（_review 僵尸稿）', () => {
  test('按 mtime 挑出超过 N 天的稿子', () => {
    const dir = path.join(tmpDir, '_review');
    fs.mkdirSync(dir, { recursive: true });
    const oldFile = path.join(dir, 'old.json');
    const newFile = path.join(dir, 'new.json');
    fs.writeFileSync(oldFile, '{}');
    fs.writeFileSync(newFile, '{}');
    const now = Date.now();
    const tenDaysAgo = (now - 10 * 86400000) / 1000;
    fs.utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

    expect(staleReviewFiles({ dir, days: 7, now })).toEqual(['old.json']);
    expect(staleReviewFiles({ dir, days: 30, now })).toEqual([]);
    expect(staleReviewFiles({ dir: path.join(tmpDir, 'nope'), now })).toEqual([]);
  });
});

describe('parseCliArgs', () => {
  test('解析开关与可重复的 --file', () => {
    const o = parseCliArgs(['--dry-run', '--force', '--include-existing', '--quiet',
      '--file', 'articles/a.json', '--file', 'articles/b.json']);
    expect(o).toMatchObject({ dryRun: true, force: true, includeExisting: true, quiet: true });
    expect(o.files).toEqual(['articles/a.json', 'articles/b.json']);
  });

  test('--draft-check / --baseline 可解析', () => {
    expect(parseCliArgs(['--draft-check']).draftCheck).toBe(true);
    expect(parseCliArgs(['--baseline']).baseline).toBe(true);
    expect(parseCliArgs([])).toMatchObject({ draftCheck: false, baseline: false });
  });

  test('解析 --limit，非法值回落到默认上限', () => {
    expect(parseCliArgs(['--limit', '8']).limit).toBe(8);
    expect(parseCliArgs(['--limit', 'abc']).limit).toBe(DEFAULT_LIMIT);
    expect(parseCliArgs([]).limit).toBe(DEFAULT_LIMIT);
  });

  test('默认值', () => {
    const o = parseCliArgs([]);
    expect(o).toMatchObject({ dryRun: false, force: false, includeExisting: false, help: false });
    expect(o.files).toEqual([]);
  });
});

describe('planBatch（安全阀）', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `a${i}.json`);

  test('少量待发时按单次上限切片', () => {
    const r = planBatch({ pending: many(8), limit: 5 });
    expect(r.ok).toBe(true);
    expect(r.batch).toHaveLength(5);
    expect(r.rest).toHaveLength(3);
  });

  test('待发超过安全上限且没有 --force 时拒绝（状态文件丢失的场景）', () => {
    const r = planBatch({ pending: many(129) });
    expect(r.ok).toBe(false);
    expect(r.batch).toEqual([]);
    expect(r.reason).toContain('129');
  });

  test('--force 不限量', () => {
    const r = planBatch({ pending: many(129), force: true });
    expect(r.ok).toBe(true);
    expect(r.batch).toHaveLength(129);
  });
});
