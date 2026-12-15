# 红酒公众号内容系统

葡萄酒主题微信公众号的内容生产与发布。内容以**结构化数据**存储，由**渲染引擎**统一生成 HTML 与封面，再通过微信官方 API 发布为草稿。

```
articles/*.json  ──►  engine/  ──►  公众号草稿
  纯数据(唯一真相)      渲染引擎
```

## 快速开始

```bash
npm install
cp .env.example .env    # 填入 WECHAT_APPID / WECHAT_SECRET 等

# 渲染一篇文章（写到 output/）
node engine/cli.js articles/bbq_pairing.json

# 校验全部数据
npm run engine:check

# 渲染 + 生成封面 + HTML 预览
node engine/cli.js articles/bbq_pairing.json --cover --html

# 发布到公众号草稿箱（成功后自动登记发布状态，见下文「定时发布内容」）
node engine/cli.js articles/bbq_pairing.json --publish

# 批量发布
node engine/cli.js --all --cover --publish
```

手写一篇专题只需新建一个 `articles/<name>.json`；也可以让 `tools/generate-article.js` 拿素材自动写（见下文「自动写稿」）。详见 [engine/README.md](engine/README.md)。

### 封面：AI 写实图（推荐）vs 矢量兜底

`--cover` / `--publish` 会**优先调用图像大模型**生成写实封面（1200×630），
按 `glm -> zimage -> gemini` 顺序自动选择已配置 Key 的提供商；调用失败或未配置 Key 时
自动回退到矢量封面（`engine/cover.js`），不影响发布。

```bash
node engine/cli.js articles/xxx.json --cover                 # 默认：有 Key 就用 AI
node engine/cli.js articles/xxx.json --cover --no-cover-ai   # 强制矢量封面（离线可用）
node engine/cli.js articles/xxx.json --cover-ai-provider glm # 指定提供商
node engine/cli.js articles/xxx.json --cover-title           # 强制叠加标题
node engine/cli.js articles/xxx.json --no-cover-title        # 强制不叠
node engine/cli.js articles/xxx.json --cover-category        # 叠加分类标签（默认不显示）
node engine/cli.js articles/xxx.json --update-draft <media_id>  # 更新已有草稿（换封面/正文）
```

> **封面默认只有品牌页脚**：不叠标题、不显示分类标签 —— 标题在公众号正文列表里已显示，
> 分类也能从正文看出，烧进图里既冗余又容易被裁切。
> 需要旧行为加 `--cover-title` / `--cover-category`。
>
> **同一分类的文章不会出同一张图**：场景按 `category` 取变体、按文章 `name` 稳定挑选，
> 并把 slug 与英文 tag（如 `DWWA` / `Plavac Mali`）作为画面关键词带入；
> 想完全指定画面，在文章里写 `"cover": { "prompt": "..." }` 覆盖整段提示词。
>
> 需要 `GLM_API_KEY` / `ZIMAGE_API_KEY` / `GEMINI_API_KEY` 之一（见 `.env.example`）。
> 实测：GLM 国内直连可用（`cogview-4` 余额不足时自动降级到免费但带「AI生成」标识的
> `cogview-3-flash`）；Z-Image 需 ModelScope 的 API Token；Gemini 国内需配代理。
>
> **其它图像 API（含 Agnes）无需改代码即可接入**：只要接口是 OpenAI 风格
> （`POST {url}` `{model,prompt,size}` → `{data:[{url|b64_json}]}`），在 `.env` 填
> `AGNES_API_URL` / `AGNES_API_KEY` / `AGNES_MODEL`，再把 `COVER_AI_PROVIDER=agnes` 即可；
> 非标准接口可用 `AGNES_EXTRA_JSON` / `AGNES_AUTH_HEADER` / `AGNES_AUTH_PREFIX` 等覆盖。

## 目录结构

```
articles/              文章数据（唯一真相）
  _superseded/         同名冲突中被取代的版本（不参与发布）
  _incoming/           抓取草稿暂存区（不参与 --all，gitignore）
    _used/             已用过/过期素材归档（--prune 维护）
  _review/             自动写稿的人工过目区（不参与 --all，满意后手工移到顶层）
engine/                渲染引擎
  blocks.js            18 种内容块的校验与渲染分发（含 img）
  themes/              classic（第一代风格）/ rich（主题色风格）
  cover.js             矢量封面（SVG -> PNG，带兜底）
  ai-cover.js          AI 写实封面（GLM / Z-Image / Gemini，失败回退 cover.js）
  llm.js               文本大模型客户端（自动写稿用，OpenAI 兼容）
  wine-writer.js       写稿提示词 + 守门（数字溯源 / 译名雷区 / 结构硬门槛）
  wechat.js            微信 API 客户端
  article.js           数据 -> 成品文章
  cli.js               命令行入口
tools/
  fetch-news.js        RSS -> engine 草稿（整合抓取能力）
  generate-article.js  素材 -> 大模型写稿 -> articles/<name>.json（可立即建草稿）
  news-sources.js      抓取信息源清单
  extract_articles.py  从旧 build_*.py 提取数据为 JSON（AST 静态解析）
  verify_parity.js     与历史产物逐字节回归比对
  check-wechat-ip.js   发布前自检（出口 IP / 白名单 / 凭据）
  ip-watch.js          出口 IP 变化监控 + 告警
  publish-pending.js   发布未发布的文章（幂等，供定时任务调用）
  notifier.js          统一通知（Webhook / 邮件 / 桌面兜底）
  verify-notify.js     通知链路验证（本地模拟，无需凭据）
  stats.js             图文数据复盘（阅读量 / 分类 / 标题长度）
  cron/                Linux cron 包装器与安装脚本（run.sh / install.sh）
  win/                 Windows 任务计划（IP 监控 + 内容发布 + 自动写稿，纯 ASCII + CRLF）
tests/                 完整测试套件（npm test）
archive/               归档说明（第一代流水线已删除，git 历史可查）
output/                生成产物（gitignore）
logs/                  日志与监控状态（gitignore）
```

## 命令速查

| 命令 | 说明 |
|---|---|
| `npm run wechat:check` | **发布前自检**：出口 IP / IP 白名单 / 凭据 |
| `npm run wechat:watch` | **常驻监控**出口 IP 变化，变了就通知你 |
| `npm run wechat:watch:once` | 检查一次（必要时通知） |
| `tools\win\setup-task.cmd` | 注册 IP 监控计划任务（默认每天 08:00，见下文） |
| `npm run publish:pending` | **发布未发布的文章**（幂等，只建草稿） |
| `npm run publish:pending -- --dry-run` | 只列出会发什么，不建草稿 |
| `tools\win\setup-publish-task.cmd` | 注册内容发布计划任务（默认每天 09:00，见下文） |
| `npm run article:generate` | **自动写稿**（素材 -> 大模型 -> `articles/`，见下文） |
| `npm run article:generate -- --dry-run` | 只生成并打印，不写文件（省一次草稿） |
| `tools\win\setup-generate-task.cmd` | 注册自动写稿计划任务（默认每天 07:30，见下文） |
| `npm run notify:verify` | **验证通知链路**（本地模拟，不需真实凭据） |
| `npm run engine:check` | 校验 `articles/` 下全部数据 |
| `npm run engine:render` | 渲染全部文章并生成封面与预览 |
| `node engine/cli.js X --publish --section-images` | 建草稿时给每个 h2 配一张图（默认只配 1 张） |
| `npm run engine:verify` | 与历史产物做回归比对 |
| `npm run engine:extract` | 从 `build_*.py` 提取数据（迁移工具） |
| `npm run news:fetch` | **抓取 RSS -> 引擎草稿**（写入 `articles/_incoming/`） |
| `npm run news:fetch -- --prune` | 归档已用过 / 超 30 天的素材到 `_incoming/_used/` |
| `npm run news:fetch -- --allow-off-topic` | 不过滤烈酒/啤酒题材（默认过滤） |
| `npm run publish:pending -- --draft-check` | 核对状态表里的草稿是否还在草稿箱 |
| `npm run publish:pending -- --fix-newspic` | 列出「图片消息」草稿及其正文（平台自动转贴图时正文为空） |
| `npm run publish:pending -- --fix-newspic --set "文案"` | 批量替换图片消息正文 |
| `npm run publish:pending -- --fix-newspic --caption-from articles/x.json` | 由文章自动生成 200~400 字贴图文案 |
| `npm run publish:pending -- --fix-newspic --caption-auto` | 用生成时存进文章 JSON 的 `wechatPicCaption`（标题自动匹配） |
| `npm run publish:pending -- --baseline` | 把现有文章全部记为已处理（不发草稿，状态丢失后用） |
| `npm run stats` | **阅读量复盘**（图文群发数据；未认证号用 `--from 导出.csv`，按标题特征分组） |
| `npm test` | 运行全部测试 |
| `npm run lint` | ESLint |

`node engine/cli.js --help` 查看全部选项。

## 发布前必读：IP 白名单

微信要求调用方 IP 在公众号后台的「IP 白名单」内，否则接口返回 `40164`。
这个错误会在发布流程**走到一半**时才暴露（封面已上传、草稿没建成），排查成本很高。

```bash
npm run wechat:check
```

脚本会做三件事：

1. 探测当前**出口 IP**（走与发布相同的代理路径）
2. 校验 `.env` 凭据是否齐备
3. 实际调用一次 token 接口，判断白名单是否放行

失败时会**直接给出要添加的 IP**与操作路径。其中 IP 以**微信接口自己报出的**为准
（微信的 40164 消息里会写明它看到的 IP），比任何外部回声服务都可靠 ——
本机可能同时具备 IPv4/IPv6，回声服务可能返回 IPv6，而白名单需要的是 IPv4。

> `node engine/cli.js --publish` 已内置该检查：会在**上传任何内容之前**失败，
> 不会留下「封面已传、草稿没建成」的中间态。

退出码：`0` 可发布 ｜ `1` 被阻断 ｜ `2` 凭据未配置（便于接入 CI 或发布脚本）。

### 动态 IP 监控

家用宽带多为动态 IP，换网或运营商重分配后白名单随即失效，**下一次发布才会失败**。
用常驻监控把这件事提前：

```bash
npm run wechat:watch          # 常驻，默认每天 8:00 检查（IP_WATCH_CRON 可改）
node tools/ip-watch.js --interval 60   # 或改成每 60 分钟
```

通知策略（避免刷屏）：

| 情形 | 行为 |
|---|---|
| 被白名单阻断 | 🔴 立即告警，附要添加的 IP 与操作路径 |
| 从阻断恢复 | ✅ 告知已恢复 |
| IP 变了但仍可用 | ⚠️ 提醒（换网后下次可能失效） |
| 一切正常且无变化 | 静默 |

同一个结论在 `IP_WATCH_COOLDOWN_HOURS`（默认 6 小时）内只告警一次；
IP 变化与恢复属于状态跃迁，**不受冷却期限制**。

**配置通知渠道**（都留空则只做本地检查）：

```env
# Webhook：钉钉 / 企业微信 / 飞书 / Slack / Discord
NOTIFY_WEBHOOK_TYPE=dingtalk
NOTIFY_WEBHOOK_URL=
NOTIFY_WEBHOOK_SECRET=

# 邮件
SMTP_HOST=
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=
SMTP_PASS=
MAIL_FROM=
MAIL_TO=
```

配好后先验证：`npm run notify:verify`

### 挂到 Windows 任务计划程序

不需要常驻终端，也不需要管理员权限（以当前用户身份、登录时运行）：

```cmd
:: 安装（默认每天 08:00）
tools\win\setup-task.cmd

:: 每 4 小时
tools\win\setup-task.cmd install HOURLY 08:00 4

:: 查看任务状态 + 日志尾部
tools\win\setup-task.cmd status

:: 立即跑一次验证
tools\win\setup-task.cmd run

:: 删除任务
tools\win\setup-task.cmd uninstall
```

实现要点（均在 `tools/win/`）：

| 文件 | 职责 |
|---|---|
| `setup-task.cmd` | 注册 / 注销 / 查看 / 立即运行，可重复执行（幂等） |
| `run-ip-watch.cmd` | 定位 node（绝对路径）、`cd` 到项目根（否则读不到 `.env`）、写日志与 1MB 轮转 |
| `setup-publish-task.cmd` | 同上，用于「发布未发布文章」（默认每天 09:00） |
| `run-publish.cmd` | 同上，运行 `tools/publish-pending.js` |
| `run-hidden.vbs` | 消除控制台窗口闪现；并等待结束，使任务结果真实反映退出码 |

> **任务计划程序的「上次结果」会显示 `1`**，这是刻意的 —— 它不是任务执行失败，
> 而是自检发现需要你处理的问题：`0` 可发布 ｜ `1` IP 被阻断 ｜ `2` 凭据缺失 ｜ `127` 找不到 node。

> **错过计划会自动补跑**：`setup-*.cmd` 注册任务时会把「错过计划后尽快启动」
> （`StartWhenAvailable`）打开 —— `schtasks` 没有对应开关，脚本在 `/create` 之后用
> PowerShell 补设（失败只告警，不影响任务本身）。如果 08:00/09:00 时电脑是关机或
> 无人登录，开机并登录后会自动补跑**一次**：只补最近一次错过的计划，当天已成功跑过
> 则不会重复（`publish-pending.js` 本身幂等，不会重复建草稿）。
> 仍然需要**已登录**才会运行（任务以「当前用户、只使用交互方式」注册）。
> 重跑 `setup-*.cmd` 不会再把该选项抹回关闭。

### 挂到 Linux cron

Linux 上不要手敲 crontab，跑这一个脚本（幂等，只覆盖本仓库的任务）：

```bash
tools/cron/install.sh
```

| 时间 | 任务 | 产出 |
|---|---|---|
| 07:30 | 抓素材 → 写稿 → AI 封面 → 建草稿 | 当天群发用这篇 |
| 14:30 | 同上，只写进 `articles/_review/` | 备选稿，人工挑好的推 |
| 11:00 | 补发上次失败的草稿（幂等） | 只补未建过草稿的 |
| 每小时 :05 | 出口 IP 自检 | 白名单变了会告警 |
| 每月 1 日 00:20 | 归档素材 + 清理 `_used/` | 控制 `_incoming` 体积 |

> 订阅号每天只能群发 1 次：与其每天发两篇 80 分的，不如从「07:30 草稿 + 14:30 备选」
> 里挑一篇 95 分的推。备选稿超过 14 天会在 11:00 的任务里提醒。

**常青选题**（`tools/topics.json`，24 个）：写稿前先用当期素材去匹配一个「普通读者会
点开的问题」（差价、送礼、避坑、酒单…），命中才用；同一选题 30 天内不重复，
每周至少 3 篇用常青选题。素材完全不沾边就回到新闻驱动。

执行入口统一是 `tools/cron/run.sh <generate|generate-review|publish|ipwatch|maintenance>`，它负责四件事：

1. `cd` 到仓库根 —— `.env` 是按当前目录读的，cron 默认在 `$HOME`
2. 用绝对路径找 node —— cron 的 `PATH` 只有 `/usr/bin:/bin`
3. `flock` 防重叠 —— 写稿要跑几分钟，两次任务重叠会抢同一批素材和状态文件
4. 日志加时间戳 + 超过 1MB 轮转保留 7 份 —— `logs/{generate,publish,ipwatch}.log`

改时间只改 `tools/cron/install.sh` 里的三行，重跑即可。

### 定时发布内容（新建草稿）

内容发布也有对应的计划任务：扫描 `articles/` 顶层，把**还没有草稿**的文章
渲染 + 生成封面 + 建草稿，并把结果记到 `logs/publish-state.json`，
因此**重复运行不会重复建草稿**。

```cmd
:: 安装（默认每天 09:00）
tools\win\setup-publish-task.cmd

:: 每天 21:30
tools\win\setup-publish-task.cmd install DAILY 21:30

:: 先看会发什么（不建草稿）
npm run publish:pending -- --dry-run

:: 立即跑一次
tools\win\setup-publish-task.cmd run

:: 删除任务
tools\win\setup-publish-task.cmd uninstall
```

| 命令 | 说明 |
|---|---|
| `npm run publish:pending` | 发布所有待发布文章 |
| `npm run publish:pending -- --dry-run` | 只列出会发什么 |
| `npm run publish:pending -- --include-existing` | 连现有文章一起发 |
| `npm run publish:pending -- --force` | 忽略状态，全部重发 |

> **首次运行只记基线**：状态文件不存在时，它只把当前 `articles/` 里的文章记为「已处理」，
> **不会**把上百篇历史文章一次性建成草稿 —— 否则第一次定时执行就会把草稿箱塞满。
> 确实要把现有文章全部建库时，显式加 `--include-existing`。
>
> **只建草稿，不群发**：定时任务每天把新文章排进草稿箱，你审一遍再手动群发。
> 退出码：`0` 正常（含无待发布）｜ `1` 有失败 ｜ `127` 找不到 node。
> 日志在 `logs/publish.log`（UTF-8，超 1MB 自动归档为 `.log.1`）。

> **手工发布也会登记状态**：`engine/cli.js --publish` / `--update-draft` 成功后，会把
> 「这篇文章已有草稿」写进同一个 `logs/publish-state.json`（失败只告警，不影响已建好的草稿）。
> 否则手工发过的文章第二天 09:00 又会被定时任务当成新文章，重复建一个草稿、
> 并多花一次封面生成的额度。需要临时关闭时加 `--no-mark-published`。
> 状态文件的读写统一在 `engine/publish-state.js`，两处入口共用一份实现。

> **这些脚本刻意保持纯 ASCII（英文提示）**：实测表明，含多字节字符的 `.cmd`
> 会因代码页不同而被 cmd 按字节偏移错误解析，把 `rem` 注释行当命令执行，
> 造成随机的、难以排查的失败。中文说明统一放在本文档。

> 日志在 `logs/ip-watch.log`（合法 UTF-8，含时间戳、退出码与状态判定），
> 超过 1MB 自动归档为 `.log.1`。

### 爆款向的写作规则

写稿提示词里已经内置了几条「提高点开与转发」的硬规则，不需要额外开关：

- **3 个标题候选**：一次生成 3~4 个角度（场景 / 反差 / 疑问），按规则打分选最高的。
  数字、疑问、反差词、场景词加分；「酒圈 / 行业」视角与「品种名：」教材式标题扣分。
  落选候选会保留在 `logs/generate-state.json`，方便日后和阅读量对照。
- **导语说读者的事**：第一句必须有「你」或明确场景，禁止「据…报道」「最近」「每年」开头，
  来源标注放第二段；违反只告警，不拦稿。
- **四种结构任选其一**：清单型 / 对比型 / 避坑型 / 测评型，且**至少一个 list 或 table**
  ——读者截图保存的那一块，转发主要靠它。
- **固定栏目**（按星期自动选，决定写法不决定题材）：

| 星期 | 栏目 | 结构 |
|---|---|---|
| 一 | 周一清单 | 清单型：价位分档、场合对应 |
| 三 | 周三价位 | 清单型：100 / 300 / 800 各买什么 |
| 五 | 周五避坑 | 避坑型：怎么识别、怎么补救 |
| 六 | 周末场景 | 场景型：几个人、什么菜、开几瓶 |
| 其它 | 产区对比 | 对比型：反常识结论 |

- **封面叠字自动判断**：疑问句、反差词、「3 个坑」这类清单数字才把标题烧进封面，
  其余保持纯图片；`--cover-title` / `--no-cover-title` 可强制开关。

### 自动写稿（素材 -> 大模型 -> 文章）

不想每周手写 `articles/*.json` 时，可以把「写稿」这一步也交给大模型：

```
articles/_incoming/*.json    ─┐
  （RSS 抓取素材，人工可改）   │
                            ▼
tools/generate-article.js  ─ 提示词 -> 文本大模型 -> 守门 -> articles/<name>.json
                            ▼
tools/publish-pending.js   ─ 渲染 + AI 封面 + 建草稿（幂等，只建草稿）
```

> **默认全自动**：定时任务 07:30 直接建草稿，不经人工。草稿箱是中转站，不是发布 ——
> 红线是「只建草稿，绝不群发」，错了删一个草稿即可，不会对粉丝发错文。
> 想让机器稿先过目再入队：任何一条命令加 `--review`（写到 `articles/_review/`），
> 或把 `tools\win\run-generate.cmd` 里的 `--publish` 换成 `--review`。

```bash
# 先看能不能写（不写文件、不建草稿）
npm run article:generate -- --dry-run

# 正式写一篇（落到 articles/，由 09:00 的任务建草稿）
npm run article:generate

# 生成 + 立即建草稿（不等到 09:00）
npm run article:generate -- --fetch --publish

# 让人先过目（写到 articles/_review/，不进发布队列）
npm run article:generate -- --review

# 指定素材/分类，或换模型
npm run article:generate -- --material articles/_incoming/x.json --category wine-food --provider zhipu
```

| 选项 | 说明 |
|---|---|
| `--dry-run` | 只生成并打印统计，不写文件 |
| `--review` | 写到 `articles/_review/`，人工过目后再手工移到顶层（默认**不**开启） |
| `--publish` | 写完后立即建草稿（不依赖 09:00 队列） |
| `--fetch` | 先跑一次 `fetch-news` 抓新素材 |
| `--material <file>` | 指定素材（可多次），不再自动挑最新未用的 |
| `--limit N` | 一次用几条素材（默认 3） |
| `--category <c>` | 指定分类，默认由模型自选 |
| `--provider <name>` | 指定文本模型提供商（默认 auto） |
| `--allow-reuse` | 允许重复使用已用过的素材 |
| `--json` | 机器可读输出（便于接入别的脚本） |

**三条守门规则（不合格就不写文件、不建草稿）：**

| 守门 | 作用 |
|---|---|
| 数字溯源 | 素材里没出现的数字一律不写；表格行里的数字查不到出处时**整行删掉**（不上图） |
| 译名雷区 | `body=酒体`（不是身体）、`nose=香气`（不是鼻子）等硬译命中即整篇重写 |
| 结构硬门槛 | 正文 `<1200` 字、`h2 <3` 个、缺大标题、分类不在白名单 —— 都算不合格 |

> **fail-closed 是故意的**：模型不可用、三次生成都不合格、或输出根本不是 JSON 时，
> 工具退出码 `1` 并且**什么都不写**。理由：红酒稿里的年份/价格/评分都是能被读者
> 核实的事实，一篇编造数据的稿子比今天不出稿伤得多。
> 实测 `glm-4-flash`（旧版）连续三次都写不到 1200 字，所以默认用 `glm-4-flash-250414`，
> 第三次重试自动升档到 `glm-4.5-flash`（同一把 `GLM_API_KEY`，无需额外配置）。
> 连模型都选不出来的清单与实测结果见 `.env.example` 末节。

> **重试会把失败原因回填给模型**（「上一次只有 530 字，必须 >=1200 字」），
> 比单纯重跑有效得多；三次仍不合格时，最后一次的原始输出会落到
> `logs/last-generation.txt`，方便调提示词而不是盲猜。

> **每天不会写出重复篇目**：用过哪条素材、写过哪篇稿都记在
> `logs/generate-state.json`；已用素材默认跳过，已写标题会喂给模型避免重复选题。
> 想重写同一批素材：加 `--allow-reuse`，或删掉状态文件里对应的 `materials` 条目。

**定时自动写稿**（默认每天 07:30，写完直接建草稿）：

```cmd
:: 安装（默认每天 07:30）
tools\win\setup-generate-task.cmd

:: 换时间
tools\win\setup-generate-task.cmd install DAILY 06:30

:: 立即跑一次（与计划任务完全同一入口）
tools\win\setup-generate-task.cmd run
tools\win\setup-generate-task.cmd status
```

> **任务干什么**：`generate-article.js --fetch --publish` —— 抓最新素材、写一篇、
> 过守门后落到 `articles/`，并立即渲染 + 生成封面 + 建草稿。**只建草稿，不群发**。
>
> **风险与应对**：全自动意味着模型写错的年份/价格会进草稿箱（不会到粉丝），
> 需要你每天扫一眼草稿箱删掉不行的。这是因为两条流水线风险不同而做的取舍：
> AI 号的稿子发错只丢一篇，红酒号的稿子发错丢品牌。所以守门（数字溯源 / 译名
> 雷区 / 结构硬门槛）是唯一栏在模型和草稿箱之间的东西，它不合格就一个字不写。
> 想要人工把关：把 `tools\win\run-generate.cmd` 里的 `--publish` 换成 `--review`。
>
> **为什么是 07:30 而不是 09:00**：09:00 那条是**兜底重试**。写稿成功但建草稿
> 失败时，文章已在 `articles/` 里，09:00 会自动补发；两条任务顺序不能反，
> 否则兜底会跑在产物之前。日志在 `logs/generate.log`（UTF-8，超 1MB 自动归档为 `.log.1`）。

### 验证通知链路

填完渠道配置后，**先本地验证一遍再挂定时任务** —— 不需要任何真实凭据：

```bash
npm run notify:verify                  # 本地模拟验证（起本地接收器与 SMTP 服务器）
node tools/verify-notify.js --live     # 用 .env 里的真实渠道发一条测试通知
```

本地验证覆盖 6 种平台（钉钉/企业微信/飞书/Slack/Discord/自定义）× 有无加签，
并逐个校验各平台的报文要求，共 14 项。

**为什么不能只测「请求发出去了」：**

| 陷阱 | 后果 |
|---|---|
| 钉钉/企业微信 **失败时也返回 HTTP 200**，错误码只在 body 里 | 只查状态码会把「签名不匹配」当成功 —— **静默丢告警** |
| 钉钉加签必须放在 **URL 查询参数** | 放 HTTP 头会返回 `310000 sign not match` |
| 飞书加签算法与钉钉 **恰好相反**（key 与 data 对调） | 复用同一个签名函数则永远校验不过 |
| 中文正文会被 MIME 编码（quoted-printable/base64） | 用文本工具看邮件源码会误以为正文是空的 |

这些都在实现里踩过一遍，现在有测试守着（`tests/webhook.test.js`）。

## 测试与质量

```bash
npm test        # 334 个用例，15 个套件
npm run lint    # 0 error / 0 warning
```

回归比对工具会用历史产物校验引擎输出：

```
字节一致 31 ｜ 空白修正 8 ｜ 内容恢复 58 ｜ 有意变更 2 ｜ 回归 0
```

「内容恢复」指旧流水线丢弃了内容而新引擎找回了它（详见下文）。

## 安全须知

**凭据一律放在 `.env`**（已被 gitignore），不要写进代码或文档。

```env
WECHAT_APPID=
WECHAT_SECRET=
LLM_API_KEY=
GEMINI_API_KEY=
ZIMAGE_API_KEY=
NOTIFY_WEBHOOK_URL=
SMTP_PASS=
```

`.gitignore` 已覆盖 `.env*`、`*.pem`、`*.pub`、`id_rsa*`、`id_ed25519*` 等。
提交前请自查：

```bash
git diff --cached | grep -iE 'secret|api[_-]?key|BEGIN .* PRIVATE KEY'
```

> 历史提示：仓库曾泄漏过微信 AppSecret、Z-Image API Key 与一个 SSH 私钥。
> 三者均已通过 `git filter-repo` 从全部历史中清除，但**已暴露的凭据必须吊销/重置**，
> 历史清理无法收回已公开的密钥。

## 主线与归档

当前仓库只维护一条主线：**`engine/` 渲染引擎**（结构化数据 → 成品文章 → 公众号草稿）。

第一代「新闻聚合」流水线（`crawler → aggregator → generator → publisher`，含调度器、
`publish-*.js`、容器配置、数据库/Redis 配置与相关文档）已于 2026-11 从工作区删除：
长期停滞、与主线功能重复，活跃代码对它零依赖。完整内容仍可从 git 历史找回

```bash
git log --diff-filter=D --oneline -- archive/first-gen | head -1
git checkout <那个 commit>^ -- archive/first-gen
```

| | 当前主线 |
|---|---|
| 位置 | `engine/`、`tools/`、`articles/` |
| 入口 | `engine/cli.js` |
| 内容来源 | `articles/*.json`（结构化数据）+ `tools/fetch-news.js` 抓的素材 |
| 用途 | 专题文章生产 + 草稿发布 |

少数仍被主线使用的通用模块保留在根目录：`config.js`（`engine/wechat.js`，仅 publish 段）、
`proxy.js`（`tools/check-wechat-ip.js`）、`webhook.js`（`tools/notifier.js`）。

### 归档能力的重新接入：`tools/fetch-news.js`

第一代流水线唯一不可替代的能力是「抓取」。归档后它被以**窄接口**重新接回主线：

```
RSS 信息源 ──tools/fetch-news.js──► articles/_incoming/*.json（引擎草稿）
                                              │ 人工编辑 / 核对
                                              ▼
                                   articles/*.json ──► engine/cli.js
```

- `npm run news:fetch` 抓取并生成**草稿**（默认最多 5 条），草稿本身就是引擎
  可校验的对象（生成时会用 `validateSpec` 自检）；
- 草稿放在 `articles/_incoming/`（子目录），`engine/cli.js --all` **不递归**，
  因此不会被误渲染/发布；
- 按标题与原文链接**跨运行去重**；
- 分类由关键词自动推断，但受引擎 8 类白名单约束；
- **解析容错**：先把「不是 feed」与「feed 坏了」分开报：
  · 服务器返回 HTML（反爬 / 需登录 / 链接失效）→ 明确指出，而非含糊的 XML 语法错误；
  · HTTP 403 / 404 / 406 / 证书 / 超时 → 分类翻译成可操作提示；
  · 真·畸形 XML（如裸 `&`）→ 自动清洗（含 CDATA 保护）后重试，并在结果里标记 ⚠️；
- 信息源清单只收录**实测可返回真 RSS** 的源（当前 7 个英文源）；
  旧的中文源目前均不可用（captcha / 404 / 证书链），已在 `tools/news-sources.js` 注明；
- 不重新引入旧的 aggregator / generator / publisher —— 版权、事实核对与文风
  仍由人工把关。

## 历史沿革

仓库曾采用「脚本农场」模式：72 个 `build_*.py` 定义内容，编译成 211 个 `generate-*.js`，
每个脚本自带封面与发布逻辑。该模式的问题：

| 问题 | 影响 |
|---|---|
| 211 个脚本逐字重复 | 改一处要改 200 处 |
| 编译产物被提交 | 与 `build_*.py` 静默漂移 |
| `rich_article.py` 漏写 `ri` 分支 | **57 个文件、290 处内容被静默丢弃** |
| 样式写在 `<style>` 里 | 微信剥离 `<style>`，卡片/表格实际无样式 |
| 编译器用 `html.split('\n')` | 正文换行被吞 |

已全量迁移为 `articles/*.json` + `engine/`，累计找回约 **2 万字**此前从未进入文章的内容。
迁移细节与回归数据见 [engine/README.md](engine/README.md)。

## 其他文档

- [engine/README.md](engine/README.md) —— 渲染引擎、数据格式、迁移指南
- [archive/README.md](archive/README.md) —— 归档区说明

## 已知问题

1. **发布依赖动态 IP 白名单** —— 当前出口 IP（`120.208.99.249`）已在白名单内，
   `npm run wechat:check` 实测可获取 `access_token`。但家用宽带换网/重分配后 IP 会变，
   届时需重新加入白名单；`npm run wechat:watch` 可在失效时提前告警。
