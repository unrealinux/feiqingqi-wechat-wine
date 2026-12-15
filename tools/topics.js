'use strict';

/**
 * 常青选题库
 * ==========
 * 新闻素材决定「今天写什么」时，产出的多是同好向的产区/品种科普。
 * 常青选题反过来：先定一个普通读者会点开的「问题」，再拿素材去支撑它。
 *
 * 规则
 * ----
 *   · 每个选题带 keywords，用当期素材文本匹配打分（命中越多越贴合）
 *   · 同一个选题 30 天内不重复用（logs/topics-state.json）
 *   · 每周至少 3 篇常青选题：不够 3 篇时把命中门槛从 2 降到 1
 *   · 素材一条都不沾边就不硬套（返回 null，回到新闻驱动）
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TOPICS_PATH = path.join(__dirname, 'topics.json');
const STATE_PATH = path.join(ROOT, 'logs', 'topics-state.json');

/** 每周希望有几篇常青选题 */
const WEEKLY_QUOTA = 3;
const COOLDOWN_DAYS = 30;
const DEFAULT_MIN_SCORE = 2;

function loadTopics(file = TOPICS_PATH) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function loadTopicState(file = STATE_PATH) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    return {};
  }
}

function saveTopicState(state, file = STATE_PATH) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    return true;
  } catch (err) {
    return false;
  }
}

/** 素材文本命中多少关键词（去重计分） */
function scoreTopic(topic, text) {
  const pool = String(text || '').toLowerCase();
  if (!pool) {return 0;}
  return (topic.keywords || []).filter((k) => pool.includes(String(k).toLowerCase())).length;
}

/**
 * 挑一个合适的常青选题。
 * @param {object} opts
 * @param {Array} opts.topics
 * @param {string} opts.text 当期素材合并文本
 * @param {object} [opts.state] topics-state.json 内容
 * @param {number} [opts.now] 毫秒时间戳
 * @param {number} [opts.minScore]
 * @returns {{topic: object, score: number}|null}
 */
function pickTopic({ topics = [], text = '', state = {}, now = Date.now(), minScore = DEFAULT_MIN_SCORE } = {}) {
  const cooled = (t) => {
    const last = state[t.id];
    if (!last) {return true;}
    const ts = new Date(last).getTime();
    return !Number.isFinite(ts) || (now - ts) / 86400000 > COOLDOWN_DAYS;
  };

  const candidates = topics
    .filter(cooled)
    .map((topic) => ({ topic, score: scoreTopic(topic, text) }))
    .filter((c) => c.score >= minScore);

  if (!candidates.length) {return null;}

  candidates.sort((a, b) => b.score - a.score || String(state[a.topic.id] || '').localeCompare(String(state[b.topic.id] || '')));
  return candidates[0];
}

/** 记录某选题刚被使用 */
function recordTopic(state, id, now = new Date().toISOString()) {
  return { ...state, [id]: now };
}

/** 最近 days 天里用了常青选题的文章数（用于判断是否该补配额） */
function countRecentTopics(specs, { now = Date.now(), days = 7 } = {}) {
  const cutoff = now - days * 86400000;
  return (specs || []).filter((s) => {
    if (!s || !s.topicId) {return false;}
    const ts = new Date(s.createdAt || s.publishedAt || 0).getTime();
    return Number.isFinite(ts) && ts >= cutoff;
  }).length;
}

module.exports = {
  TOPICS_PATH,
  STATE_PATH,
  WEEKLY_QUOTA,
  COOLDOWN_DAYS,
  DEFAULT_MIN_SCORE,
  loadTopics,
  loadTopicState,
  saveTopicState,
  scoreTopic,
  pickTopic,
  recordTopic,
  countRecentTopics
};
