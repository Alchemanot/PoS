# Builds pos_hub and pos_cloud on the local MySQL 8.4 from the generated db/mysql/*.sql, then the seed.
# Logs in as the local dev account pos_dev, whose login is in db/mysql/local.cnf. One-time setup, as an admin account:
#   & 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe' -u Sandar -p -e "source C:/Users/alcea/OneDrive/Desktop/pos/db/mysql/create_dev_user.sql"
# Run: powershell -ExecutionPolicy Bypass -File tools/load_db.ps1 [-Recreate] [-Suffix _test]
#   -Suffix _test builds pos_hub_test / pos_cloud_test for the integration tests instead.
param([switch]$Recreate, [string]$Suffix = '')
$ErrorActionPreference = 'Stop'

$mysql = 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe'
$sqlDir = (Resolve-Path (Join-Path $PSScriptRoot '..\db\mysql')).Path -replace '\\', '/'
$seed = "$sqlDir/seed.sql"
$cnf = "$sqlDir/local.cnf"
$targets = [ordered]@{ "pos_hub$Suffix" = '02_hub_only.sql'; "pos_cloud$Suffix" = '03_cloud_only.sql' }
$migrations = "$sqlDir/migrations"

function Invoke-Sql([string]$Sql, [string]$Db) {
    $dbArgs = if ($Db) { @('-D', $Db) } else { @() }
    $out = & $mysql "--defaults-extra-file=$cnf" --default-character-set=utf8mb4 -N -B @dbArgs -e $Sql
    if ($LASTEXITCODE -ne 0) { throw "mysql failed (exit $LASTEXITCODE)" }
    $out
}

try { Invoke-Sql 'SELECT 1' | Out-Null } catch {
    Write-Host "Cannot log in to MySQL as pos_dev ($cnf). Create the account once, as an admin MySQL user:"
    Write-Host "  & '$mysql' -u Sandar -p -e `"source $sqlDir/create_dev_user.sql`""
    exit 1
}

try {
    # Check both before touching either, so a refusal leaves everything as it was.
    foreach ($db in $targets.Keys) {
        $exists = Invoke-Sql "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$db'"
        if ([int]$exists -gt 0 -and -not $Recreate) {
            Write-Host "$db already exists; rerun with -Recreate to drop and rebuild"
            exit 1
        }
    }
    foreach ($db in $targets.Keys) {
        $scope = if ($db -like 'pos_hub*') { 'hub' } else { 'cloud' }
        $files = @("$sqlDir/01_core.sql", "$sqlDir/$($targets[$db])")
        Invoke-Sql "DROP DATABASE IF EXISTS $db; CREATE DATABASE $db CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci" | Out-Null
        # Seed: shared demo data, then the scope's own (seed.hub.sql holds the hub-only PIN roster).
        $sources = $files; foreach ($s in @($seed, "$sqlDir/seed.$scope.sql")) { if (Test-Path $s) { $sources += $s } }
        $load = "SET time_zone='+00:00'; " + (($sources | ForEach-Object { "source $_;" }) -join ' ')
        Invoke-Sql $load $db | Out-Null
        $expected = @(Select-String -Path $files -Pattern '^CREATE TABLE').Count
        $actual = [int](Invoke-Sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db'")
        Write-Host "${db}: $actual/$expected tables"
        if ($actual -ne $expected) { exit 1 }
        # The full scripts already contain every migration, so stamp them applied (same names and checksums as tools/migrate.js).
        $stamp = Get-ChildItem $migrations -Filter *.sql | Sort-Object Name | Where-Object {
            $_.Name -match '^(\d{4}_[\w-]+?)(?:\.(hub|cloud))?\.sql$' -and (-not $Matches[2] -or $Matches[2] -eq $scope)
        } | ForEach-Object {
            $version = $_.Name -replace '^(\d{4}_[\w-]+?)(?:\.(hub|cloud))?\.sql$', '$1'
            "('$version', '$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower())', UTC_TIMESTAMP(6))"
        }
        if ($stamp) { Invoke-Sql "INSERT INTO schema_migrations (version, checksum, applied_at) VALUES $($stamp -join ',')" $db | Out-Null }
        Write-Host "${db}: $(@($stamp).Count) migrations stamped"
    }
} catch {
    Write-Host "Load failed: $_"
    exit 1
}
