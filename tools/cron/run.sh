#!/bin/sh
# 定时任务包装器：flock 防重叠 + 时间戳日志 + 1MB 轮转（保留 7 份）
#
# 为什么需要包装器：
#   1. cron 的 PATH 很短，找不到 node，也读不到 .env（dotenv 按 cwd 找）
#   2. 写稿任务要跑几分钟（LLM 重试 + 封面重试），两次 cron 可能重叠，
#      两个进程会同时写 logs/generate-state.json、抢同一批素材
#   3. 日志没有时间戳就没法定位「哪次跑失败了」，只留一份 .1 也翻不了旧账
#
# 用法：tools/cron/run.sh generate|generate-review|publish|ipwatch|maintenance
set -u

TASK="${1:-}"
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
LOGDIR="$ROOT/logs"
LOG="$LOGDIR/$TASK.log"
MAX_BYTES=1048576
KEEP=7

NODE=$(command -v node 2>/dev/null || true)
if [ -z "$NODE" ]; then
  NODE="/home/xieyingfei/.local/share/pi-node/current/bin/node"
fi

mkdir -p "$LOGDIR" || exit 1

# 轮转：超过 1MB 滚一份，保留 KEEP 份（generate/publish/ipwatch 各自独立）
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt "$MAX_BYTES" ]; then
  i=$KEEP
  while [ "$i" -gt 1 ]; do
    if [ -f "$LOG.$((i - 1))" ]; then
      mv -f "$LOG.$((i - 1))" "$LOG.$i"
    fi
    i=$((i - 1))
  done
  mv -f "$LOG" "$LOG.1"
fi

ts() { date '+%Y-%m-%d %H:%M:%S'; }

# 9 号 fd 上的锁随进程退出自动释放
exec 9>"$LOGDIR/.$TASK.lock"
if ! flock -n 9; then
  echo "[$(ts)] $TASK 跳过：上一次还没跑完" >> "$LOG"
  exit 0
fi

cd "$ROOT" || exit 1

case "$TASK" in
  generate) CMD="$NODE tools/generate-article.js --fetch --publish" ;;
  # 下午这次只写进 _review/：订阅号每天只有 1 次群发，
  # 两篇都建草稿必然有一篇只能「发表」（粉丝收不到推送）。
  generate-review) CMD="$NODE tools/generate-article.js --fetch --review" ;;
  publish) CMD="$NODE tools/publish-pending.js" ;;
  ipwatch) CMD="$NODE tools/ip-watch.js" ;;
  maintenance) CMD="$NODE tools/fetch-news.js --prune --vacuum" ;;
  *)
    echo "未知任务: $TASK（可用：generate / generate-review / publish / ipwatch / maintenance）" >&2
    exit 2
    ;;
esac

{
  echo ""
  echo "============================================================"
  echo "[$(ts)] $TASK started (node: $NODE)"
} >> "$LOG"

# 故意不加引号：CMD 要按空格拆成命令 + 参数
# shellcheck disable=SC2086
$CMD >> "$LOG" 2>&1
RC=$?

echo "[$(ts)] $TASK finished, exit $RC" >> "$LOG"
exit $RC
