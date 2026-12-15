[CmdletBinding()]
param(
    [string]$Branch,
    [string]$Remote = 'origin',
    [switch]$DryRun,
    [switch]$SelfTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$requiredName = 'CovexStudio'
$requiredEmail = '307423056+CovexStudio@users.noreply.github.com'

function Test-ExactIdentity([string]$Name, [string]$Email) {
    return $Name -ceq $requiredName -and $Email -ceq $requiredEmail
}

function Test-ExactObjectId([string]$Actual, [string]$Expected) {
    return -not [string]::IsNullOrWhiteSpace($Actual) -and $Actual -ceq $Expected
}

function Get-RefLeaseArgument([string]$Ref, [string]$Expected) {
    if ($Ref -notmatch '^refs/heads/.+$' -or $Ref -match '[\r\n]') {
        Fail 2 "cannot form a lease for invalid branch ref '$Ref'"
    }
    if ($Expected -notmatch '^[0-9a-f]{40}([0-9a-f]{24})?$') {
        Fail 2 "cannot form a lease from invalid object id '$Expected'"
    }
    return "--force-with-lease=${Ref}:$Expected"
}

function Fail([int]$Code, [string]$Message) {
    throw "COVEX_LAND|$Code|$Message"
}

function Run-Git {
    param(
        [string[]]$Arguments,
        [string]$WorkingDirectory,
        [int]$FailureCode = 1
    )
    Push-Location $WorkingDirectory
    try {
        & git @script:GitPrefix @Arguments
        $rc = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    if ($rc -ne 0) {
        $code = if ($rc -eq 2) { 2 } else { $FailureCode }
        Fail $code "git $($Arguments -join ' ') exited $rc"
    }
}

if ($SelfTest) {
    $mutations = @(
        @{ Name = $requiredName; Email = $requiredEmail; Want = $true },
        @{ Name = 'covexstudio'; Email = $requiredEmail; Want = $false },
        @{ Name = $requiredName; Email = 'wrong@example.invalid'; Want = $false },
        @{ Name = "$requiredName "; Email = $requiredEmail; Want = $false }
    )
    foreach ($case in $mutations) {
        if ((Test-ExactIdentity $case.Name $case.Email) -ne $case.Want) {
            [Console]::Error.WriteLine("identity mutation was misclassified: '$($case.Name)' '$($case.Email)'")
            exit 1
        }
    }
    $oid = '0123456789abcdef0123456789abcdef01234567'
    if (-not (Test-ExactObjectId $oid $oid) -or
        (Test-ExactObjectId $oid.Substring(0, 8) $oid) -or
        (Test-ExactObjectId '' $oid)) {
        [Console]::Error.WriteLine('remote object-id comparison accepted a missing or abbreviated value')
        exit 1
    }
    if ((Get-RefLeaseArgument 'refs/heads/main' $oid) -cne "--force-with-lease=refs/heads/main:$oid" -or
        (Get-RefLeaseArgument 'refs/heads/review' $oid) -cne "--force-with-lease=refs/heads/review:$oid") {
        [Console]::Error.WriteLine('ref lease arguments do not bind pushes to their expected object ids')
        exit 1
    }
    Write-Host 'land selftest PASS: identity and object ids are exact, main is leased, and the review branch is rechecked at push advertisement'
    exit 0
}

if ([string]::IsNullOrWhiteSpace($Branch)) {
    [Console]::Error.WriteLine('usage: ops/land.ps1 -Branch <reviewed-feature-branch> [-DryRun]')
    exit 2
}
if ($Branch -eq 'main' -or $Branch -match '[\r\n]') {
    [Console]::Error.WriteLine('the source must be a named feature branch, never main or an unsafe ref name')
    exit 2
}

$tempWorktree = $null
$tagName = $null
$tagCreated = $false
$pushSucceeded = $false
$finalCode = 0
$finalMessage = ''
$repo = $null
$previousPrompt = $env:GIT_TERMINAL_PROMPT
$previousAskPass = $env:GIT_ASKPASS
$askPassPath = $null
$script:GitPrefix = @()

try {
    if ($null -eq (Get-Command git -ErrorAction SilentlyContinue)) {
        Fail 2 'git is unavailable'
    }
    $repo = (& git rev-parse --show-toplevel 2>$null).Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($repo)) {
        Fail 2 'current directory is not a usable git worktree'
    }
    Set-Location $repo
    $status = @(& git status --porcelain=v1 --untracked-files=all)
    if ($LASTEXITCODE -ne 0) { Fail 2 'git status could not inspect the source worktree' }
    if ($status.Count -ne 0) {
        Fail 1 "source worktree is not clean: $($status -join '; ')"
    }

    & git check-ref-format --branch $Branch *> $null
    if ($LASTEXITCODE -ne 0) { Fail 2 "'$Branch' is not a valid branch name" }
    $branchCommit = (& git rev-parse --verify "$Branch^{commit}" 2>$null).Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($branchCommit)) {
        Fail 2 "local branch '$Branch' does not resolve to a commit"
    }

    & git config user.name $requiredName
    if ($LASTEXITCODE -ne 0) { Fail 2 'could not set repository user.name' }
    & git config user.email $requiredEmail
    if ($LASTEXITCODE -ne 0) { Fail 2 'could not set repository user.email' }

    if (-not [string]::IsNullOrWhiteSpace($env:COVEX_GITHUB)) {
        $askPassPath = Join-Path ([System.IO.Path]::GetTempPath()) ("covex-land-askpass-$PID.cmd")
        [System.IO.File]::WriteAllText(
            $askPassPath,
            "@echo off`r`nset `"ask=%~1`"`r`nif /I `"%ask:~0,8%`"==`"Username`" (echo x-access-token) else (echo %COVEX_GITHUB%)`r`n"
        )
        $env:GIT_ASKPASS = $askPassPath
        $script:GitPrefix = @('-c', 'credential.helper=')
    }
    $env:GIT_TERMINAL_PROMPT = '0'
    Run-Git -WorkingDirectory $repo -FailureCode 2 -Arguments @('fetch', '--prune', $Remote, 'main', $Branch)
    $mainBefore = (& git rev-parse --verify "$Remote/main^{commit}").Trim()
    if ($LASTEXITCODE -ne 0) { Fail 2 "$Remote/main does not resolve after fetch" }
    $branchCommit = (& git rev-parse --verify "$Branch^{commit}").Trim()
    $remoteBranch = (@(& git @script:GitPrefix ls-remote --heads $Remote "refs/heads/$Branch") -join "`n").Trim()
    if ($LASTEXITCODE -ne 0) { Fail 2 "could not verify $Remote/$Branch" }
    $remoteBranchSha = if ($remoteBranch) { ($remoteBranch -split '\s+')[0] } else { '' }
    if (-not (Test-ExactObjectId $remoteBranchSha $branchCommit)) {
        $remoteDisplay = if ($remoteBranchSha) { $remoteBranchSha } else { 'missing' }
        Fail 1 "the reviewed remote branch is not the local tip: local=$branchCommit remote=$remoteDisplay"
    }

    $identityLines = @(& git log "$mainBefore..$branchCommit" --format='%H%x09%an%x09%ae%x09%cn%x09%ce')
    if ($LASTEXITCODE -ne 0) { Fail 2 'could not inspect feature commit identities' }
    if ($identityLines.Count -eq 0) { Fail 1 'the feature branch contains no commits beyond main' }
    foreach ($line in $identityLines) {
        $parts = $line -split "`t", 5
        if ($parts.Count -ne 5 -or
            -not (Test-ExactIdentity $parts[1] $parts[2]) -or
            -not (Test-ExactIdentity $parts[3] $parts[4])) {
            Fail 1 "commit identity is not exact: $line"
        }
    }

    $tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) 'covex-land-worktrees'
    New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
    $tempWorktree = Join-Path $tempRoot ([guid]::NewGuid().ToString('N'))
    Run-Git -WorkingDirectory $repo -FailureCode 2 -Arguments @('worktree', 'add', '--detach', $tempWorktree, $mainBefore)
    Run-Git -WorkingDirectory $tempWorktree -FailureCode 2 -Arguments @('config', 'user.name', $requiredName)
    Run-Git -WorkingDirectory $tempWorktree -FailureCode 2 -Arguments @('config', 'user.email', $requiredEmail)
    Run-Git -WorkingDirectory $tempWorktree -Arguments @(
        'merge', '--no-ff', '--no-edit', '-m', "Merge branch '$Branch' into main", $branchCommit
    )
    $mergeCommit = (& git -C $tempWorktree rev-parse HEAD).Trim()
    $parents = ((& git -C $tempWorktree rev-list --parents -n 1 HEAD).Trim() -split '\s+')
    if ($parents.Count -ne 3) {
        Fail 1 "landing must create one two-parent merge commit; got $($parents.Count - 1) parent(s)"
    }
    $mergeIdentity = (& git -C $tempWorktree show -s --format='%an%x09%ae%x09%cn%x09%ce' HEAD).Trim() -split "`t", 4
    if ($mergeIdentity.Count -ne 4 -or
        -not (Test-ExactIdentity $mergeIdentity[0] $mergeIdentity[1]) -or
        -not (Test-ExactIdentity $mergeIdentity[2] $mergeIdentity[3])) {
        Fail 1 "merge commit identity is not exact: $($mergeIdentity -join ' ')"
    }

    $hostExe = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path -LiteralPath $hostExe)) {
        Fail 2 "PowerShell child executable is unavailable at $hostExe"
    }
    & $hostExe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $tempWorktree 'ops/ci-full.ps1')
    $gateRc = $LASTEXITCODE
    if ($gateRc -ne 0) {
        $code = if ($gateRc -eq 2) { 2 } else { 1 }
        Fail $code "full gate exited $gateRc on merge $mergeCommit"
    }
    $postGateStatus = @(& git -C $tempWorktree status --porcelain=v1 --untracked-files=all)
    if ($LASTEXITCODE -ne 0) { Fail 2 'could not verify merged worktree after the full gate' }
    if ($postGateStatus.Count -ne 0) {
        Fail 1 "full gate left the merged worktree dirty: $($postGateStatus -join '; ')"
    }

    Run-Git -WorkingDirectory $repo -FailureCode 2 -Arguments @('fetch', $Remote, 'main')
    $mainAfter = (& git rev-parse --verify "$Remote/main^{commit}").Trim()
    if ($mainAfter -ne $mainBefore) {
        Fail 1 "main moved while the merge was graded: before=$mainBefore after=$mainAfter"
    }

    $tagName = "gate-pass/$($mergeCommit.Substring(0, 12))"
    & git show-ref --verify --quiet "refs/tags/$tagName"
    if ($LASTEXITCODE -eq 0) { Fail 1 "local tag already exists: $tagName" }
    $remoteTag = (@(& git @script:GitPrefix ls-remote --tags $Remote "refs/tags/$tagName") -join "`n").Trim()
    if ($LASTEXITCODE -ne 0) { Fail 2 "could not verify whether remote tag $tagName exists" }
    if ($remoteTag) { Fail 1 "remote tag already exists: $tagName" }

    # The gate can run for a long time. A reviewer may move or replace the feature branch while it
    # is running, so prove the remote review head is still the exact commit that was graded.
    $remoteBranch = (@(& git @script:GitPrefix ls-remote --heads $Remote "refs/heads/$Branch") -join "`n").Trim()
    if ($LASTEXITCODE -ne 0) { Fail 2 "could not re-verify $Remote/$Branch after the full gate" }
    $remoteBranchSha = if ($remoteBranch) { ($remoteBranch -split '\s+')[0] } else { '' }
    if (-not (Test-ExactObjectId $remoteBranchSha $branchCommit)) {
        $remoteDisplay = if ($remoteBranchSha) { $remoteBranchSha } else { 'missing' }
        Fail 1 "the reviewed remote branch moved while the merge was graded: graded=$branchCommit remote=$remoteDisplay"
    }

    # Main's expected old value is enforced by the server transaction. Including the reviewed
    # branch with its own lease makes Git recheck the branch at push advertisement time. Git omits
    # an unchanged ref from the wire, so a move after that advertisement remains possible, but it
    # cannot change the immutable commit that was merged and graded.
    $mainLease = Get-RefLeaseArgument 'refs/heads/main' $mainBefore
    $branchRef = "refs/heads/$Branch"
    $branchLease = Get-RefLeaseArgument $branchRef $branchCommit

    if ($DryRun) {
        Write-Host "LAND DRY RUN PASS: merge $mergeCommit passed the full gate; nothing was pushed"
    } else {
        Run-Git -WorkingDirectory $tempWorktree -Arguments @(
            'tag', '-a', $tagName, $mergeCommit, '-m', "Full local gate passed for $mergeCommit"
        )
        $tagCreated = $true
        Run-Git -WorkingDirectory $tempWorktree -FailureCode 2 -Arguments @(
            'push', '--atomic', $mainLease, $branchLease, $Remote,
            "${mergeCommit}:refs/heads/main",
            "${branchCommit}:${branchRef}",
            "refs/tags/${tagName}:refs/tags/${tagName}"
        )
        $pushSucceeded = $true
        Run-Git -WorkingDirectory $repo -FailureCode 2 -Arguments @('fetch', $Remote, 'main', "refs/tags/${tagName}:refs/tags/${tagName}")
        $remoteMain = (& git rev-parse --verify "$Remote/main^{commit}").Trim()
        $peeledTag = (& git rev-parse --verify "$tagName^{commit}").Trim()
        if ($remoteMain -ne $mergeCommit -or $peeledTag -ne $mergeCommit) {
            Fail 2 "push returned success but verification disagreed: main=$remoteMain tag=$peeledTag merge=$mergeCommit"
        }
        Write-Host "LAND PASS: pushed main=$mergeCommit and $tagName atomically"
    }
}
catch {
    $message = $_.Exception.Message
    if ($message -match '^COVEX_LAND\|([12])\|(.*)$') {
        $finalCode = [int]$Matches[1]
        $finalMessage = $Matches[2]
    } else {
        $finalCode = 2
        $finalMessage = "unexpected landing error: $message"
    }
}
finally {
    if ($null -eq $previousPrompt) {
        Remove-Item Env:GIT_TERMINAL_PROMPT -ErrorAction SilentlyContinue
    } else {
        $env:GIT_TERMINAL_PROMPT = $previousPrompt
    }
    if ($null -eq $previousAskPass) {
        Remove-Item Env:GIT_ASKPASS -ErrorAction SilentlyContinue
    } else {
        $env:GIT_ASKPASS = $previousAskPass
    }
    if ($askPassPath -and (Test-Path -LiteralPath $askPassPath)) {
        Remove-Item -LiteralPath $askPassPath -Force
    }
    if ($repo -and $tempWorktree -and (Test-Path -LiteralPath $tempWorktree)) {
        & git -C $repo worktree remove --force $tempWorktree *> $null
    }
    if ($tagCreated -and -not $pushSucceeded -and $tagName) {
        & git -C $repo tag -d $tagName *> $null
    }
}

if ($finalCode -ne 0) {
    $label = if ($finalCode -eq 2) { 'CANNOT VERIFY' } else { 'FAIL' }
    [Console]::Error.WriteLine("LAND: $label - $finalMessage")
}
exit $finalCode
