#!/usr/bin/env bash
# 503 取证（波 P62）：背景持续洪水 + 前景 curl 抓尸体。
# burst 只出 429（限流器），503 要 sustained keepalive 洪水才现形。
# 用法: capture503.sh <base-url> <autocannon.js 路径> [轮数]
set -u
BASE="${1:?base url}"
AC="${2:?autocannon.js path}"
ROUNDS="${3:-6}"
mkdir -p /tmp/p62

# 背景持续洪水：50 连接 × 15s（与 battery list 场景同参）。
node "$AC" -c 50 -d 15 -j "$BASE/api/tournaments" >/tmp/p62/flood.json 2>/dev/null &
FLOOD=$!
sleep 2  # 让洪水先跑起来

for round in $(seq 1 "$ROUNDS"); do
  rm -f /tmp/p62/h* /tmp/p62/b*
  for i in $(seq 1 20); do
    curl -s -D "/tmp/p62/h$i" -o "/tmp/p62/b$i" --max-time 25 "$BASE/api/tournaments" &
  done
  wait
  found=""
  for i in $(seq 1 20); do
    code=$(head -1 "/tmp/p62/h$i" 2>/dev/null | awk '{print $2}')
    if [ "$code" = "503" ]; then found=$i; break; fi
  done
  if [ -n "$found" ]; then
    echo "=== 503 尸体: round $round #$found ==="
    cat "/tmp/p62/h$found"
    echo "=== body 前 800B ==="
    head -c 800 "/tmp/p62/b$found"; echo
    kill "$FLOOD" 2>/dev/null || true
    exit 0
  fi
  echo "round $round: 无 503"
done

echo "=== $ROUNDS 轮无 503——留分布 ==="
python3 - <<'PY'
import json
try:
    j = json.load(open('/tmp/p62/flood.json'))
    sd = j.get('statusCodeStats') or {}
    print('flood 分布:', {k: v['count'] for k, v in sd.items()})
except Exception as e:
    print('flood.json:', e)
PY
echo "curl 捕获分布:"
for i in $(seq 1 20); do
  head -1 "/tmp/p62/h$i" 2>/dev/null
done | awk '{print $2}' | sort | uniq -c
kill "$FLOOD" 2>/dev/null || true