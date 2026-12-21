param(
  [string]$Base = "http://127.0.0.1:48880/api",
  [string]$AdminUid = "33f8f134-fc11-4a5a-bbbd-8a630ae201bc",
  [string]$EnvFile = "D:\ApexNexus\.env"
)

# 波 L 探针：赛事战队管理 · 报名审核全链路。
# 链路：开审核闸 → 要求补充(备注必填) → 队长重新提交 → 审核通过(占位) → 库内核对。
# JWT 铸法与波 K 相同：HS256 + .env 的 JWT_SECRET + iss=apexnexus。

$ErrorActionPreference = "Stop"

$secret = ($EnvFile | & { process {
  foreach ($line in [IO.File]::ReadAllLines($_)) {
    if ($line -match '^JWT_SECRET=(.+)$') { $Matches[1].Trim() }
  }
} })
if (-not $secret) { throw "JWT_SECRET not found in $EnvFile" }

function B64Url([byte[]]$bytes) {
  [Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

# 后台回包是 {"data": ...} 信封，先剥壳。
function Unwrap($resp) {
  if ($resp -and $resp.PSObject.Properties.Name -contains "data") { return $resp.data }
  return $resp
}

function New-Jwt([string]$uid, [string]$sec) {
  $header = B64Url ([Text.Encoding]::UTF8.GetBytes('{"alg":"HS256","typ":"JWT"}'))
  $iat = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $exp = $iat + 86400
  $payloadJson = '{"sub":"' + $uid + '","iss":"apexnexus","iat":' + $iat + ',"exp":' + $exp + ',"uid":"' + $uid + '"}'
  $payload = B64Url ([Text.Encoding]::UTF8.GetBytes($payloadJson))
  $hmac = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($sec))
  $sig = B64Url ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("$header.$payload")))
  "$header.$payload.$sig"
}

$admin = New-Jwt $AdminUid $secret
$adminHeaders = @{ Authorization = "Bearer $admin" }

function Show-Step([string]$name, [object]$obj) {
  Write-Host ("---- {0}" -f $name)
  Write-Host ($obj | ConvertTo-Json -Depth 6 -Compress)
}

# 1. 选一场赛事，开审核闸 + 开放报名。
$tours = Unwrap (Invoke-RestMethod -Uri "$Base/admin/tournaments" -Headers $adminHeaders -Method Get)
$list = if ($tours.items) { $tours.items } else { $tours }
$tour = $list | Where-Object { $_.status -eq "registering" } | Select-Object -First 1
if (-not $tour) { $tour = $list | Select-Object -First 1 }
Write-Host ("[1] 选定赛事 {0} ({1})" -f $tour.title, $tour.status)

$patchResp = Unwrap (Invoke-RestMethod -Uri "$Base/admin/tournaments/$($tour.id)" -Headers $adminHeaders -Method Patch -ContentType "application/json" -Body (@{ reviewRequired = $true; status = "registering" } | ConvertTo-Json))
# 列表接口有服务端缓存，闸后状态直接读 PATCH 回包的视图，不读列表。
$after = $patchResp
Write-Host ("[2] 闸后 reviewRequired={0} status={1}" -f $after.reviewRequired, $after.status)

# 3. 本场报名行。
$regs = Unwrap (Invoke-RestMethod -Uri "$Base/admin/registrations?tournamentId=$($tour.id)" -Headers $adminHeaders -Method Get)
$rlist = if ($regs.items) { $regs.items } else { $regs }
Write-Host ("[3] 报名行 {0} 条" -f @($rlist).Count)
# 重提交要过人数闸（队里 ≥3 人），优先挑一支满员的队做链路样本。
$row = $null
foreach ($cand in @($rlist)) {
  if (-not $cand.team) { continue }
  $n = (& docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("select count(*) from team_members where team_id = '" + $cand.team.id + "'")).Trim()
  if ([int]$n -ge 3) { $row = $cand; break }
}
if (-not $row) { $row = $rlist | Select-Object -First 1 }
if (-not $row) { Write-Host "[!] 没有报名行，链路只能验到闸为止"; exit 0 }
Write-Host ("    首行 team={0} status={1} reviewStatus={2}" -f $row.team.name, $row.status, $row.reviewStatus)

# 重提交要过人数闸：给这支队补两个队员（本地演示库，塞满 3 人）。
$teamId = $row.team.id
# 用户全局只属一队（idx_team_members_user_unique），种子只挑无队用户。
$seed = (& docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("select id from users where id <> all(select user_id from team_members) order by username limit 2"))
foreach ($seedLine in ($seed -split "`n")) {
  $seedUid = $seedLine.Trim()
  if (-not $seedUid) { continue }
  $null = & docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("insert into team_members (id, team_id, user_id, role, joined_at) values (gen_random_uuid(), '" + $teamId + "', '" + $seedUid + "', 'member', now()) on conflict (user_id) do nothing")
}
$memCount = (& docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("select count(*) from team_members where team_id = '" + $teamId + "'")).Trim()
Write-Host ("[3b] 补员后队伍 {0} 人" -f $memCount)

# 4. 要求补充：空备注应 400，带备注应 200 info_requested。
try {
  $null = Invoke-RestMethod -Uri "$Base/admin/registrations/$($row.id)/actions" -Headers $adminHeaders -Method Post -ContentType "application/json" -Body (@{ action = "review-request-info"; note = "" } | ConvertTo-Json)
  Write-Host "[4a] 空备注要求补充：竟然 200（预期 400）"
} catch {
  Write-Host ("[4a] 空备注要求补充：{0}" -f $_.Exception.Response.StatusCode.value__)
}
$info = Unwrap (Invoke-RestMethod -Uri "$Base/admin/registrations/$($row.id)/actions" -Headers $adminHeaders -Method Post -ContentType "application/json" -Body (@{ action = "review-request-info"; note = "probe：补一张带 ID 的段位截图" } | ConvertTo-Json))
Write-Host ("[4b] 要求补充 → reviewStatus={0} note={1}" -f $info.reviewStatus, $info.reviewNote)

# 5. 队长重新提交：铸队长 token，POST register 同队。
$teamId = $row.team.id
# 队伍赛组审核闸在报名链上游：本地演示队没审过，探针先放行（只动这一支）。
$null = & docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("update teams set verify_status = 'approved' where id = '" + $teamId + "'")
$captainRow = (& docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("select captain_id from teams where id = '" + $teamId + "'"))
$captainUid = $captainRow.Trim()
Write-Host ("[5] 队长 uid={0}" -f $captainUid)
$capHeaders = @{ Authorization = "Bearer $(New-Jwt $captainUid $secret)" }
$memberIds = @(
  ((& docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("select user_id from team_members where team_id = '" + $teamId + "' order by joined_at limit 3")) -split "`n" |
    ForEach-Object { $_.Trim() } | Where-Object { $_ })
)
$resubBody = @{
  teamId                = $teamId
  contactQq             = "2242678244"
  lastRankScreenshotUrl = "https://picsum.photos/seed/wavel/480/360"
  playerIds             = $memberIds
} | ConvertTo-Json
$resub = Unwrap (Invoke-RestMethod -Uri "$Base/tournaments/$($tour.id)/register" -Headers $capHeaders -Method Post -ContentType "application/json" -Body $resubBody)
Write-Host ("[5b] 重新提交 → status={0} reviewStatus={1}" -f $resub.status, $resub.reviewStatus)

# 6. 审核通过：占位判位。
$ok = Unwrap (Invoke-RestMethod -Uri "$Base/admin/registrations/$($row.id)/actions" -Headers $adminHeaders -Method Post -ContentType "application/json" -Body (@{ action = "review-approve"; note = "probe 通过" } | ConvertTo-Json))
Write-Host ("[6] 审核通过 → status={0} reviewStatus={1} waitlistPos={2}" -f $ok.status, $ok.reviewStatus, $ok.waitlistPos)

# 7. 库内核对。
$db = & docker exec apexnexus-postgres psql -U apex -d apexnexus -t -A -c ("select status, review_status, review_note from registrations where id = '" + $row.id + "'")
Write-Host ("[7] psql → {0}" -f $db)

# 8. 材料源（波 L2）：列表行应摊平 rosterVerifications，每人两张验证截图 + 缺项。
$regs2 = Unwrap (Invoke-RestMethod -Uri "$Base/admin/registrations?tournamentId=$($tour.id)" -Headers $adminHeaders -Method Get)
$r2 = if ($regs2.items) { $regs2.items } else { $regs2 }
$target = $r2 | Where-Object { $_.id -eq $row.id } | Select-Object -First 1
$briefs = @($target.rosterVerifications)
Write-Host ("[8] rosterVerifications {0} 条" -f $briefs.Count)
foreach ($b in ($briefs | Select-Object -First 3)) {
  Write-Host ("    {0} shots={1}/{2} verify={3} missing={4}" -f $b.nickname, ([bool]$b.rankScreenshotUrl), ([bool]$b.historyRankScreenshotUrl), $b.verifyStatus, (@($b.missingFields).Count))
}
Write-Host "[done] 波 L 探针结束"