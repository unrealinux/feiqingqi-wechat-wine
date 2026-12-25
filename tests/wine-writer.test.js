/**
 * engine/wine-writer.js 测试
 *
 * 守门规则是这套自动写稿的安全网：宁可这篇不出，也不能出「编数据的稿」或
 * 「body 译成身体」的稿。测试全部离线。
 */

const {
  DEFAULT_THEME,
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
  checkGrapes,
  groundTableRows,
  findUngroundedNumbers,
  findUngroundedHeadNumbers,
  checkStructure,
  scoreTitle,
  pickTitle,
  normalizeBlocks,
  slugify,
  finalizeSpec,
  guardSpec,
} = require('../engine/wine-writer');
const { validateSpec } = require('../engine/article');

/** 造一篇「结构合格」的稿：>=1200 字、3 个 h2 */
function longSpec(overrides = {}) {
  const para = '这是一段用来测试的正文内容，讲清楚这款酒的风格、产区与饮用场景，'.repeat(6);
  const content = [
    { type: 'title', text: '测试标题' },
    { type: 'subtitle', text: '测试副标题' },
    { type: 'lead', text: para },
  ];
  for (let i = 0; i < 4; i++) {
    content.push({ type: 'h2', text: `第 ${i + 1} 节` });
    content.push({ type: 'p', text: para });
    content.push({ type: 'p', text: para });
  }
  content.push({ type: 'end', text: '结束语' });
  return {
    title: '测试标题',
    digest: '测试摘要',
    category: 'wine-knowledge',
    tags: ['测试', '红酒', '品鉴'],
    content,
    ...overrides,
  };
}

describe('日期', () => {
  test('todayString 输出三种格式且一致', () => {
    const t = todayString(new Date(2026, 8, 7));  // 2026-09-07
    expect(t.iso).toBe('2026-09-07');
    expect(t.compact).toBe('20260907');
    expect(t.cn).toBe('2026年09月07日');
  });
});

describe('素材格式', () => {
  test('materialToText 拼接标题/来源/正文块', () => {
    const text = materialToText({
      title: 'T',
      source: 'Decanter',
      digest: 'D',
      content: [{ type: 'p', text: 'A' }, 'B'],
    });
    expect(text).toContain('标题：T');
    expect(text).toContain('来源：Decanter');
    expect(text).toContain('A');
    expect(text).toContain('B');
  });

  test('formatMaterials 带序号、来源与链接', () => {
    const s = formatMaterials([{ title: 'T', source: 'Decanter', link: 'http://x', content: [] }]);
    expect(s).toContain('【素材 1】');
    expect(s).toContain('链接：http://x');
  });

  test('提示词里有分类白名单与字数硬要求', () => {
    const p = buildUserPrompt({ materials: [{ title: 'T', content: [] }], category: 'wine-food' });
    expect(p).toContain('wine-food');
    expect(p).toContain(String(LENGTH.min));
    expect(p).toContain('素材里没有出现的数字');
    expect(buildSystemPrompt()).toContain('body=酒体');
  });

  test('提示词能带上已发标题（避免重复选题）', () => {
    const p = buildUserPrompt({ materials: [], avoidTitles: ['旧标题 A'] });
    expect(p).toContain('已发布过的标题');
    expect(p).toContain('旧标题 A');
  });

  test('去重列表不只截前 40 条：人工稿标题同样要带到', () => {
    const titles = Array.from({ length: 60 }, (_, i) => `旧标题${i}`);
    const p = buildUserPrompt({ materials: [], avoidTitles: titles });
    expect(p).toContain('旧标题0');
    expect(p).toContain('旧标题59');
  });

  test('标题要带点击理由，禁止「品种名 + 冒号」的教材式写法', () => {
    const p = buildUserPrompt({ materials: [] });
    expect(p).toContain('点开的理由');
    expect(p).toContain('教材式标题');
  });

  test('要求 3 个标题候选、导语说读者的事、四种结构里选一个', () => {
    const p = buildUserPrompt({ materials: [] });
    expect(p).toContain('titleCandidates');
    expect(p).toContain('lead 第一句直接说读者的事');
    expect(p).toContain('清单型');
    expect(p).toContain('至少包含一个 list 或 table');
  });

  test('传入常青选题时把问题写进提示词', () => {
    const p = buildUserPrompt({ materials: [], topic: { angle: '家里没酒柜能放多久', structure: '清单型' } });
    expect(p).toContain('【常青选题】家里没酒柜能放多久');
  });

  test('传入栏目时把栏目要求写进提示词', () => {
    const p = buildUserPrompt({ materials: [], column: { name: '周五避坑', structure: '避坑型', hint: '写一个真实会踩的坑' } });
    expect(p).toContain('【今日栏目】周五避坑（避坑型）');
    expect(p).toContain('写一个真实会踩的坑');
  });

  test('主题限定在葡萄酒：素材以烈酒为主时不许写烈酒推荐', () => {
    const p = buildUserPrompt({ materials: [] });
    expect(p).toContain('主题必须是葡萄酒');
    expect(p).toContain('不要写烈酒推荐');
  });

  test('结尾要求一句引导（关注 / 在看 / 留言）', () => {
    const p = buildUserPrompt({ materials: [] });
    expect(p).toContain('一句引导');
    expect(p).toContain('关注公众号');
  });
});

describe('extractJson', () => {
  test('剥掉 Markdown 围栏', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  test('忽略 JSON 前后的解释文字', () => {
    expect(extractJson('好的，如下：\n{"a":{"b":2}}\n希望有帮助')).toEqual({ a: { b: 2 } });
  });

  test('没有 JSON 时抛错（fail-closed）', () => {
    expect(() => extractJson('抱歉，我不能')).toThrow(/找不到 JSON/);
  });

  test('JSON 语法错误会抛错，不会被静默吞掉', () => {
    expect(() => extractJson('{bad json}')).toThrow();
  });

  test('兜底修复字符串值里未转义的英文引号', () => {
    const raw = '{"content":[{"type":"p","text":"以其独特的"文化景观"而闻名"}]}';
    expect(extractJson(raw).content[0].text).toBe('以其独特的"文化景观"而闻名');
  });

  test('修复时不会重复转义已正确转义的引号', () => {
    const raw = '{"a":"他说：\\"你好\\"，又："好的""}';
    expect(extractJson(raw)).toEqual({ a: '他说："你好"，又："好的"' });
  });

  test('兜底修复漏逗号 / 尾逗号 / 字符串里的裸换行', () => {
    expect(extractJson('{"a": "b" "c": "d"}')).toEqual({ a: 'b', c: 'd' });
    expect(extractJson('{"content":[{"type":"p","text":"a"} {"type":"p","text":"b"}]}'))
      .toEqual({ content: [{ type: 'p', text: 'a' }, { type: 'p', text: 'b' }] });
    expect(extractJson('{"a":[1 2 3,]}')).toEqual({ a: [1, 2, 3] });
    expect(extractJson('{"a":"第一行\n第二行"}')).toEqual({ a: '第一行\n第二行' });
  });

  test('截断的 JSON 不会被静默补全（仍抛错）', () => {
    expect(() => extractJson('{"content":[{"type":"p","text":"写到一半')).toThrow();
  });
});

describe('数字工具', () => {
  test('normalizeDigits 把全角数字转半角', () => {
    expect(normalizeDigits('２０２６年')).toBe('2026年');
  });

  test('numbersIn 去重并识别小数与百分比', () => {
    expect(numbersIn('12.5% 与 12.5% 和 1998')).toEqual(['12.5%', '1998']);
  });

  test('specTexts 收集文本框、清单与表格', () => {
    const texts = specTexts({
      content: [
        { type: 'p', text: 'A' },
        { type: 'tip', text: 'B', heading: 'H' },
        { type: 'list', items: ['C'] },
        { type: 'table', headers: ['N'], rows: [['2019']] },
      ],
    });
    expect(texts).toEqual(['A', 'B', 'H', 'C', '2019', 'N']);
  });
});

describe('译名雷区', () => {
  test('body 误译成「酒的身体」会被抓到', () => {
    expect(checkTerms({ content: [{ type: 'p', text: '这款酒的身体很饱满' }] })[0]).toMatch(/body/);
  });

  test('nose 误译成「用鼻子闻」会被抓到', () => {
    expect(checkTerms({ content: [{ type: 'p', text: '先用鼻子闻一下' }] }).length).toBe(1);
  });

  test('正确用法不误伤', () => {
    const ok = checkTerms({
      content: [
        { type: 'p', text: '酒体饱满，单宁细腻，香气层层展开' },
        { type: 'p', text: '挂杯形成的酒泪沿着杯壁滑落' },
      ],
    });
    expect(ok).toEqual([]);
  });

  test('命中雷区时 guardSpec 直接判为错误（不写文件）', () => {
    const g = guardSpec(longSpec({ content: [{ type: 'p', text: '这款酒的身体很饱满' }] }), { material: '' });
    expect(g.errors.join()).toMatch(/译名错误/);
  });
});

describe('品种译名与素材一致', () => {
  test('素材用别名时不算张冠李戴（Chenin / Garnacha / Cabernet）', () => {
    const head = (title) => ({ title, digest: '', tags: [], content: [] });
    expect(checkGrapes(head('白诗南'), 'Chenin picked late').errors).toEqual([]);
    expect(checkGrapes(head('歌海娜'), 'old vine Garnacha').errors).toEqual([]);
    expect(checkGrapes(head('赤霞珠'), 'Cabernet from Napa').errors).toEqual([]);
    expect(checkGrapes(head('灰皮诺'), 'Pinot Grigio from Alsace').errors).toEqual([]);
  });

  test('长名优先：「佳美娜」不会被当成「佳美」', () => {
    const head = { title: '佳美娜，智利的招牌', digest: '', tags: [], content: [] };
    expect(checkGrapes(head, 'Carmenere from Chile').errors).toEqual([]);
  });

  test('真的写错了仍然报错', () => {
    const head = { title: '雷司令', digest: '', tags: [], content: [] };
    expect(checkGrapes(head, 'Chardonnay from Burgundy').errors).toHaveLength(1);
  });

  test('素材只写 Chenin 时，标题里的白诗南不算张冠李戴', () => {
    const material = 'Loire sweet wines are made mostly from Chenin, picked late.';
    const spec = {
      title: '卢瓦尔甜白：白诗南为什么越甜越少人喝',
      digest: '白诗南（Chenin）是卢瓦尔甜酒的主角。',
      tags: ['白诗南', '卢瓦尔'],
      content: []
    };
    expect(checkGrapes(spec, material).errors).toEqual([]);
  });

  const spec = (text, title = '') => ({ title, digest: '摘要', tags: [], content: [{ type: 'p', text }] });

  test('素材是 Sauvignon Blanc，正文写成霞多丽 -> 判为错误', () => {
    const g = guardSpec(
      longSpec({ title: '小众霞多丽', content: [{ type: 'p', text: '这款霞多丽来自卢瓦尔河谷' }] }),
      { material: 'We Asked 10 Sommeliers: What’s the Most Underrated Sauvignon Blanc?' }
    );
    expect(g.errors.join()).toMatch(/品种与素材不符/);
    expect(g.errors.join()).toMatch(/霞多丽/);
  });

  test('译名正确时不报错', () => {
    expect(checkGrapes(spec('这款长相思来自卢瓦尔河谷'), 'Sauvignon Blanc')).toEqual({ errors: [], warnings: [] });
  });

  test('素材是中文品种名时也不误伤', () => {
    expect(checkGrapes(spec('这款长相思来自卢瓦尔河谷'), '素材讲的是长相思')).toEqual({ errors: [], warnings: [] });
  });

  test('同义词（Shiraz / Syrah）只要命中一个就算有据', () => {
    expect(checkGrapes(spec('这款西拉很有力量'), 'Shiraz from Barossa')).toEqual({ errors: [], warnings: [] });
  });

  test('标题里的品种会被判为错误', () => {
    expect(checkGrapes({ title: '小众霞多丽', content: [] }, 'Sauvignon Blanc')).toEqual({
      errors: ['霞多丽（Chardonnay）'],
      warnings: []
    });
  });

  test('正文里提到素材没有的品种只告警，不拦稿', () => {
    const base = longSpec();
    base.content.push({ type: 'p', text: '不像霞多丽那样饱满' });
    const g = guardSpec(base, { material: 'Sauvignon Blanc' });
    expect(g.errors).toEqual([]);
    expect(g.warnings.join()).toMatch(/霞多丽/);
  });
});

describe('数字溯源', () => {
  test('表格行里的数字在素材中找不到 -> 整行删掉', () => {
    const spec = {
      content: [
        {
          type: 'table',
          headers: ['年份', '评分'],
          rows: [['1998', '95'], ['2019', '93']],
        },
      ],
    };
    const dropped = groundTableRows(spec, '素材只提到 1998 年的 95 分');
    expect(dropped).toHaveLength(1);
    expect(spec.content[0].rows).toEqual([['1998', '95']]);
  });

  test('素材里有的数字不会被删', () => {
    const spec = { content: [{ type: 'table', headers: ['x'], rows: [['2019']] }] };
    expect(groundTableRows(spec, '2019 年的酒')).toEqual([]);
    expect(spec.content[0].rows).toHaveLength(1);
  });

  test('正文里的无出处数字只告警（可能是常识性年份）', () => {
    const found = findUngroundedNumbers({ content: [{ type: 'p', text: '这款 1998 年的酒有 1995 分' }] }, '无关素材');
    expect(found).toEqual(['1998', '1995']);
  });

  test('两位数的数字不告警（避免量词噪音淹没真问题）', () => {
    expect(findUngroundedNumbers({ content: [{ type: 'p', text: '这款 1998 年的酒有 95 分' }] }, '无关素材'))
      .toEqual(['1998']);
  });

  test('一位数/两位数的量词不告警（避免噪音淹没真问题）', () => {
    expect(findUngroundedNumbers({ content: [{ type: 'p', text: '醒 30 分钟，配 2 道菜' }] }, '')).toEqual([]);
  });
});

describe('normalizeBlocks', () => {
  test('按块契约剔掉多余字段（list 的 heading/text、table 的 text 等），避免白跑重试', () => {
    const spec = normalizeBlocks({ content: [
      { type: 'list', heading: '要点', text: '多余', items: ['a'] },
      { type: 'table', heading: '表', text: 'x', headers: ['h'], rows: [['v']] },
      { type: 'tip', heading: '保留', text: 't' },
      { type: 'p', text: '正文', bogus: 1 }
    ] });
    expect(spec.content[0].heading).toBeUndefined();
    expect(spec.content[0].text).toBeUndefined();
    expect(spec.content[1].heading).toBeUndefined();
    expect(spec.content[1].text).toBeUndefined();
    expect(spec.content[2].heading).toBe('保留');
    expect(spec.content[3].bogus).toBeUndefined();
    expect(spec.content[3].text).toBe('正文');
  });

  test('未知块类型保留原样，交给 validateSpec 明确报错', () => {
    const spec = normalizeBlocks({ content: [{ type: 'weird', text: 'x', foo: 1 }] });
    expect(spec.content[0]).toEqual({ type: 'weird', text: 'x', foo: 1 });
  });
});

describe('标题候选打分', () => {
  test('数字 / 疑问 / 反差词加分，教材式标题扣分', () => {
    expect(scoreTitle('老酒开瓶翻车？这 3 个坑很多人踩过')).toBeGreaterThan(scoreTitle('佳丽酿：被遗忘的品种正在回潮'));
    expect(scoreTitle('100 块的酒和 1000 块的酒差在哪')).toBeGreaterThan(scoreTitle('葡萄酒的储存方法'));
  });

  test('带读者身份/利益词的标题胜过生僻品种开头', () => {
    expect(scoreTitle('第一次买葡萄酒，从哪三瓶开始喝')).toBeGreaterThan(scoreTitle('弗留利：被忽略的白葡萄酒宝藏'));
    expect(scoreTitle('波特酒怎么选')).toBeLessThan(scoreTitle('送礼买酒，超市这 3 个价位最稳'));
    expect(scoreTitle('夏布利 2025 年份值不值得等？先看这五个名字'))
      .toBeLessThan(scoreTitle('第一次买夏布利，别只盯着特级园'));
  });

  test('同批候选里不选「酒圈」视角，优先读者场景', () => {
    const candidates = [
      '感恩节火鸡旁那瓶酒，选仙粉黛就对了',
      '别被“果酱味”吓退：仙粉黛配大肉，真香',
      '11月第三个周三，为什么酒圈都在开仙粉黛？',
      '仙粉黛，为什么成了感恩节餐桌的固定选项？'
    ];
    const spec = { titleCandidates: candidates, content: [] };
    const picked = pickTitle(spec).title;
    expect(picked).not.toContain('酒圈');
    // 新规则下「仙粉黛，…」以品种名开头被降权，改选带反差词的这条
    expect(picked).toBe('别被“果酱味”吓退：仙粉黛配大肉，真香');
  });

  test('pickTitle 选最高分，删除 titleCandidates，兼容单标题输出', () => {
    const spec = { titleCandidates: ['佳丽酿：被遗忘的品种正在回潮', '开老酒翻车？3 个坑别踩'], content: [] };
    const r = pickTitle(spec);
    expect(r.title).toBe('开老酒翻车？3 个坑别踩');
    expect(spec.title).toBe(r.title);
    expect(spec.titleCandidates).toBeUndefined();

    const legacy = { title: '只有标题', content: [] };
    expect(pickTitle(legacy).title).toBe('只有标题');
  });
});

describe('导语不能是媒体腔', () => {
  test('以「据…报道」开头且前 30 字没有「你」→ 告警', () => {
    const spec = longSpec();
    spec.content = spec.content.map((b) => (b.type === 'lead' ? { type: 'lead', text: '据 Decanter 报道，今年采收提前了两周，行业普遍认为…' } : b));
    expect(checkStructure(spec).warnings.join()).toMatch(/导语像媒体摘要/);
  });

  test('以读者处境开头 → 不告警', () => {
    const spec = longSpec();
    spec.content = spec.content.map((b) => (b.type === 'lead' ? { type: 'lead', text: '你去年买的那瓶酒，今年可能更贵了。' } : b));
    expect(checkStructure(spec).warnings.join()).not.toMatch(/导语像媒体摘要/);
  });
});

describe('结构硬门槛', () => {
  test('合格稿没有 error', () => {
    expect(checkStructure(longSpec()).errors).toEqual([]);
  });

  test('正文过短 -> error（这是机器写稿最常见的失败）', () => {
    const short = longSpec({ content: [{ type: 'title', text: 'T' }, { type: 'h2', text: 'A' }, { type: 'p', text: '短' }] });
    const r = checkStructure(short);
    expect(r.errors.join()).toMatch(new RegExp(`>=${LENGTH.min}`));
  });

  test('h2 少于 3 个 -> error', () => {
    const spec = longSpec();
    spec.content = spec.content.filter((b) => b.type !== 'h2').concat([{ type: 'h2', text: '唯一一节' }]);
    expect(checkStructure(spec).errors.join()).toMatch(/>=\d+ 个/);
  });

  test('缺少 title 块 -> error', () => {
    const spec = longSpec();
    spec.content = spec.content.filter((b) => b.type !== 'title');
    expect(checkStructure(spec).errors.join()).toMatch(/缺少 title 块/);
  });

  test('分类不在白名单 -> error，并列出可用值', () => {
    const r = checkStructure(longSpec({ category: 'wine-xxx' }));
    expect(r.errors.join()).toContain(ALLOWED_CATEGORIES[0]);
  });

  test('标题/摘要过长只告警', () => {
    const r = checkStructure(longSpec({ title: '标'.repeat(40), digest: '摘'.repeat(130) }));
    expect(r.errors).toEqual([]);
    expect(r.warnings.join()).toMatch(/标题偏长/);
  });

  test('标题/摘要里的「本文」自称只告警（提示词禁过，但摘要最容易漏）', () => {
    const r = checkStructure(longSpec({ digest: '本文详解这个产区' }));
    expect(r.errors).toEqual([]);
    expect(r.warnings.join()).toMatch(/自称「本文」/);
  });

  test('结尾没有引导只告警（关注 / 在看 / 留言）', () => {
    const spec = longSpec();
    spec.content = spec.content.map((b) => (b.type === 'end' ? { type: 'end', text: '就说到这里。' } : b));
    const r = checkStructure(spec);
    expect(r.errors).toEqual([]);
    expect(r.warnings.join()).toMatch(/结尾缺引导/);
  });

  test('结尾带引导时不告警', () => {
    const spec = longSpec();
    spec.content = spec.content.map((b) => (b.type === 'end' ? { type: 'end', text: '下次选酒不妨试试。觉得有用点个在看。' } : b));
    expect(checkStructure(spec).warnings.join()).not.toMatch(/结尾缺引导/);
  });
});

describe('finalizeSpec', () => {
  test('补齐 name/theme/cover/source/publishDate 并裁掉多余标签', () => {
    const out = finalizeSpec(
      { title: 'T', tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], content: [] },
      { name: 'n1', date: '2026-09-07' }
    );
    expect(out.name).toBe('n1');
    expect(out.theme).toEqual({ name: DEFAULT_THEME });
    expect(out.cover).toBeNull();
    expect(out.source).toBe('generate-article');
    expect(out.publishDate).toBe('20260907');
    expect(out.tags).toHaveLength(8);
    expect(out.author).toBe('红酒顾问');
  });
});

describe('slugify', () => {
  test('中文标题回退到 fallback（文件名保持 ASCII）', () => {
    expect(slugify('古酿新生', 'wine')).toBe('wine');
  });

  test('英文/数字转为下划线小写', () => {
    expect(slugify('Wine Food Pairing!')).toBe('wine_food_pairing');
  });
});

describe('guardSpec 端到端', () => {
  test('合格稿：无 error，且 finalize + validateSpec 全通过', () => {
    const material = materialToText({ title: 'T', content: [{ type: 'p', text: '素材文本' }] });
    const g = guardSpec(longSpec(), { material });
    expect(g.errors).toEqual([]);
    const spec = finalizeSpec(g.spec, { name: 'x', date: '2026-09-07' });
    expect(validateSpec(spec)).toEqual([]);
  });

  test('标题里的数字素材里找不到 -> error（标题是展示位，编造最容易骗过读者）', () => {
    const g = guardSpec(longSpec({ title: '关于赤霞珠的 2025 个真相' }), { material: '素材里只有文字，没有任何数字' });
    expect(g.errors.join()).toMatch(/标题\/摘要含素材未出现的数字: 2025/);
  });

  test('标题里的数字能在素材里找到 -> 不报', () => {
    const g = guardSpec(longSpec({ title: '2024 年采收季的三个意外' }), { material: '报告提到 2024 年的采收情况' });
    expect(g.errors.join()).not.toMatch(/未出现的数字/);
  });

  test('一位/两位数的小整数不追究（「3 个要点」这类量词不该拦）', () => {
    expect(findUngroundedHeadNumbers({ title: '3 个要点', digest: '' }, '没有数字')).toEqual([]);
    expect(findUngroundedHeadNumbers({ title: '喝了 12 瓶', digest: '' }, '没有数字')).toEqual([]);
    expect(findUngroundedHeadNumbers({ title: '2025 年的收成', digest: '' }, '没有数字')).toEqual(['2025']);
  });

  test('摘要里的百分比同样要溯源', () => {
    const g = guardSpec(longSpec({ digest: '销量增长了 0.77% 的冷知识' }), { material: '素材没有这个百分比' });
    expect(g.errors.join()).toMatch(/0.77%/);
  });

  test('正文里的未溯源数字仍只告警（换算/区间容易误伤）', () => {
    const spec = longSpec();
    spec.content.push({ type: 'p', text: '产区平均产量下降了 37% 左右。' });
    const g = guardSpec(spec, { material: '素材没有这个百分比' });
    expect(g.errors).toEqual([]);
    expect(g.warnings.join()).toMatch(/正文含素材未出现的数字/);
  });

  test('不就地修改传入对象（调用方可能还要用原稿）', () => {
    const input = { content: [{ type: 'table', headers: ['x'], rows: [['9999']] }] };
    guardSpec(input, { material: '' });
    expect(input.content[0].rows).toHaveLength(1);
  });
});
