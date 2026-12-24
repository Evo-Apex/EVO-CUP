#!/usr/bin/env bash
# 波 P52 真机冒烟：建赛 → 收藏 → 发布 → 收藏者收通知
set -u
API=http://127.0.0.1:48880/api

login() {
  for i in 1 2 3; do
    T=$(curl -s -X POST "$API/auth/login" -H "Content-Type: application/json" -d "{\"login\":\"$1\",\"password\":\"$2\"}" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('data',{}).get('token',''))" 2>/dev/null)
    [ -n "$T" ] && echo "$T" && return 0
    sleep 2
  done
  return 1
}

ADMIN=$(login referee apexnexus2026) || { echo "ADMIN 登录失败"; exit 1; }

# 现建粉丝用户（套件清残会删 e2e_*）
docker exec apexnexus-postgres psql -U apex -d apexnexus -t -c "DELETE FROM users WHERE username='p52_fan';" >/dev/null 2>&1
CU=$(curl -s -X POST "$API/admin/users" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"username":"p52_fan","password":"apexnexus2026","role":"player","email":"p52_fan@test.local"}')
echo "CREATE-USER: ${CU:0:120}"
FAN=$(login p52_fan apexnexus2026) || { echo "FAN 登录失败"; exit 1; }
echo "tokens ok"

ST=$(date -u -d "+3 days" +%Y-%m-%dT12:00:00Z)
RESP=$(curl -s -X POST "$API/organizer/tournaments" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d "{\"title\":\"E2E 触达杯 P52\",\"startsAt\":\"$ST\",\"description\":\"收藏触达验证\"}")
TID=$(echo "$RESP" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('data',{}).get('id') or d.get('data',{}).get('tournament',{}).get('id',''))" 2>/dev/null)
[ -z "$TID" ] && { echo "CREATE RESP: ${RESP:0:300}"; exit 1; }
echo "TID=$TID"

curl -s -X PUT "$API/tournaments/$TID/favorite" -H "Authorization: Bearer $FAN" -H "Content-Type: application/json" -d '{"favorited":true}' -o /dev/null -w "fav http=%{http_code}\n"

PUB=$(curl -s -X PATCH "$API/organizer/tournaments/$TID" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"status":"registering"}')
echo "PUB: ${PUB:0:160}"

sleep 1
NOTIF=$(curl -s "$API/notifications?limit=10" -H "Authorization: Bearer $FAN" | python3 -c "
import json,sys
d=json.load(sys.stdin)
items=d.get('data',{}).get('items',[])
hits=[n for n in items if n.get('type')=='favorite_published']
print(json.dumps(hits[:2], ensure_ascii=False)[:400] if hits else 'NO HIT')
")
echo "NOTIF: $NOTIF"

# 清理
curl -s -X DELETE "$API/admin/tournaments/$TID" -H "Authorization: Bearer $ADMIN" -o /dev/null -w "cleanup http=%{http_code}\n" 2>/dev/null || true
docker exec apexnexus-postgres psql -U apex -d apexnexus -t -c "DELETE FROM tournament_favorites WHERE tournament_id='$TID'; DELETE FROM tournaments WHERE title='E2E 触达杯 P52'; DELETE FROM notifications WHERE type='favorite_published' AND link LIKE '%$TID%';" 2>/dev/null | head -3
echo "SMOKE-DONE"