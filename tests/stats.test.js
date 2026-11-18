/**
 * tools/stats.js 测试
 *
 * 只测纯函数：日期窗口、字段兼容、分桶、汇总。网络部分由 engine-wechat 的测试覆盖。
 */

const {
  parseArgs,
  parseCsv,
  rowsFromCsv,
  windowDates,
  normalizeRow,
  titleBucket,
  featureStats,
  summarize
} = require('../tools/stats');

describe('parseArgs', () => {
  test('默认最近 7 天、写盘', () => {
    expect(parseArgs([])).toMatchObject({ days: 7, date: '', json: false, save: true, help: false });
  });

  test('--days / --date / --json / --no-save', () => {
    expect(parseArgs(['--days', '14']).days).toBe(14);
    expect(parseArgs(['--date', '2026-11-15']).date).toBe('2026-11-15');
    expect(parseArgs(['--json']).json).toBe(true);
    expect(parseArgs(['--no-save']).save).toBe(false);
  });

  test('非法 --date 直接报错，不静默回落', () => {
    expect(() => parseArgs(['--date', '11-15'])).toThrow('YYYY-MM-DD');
  });
});

describe('后台导出 CSV（未认证公众号的退路）', () => {
  const csv = [
    '标题,发表时间,阅读人数,阅读次数,分享人数,收藏人数',
    '"一瓶红酒，两个价格",2026-11-14,120,180,6,4',
    '冷门产区的白葡萄酒,2026-11-15,30,45,1,0'
  ].join('\n');

  test('识别列名并拆出 UV/PV/分享/收藏', () => {
    const rows = rowsFromCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ date: '2026-11-14', title: '一瓶红酒，两个价格', uv: 120, pv: 180, share: 6, fav: 4 });
  });

  test('字段里的逗号不会把一行拆开', () => {
    expect(parseCsv('a,"b,c",d')[0]).toEqual(['a', 'b,c', 'd']);
    expect(rowsFromCsv(csv)[0].title).toBe('一瓶红酒，两个价格');
  });

  test('没有「标题」列时直接报错，不默默返回空', () => {
    expect(() => rowsFromCsv('a,b\n1,2')).toThrow('标题');
  });
});

describe('windowDates', () => {
  test('含首尾，按升序', () => {
    const d = windowDates(3, new Date(2026, 10, 15));
    expect(d).toEqual(['2026-11-13', '2026-11-14', '2026-11-15']);
  });
});

describe('normalizeRow（字段名历史变动）', () => {
  test('取阅读/分享/收藏，缺字段补 0', () => {
    expect(normalizeRow({ ref_date: '2026-11-15', title: 'T', int_page_read_user: '8', int_page_read_count: 12, share_count: 2 }))
      .toMatchObject({ date: '2026-11-15', title: 'T', uv: 8, pv: 12, share: 2, fav: 0 });
  });
});

describe('titleBucket', () => {
  test('按字符数分桶（中文按字算）', () => {
    expect(titleBucket('红酒')).toBe('≤10 字');
    expect(titleBucket('十一个字以内的标题')).toBe('≤10 字');
    expect(titleBucket('标题长度刚好超过十个字一点点')).toBe('11–16 字');
    expect(titleBucket('这是一个明显超过了十六个字的文章标题用来测试分桶')).toBe('>16 字');
  });
});

describe('summarize', () => {
  const rows = [
    { date: '2026-11-14', title: 'A', uv: 100, pv: 150, share: 5, fav: 3 },
    { date: '2026-11-14', title: 'B', uv: 20, pv: 30, share: 1, fav: 0 },
    { date: '2026-11-15', title: 'C', uv: 60, pv: 90, share: 2, fav: 1 }
  ];
  const index = new Map([
    ['A', { name: 'a', category: 'wine-food', chars: 1800 }],
    ['B', { name: 'b', category: 'wine-food', chars: 1800 }],
    ['C', { name: 'c', category: 'wine-knowledge', chars: 1800 }]
  ]);
  const state = {
    a: { publishedAt: '2026-11-14T07:30:00.000Z' },
    b: { publishedAt: '2026-11-14T07:30:00.000Z' },
    c: { publishedAt: '2026-11-15T14:30:00.000Z' }
  };

  test('总量与均值', () => {
    const s = summarize(rows, { index, state });
    expect(s.total).toEqual({ titles: 3, uv: 180, pv: 270, share: 8, fav: 4 });
    const food = s.byCategory.find((g) => g.key === 'wine-food');
    expect(food).toMatchObject({ n: 2, uv: 120, avgUv: 60 });
  });

  test('本地文章匹配不上时单独成组，而不是丢掉', () => {
    const s = summarize([{ date: '2026-11-15', title: '陌生标题', uv: 9, pv: 9, share: 0, fav: 0 }], { index, state });
    expect(s.byCategory[0].key).toBe('未匹配到本地文章');
  });

  test('按平均阅读降序，便于找规律', () => {
    const s = summarize(rows, { index, state });
    const avgs = s.byCategory.map((g) => g.avgUv);
    expect([...avgs].sort((a, b) => b - a)).toEqual(avgs);
  });
});

describe('featureStats（标题特征回测）', () => {
  const rows = [
    { date: 'd1', title: '老酒开瓶翻车？这 3 个坑很多人踩过', uv: 100 },
    { date: 'd2', title: '这 3 个坑很多人踩过', uv: 60 },
    { date: 'd3', title: '波尔多的日常', uv: 20 },
    { date: 'd4', title: '波尔多的另一面', uv: 10 }
  ];

  test('同一篇可命中多个特征，按平均阅读降序', () => {
    const stats = featureStats(rows);
    const map = Object.fromEntries(stats.map((g) => [g.feature, g]));
    expect(map['疑问句']).toMatchObject({ n: 1, avgUv: 100 });
    expect(map['含数字']).toMatchObject({ n: 2, avgUv: 80 });
    expect(map['反差/避坑词']).toMatchObject({ n: 2, avgUv: 80 });
    expect(map['都没有（对照）']).toMatchObject({ n: 2, avgUv: 15 });
    const avgs = stats.map((g) => g.avgUv);
    expect([...avgs].sort((a, b) => b - a)).toEqual(avgs);
  });
});
