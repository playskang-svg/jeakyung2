# Supabase -> 로컬 SQL/파일 추출(읽기 전용). Supabase 와 Cloudflare 에는 아무것도 쓰지 않는다.
# 사용: SUPABASE_SERVICE_ROLE_KEY 를 설정한 PowerShell 창에서  .\scripts\migrate\run-all.ps1
# 순서가 중요하다: identity -> boards -> approval -> portal -> chat.
$ErrorActionPreference = 'Stop'
if (-not $env:SUPABASE_SERVICE_ROLE_KEY) { throw 'SUPABASE_SERVICE_ROLE_KEY 가 설정되지 않았습니다.' }
if (-not $env:SUPABASE_URL) { $env:SUPABASE_URL = 'https://vzswlvumcdxnryrfwkkl.supabase.co' }
Set-Location (Split-Path (Split-Path $PSScriptRoot))

$steps = @(
  @('identity', '--download-photos'),
  @('boards',   '--download-files'),
  @('approval', '--download-files'),
  @('portal',   '--download-media'),
  @('chat',     '')
)
foreach ($s in $steps) {
  Write-Host "=== $($s[0]) ===" -ForegroundColor Cyan
  if ($s[1]) { node "scripts/migrate/$($s[0]).mjs" $s[1] } else { node "scripts/migrate/$($s[0]).mjs" }
  if ($LASTEXITCODE -ne 0) { throw "$($s[0]) 이관 추출 실패 (종료 코드 $LASTEXITCODE)" }
}
Write-Host '완료. 결과: .wrangler\migrate-out\*.sql, *.r2.json (키는 어디에도 저장하지 않았습니다.)' -ForegroundColor Green
Get-ChildItem .wrangler\migrate-out | Select-Object Name, Length
