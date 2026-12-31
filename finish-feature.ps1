param(
    [string]$CommitMessage,
    [string]$Title,

    [ValidateSet("squash", "merge", "rebase")]
    [string]$MergeMethod = "squash",

    [switch]$Yes,
    [switch]$SkipCommit
)

$ErrorActionPreference = "Stop"

$BaseBranch = "main"


# ===========================================================================
# Native command helpers
# ===========================================================================

function Invoke-Captured {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Command,

        [string[]]$Arguments = @()
    )

    $stderrFile = [System.IO.Path]::GetTempFileName()

    try {
        $previousErrorActionPreference = $ErrorActionPreference
        $ErrorActionPreference = "Continue"

        try {
            $stdout = & $Command @Arguments 2> $stderrFile
            $exitCode = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $previousErrorActionPreference
        }

        $stdoutText = (
            $stdout |
                ForEach-Object { "$_" }
        ) -join [Environment]::NewLine

        $stderrText = ""

        if (Test-Path $stderrFile) {
            $stderrText = Get-Content -LiteralPath $stderrFile -Raw -ErrorAction SilentlyContinue

            if ($null -eq $stderrText) {
                $stderrText = ""
            }
        }

        return [PSCustomObject]@{
            ExitCode = $exitCode
            StdOut   = $stdoutText.Trim()
            StdErr   = $stderrText.Trim()
        }
    }
    finally {
        Remove-Item -LiteralPath $stderrFile -Force -ErrorAction SilentlyContinue
    }
}


function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Command,

        [string[]]$Arguments = @()
    )

    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = "Continue"

    try {
        & $Command @Arguments
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }

    if ($exitCode -ne 0) {
        throw "Command failed ($exitCode): $Command $($Arguments -join ' ')"
    }
}


function Get-CheckedOutput {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Command,

        [string[]]$Arguments = @()
    )

    $result = Invoke-Captured `
        -Command $Command `
        -Arguments $Arguments

    if ($result.ExitCode -ne 0) {
        $message = "Command failed ($($result.ExitCode)): $Command $($Arguments -join ' ')"

        if (-not [string]::IsNullOrWhiteSpace($result.StdErr)) {
            $message += "`n$($result.StdErr)"
        }

        throw $message
    }

    return $result.StdOut
}


function ConvertTo-JsonArray {
    param(
        [string]$Json
    )

    if ([string]::IsNullOrWhiteSpace($Json)) {
        return @()
    }

    try {
        $parsed = $Json | ConvertFrom-Json
        return @($parsed)
    }
    catch {
        throw "Could not parse JSON:`n$Json"
    }
}


function Write-CapturedResult {
    param(
        $Result
    )

    if (-not [string]::IsNullOrWhiteSpace($Result.StdOut)) {
        Write-Host $Result.StdOut
    }

    if (-not [string]::IsNullOrWhiteSpace($Result.StdErr)) {
        Write-Host $Result.StdErr
    }
}


# ===========================================================================
# Pull Request helpers
# ===========================================================================

function Get-OpenPrForBranch {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Repository,

        [Parameter(Mandatory = $true)]
        [string]$Branch,

        [Parameter(Mandatory = $true)]
        [string]$Base
    )

    $result = Invoke-Captured `
        -Command "gh" `
        -Arguments @(
            "pr",
            "list",
            "--repo", $Repository,
            "--state", "open",
            "--base", $Base,
            "--limit", "100",
            "--json", "number,url,title,headRefName,headRefOid"
        )

    if ($result.ExitCode -ne 0) {
        throw "Could not query open pull requests.`n$($result.StdErr)"
    }

    $prs = @(ConvertTo-JsonArray $result.StdOut)

    $match = $prs |
        Where-Object {
            $_.headRefName -eq $Branch
        } |
        Select-Object -First 1

    return $match
}


function Get-MergedPrForExactHead {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Repository,

        [Parameter(Mandatory = $true)]
        [string]$Branch,

        [Parameter(Mandatory = $true)]
        [string]$HeadSha,

        [Parameter(Mandatory = $true)]
        [string]$Base
    )

    $result = Invoke-Captured `
        -Command "gh" `
        -Arguments @(
            "pr",
            "list",
            "--repo", $Repository,
            "--state", "merged",
            "--base", $Base,
            "--limit", "100",
            "--json", "number,url,title,headRefName,headRefOid,mergedAt"
        )

    if ($result.ExitCode -ne 0) {
        return $null
    }

    $prs = @(ConvertTo-JsonArray $result.StdOut)

    $match = $prs |
        Where-Object {
            $_.headRefOid -eq $HeadSha
        } |
        Select-Object -First 1

    return $match
}


function Resolve-OpenPrWithRetry {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Repository,

        [Parameter(Mandatory = $true)]
        [string]$Branch,

        [Parameter(Mandatory = $true)]
        [string]$Base,

        [int]$Attempts = 15,
        [int]$DelaySeconds = 2
    )

    for ($attempt = 1; $attempt -le $Attempts; $attempt++) {

        $pr = Get-OpenPrForBranch `
            -Repository $Repository `
            -Branch $Branch `
            -Base $Base

        if ($null -ne $pr) {
            return $pr
        }

        if ($attempt -lt $Attempts) {
            Start-Sleep -Seconds $DelaySeconds
        }
    }

    return $null
}


function Wait-For-PrChecksToAppear {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Repository,

        [Parameter(Mandatory = $true)]
        [int]$PrNumber,

        [int]$TimeoutSeconds = 180
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)

    Write-Host ""
    Write-Host "Waiting for CI checks to be registered..."

    while ((Get-Date) -lt $deadline) {

        $result = Invoke-Captured `
            -Command "gh" `
            -Arguments @(
                "pr",
                "checks",
                "$PrNumber",
                "--repo", $Repository,
                "--json", "name,state,bucket"
            )

        # gh may return a non-zero exit code while checks are pending.
        # The JSON output is still useful.
        if (-not [string]::IsNullOrWhiteSpace($result.StdOut)) {

            try {
                $checks = @(ConvertTo-JsonArray $result.StdOut)

                if ($checks.Count -gt 0) {
                    Write-Host "CI checks detected: $($checks.Count)"
                    return
                }
            }
            catch {
                # GitHub may temporarily return incomplete information.
            }
        }

        Start-Sleep -Seconds 3
    }

    throw "No CI checks were reported for PR #$PrNumber within $TimeoutSeconds seconds."
}


function Wait-For-PrMerged {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Repository,

        [Parameter(Mandatory = $true)]
        [int]$PrNumber,

        [int]$TimeoutSeconds = 180
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $lastError = ""

    while ((Get-Date) -lt $deadline) {

        $result = Invoke-Captured `
            -Command "gh" `
            -Arguments @(
                "pr",
                "view",
                "$PrNumber",
                "--repo", $Repository,
                "--json", "state,mergedAt,url"
            )

        if (
            $result.ExitCode -eq 0 -and
            -not [string]::IsNullOrWhiteSpace($result.StdOut)
        ) {

            try {
                $pr = $result.StdOut | ConvertFrom-Json

                if (
                    $pr.state -eq "MERGED" -or
                    -not [string]::IsNullOrWhiteSpace("$($pr.mergedAt)")
                ) {
                    Write-Host "PR #$PrNumber confirmed as merged."
                    Write-Host $pr.url
                    return $true
                }
            }
            catch {
                $lastError = $_.Exception.Message
            }
        }
        else {
            $lastError = $result.StdErr
        }

        Start-Sleep -Seconds 3
    }

    $message = "Merge command completed, but PR #$PrNumber was not confirmed as merged within $TimeoutSeconds seconds."

    if (-not [string]::IsNullOrWhiteSpace($lastError)) {
        $message += "`nLast GitHub response: $lastError"
    }

    throw $message
}


# ===========================================================================
# Git helpers
# ===========================================================================

function Test-CommitIsAncestorOfRemoteBase {
    param(
        [Parameter(Mandatory = $true)]
        [string]$HeadSha,

        [Parameter(Mandatory = $true)]
        [string]$Base
    )

    $result = Invoke-Captured `
        -Command "git" `
        -Arguments @(
            "merge-base",
            "--is-ancestor",
            $HeadSha,
            "origin/$Base"
        )

    if ($result.ExitCode -eq 0) {
        return $true
    }

    if ($result.ExitCode -eq 1) {
        return $false
    }

    throw "Could not determine whether $HeadSha is already contained in origin/$Base."
}


function Remove-RemoteBranchIfPresent {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Branch
    )

    $lookup = Invoke-Captured `
        -Command "git" `
        -Arguments @(
            "ls-remote",
            "--exit-code",
            "--heads",
            "origin",
            $Branch
        )

    if ($lookup.ExitCode -eq 0) {

        Write-Host "Remote branch still exists; deleting origin/$Branch..."

        $delete = Invoke-Captured `
            -Command "git" `
            -Arguments @(
                "push",
                "origin",
                "--delete",
                $Branch
            )

        if ($delete.ExitCode -ne 0) {
            Write-Warning "Could not delete remote branch 'origin/$Branch'."
            Write-CapturedResult $delete
        }
        else {
            Write-CapturedResult $delete
        }
    }
    elseif ($lookup.ExitCode -eq 2) {
        Write-Host "Remote feature branch is already deleted."
    }
    else {
        Write-Warning "Could not determine whether remote branch 'origin/$Branch' exists."
    }
}


function Invoke-OriginFetch {
    param([string]$Base)

    $fetchArgs = @("fetch", "--prune", "origin")
    if ($Base) {
        # Fetch the base even if remote.origin.fetch tracks only selected branches.
        $fetchArgs = @("fetch", "origin", "refs/heads/${Base}:refs/remotes/origin/$Base")
    }

    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $result = Invoke-Captured -Command "git" -Arguments $fetchArgs
        Write-CapturedResult $result
        if ($result.ExitCode -eq 0) {
            return
        }

        # Retry only competing ref updates, never permissions or network failures.
        if ($attempt -eq 3 -or $result.StdErr -notmatch "cannot lock ref 'refs/remotes/origin/[^']+': [^\r\n]*(is at \w+ but expected \w+|File exists|reference already exists)") {
            throw "git $fetchArgs failed ($($result.ExitCode)).`n$($result.StdErr)"
        }

        Write-Warning "Concurrent origin update. Retrying fetch..."
        Start-Sleep -Milliseconds (250 * $attempt)
    }
}


function Update-LocalBase {
    param([string]$Base)

    $remote = "refs/remotes/origin/$Base"
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        if ((Get-CheckedOutput -Command "git" -Arguments @("branch", "--show-current")) -cne $Base) {
            throw "Expected to be on $Base before fast-forward."
        }

        $target = Get-CheckedOutput -Command "git" -Arguments @("rev-parse", "--verify", $remote)
        $head = Get-CheckedOutput -Command "git" -Arguments @("rev-parse", "HEAD")
        if ($head -ne $target) {
            Invoke-Checked -Command "git" -Arguments @("merge", "--ff-only", $target)
        }

        # A background fetch can advance the remote ref even during the merge.
        $head = Get-CheckedOutput -Command "git" -Arguments @("rev-parse", "HEAD")
        $latest = Get-CheckedOutput -Command "git" -Arguments @("rev-parse", "--verify", $remote)
        if ($head -eq $latest) {
            return
        }
        if ($latest -eq $target -or $attempt -eq 3) {
            throw "Local $Base ($head) does not match origin/$Base ($latest)."
        }
        Write-Warning "origin/$Base advanced during fast-forward. Retrying..."
    }
}


function Sync-MainAndCleanup {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Branch,

        [Parameter(Mandatory = $true)]
        [string]$Base
    )

    Write-Host ""
    Write-Host "Updating local $Base..."

    $workingTree = Get-CheckedOutput `
        -Command "git" `
        -Arguments @(
            "status",
            "--porcelain"
        )

    if (-not [string]::IsNullOrWhiteSpace($workingTree)) {
        throw "Working tree became dirty after merge. Refusing to switch branches automatically."
    }

    Invoke-OriginFetch -Base $Base

    $currentBranch = Get-CheckedOutput `
        -Command "git" `
        -Arguments @(
            "branch",
            "--show-current"
        )

    if ($currentBranch -ne $Base) {
        Invoke-Checked `
            -Command "git" `
            -Arguments @(
                "switch",
                $Base
            )
    }

    Update-LocalBase -Base $Base

    Remove-RemoteBranchIfPresent `
        -Branch $Branch

    Invoke-OriginFetch
    Update-LocalBase -Base $Base

    $localBranchesText = Get-CheckedOutput `
        -Command "git" `
        -Arguments @(
            "branch",
            "--format=%(refname:short)"
        )

    $localBranches = @(
        $localBranchesText -split "`r?`n" |
            Where-Object {
                -not [string]::IsNullOrWhiteSpace($_)
            }
    )

    if ($localBranches -contains $Branch) {

        Write-Host ""
        Write-Host "Deleting local feature branch '$Branch'..."

        # The PR has already been confirmed as merged.
        # -D is intentional because squash merges do not make the original
        # feature commit an ancestor of main.
        $deleteLocal = Invoke-Captured `
            -Command "git" `
            -Arguments @(
                "branch",
                "-D",
                $Branch
            )

        if ($deleteLocal.ExitCode -ne 0) {
            Write-Warning "PR is merged, but local branch '$Branch' could not be deleted."
            Write-CapturedResult $deleteLocal
        }
        else {
            Write-CapturedResult $deleteLocal
        }
    }
}


# ===========================================================================
# Preconditions
# ===========================================================================

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "git is not installed or is not available in PATH."
}

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    throw "GitHub CLI (gh) is not installed or is not available in PATH."
}


$repoRoot = Get-CheckedOutput `
    -Command "git" `
    -Arguments @(
        "rev-parse",
        "--show-toplevel"
    )

Set-Location -LiteralPath $repoRoot


$branch = Get-CheckedOutput `
    -Command "git" `
    -Arguments @(
        "branch",
        "--show-current"
    )


if ([string]::IsNullOrWhiteSpace($branch)) {
    throw "Detached HEAD. Switch to a feature branch first."
}

if ($branch -eq $BaseBranch) {
    throw "You are on $BaseBranch. Run this script from a feature branch."
}

& (Join-Path $repoRoot "scripts/finish-feature-preflight.ps1") -Check:$SkipCommit

$repoJson = Get-CheckedOutput `
    -Command "gh" `
    -Arguments @(
        "repo",
        "view",
        "--json",
        "nameWithOwner"
    )

$repoInfo = $repoJson | ConvertFrom-Json
$repository = $repoInfo.nameWithOwner

if ([string]::IsNullOrWhiteSpace($repository)) {
    throw "Could not determine GitHub repository."
}


Write-Host ""
Write-Host "Repository: $repoRoot"
Write-Host "GitHub:     $repository"
Write-Host "Branch:     $branch"
Write-Host ""


# ===========================================================================
# Authentication / fetch
# ===========================================================================

Invoke-Checked `
    -Command "gh" `
    -Arguments @(
        "auth",
        "status"
    )


Write-Host ""
Write-Host "Fetching origin..."

Invoke-OriginFetch


# ===========================================================================
# Commit changes if necessary
# ===========================================================================

$status = Get-CheckedOutput `
    -Command "git" `
    -Arguments @(
        "status",
        "--porcelain"
    )


if (-not [string]::IsNullOrWhiteSpace($status)) {

    if ($SkipCommit) {
        throw "Working tree has uncommitted changes, but -SkipCommit was specified."
    }

    Write-Host ""
    Write-Host "Changes to commit:"

    Invoke-Checked `
        -Command "git" `
        -Arguments @(
            "status",
            "--short"
        )

    Write-Host ""

    if (-not $Yes) {

        $answer = Read-Host "Stage ALL changes and continue? [y/N]"

        if (
            $answer -notin @(
                "y",
                "Y",
                "yes",
                "YES",
                "Yes"
            )
        ) {
            Write-Host "Cancelled. No commit was created."
            exit 0
        }
    }

    if ([string]::IsNullOrWhiteSpace($CommitMessage)) {
        $CommitMessage = Read-Host "Commit message"
    }

    if ([string]::IsNullOrWhiteSpace($CommitMessage)) {
        throw "Commit message cannot be empty."
    }

    Invoke-Checked `
        -Command "git" `
        -Arguments @(
            "add",
            "-A"
        )


    $cachedDiff = Invoke-Captured `
        -Command "git" `
        -Arguments @(
            "diff",
            "--cached",
            "--quiet"
        )


    if ($cachedDiff.ExitCode -eq 1) {

        Invoke-Checked `
            -Command "git" `
            -Arguments @(
                "commit",
                "-m",
                $CommitMessage
            )
    }
    elseif ($cachedDiff.ExitCode -eq 0) {

        Write-Host "Nothing to commit after staging."
    }
    else {

        throw "Could not inspect staged changes."
    }
}
else {

    Write-Host "Working tree is clean; no new commit needed."
}


# ===========================================================================
# Current HEAD
# ===========================================================================

$headSha = Get-CheckedOutput `
    -Command "git" `
    -Arguments @(
        "rev-parse",
        "HEAD"
    )

Write-Host ""
Write-Host "Current HEAD: $headSha"


# ===========================================================================
# Check whether this exact commit was already merged
# ===========================================================================

Write-Host ""
Write-Host "Checking whether this exact commit was already merged..."


$alreadyContained = Test-CommitIsAncestorOfRemoteBase `
    -HeadSha $headSha `
    -Base $BaseBranch


if ($alreadyContained) {

    Write-Host "Current HEAD is already contained in origin/$BaseBranch."
    Write-Host "Nothing needs to be merged."

    Sync-MainAndCleanup `
        -Branch $branch `
        -Base $BaseBranch

    Write-Host ""
    Write-Host "DONE"

    $finalBranch = Get-CheckedOutput `
        -Command "git" `
        -Arguments @(
            "branch",
            "--show-current"
        )

    $latestCommit = Get-CheckedOutput `
        -Command "git" `
        -Arguments @(
            "log",
            "-1",
            "--oneline"
        )

    Write-Host "Current branch: $finalBranch"
    Write-Host "Latest commit:  $latestCommit"
    Write-Host ""

    exit 0
}


$alreadyMergedPr = Get-MergedPrForExactHead `
    -Repository $repository `
    -Branch $branch `
    -HeadSha $headSha `
    -Base $BaseBranch


if ($null -ne $alreadyMergedPr) {

    Write-Host "Exact HEAD was already merged via PR #$($alreadyMergedPr.number)."
    Write-Host $alreadyMergedPr.url

    Sync-MainAndCleanup `
        -Branch $branch `
        -Base $BaseBranch

    Write-Host ""
    Write-Host "DONE"

    $finalBranch = Get-CheckedOutput `
        -Command "git" `
        -Arguments @(
            "branch",
            "--show-current"
        )

    $latestCommit = Get-CheckedOutput `
        -Command "git" `
        -Arguments @(
            "log",
            "-1",
            "--oneline"
        )

    Write-Host "Current branch: $finalBranch"
    Write-Host "Latest commit:  $latestCommit"
    Write-Host ""

    exit 0
}


# ===========================================================================
# Push feature branch
# ===========================================================================

Write-Host ""
Write-Host "Pushing branch..."

Invoke-Checked `
    -Command "git" `
    -Arguments @(
        "push",
        "-u",
        "origin",
        $branch
    )


# ===========================================================================
# Find existing PR
# ===========================================================================

Write-Host ""
Write-Host "Looking for an existing open PR..."


$pr = Get-OpenPrForBranch `
    -Repository $repository `
    -Branch $branch `
    -Base $BaseBranch


# ===========================================================================
# Create PR if necessary
# ===========================================================================

if ($null -eq $pr) {

    Write-Host ""
    Write-Host "No existing PR found."

    if ([string]::IsNullOrWhiteSpace($Title)) {

        if (-not [string]::IsNullOrWhiteSpace($CommitMessage)) {
            $Title = $CommitMessage
        }
        else {
            $Title = Get-CheckedOutput `
                -Command "git" `
                -Arguments @(
                    "log",
                    "-1",
                    "--pretty=%s"
                )
        }
    }


    $body = @"
Automated feature completion from branch ``$branch``.

Validation is enforced by the repository's protected-main ruleset.
"@


    Write-Host "Creating PR..."


    $createResult = Invoke-Captured `
        -Command "gh" `
        -Arguments @(
            "pr",
            "create",
            "--repo", $repository,
            "--base", $BaseBranch,
            "--head", $branch,
            "--title", $Title,
            "--body", $body
        )


    if ($createResult.ExitCode -eq 0) {

        Write-CapturedResult $createResult

        $pr = Resolve-OpenPrWithRetry `
            -Repository $repository `
            -Branch $branch `
            -Base $BaseBranch
    }
    else {

        # Recovery case:
        #
        # gh pr create may say that a PR already exists even if the previous
        # lookup did not see it yet.

        Write-Host ""
        Write-Warning "gh pr create did not succeed. Checking whether the PR already exists..."

        if (-not [string]::IsNullOrWhiteSpace($createResult.StdErr)) {
            Write-Host $createResult.StdErr
        }

        $pr = Resolve-OpenPrWithRetry `
            -Repository $repository `
            -Branch $branch `
            -Base $BaseBranch

        if ($null -eq $pr) {

            $message = "PR creation failed and no existing PR could be resolved."

            if (-not [string]::IsNullOrWhiteSpace($createResult.StdErr)) {
                $message += "`n$($createResult.StdErr)"
            }

            throw $message
        }

        Write-Host ""
        Write-Host "Recovered existing PR #$($pr.number)."
    }
}


if ($null -eq $pr) {
    throw "Could not resolve a pull request for branch '$branch'."
}


$prNumber = [int]$pr.number
$prUrl = $pr.url


Write-Host ""
Write-Host "Using PR #$prNumber"
Write-Host $prUrl


# ===========================================================================
# Make sure PR points to our current HEAD
# ===========================================================================

$prInfoResult = Invoke-Captured `
    -Command "gh" `
    -Arguments @(
        "pr",
        "view",
        "$prNumber",
        "--repo", $repository,
        "--json", "number,state,headRefOid,headRefName,url"
    )


if ($prInfoResult.ExitCode -ne 0) {
    throw "Could not inspect PR #$prNumber.`n$($prInfoResult.StdErr)"
}


$prInfo = $prInfoResult.StdOut | ConvertFrom-Json


if ($prInfo.state -ne "OPEN") {
    throw "PR #$prNumber is not open. Current state: $($prInfo.state)"
}


if ($prInfo.headRefName -ne $branch) {
    throw "PR #$prNumber belongs to branch '$($prInfo.headRefName)', expected '$branch'."
}


if ($prInfo.headRefOid -ne $headSha) {

    Write-Host ""
    Write-Host "PR head has not caught up with pushed HEAD yet."
    Write-Host "Expected: $headSha"
    Write-Host "GitHub:   $($prInfo.headRefOid)"
    Write-Host "Waiting for GitHub to update..."


    $headDeadline = (Get-Date).AddSeconds(90)
    $refreshedPr = $prInfo


    do {

        Start-Sleep -Seconds 2

        $refresh = Invoke-Captured `
            -Command "gh" `
            -Arguments @(
                "pr",
                "view",
                "$prNumber",
                "--repo", $repository,
                "--json", "headRefOid,state"
            )


        if ($refresh.ExitCode -eq 0) {

            $refreshedPr = $refresh.StdOut | ConvertFrom-Json

            if ($refreshedPr.state -ne "OPEN") {
                throw "PR #$prNumber changed state while waiting: $($refreshedPr.state)"
            }

            if ($refreshedPr.headRefOid -eq $headSha) {
                break
            }
        }

    } while ((Get-Date) -lt $headDeadline)


    if ($refreshedPr.headRefOid -ne $headSha) {
        throw "PR #$prNumber does not point to current HEAD $headSha."
    }
}


# ===========================================================================
# Wait for CI registration
# ===========================================================================

Wait-For-PrChecksToAppear `
    -Repository $repository `
    -PrNumber $prNumber


# ===========================================================================
# Wait for CI
# ===========================================================================

Write-Host ""
Write-Host "Waiting for required CI checks..."


$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"


try {

    $checkArguments = @(
        "pr",
        "checks",
        "$prNumber",
        "--repo",
        $repository,
        "--watch"
    )

    & gh @checkArguments

    $checksExitCode = $LASTEXITCODE
}
finally {

    $ErrorActionPreference = $previousErrorActionPreference
}


if ($checksExitCode -ne 0) {

    Write-Host ""
    Write-Host "Current PR checks:"


    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = "Continue"

    try {

        $checkArguments = @(
            "pr",
            "checks",
            "$prNumber",
            "--repo",
            $repository
        )

        & gh @checkArguments
    }
    finally {

        $ErrorActionPreference = $previousErrorActionPreference
    }


    throw "CI checks failed for PR #$prNumber."
}


Write-Host ""
Write-Host "CI passed."


# ===========================================================================
# Final safety check before merge
# ===========================================================================

$finalHead = Get-CheckedOutput `
    -Command "git" `
    -Arguments @(
        "rev-parse",
        "HEAD"
    )


if ($finalHead -ne $headSha) {
    throw "Local HEAD changed while CI was running. Expected $headSha but found $finalHead."
}


$finalPrResult = Invoke-Captured `
    -Command "gh" `
    -Arguments @(
        "pr",
        "view",
        "$prNumber",
        "--repo", $repository,
        "--json", "state,headRefOid,url"
    )


if ($finalPrResult.ExitCode -ne 0) {
    throw "Could not perform final PR verification.`n$($finalPrResult.StdErr)"
}


$finalPr = $finalPrResult.StdOut | ConvertFrom-Json


if ($finalPr.state -ne "OPEN") {

    if ($finalPr.state -eq "MERGED") {

        Write-Host ""
        Write-Host "PR #$prNumber was already merged."

        Sync-MainAndCleanup `
            -Branch $branch `
            -Base $BaseBranch

        Write-Host ""
        Write-Host "DONE"

        $finalBranch = Get-CheckedOutput `
            -Command "git" `
            -Arguments @(
                "branch",
                "--show-current"
            )

        $latestCommit = Get-CheckedOutput `
            -Command "git" `
            -Arguments @(
                "log",
                "-1",
                "--oneline"
            )

        Write-Host "Current branch: $finalBranch"
        Write-Host "Latest commit:  $latestCommit"
        Write-Host ""

        exit 0
    }

    throw "PR #$prNumber is no longer open. State: $($finalPr.state)"
}


if ($finalPr.headRefOid -ne $headSha) {
    throw "PR HEAD changed after CI. Refusing to merge an unverified commit."
}


# ===========================================================================
# Merge
# ===========================================================================

Write-Host ""
Write-Host "CI passed. Merging PR #$prNumber using '$MergeMethod'..."


$mergeArguments = @(
    "pr",
    "merge",
    "$prNumber",
    "--repo",
    $repository,
    "--delete-branch"
)


switch ($MergeMethod) {

    "squash" {
        $mergeArguments += "--squash"
    }

    "merge" {
        $mergeArguments += "--merge"
    }

    "rebase" {
        $mergeArguments += "--rebase"
    }
}


$mergeResult = Invoke-Captured `
    -Command "gh" `
    -Arguments $mergeArguments


Write-CapturedResult $mergeResult


# ===========================================================================
# Do not trust only gh merge exit code
# ===========================================================================

if ($mergeResult.ExitCode -ne 0) {

    Write-Warning "gh pr merge returned exit code $($mergeResult.ExitCode). Checking actual PR state..."


    $stateResult = Invoke-Captured `
        -Command "gh" `
        -Arguments @(
            "pr",
            "view",
            "$prNumber",
            "--repo", $repository,
            "--json", "state,mergedAt,url"
        )


    $actuallyMerged = $false


    if ($stateResult.ExitCode -eq 0) {

        try {

            $state = $stateResult.StdOut | ConvertFrom-Json

            if (
                $state.state -eq "MERGED" -or
                -not [string]::IsNullOrWhiteSpace("$($state.mergedAt)")
            ) {
                $actuallyMerged = $true
            }
        }
        catch {
            $actuallyMerged = $false
        }
    }


    if (-not $actuallyMerged) {

        $message = "Merge failed for PR #$prNumber."

        if (-not [string]::IsNullOrWhiteSpace($mergeResult.StdErr)) {
            $message += "`n$($mergeResult.StdErr)"
        }

        throw $message
    }


    Write-Host "PR is actually merged; continuing cleanup."
}


# ===========================================================================
# Confirm merge
# ===========================================================================

Write-Host ""
Write-Host "Confirming PR merge..."


Wait-For-PrMerged `
    -Repository $repository `
    -PrNumber $prNumber `
    -TimeoutSeconds 180


# ===========================================================================
# Main + cleanup
# ===========================================================================

Sync-MainAndCleanup `
    -Branch $branch `
    -Base $BaseBranch


# ===========================================================================
# Final result
# ===========================================================================

$finalBranch = Get-CheckedOutput `
    -Command "git" `
    -Arguments @(
        "branch",
        "--show-current"
    )


$latestCommit = Get-CheckedOutput `
    -Command "git" `
    -Arguments @(
        "log",
        "-1",
        "--oneline"
    )


Write-Host ""
Write-Host "DONE"
Write-Host "Merged PR:      #$prNumber"
Write-Host "PR URL:         $prUrl"
Write-Host "Current branch: $finalBranch"
Write-Host "Latest commit:  $latestCommit"
Write-Host ""
