#!/bin/sh
# 幂等地安装/更新葡萄酒号的 cron 任务（Linux）。
#
#   tools/cron/install.sh            # 写入当前用户的 crontab
#
# 为什么要有这个脚本：这些任务此前是手敲进 crontab 的，
# 换机器 / 误删 crontab 就得靠记忆重建。这里有三个约定：
#   1. 只覆盖带 "tools/cron/run.sh" 的行和 "# wine-cron:" 标记，别动用户其它任务
#   2. 具体的时间表写在这一个文件里（改时间只改这里）
#   3. 真正的执行逻辑（flock / 时间戳 / 轮转）在 run.sh，cron 行保持一行
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
RUN="$ROOT/tools/cron/run.sh"
[ -x "$RUN" ] || chmod +x "$RUN"

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

# 保留其它任务：删掉本仓库的执行行和标记行
crontab -l 2>/dev/null \
  | grep -vF "feiqingqi-wechat-wine" \
  | grep -v "^# wine-cron:" > "$TMP" || true

cat >> "$TMP" <<EOF
# wine-cron:generate 07:30 抓素材 → 写稿 → AI 封面 → 建草稿（当天群发用这篇）
30 7 * * * $RUN generate
# wine-cron:generate-review 14:30 只写进 _review/ 备选（订阅号每天只能群发 1 次，挑最好的推）
30 14 * * * $RUN generate-review
# wine-cron:publish 11:00 补发上次失败的草稿（幂等）
0 11 * * * $RUN publish
# wine-cron:ipwatch 每小时 :05 自检出口 IP 与白名单
5 * * * * $RUN ipwatch
# wine-cron:maintenance 每月 1 日 00:20 归档素材 + 清理 _used/
20 0 1 * * $RUN maintenance
EOF

crontab "$TMP"

echo "已安装的任务："
crontab -l | grep "tools/cron/run.sh"
echo
echo "日志：$ROOT/logs/{generate,publish,ipwatch}.log（超过 1MB 自动轮转，留 7 份）"
