/**
 * 常青选题库测试（纯函数，不打网络、不读真实状态）
 */

const {
  scoreTopic,
  pickTopic,
  recordTopic,
  countRecentTopics
} = require('../tools/topics');

const TOPICS = [
  { id: 'gifting', angle: '送酒最忌讳哪三样', structure: '避坑型', keywords: ['gift', 'holiday'] },
  { id: 'price-gap', angle: '100 块和 1000 块差在哪', structure: '对比型', keywords: ['price', 'worth', 'value'] },
  { id: 'storage', angle: '家里没酒柜能放多久', structure: '清单型', keywords: ['storage', 'cellar'] }
];

describe('scoreTopic / pickTopic', () => {
  test('按关键词命中数打分，命中多的优先', () => {
    expect(scoreTopic(TOPICS[1], 'the price is worth it for the value')).toBe(3);
    const picked = pickTopic({ topics: TOPICS, text: 'storage in a home cellar matters', now: Date.parse('2026-12-07') });
    expect(picked.topic.id).toBe('storage');
  });

  test('素材完全不沾边时不硬套（返回 null）', () => {
    expect(pickTopic({ topics: TOPICS, text: 'weather forecast', now: Date.parse('2026-12-07') })).toBeNull();
  });

  test('30 天内用过的选题会被跳过', () => {
    const state = { storage: '2026-12-01T00:00:00.000Z' };
    const picked = pickTopic({ topics: TOPICS, text: 'storage in a home cellar', state, now: Date.parse('2026-12-07'), minScore: 1 });
    expect(picked).toBeNull();
  });

  test('冷板凳久了可以重新用', () => {
    const state = { storage: '2026-10-01T00:00:00.000Z' };
    const picked = pickTopic({ topics: TOPICS, text: 'storage cellar', state, now: Date.parse('2026-12-07') });
    expect(picked.topic.id).toBe('storage');
  });

  test('配额不足时可降低命中门槛（minScore=1）', () => {
    const picked = pickTopic({ topics: TOPICS, text: 'a holiday gift guide', now: Date.parse('2026-12-07'), minScore: 1 });
    expect(picked.topic.id).toBe('gifting');
  });
});

describe('recordTopic / countRecentTopics', () => {
  test('记录后一周内计数 +1', () => {
    const state = recordTopic({}, 'gifting', '2026-12-05T00:00:00.000Z');
    expect(state.gifting).toBe('2026-12-05T00:00:00.000Z');

    const specs = [
      { topicId: 'gifting', createdAt: '2026-12-05T00:00:00.000Z' },
      { topicId: 'price-gap', createdAt: '2026-11-01T00:00:00.000Z' },
      { createdAt: '2026-12-06T00:00:00.000Z' }
    ];
    expect(countRecentTopics(specs, { now: Date.parse('2026-12-07T00:00:00.000Z'), days: 7 })).toBe(1);
  });
});
