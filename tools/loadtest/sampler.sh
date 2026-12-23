#!/usr/bin/env bash
# 资源采样器：每 2s 把 4 个容器的 CPU%/Mem 写进 stats.csv
# 用法: bash sampler.sh [持续秒数]
set -u
cd /d/ApexNexus/.tmp/loadtest
OUT=stats.csv
DUR=${1:-1200}
echo "ts,container,cpu_pct,mem_raw" > "$OUT"
END=$((SECONDS + DUR))
while [ $SECONDS -lt $END ]; do
  TS=$(date +%s)
  docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' \
    apexnexus-perf apexnexus-postgres apexnexus-redis apexnexus-web 2>/dev/null \
    | while IFS='|' read -r n c m; do
        c=${c%\%}
        echo "$TS,$n,$c,$m" >> "$OUT"
      done
  sleep 2
done