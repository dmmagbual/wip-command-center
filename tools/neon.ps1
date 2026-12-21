# Runs tools/run-sql.mjs against the WIP Command Center Neon database.
# The connection string is fetched by the Neon CLI (signed in with `npx neonctl auth`) and never printed.
#   .\tools\neon.ps1 neon\A.sql neon\B.sql
#   .\tools\neon.ps1 --query "select count(*) from work_orders"
param([Parameter(ValueFromRemainingArguments = $true)] $Args2)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$env:NODE_NO_WARNINGS = '1'
$env:DATABASE_URL = (npx -y neonctl@latest connection-string --project-id nameless-fog-15478979 --database-name neondb --role-name neondb_owner 2>$null | Select-Object -Last 1).Trim()
if (-not $env:DATABASE_URL -or -not $env:DATABASE_URL.StartsWith('postgres')) { Write-Output 'NO CONNECTION STRING - run: npx neonctl auth'; exit 2 }
try { node tools/run-sql.mjs @Args2 } finally { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
