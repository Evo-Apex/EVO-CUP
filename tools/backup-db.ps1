<#
.SYNOPSIS
  ApexNexus 整库物理备份（波 P12 · 第 4 条）。

.DESCRIPTION
  后台 JSON 备份（/api/admin/backup）是「能看能改能贴回来」的运营层；
  这一层是「整库一把梭」的兜底层：pg_dump -Fc 自定义格式，覆盖库里
  **所有**表——包括 JSON 备份没纳入的 hall_posts、chat_messages、
  team_invites、lft_posts、analytics_events 等等，以后加新表也自动覆盖，
  不用回来改 backup.go 的白名单。

  二进制安全：pg_dump 在容器里落 /tmp 文件，再 docker cp 出来——
  不走 PowerShell 管道（管道会按文本解码，-Fc 二进制直接废掉）。

  保留策略：默认留最近 14 份，多的从最老开始删。

.PARAMETER Container  postgres 容器名（本地默认 apexnexus-postgres；生产同 compose 同名）
.PARAMETER DbUser      数据库用户（默认 apex）
.PARAMETER DbName      库名（默认 apexnexus）
.PARAMETER OutDir      输出目录（默认 <repo>\backups）
.PARAMETER Keep         保留份数（默认 14）

.EXAMPLE
  pwsh -File D:\ApexNexus\tools\backup-db.ps1
  # 生产（root@yt）：
  pwsh -File /www/wwwroot/ApexNexus/tools/backup-db.ps1 -Keep 30

.NOTES
  恢复见 tools\restore-db.ps1。
  建议再配一个计划任务每天跑一次（与后台 backupDaily 的 JSON 层互补）。
#>
[CmdletBinding()]
param(
  [string] $Container = "apexnexus-postgres",
  [string] $DbUser    = "apex",
  [string] $DbName    = "apexnexus",
  [string] $OutDir    = (Join-Path (Split-Path -Parent $PSScriptRoot) "backups"),
  [int]    $Keep      = 14
)

$ErrorActionPreference = "Stop"

# 容器活着吗
$running = docker ps --filter "name=^$Container$" --format "{{.Names}}"
if (-not $running) {
  throw "容器 $Container 不在运行。docker ps 看一眼名字对不对。"
}

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

$stamp   = Get-Date -Format "yyyyMMdd-HHmmss"
$inTmp   = "/tmp/apexnexus-$stamp.dump"
$outFile = Join-Path $OutDir "apexnexus-$stamp.dump"

Write-Host "[1/3] pg_dump -Fc -> $Container`:$inTmp"
docker exec $Container pg_dump -U $DbUser -d $DbName -Fc -f $inTmp
if ($LASTEXITCODE -ne 0) { throw "pg_dump 失败（exit $LASTEXITCODE）" }

Write-Host "[2/3] docker cp -> $outFile"
docker cp "${Container}:$inTmp" $outFile
if ($LASTEXITCODE -ne 0) { throw "docker cp 失败（exit $LASTEXITCODE）" }
docker exec $Container rm -f $inTmp

$sizeMB = [math]::Round((Get-Item $outFile).Length / 1MB, 2)
Write-Host "[3/3] 落盘 $sizeMB MB"

# 保留策略：按文件名（含时间戳）排序，老的删掉
$all = Get-ChildItem (Join-Path $OutDir "apexnexus-*.dump") | Sort-Object Name -Descending
if ($all.Count -gt $Keep) {
  $all | Select-Object -Skip $Keep | ForEach-Object {
    Write-Host "  清理旧份：$($_.Name)"
    Remove-Item $_.FullName -Force
  }
}
Write-Host "完成：$outFile（保留最近 $Keep 份）"