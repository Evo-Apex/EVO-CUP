# 波K 正式服 e2e: 解 7 段数码管 SVG 验证码 -> 真打注册 -> 打穿日配额
# 判读: 成功数 == 10 => 真实IP记账+env 10 生效; == 5 => env 还是 5; == 0(首发即配额) => 共享 CF 边缘桶(旧代码)
param(
  [string]$Base = "https://www.apexcup.xyz/api",
  [int]$Rounds = 12,
  [string]$Prefix = "ktest"
)
$ErrorActionPreference = "Stop"
$base = $Base

# digitSegments 表(与 captcha.go 一致): mask -> digit
$segA = 1; $segB = 2; $segC = 4; $segD = 8; $segE = 16; $segF = 32; $segG = 64
$table = @{}
$table[($segA+$segB+$segC+$segD+$segE+$segF)] = 0
$table[($segB+$segC)] = 1
$table[($segA+$segB+$segD+$segE+$segG)] = 2
$table[($segA+$segB+$segC+$segD+$segG)] = 3
$table[($segB+$segC+$segF+$segG)] = 4
$table[($segA+$segC+$segD+$segF+$segG)] = 5
$table[($segA+$segC+$segD+$segE+$segF+$segG)] = 6
$table[($segA+$segB+$segC)] = 7
$table[($segA+$segB+$segC+$segD+$segE+$segF+$segG)] = 8
$table[($segA+$segB+$segC+$segD+$segF+$segG)] = 9

function Decode-Captcha([string]$svg) {
  $groups = [regex]::Matches($svg, '(?s)<g transform="[^"]*">(.*?)</g>')
  $code = ""
  foreach ($g in $groups) {
    $rects = [regex]::Matches($g.Groups[1].Value, '<rect x="(-?\d+)" y="(-?\d+)" width="(\d+)" height="(\d+)"') | ForEach-Object {
      [pscustomobject]@{ X = [int]$_.Groups[1].Value; Y = [int]$_.Groups[2].Value }
    } | Where-Object { $_.X -ne 0 -or $_.Y -ne 0 -or $true } | Select-Object -First 7
    if (-not $rects -or @($rects).Count -eq 0) { continue }
    $rects = @($rects)
    $mX = @($rects | Measure-Object -Property X -Minimum)
    $mY = @($rects | Measure-Object -Property Y -Minimum)
    $minX = [int]$mX[0].Minimum
    $minY = [int]$mY[0].Minimum
    $best = $null
    # 左列段 x=ox+6, 右列段 x=ox+18; 有左列 => minX=ox+6, 纯右列(1) => minX=ox+18
    foreach ($oxCand in @(($minX - 6), ($minX - 18))) {
      # 顶行段 y=oy+6; 首行是 F/B(无 A 的数字)时 oy 下移 => 两个候选
      foreach ($oyCand in @(($minY - 6), ($minY - 12))) {
        $mask = 0; $ok = $true
        $seen = @{}
        foreach ($r in $rects) {
          $relX = $r.X - $oxCand; $relY = $r.Y - $oyCand
          $key = "$relX/$relY"
          if ($seen.ContainsKey($key)) { continue }
          $seen[$key] = $true
          # 段坐标表(与 render.go drawGlyph 一致)
          $bit = switch ("$relX/$relY") {
            "6/6"  { $segA }
            "6/21" { $segG }
            "6/36" { $segD }
            "6/12" { $segF }
            "18/12" { $segB }
            "6/28" { $segE }
            "18/28" { $segC }
            default { $null }
          }
          if ($null -eq $bit) { $ok = $false; break }
          $mask = $mask -bor $bit
        }
        if ($ok -and $mask -ne 0 -and $table.ContainsKey($mask)) { $best = $table[$mask]; break }
      }
      if ($null -ne $best) { break }
    }
    if ($null -ne $best) { $code += $best }
  }
  return $code
}

$stamp = Get-Date -Format "HHmmss"
$results = @()
for ($i = 1; $i -le $Rounds; $i++) {
  $cap = Invoke-RestMethod -Uri "$base/auth/captcha" -TimeoutSec 20
  $svgB64 = $cap.data.image.Split(",")[1]
  $svg = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($svgB64))
  $code = Decode-Captcha $svg
  $name = "$Prefix$stamp$i"
  $body = @{ username = $name; email = "$name@apexnexus.local"; password = "Ktest#$stamp"; captchaId = $cap.data.id; captchaCode = $code } | ConvertTo-Json -Compress
  try {
    $r = Invoke-RestMethod -Uri "$base/auth/register" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 20
    $results += "#$i code=$code -> 201 OK"
    Write-Host "#$i decoded=$code -> 201 created"
  } catch {
    $sc = $_.Exception.Response.StatusCode.value__
    $sr = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    $txt = $sr.ReadToEnd()
    $msg = ""
    try { $msg = ($txt | ConvertFrom-Json).error.message } catch { $msg = $txt }
    $results += "#$i code=$code -> $sc $msg"
    Write-Host "#$i decoded=$code -> $sc : $msg"
    if ($msg -match "上限|quota|rate_limited|daily") { break }
  }
  Start-Sleep -Milliseconds 700
}
"---- summary ----"
$results