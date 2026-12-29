[CmdletBinding()]
param(
    [switch]$SelfTest,
    [switch]$SkipSelfTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-ChildVerdict([int]$ExitCode) {
    if ($ExitCode -eq 0) { return 'PASS' }
    if ($ExitCode -eq 2) { return 'CANNOT_VERIFY' }
    return 'FAIL'
}

function Throw-Gate([int]$Code, [string]$Message) {
    throw "COVEX_GATE|$Code|$Message"
}

function Require-Command([string]$Name) {
    $found = Get-Command $Name -ErrorAction SilentlyContinue
    if ($null -eq $found) {
        Throw-Gate 2 "required command '$Name' is unavailable"
    }
    return $found.Source
}

function Invoke-Stage {
    param(
        [string]$Name,
        [scriptblock]$Action,
        [int]$FailureCode = 1
    )
    Write-Host ""
    Write-Host "== $Name =="
    $script:StagesRun.Add($Name) | Out-Null
    $script:ExplicitStageExitCode = $null
    & $Action
    $rc = if ($null -ne $script:ExplicitStageExitCode) { $script:ExplicitStageExitCode } else { $LASTEXITCODE }
    if ($null -eq $rc) { $rc = 0 }
    if ($rc -ne 0) {
        $code = if ($rc -eq 2) { 2 } else { $FailureCode }
        $verdict = Get-ChildVerdict $code
        Throw-Gate $code "$Name returned $rc ($verdict)"
    }
    Write-Host "PASS  $Name"
}

if ($SelfTest) {
    $cases = @(
        @{ Code = 0; Want = 'PASS' },
        @{ Code = 1; Want = 'FAIL' },
        @{ Code = 2; Want = 'CANNOT_VERIFY' },
        @{ Code = 127; Want = 'FAIL' }
    )
    foreach ($case in $cases) {
        $got = Get-ChildVerdict $case.Code
        if ($got -ne $case.Want) {
            [Console]::Error.WriteLine("classification mutation failed: exit $($case.Code) became $got")
            exit 1
        }
    }
    Write-Host 'ci-full selftest PASS: exit 2 is never a pass, and failures stay failures'
    exit 0
}

$expectedStages = @(
    'docker engine reachable',
    'postgres 18 ready on port 5433',
    'backend cargo fmt release tree',
    'backend cargo build release locked',
    'backend cargo test release with real postgres',
    'backend cargo clippy release warnings denied',
    'backend cargo advisory audit',
    'frontend clean dependency install',
    'frontend dependency advisory audit',
    'covenant TUI release registration cross-check',
    'repository local gate'
)
$script:StagesRun = [System.Collections.Generic.List[string]]::new()
$script:ExplicitStageExitCode = $null
$containerName = "covex-ci-postgres-$PID"
$containerStarted = $false
$tuiList = $null
$releasePath = $null
$releaseBytes = $null
$releaseExisted = $false
$docker = $null
$finalCode = 0
$finalMessage = ''
$previousCargoTarget = $env:CARGO_TARGET_DIR
$previousGitCommit = $env:GIT_COMMIT

try {
    if (-not $SkipSelfTest) {
        $hostExe = Join-Path $PSHOME 'powershell.exe'
        if (-not (Test-Path -LiteralPath $hostExe)) {
            Throw-Gate 2 "PowerShell child executable is unavailable at $hostExe"
        }
        & $hostExe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath -SelfTest
        if ($LASTEXITCODE -ne 0) {
            Throw-Gate 1 'ci-full selftest did not pass'
        }
    }

    $git = Require-Command 'git'
    $docker = Require-Command 'docker'
    $cargo = Require-Command 'cargo'
    $npm = Require-Command 'npm'
    $node = Require-Command 'node'
    & $cargo audit --version *> $null
    if ($LASTEXITCODE -ne 0) {
        Throw-Gate 2 'cargo-audit is unavailable; install it before running the full gate'
    }

    $repo = (& $git rev-parse --show-toplevel 2>$null).Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($repo)) {
        Throw-Gate 2 'current directory is not a usable git worktree'
    }
    Set-Location $repo
    $beforeStatus = @(& $git status --porcelain=v1 --untracked-files=all)
    if ($LASTEXITCODE -ne 0) { Throw-Gate 2 'git status could not inspect the worktree' }
    if ($beforeStatus.Count -ne 0) {
        Throw-Gate 1 "the full gate requires a clean worktree; found: $($beforeStatus -join '; ')"
    }

    $releasePath = Join-Path $repo 'frontend/public/release.json'
    if (Test-Path -LiteralPath $releasePath) {
        $releaseExisted = $true
        $releaseBytes = [System.IO.File]::ReadAllBytes($releasePath)
    }
    # Keep temporary runner output outside the source inventory.
    $tuiPath = "backend/target/.covex-ci-tui-$PID.txt"
    $tuiList = Join-Path $repo $tuiPath

    $bashCandidates = @(
        @(
            (Join-Path $env:ProgramFiles 'Git/bin/bash.exe'),
            (Get-Command 'bash.exe' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
        ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) -and $_ -match '[\\/]Git[\\/].*bash\.exe$' }
    )
    if ($bashCandidates.Count -eq 0) {
        Throw-Gate 2 'Git Bash is unavailable; WSL bash is not accepted for the Windows gate'
    }
    $bash = $bashCandidates[0]

    Invoke-Stage 'docker engine reachable' -FailureCode 2 -Action {
        & $docker info --format '{{.ServerVersion}}'
    }

    Invoke-Stage 'postgres 18 ready on port 5433' -FailureCode 2 -Action {
        & $docker run --rm -d --name $containerName `
            -e POSTGRES_USER=covex_ci `
            -e POSTGRES_PASSWORD=covex_ci_local_only `
            -e POSTGRES_DB=postgres `
            -p '127.0.0.1:5433:5432' postgres:18
        if ($LASTEXITCODE -ne 0) { return }
        $script:containerStarted = $true
        $ready = $false
        for ($i = 0; $i -lt 60; $i++) {
            & $docker exec $containerName pg_isready -U covex_ci -d postgres *> $null
            if ($LASTEXITCODE -eq 0) { $ready = $true; break }
            Start-Sleep -Seconds 1
        }
        if (-not $ready) {
            & $docker logs $containerName
            $script:ExplicitStageExitCode = 2
        } else {
            $script:ExplicitStageExitCode = 0
        }
    }

    $env:DATABASE_URL = 'postgres://covex_ci:covex_ci_local_only@127.0.0.1:5433/postgres'
    $backend = Join-Path $repo 'backend'
    $env:CARGO_TARGET_DIR = Join-Path $backend 'target'
    $env:GIT_COMMIT = (& $git rev-parse HEAD).Trim()
    Invoke-Stage 'backend cargo fmt release tree' -Action {
        Push-Location $backend
        try { & $cargo fmt --all -- --check } finally { Pop-Location }
    }
    Invoke-Stage 'backend cargo build release locked' -Action {
        Push-Location $backend
        try { & $cargo build --release --locked } finally { Pop-Location }
    }
    Invoke-Stage 'backend cargo test release with real postgres' -Action {
        # The runner executes cargo test --release --locked and checks each
        # identity and every libtest summary before returning its exit code.
        & $node (Join-Path $repo 'scripts/critical-execution.mjs') backend
    }
    Invoke-Stage 'backend cargo clippy release warnings denied' -Action {
        Push-Location $backend
        try { & $cargo clippy --release --locked -- -D warnings } finally { Pop-Location }
    }
    Invoke-Stage 'backend cargo advisory audit' -Action {
        # The repository grader. A vulnerability fails the land. Unmaintained notices
        # from the node tree stay in the log and do not, which is the rule in
        # scripts/check-cargo-audit.sh. --deny warnings would fail the land on those
        # notices and hide nothing the script does not already print.
        & $bash -lc 'export PATH=/usr/bin:/mingw64/bin:$PATH; bash scripts/check-cargo-audit.sh'
    }

    $frontend = Join-Path $repo 'frontend'
    Invoke-Stage 'frontend clean dependency install' -FailureCode 2 -Action {
        Push-Location $frontend
        try { & $npm ci } finally { Pop-Location }
    }
    Invoke-Stage 'frontend dependency advisory audit' -Action {
        Push-Location $frontend
        try { & $npm audit --audit-level=high } finally { Pop-Location }
    }

    Invoke-Stage 'covenant TUI release registration cross-check' -Action {
        $listRc = 2
        Push-Location $backend
        try {
            # rustc writes notes such as "unused variable" to stderr. With
            # ErrorAction Stop, merging that stream (2>&1) turns the first note
            # into a terminating error before cargo's exit code can be read.
            $listPreference = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                # Tee-Object writes UTF-16 CRLF. The registration check matches ': test'
                # at end of line, so a CR or a wide encoding makes a real listing look empty.
                $listLines = @(& $cargo test --release --locked -p covex-backend --bin covex-backend -- --ignored --list 2>&1 | ForEach-Object { "$_".TrimEnd("`r") })
                $listRc = $LASTEXITCODE
                $utf8 = New-Object System.Text.UTF8Encoding $false
                [System.IO.File]::WriteAllText($tuiList, (($listLines -join "`n") + "`n"), $utf8)
            } finally {
                $ErrorActionPreference = $listPreference
            }
        } finally { Pop-Location }
        if ($listRc -ne 0) { $script:ExplicitStageExitCode = $listRc; return }
        if (-not (Test-Path -LiteralPath $tuiList) -or (Get-Item -LiteralPath $tuiList).Length -eq 0) {
            $script:ExplicitStageExitCode = 2
            return
        }
        $env:COVEX_TUI_CARGO_LIST_FILE = $tuiPath
        & $bash -lc 'export PATH=/usr/bin:/mingw64/bin:$PATH; bash scripts/check-covenant-tui-filters.selftest.sh && bash scripts/check-covenant-tui-filters.sh'
    }

    Invoke-Stage 'repository local gate' -Action {
        & $bash -lc 'export PATH=/usr/bin:/mingw64/bin:$PATH; bash scripts/ci-local.sh'
    }

    $missing = @($expectedStages | Where-Object { $_ -notin $script:StagesRun })
    $extra = @($script:StagesRun | Where-Object { $_ -notin $expectedStages })
    if ($missing.Count -ne 0 -or $extra.Count -ne 0) {
        Throw-Gate 1 "stage inventory changed; missing=[$($missing -join ', ')], extra=[$($extra -join ', ')]"
    }

    if ($null -ne $releaseBytes) {
        [System.IO.File]::WriteAllBytes($releasePath, $releaseBytes)
    } elseif (-not $releaseExisted -and (Test-Path -LiteralPath $releasePath)) {
        Remove-Item -LiteralPath $releasePath -Force
    }
    if ($tuiList -and (Test-Path -LiteralPath $tuiList)) { Remove-Item -LiteralPath $tuiList -Force }
    $afterStatus = @(& $git status --porcelain=v1 --untracked-files=all)
    if ($LASTEXITCODE -ne 0) { Throw-Gate 2 'git status could not verify the final worktree' }
    if ($afterStatus.Count -ne 0) {
        Throw-Gate 1 "the gate changed tracked or untracked source: $($afterStatus -join '; ')"
    }

    Write-Host ""
    Write-Host "CI-FULL: PASS - all $($expectedStages.Count) stages ran on a clean tree"
}
catch {
    $message = $_.Exception.Message
    if ($message -match '^COVEX_GATE\|([12])\|(.*)$') {
        $finalCode = [int]$Matches[1]
        $finalMessage = $Matches[2]
    } else {
        $finalCode = 2
        $finalMessage = "unexpected gate error: $message"
    }
}
finally {
    if ($containerStarted) {
        & $docker rm -f $containerName *> $null
    }
    if ($releasePath -and $null -ne $releaseBytes -and (Test-Path -LiteralPath (Split-Path $releasePath))) {
        [System.IO.File]::WriteAllBytes($releasePath, $releaseBytes)
    } elseif ($releasePath -and -not $releaseExisted -and (Test-Path -LiteralPath $releasePath)) {
        Remove-Item -LiteralPath $releasePath -Force
    }
    if ($tuiList -and (Test-Path -LiteralPath $tuiList)) {
        Remove-Item -LiteralPath $tuiList -Force
    }
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
    Remove-Item Env:COVEX_TUI_CARGO_LIST_FILE -ErrorAction SilentlyContinue
    if ($null -eq $previousCargoTarget) {
        Remove-Item Env:CARGO_TARGET_DIR -ErrorAction SilentlyContinue
    } else {
        $env:CARGO_TARGET_DIR = $previousCargoTarget
    }
    if ($null -eq $previousGitCommit) {
        Remove-Item Env:GIT_COMMIT -ErrorAction SilentlyContinue
    } else {
        $env:GIT_COMMIT = $previousGitCommit
    }
}

if ($finalCode -ne 0) {
    $label = if ($finalCode -eq 2) { 'CANNOT VERIFY' } else { 'FAIL' }
    [Console]::Error.WriteLine("CI-FULL: $label - $finalMessage")
}
exit $finalCode
