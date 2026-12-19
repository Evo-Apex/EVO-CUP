<#
.SYNOPSIS
  ApexNexus 整库物理恢复（backup-db.ps1 的逆操作）。

.DESCRIPTION
  把 .dump 文件 docker cp 回容器，pg_restore --clean --if-exists --no-owner
  整库覆盖。**这是 destructive 操作**：线上库里备份之后新增的数据会被
  旧数据顶掉（--clean 先 DROP 再重建）。跑之前想清楚：
    1. 是不是真要整库回滚？只回某几张表的话优先用后台 JSON 恢复；
    2. 回滚前再打一份「当前库」的 dump 留底（脚本不会替你做这件事）。

.PARAMETER Container  postgres 容器名（默认 apexnexus-postgres）
.PARAMETER DbUser      数据库用户（默认 apex）
.PARAMETER DbName      库名（默认 apexnexus）
.PARAMETER Dump        要恢复的 .dump 文件路径
.PARAMETER Force        跳过确认提示

.EXAMPLE
  pwsh -File D:\ApexNexus\tools\restore-db.ps1 -Dump D:\ApexNexus\backups\apexnexus-20261219-210000.dump
#>
[CmdletBinding()]
param(
  [string] $Container = "apexnexus-postgres",
  [string] $DbUser    = "apex",
  [string] $DbName    = "apexnexus",
  [string] $Dump      = "",
  [switch] $Force
)

$ErrorActionPreference = "Stop"

if (-not $Dump -or -not (Test-Path $Dump)) {
  $backups = Join-Path (Split-Path -Parent $PSScriptRoot) "backups"
  $latest = Get-ChildItem (Join-Path $backups "apexnexus-*.dump") -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -First 1
  if (-not $latest) { throw "没给 -Dump 且 $backups 里没有 .dump 文件。" }
  $Dump = $latest.FullName
}

Write-Host "将恢复：$Dump"
Write-Host "目标库：$Container / $DbName"
if (-not $Force) {
  $answer = Read-Host "整库覆盖恢复？输入 yes 确认"
  if ($answer -ne "yes") { throw "已取消。" }
}

$running = docker ps --filter "name=^$Container$" --format "{{.Names}}"
if (-not $running) { throw "容器 $Container 不在运行。" }

$inTmp = "/tmp/apexnexus-restore.dump"
Write-Host "[1/2] docker cp -> $Container`:$inTmp"
docker cp $Dump "${Container}:$inTmp"
if ($LASTEXITCODE -ne 0) { throw "docker cp 失败（exit $LASTEXITCODE）" }

Write-Host "[2/2] pg_restore --clean --if-exists"
docker exec $Container pg_restore -U $DbUser -d $DbName --clean --if-exists --no-owner $inTmp
$rc = $LASTEXITCODE
docker exec $Container rm -f $inTmp
# pg_restore 对「DROP 时对象本来就不存在」会报非零，只要没有致命错误就行；
# 真失败时上面 stderr 会有 restore error 字样。
if ($rc -ne 0) {
  Write-Host "pg_restore exit=$rc（--clean 模式下对象不存在会报这个，看上面输出有没有 restore error）"
} else {
  Write-Host "恢复完成。"
}