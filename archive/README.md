# archive/ —— 归档区

第一代「新闻聚合」流水线（`crawler → aggregator → generator → publisher`，含调度器、
`publish-*.js`、容器配置、数据库/Redis 配置与相关文档）已于 2026-11 从工作区删除。

**为什么删**：长期停滞、与 `engine/` 主线功能重复，且活跃代码对它零依赖；
留着只会让读代码的人先被 15k 行死代码误导一次。

**还能找回吗**：能。删除前的完整内容仍在 git 历史里：

```bash
git log --diff-filter=D --oneline -- archive/first-gen | head -1
git checkout <那个 commit>^ -- archive/first-gen
```

少数仍被主线使用的通用模块保留在仓库根目录：

| 根目录模块 | 使用方 |
|---|---|
| `config.js` | `engine/wechat.js`（仅 publish 段） |
| `proxy.js` | `tools/check-wechat-ip.js` 等 |
| `webhook.js` | `tools/notifier.js` |
