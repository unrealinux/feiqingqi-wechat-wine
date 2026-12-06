/**
 * engine/cli.js 的同标题草稿守卫
 *
 * 守住的坑：draft/add 不幂等。同一天跑两次写稿（定时任务 + 手工补跑），
 * 模型面对同一批素材会选出同一句标题，草稿箱里就多一条一模一样的稿子。
 * 所以建草稿前先按标题查一遍草稿箱，命中就跳过、并把已有 media_id 返回。
 *
 * 微信 API 全部 mock，不触网、不读 .env。
 */

jest.mock('../engine/wechat', () => {
  const client = {
    getAccessToken: jest.fn(),
    uploadThumb: jest.fn(),
    uploadContentImage: jest.fn(),
    draftExists: jest.fn(),
    listDrafts: jest.fn(),
    addDraft: jest.fn(),
    updateDraft: jest.fn()
  };
  return { WeChatClient: jest.fn(() => client), __client: client };
});

const fs = require('fs');
const os = require('os');
const path = require('path');

const { processOne } = require('../engine/cli');
const { __client: client } = require('../engine/wechat');

const ROOT = path.resolve(__dirname, '..');
const ARTICLE = path.join(ROOT, 'articles', 'bbq_pairing.json');
const TITLE = JSON.parse(fs.readFileSync(ARTICLE, 'utf8')).title;

let tmpDir;
let savedStateEnv;

beforeEach(() => {
  jest.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-dedupe-'));
  savedStateEnv = process.env.PUBLISH_STATE;
  process.env.PUBLISH_STATE = path.join(tmpDir, 'logs', 'publish-state.json');

  client.getAccessToken.mockResolvedValue('TOKEN');
  client.uploadThumb.mockResolvedValue({ media_id: 'THUMB_ID' });
  client.uploadContentImage.mockResolvedValue('https://mmbiz.qpic.cn/body.png');
  client.addDraft.mockResolvedValue({ media_id: 'DRAFT_ID' });
});

afterEach(() => {
  if (savedStateEnv === undefined) {delete process.env.PUBLISH_STATE;} else {process.env.PUBLISH_STATE = savedStateEnv;}
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const options = (overrides = {}) => ({
  out: path.join(tmpDir, 'output'),
  quiet: true,
  coverAi: false,
  publish: true,
  ...overrides
});

const draftPage = (title, mediaId) => ({
  total: 1,
  items: [{ media_id: mediaId, content: { news_item: [{ title }] } }]
});

describe('cli: 同标题草稿守卫', () => {
  test('草稿箱已有同标题时：不新建草稿，返回已有 media_id', async () => {
    client.listDrafts.mockResolvedValue(draftPage(TITLE, 'EXISTING_ID'));

    const r = await processOne(ARTICLE, options());

    expect(client.addDraft).not.toHaveBeenCalled();
    expect(r.status).toBe('duplicate');
    expect(r.draftMediaId).toBe('EXISTING_ID');
  });

  test('草稿箱没有同标题时：照常新建', async () => {
    client.listDrafts.mockResolvedValue(draftPage('完全不相干的标题', 'OTHER_ID'));

    const r = await processOne(ARTICLE, options());

    expect(client.addDraft).toHaveBeenCalledTimes(1);
    expect(r.status).toBe('published');
    expect(r.draftMediaId).toBe('DRAFT_ID');
  });

  test('标题前后空白不影响比对', async () => {
    client.listDrafts.mockResolvedValue(draftPage(`  ${TITLE}  `, 'EXISTING_ID'));

    const r = await processOne(ARTICLE, options());

    expect(client.addDraft).not.toHaveBeenCalled();
    expect(r.status).toBe('duplicate');
  });
});
