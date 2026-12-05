# =============================================================================
#  Deployment verification (OPS-01 / Issue #15)
#
#  Verifies the deployment plan end-to-end on a clean environment:
#    1) check prerequisites (Java / Maven / MySQL / curl)
#    2) initialize the database (schema.sql + seed.sql)
#    3) build the backend jar
#    4) start the backend
#    5) run the core loop (login -> account -> trip -> idempotent replay -> reconcile)
#    6) print a PASS/FAIL summary and set the exit code
#
#  Usage:
#    .\deploy\verify-deployment.ps1 -DbName gts_ops -Port 18090 -InitDb -Start -RecreateDb
#    .\deploy\verify-deployment.ps1 -BaseUrl http://127.0.0.1:8080/api   # test a running backend
# =============================================================================
param(
    [string]$DbName   = "gts",
    [int]$Port        = 8080,
    [string]$DbPassword = $env:GTS_DB_PASSWORD,
    [string]$BaseUrl  = "",
    [switch]$InitDb,
    [switch]$Start,
    [switch]$RecreateDb,
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$Repo       = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$BackendDir = Join-Path $Repo "gts-backend"
$Jar        = Join-Path $BackendDir "target\gts-backend-1.0.0.jar"
$SchemaSql  = Join-Path $Repo "db\schema.sql"
$SeedSql    = Join-Path $Repo "db\seed.sql"
$LogPath    = Join-Path $PSScriptRoot "verify-backend.log"

# --- locate tools (env / PATH only; no machine-specific defaults) ---------
if ($env:JAVA_HOME) {
    $Java = Join-Path $env:JAVA_HOME "bin\java.exe"
} elseif (Get-Command java.exe -ErrorAction SilentlyContinue) {
    $Java = (Get-Command java.exe).Source
} else { $Java = "" }

$Mvn   = if (Get-Command mvn.cmd -ErrorAction SilentlyContinue) { (Get-Command mvn.cmd).Source } else { "" }
$Mysql = if ($env:GTS_MYSQL) { $env:GTS_MYSQL } elseif (Get-Command mysql.exe -ErrorAction SilentlyContinue) { (Get-Command mysql.exe).Source } else { "" }

$checks = @()
$script:BackendProc = $null

function Add-Check([string]$name, [bool]$ok, [string]$detail = "") {
    $script:checks += [pscustomobject]@{ Name = $name; OK = $ok; Detail = $detail }
    Write-Output ("  [{0}] {1}{2}" -f ($(if ($ok) {"PASS"} else {"FAIL"})), $name, $(if ($detail) { " -> " + $detail } else { "" }))
}

# --- HTTP via Invoke-WebRequest (PowerShell 5.1 safe) ----------------------
function Call-Api {
    param([string]$Method="GET", [string]$Path, [hashtable]$Body, [string]$Token, [string]$Key)
    $url = $BaseUrl.TrimEnd('/') + $Path
    $headers = @{}
    if ($Token) { $headers["Authorization"] = "Bearer $Token" }
    if ($Key)   { $headers["Idempotency-Key"] = $Key }
    $jsonBody = $null
    if ($Body)  { $jsonBody = $Body | ConvertTo-Json -Compress }
    $result = @{ Code = -1; Data = $null; Message = "" }
    try {
        $params = @{ Uri = $url; Method = $Method; UseBasicParsing = $true; Headers = $headers; ContentType = "application/json"; TimeoutSec = 30 }
        if ($jsonBody) { $params["Body"] = $jsonBody }
        $resp = Invoke-WebRequest @params
        $j = $resp.Content | ConvertFrom-Json
        $result.Code = $j.code; $result.Data = $j.data; $result.Message = $j.message
    } catch {
        $ex = $_.Exception
        if ($ex.Response) {
            $reader = New-Object System.IO.StreamReader($ex.Response.GetResponseStream())
            $content = $reader.ReadToEnd()
            try { $j = $content | ConvertFrom-Json; $result.Code = $j.code; $result.Message = $j.message; $result.Data = $j.data }
            catch { $result.Code = -1; $result.Message = $content }
        } else {
            $result.Message = $ex.Message
        }
    }
    return $result
}

# --- MySQL helpers (all via cmd /c to avoid native-stderr quirks) ----------
function Invoke-MysqlFile([string]$file, [string]$db = "") {
    $dbArg = if ($db) { $db } else { "" }
    $cmd = '"{0}" -h127.0.0.1 -P3306 -uroot -p{1} --default-character-set=utf8mb4 {2} < "{3}" 2>&1' -f $Mysql, $DbPassword, $dbArg, $file
    $null = cmd /c $cmd
    return $LASTEXITCODE
}
function Invoke-MysqlQuery([string]$sql, [string]$db = "mysql") {
    $cmd = '"{0}" -h127.0.0.1 -P3306 -uroot -p{1} --default-character-set=utf8mb4 -N -B {2} -e "{3}" 2>&1' -f $Mysql, $DbPassword, $db, $sql
    $out = cmd /c $cmd
    return $out
}
function Invoke-MysqlRaw([string]$sql) {
    $cmd = '"{0}" -h127.0.0.1 -P3306 -uroot -p{1} --default-character-set=utf8mb4 -e "{2}" 2>&1' -f $Mysql, $DbPassword, $sql
    $null = cmd /c $cmd
    return $LASTEXITCODE
}

# ------------------------------------------------------------------ 1. prerequisites
Write-Output "== 1. prerequisites =="
Add-Check "Java available" ([bool]$Java -and (Test-Path $Java)) ($(if ($Java) { $Java } else { "not found: set JAVA_HOME or add java.exe to PATH" }))
Add-Check "MySQL client available" ([bool]$Mysql -and (Test-Path $Mysql)) ($(if ($Mysql) { $Mysql } else { "not found: set GTS_MYSQL or add mysql.exe to PATH" }))
if ($Start) { Add-Check "Maven available" ([bool]$Mvn -and (Test-Path $Mvn)) ($Mvn) }
if (Test-Path $Mysql) {
    $v = Invoke-MysqlQuery "SELECT VERSION()"
    Add-Check "MySQL server reachable" ([bool]($v -match "8\.")) (($v -join " ").Trim())
}

# ------------------------------------------------------------------ 2. init db
if ($InitDb) {
    Write-Output "== 2. initialize database ($DbName) =="
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $schemaText = [System.IO.File]::ReadAllText($SchemaSql)
    $seedText   = [System.IO.File]::ReadAllText($SeedSql)
    if ($DbName -ne "gts") {
        $schemaText = $schemaText.Replace("CREATE DATABASE IF NOT EXISTS gts", "CREATE DATABASE IF NOT EXISTS $DbName").Replace("USE gts;", "USE $DbName;")
        $seedText   = $seedText.Replace("USE gts;", "USE $DbName;")
    }
    $tmpSchema = Join-Path $env:TEMP "gts-schema-$DbName.sql"
    $tmpSeed   = Join-Path $env:TEMP "gts-seed-$DbName.sql"
    [System.IO.File]::WriteAllText($tmpSchema, $schemaText, $utf8)
    [System.IO.File]::WriteAllText($tmpSeed, $seedText, $utf8)

    if ($RecreateDb) {
        $null = Invoke-MysqlRaw "DROP DATABASE IF EXISTS ``$DbName``;"
    }
    $rc1 = Invoke-MysqlFile $tmpSchema
    Add-Check "schema.sql applied" ($rc1 -eq 0)
    $rc2 = Invoke-MysqlFile $tmpSeed $DbName
    Add-Check "seed.sql applied" ($rc2 -eq 0)
    $ver = Invoke-MysqlQuery "SELECT GROUP_CONCAT(version ORDER BY version) FROM t_schema_version" $DbName
    Add-Check "schema version V1-V4" ([bool]($ver -match "V1.*V2.*V3.*V4")) (($ver -join " ").Trim())
    Remove-Item $tmpSchema, $tmpSeed -ErrorAction SilentlyContinue
}

# ------------------------------------------------------------------ 3. build
if ($Start) {
    Write-Output "== 3. build backend =="
    if ((Test-Path $Jar) -and $SkipBuild) {
        Add-Check "jar present (build skipped)" $true ($Jar)
    } else {
        $env:JAVA_HOME = Split-Path (Split-Path $Java)
        Push-Location $BackendDir
        try {
            # 用 cmd 重定向收集 mvn 输出：避免 PS 5.1 把原生 stderr 当终止性错误
            $mvnLog = Join-Path $PSScriptRoot "verify-build.log"
            $cmd = '"{0}" -B -Dmaven.wagon.rto=60000 -DskipTests package > "{1}" 2>&1' -f $Mvn, $mvnLog
            $null = cmd /c $cmd
            $buildRc = $LASTEXITCODE
            $jarSha = if (Test-Path $Jar) { (Get-FileHash $Jar -Algorithm SHA256).Hash.ToLower() } else { "" }
            Add-Check "mvn package ok" (($buildRc -eq 0) -and (Test-Path $Jar)) ("rc=$buildRc jar_sha256=$jarSha log=verify-build.log")
        } finally { Pop-Location }
    }
}

# ------------------------------------------------------------------ 4. start
if ($Start) {
    Write-Output "== 4. start backend (port $Port, db $DbName) =="
    if (-not $BaseUrl) { $BaseUrl = "http://127.0.0.1:$Port/api" }
    $env:GTS_DB_PASSWORD = $DbPassword
    $url = "jdbc:mysql://127.0.0.1:3306/$DbName`?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai&characterEncoding=utf8"
    $argList = @("-jar", $Jar, "--server.port=$Port", "--spring.datasource.url=$url")
    $script:BackendProc = Start-Process -FilePath $Java -ArgumentList $argList -PassThru -WindowStyle Hidden -RedirectStandardOutput $LogPath -RedirectStandardError "$LogPath.err"
    $ready = $false
    for ($i = 0; $i -lt 90; $i++) {
        Start-Sleep -Seconds 1
        try {
            $r = Call-Api -Method POST -Path "/auth/login" -Body @{ account = "13800138000"; password = "123456" }
            if ($r.Code -eq 0) { $ready = $true; break }
        } catch {}
    }
    Add-Check "backend started and login ok" $ready ("pid=" + $script:BackendProc.Id)
}

# ------------------------------------------------------------------ 5. core loop
if ($BaseUrl) {
    Write-Output "== 5. core loop ($BaseUrl) =="
    $login = Call-Api -Method POST -Path "/auth/login" -Body @{ account = "13800138000"; password = "123456" }
    Add-Check "user login" ($login.Code -eq 0) ("user=" + $login.Data.user.id)
    $tok = $login.Data.token

    $a1 = Call-Api -Method GET -Path "/points/account" -Token $tok
    Add-Check "query account" ($a1.Code -eq 0) ("balance=" + $a1.Data.balance)

    $cid = "ops-verify-" + (Get-Date -Format "yyyyMMddHHmmssfff")
    $tripBody = @{ clientTripId = $cid; mode = "BUS"; distanceKm = 10; startTime = (Get-Date).AddMinutes(-40).ToString("yyyy-MM-ddTHH:mm:ss.000"); endTime = (Get-Date).AddMinutes(-20).ToString("yyyy-MM-ddTHH:mm:ss.000"); startPlace = "verify-start"; endPlace = "verify-end" }
    $t1 = Call-Api -Method POST -Path "/trips" -Body $tripBody -Token $tok -Key $cid
    Add-Check "report trip 10km" ($t1.Code -eq 0) ("tripId=" + $t1.Data.tripId)

    $a2 = Call-Api -Method GET -Path "/points/account" -Token $tok
    Add-Check "points +15" ($a2.Code -eq 0 -and (($a2.Data.balance - $a1.Data.balance) -eq 15)) ("balance " + $a1.Data.balance + "->" + $a2.Data.balance)

    $t2 = Call-Api -Method POST -Path "/trips" -Body $tripBody -Token $tok -Key $cid
    Add-Check "idempotent replay returns same trip" ($t2.Code -eq 0 -and ($t2.Data.tripId -eq $t1.Data.tripId)) ($t2.Data.tripId)

    $admin = Call-Api -Method POST -Path "/auth/login" -Body @{ account = "admin"; password = "123456" }
    Add-Check "admin login" ($admin.Code -eq 0)
    $rec = Call-Api -Method GET -Path "/admin/reconciliation" -Token $admin.Data.token
    Add-Check "reconciliation clean" ($rec.Code -eq 0 -and (@($rec.Data.items).Count -eq 0)) ("items=" + @($rec.Data.items).Count)
    $dash = Call-Api -Method GET -Path "/admin/dashboard" -Token $admin.Data.token
    Add-Check "admin dashboard reachable" ($dash.Code -eq 0 -and $null -ne $dash.Data.userCount) ("userCount=" + $dash.Data.userCount)
}

# ------------------------------------------------------------------ summary
$passed = @($script:checks | Where-Object { $_.OK }).Count
$failed = @($script:checks | Where-Object { -not $_.OK }).Count
Write-Output ""
Write-Output ("===== deployment verification: PASS {0} / FAIL {1} =====" -f $passed, $failed)
if ($failed -gt 0) { exit 1 } else { exit 0 }
