# Run with pwsh -NoProfile -File scripts/finish-feature.test.ps1
$ErrorActionPreference = "Stop"
$finish = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "../finish-feature.ps1")).Path
$nativeGit = (Get-Command git -CommandType Application | Select-Object -First 1).Source
$nativePwsh = (Get-Process -Id $PID).Path

function Invoke-TestGit {
    & $nativeGit @args
    if ($LASTEXITCODE) { throw "Failed fixture command: git $args" }
}

function Test-Finish([string]$case, [string]$expectedError, [int]$expectedFetches) {
    $root = [IO.Directory]::CreateTempSubdirectory("finish-feature-").FullName
    $calls = @{ fetch = 0; merge = 0; cleanup = 0; merged = 0 }
    Push-Location -LiteralPath $root
    try {
        # Use native stderr so the fake Git error is not formatted as a PowerShell ErrorRecord.
        $stderrProbe = Join-Path $root "native-stderr.ps1"
        Set-Content -LiteralPath $stderrProbe @'
param([string]$Message)
[Console]::Error.WriteLine($Message)
exit 1
'@
        Invoke-TestGit init -q -b main upstream
        Invoke-TestGit -C upstream -c user.name=Test -c user.email=test@example.org commit -q --allow-empty -m base
        Invoke-TestGit clone -q upstream work
        Set-Location work
        Invoke-TestGit config user.name Test
        Invoke-TestGit config user.email test@example.org
        if ($case -eq "narrow") {
            Invoke-TestGit config remote.origin.fetch '+refs/heads/topic/*:refs/remotes/origin/topic/*'
        }
        if ($case -in "ahead", "diverged") {
            Invoke-TestGit commit -q --allow-empty -m local
        }
        $original = Invoke-TestGit rev-parse main
        Invoke-TestGit switch -qc feature
        Invoke-TestGit commit -q --allow-empty -m feature
        $feature = Invoke-TestGit rev-parse HEAD
        New-Item -ItemType Directory scripts | Out-Null
        Set-Content scripts/finish-feature-preflight.ps1 'param([switch]$Check)'
        Add-Content .git/info/exclude '/scripts/'

        function Advance-Upstream {
            & $nativeGit -C ../upstream -c user.name=Test -c user.email=test@example.org commit -q --allow-empty -m merged
            if ($LASTEXITCODE) { throw "Cannot advance upstream" }
        }
        function gh {
            $global:LASTEXITCODE = 0
            switch ("$args") {
                "repo view --json nameWithOwner" { '{"nameWithOwner":"test/project"}' }
                "auth status" {}
                default {
                    if ("$args" -notlike "pr list *--state merged *") { throw "Unexpected gh $args" }
                    $calls.merged++
                    ConvertTo-Json -Compress -InputObject @(@{number=1; headRefOid=$feature; url="test"})
                }
            }
        }
        function git {
            if ($args[0] -eq "pull") { throw "Unexpected git pull" }
            if ($args[0] -eq "ls-remote") { $calls.cleanup++ }
            if ($args[0] -eq "fetch") {
                $calls.fetch++
                if ($calls.fetch -eq 2 -and $case -notin "ahead", "current") { Advance-Upstream }
                if ($case -eq "late" -and $calls.fetch -eq 3) { Advance-Upstream }
                if ($case -eq "network" -and $calls.fetch -eq 2) {
                    & $nativePwsh -NoProfile -NonInteractive -File $stderrProbe "network unavailable"
                    return
                }
                if (($case -eq "race" -and $calls.fetch -eq 2) -or
                    ($case -eq "locked" -and $calls.fetch -ge 2)) {
                    if ($case -eq "race") { & $nativeGit fetch -q origin }
                    & $nativePwsh -NoProfile -NonInteractive -File $stderrProbe "error: cannot lock ref 'refs/remotes/origin/main': is at abc but expected def"
                    return
                }
            }
            if ($args[0] -eq "merge") {
                if ($args[1] -ne "--ff-only") { throw "Unsafe merge" }
                $calls.merge++
                if ($case -eq "moving" -and $calls.merge -eq 1) {
                    Advance-Upstream
                    & $nativeGit fetch -q origin
                }
            }
            & $nativeGit @args
        }

        $failure = ""
        try { & $finish -SkipCommit -Yes *> $null }
        catch { $failure = $_.Exception.Message }
        if (($expectedError -and $failure -notmatch $expectedError) -or (!$expectedError -and $failure)) {
            throw "$case unexpected outcome: '$failure' (expected '$expectedError')"
        }
        if ($calls.fetch -ne $expectedFetches -or $calls.merged -ne 1) {
            throw "$case unexpected calls: $($calls | ConvertTo-Json -Compress)"
        }
        if ($expectedError) {
            if ($calls.cleanup -or (Invoke-TestGit rev-parse main) -ne $original -or
                (Invoke-TestGit rev-parse feature) -ne $feature) { throw "$case unsafe cleanup" }
        } else {
            if ($case -eq "current" -and $calls.merge) { throw "Redundant merge" }
            $latest = Invoke-TestGit -C ../upstream rev-parse main
            if ((Invoke-TestGit branch --show-current) -ne "main" -or
                (Invoke-TestGit rev-parse HEAD) -ne $latest -or
                (Invoke-TestGit rev-parse origin/main) -ne $latest -or
                (Invoke-TestGit branch --list feature)) { throw "$case incomplete sync" }
        }
        Write-Host "PASS $case"
    }
    finally {
        Pop-Location
        if ([IO.Path]::GetDirectoryName($root) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and
            [IO.Path]::GetFileName($root).StartsWith("finish-feature-")) {
            Remove-Item -LiteralPath $root -Recurse -Force
        }
    }
}

# The whole way from a feature branch to a merged PR against a fake GitHub. The script runs from
# the repository itself, as `finish` runs it, and is not in main before the merge.
function Test-Merge([string]$case, [string]$expectedError, [int]$expectedMerges) {
    $root = [IO.Directory]::CreateTempSubdirectory("finish-feature-").FullName
    $calls = @{ create = 0; watch = 0; merge = 0; check = $null; merged = $false; mergeArguments = "" }
    Push-Location -LiteralPath $root
    try {
        Invoke-TestGit init -q -b main upstream
        Invoke-TestGit -C upstream config user.name Test
        Invoke-TestGit -C upstream config user.email test@example.org
        Invoke-TestGit -C upstream commit -q --allow-empty -m base
        Invoke-TestGit clone -q upstream work
        Set-Location work
        Invoke-TestGit config user.name Test
        Invoke-TestGit config user.email test@example.org
        # A global core.autocrlf would change the bytes that are compared below.
        Invoke-TestGit config core.autocrlf false
        $original = Invoke-TestGit rev-parse main
        New-Item -ItemType Directory scripts | Out-Null
        Set-Content scripts/finish-feature-preflight.ps1 'param([switch]$Check) $calls.check = [bool]$Check'
        Add-Content .git/info/exclude '/scripts/'
        if ($case -ne "main") { Invoke-TestGit switch -qc feature }
        Copy-Item -LiteralPath $finish -Destination finish-feature.ps1
        if ($case -notin "commit", "declined") {
            Invoke-TestGit add finish-feature.ps1
            Invoke-TestGit commit -q -m feature
        }
        if ($case -eq "dirty") { Set-Content change.txt change }
        $before = Invoke-TestGit rev-parse HEAD

        function Read-Host { "n" }
        function gh {
            $command = "$args"
            $head = & $nativeGit rev-parse HEAD
            $state = if ($calls.merged) { "MERGED" } else { "OPEN" }
            $exitCode = 0
            switch -Wildcard ($command) {
                "repo view --json nameWithOwner" { '{"nameWithOwner":"test/project"}' }
                "auth status" {}
                "pr list *--state merged *" { "[]" }
                "pr list *--state open *" {
                    if ($calls.create) {
                        ConvertTo-Json -Compress -InputObject @(@{number=7; url="test"; headRefName="feature"; headRefOid=$head})
                    } else { "[]" }
                }
                "pr create *" { $calls.create++ }
                "pr view 7 *--json number,*" {
                    ConvertTo-Json -Compress @{number=7; state=$state; headRefName="feature"; headRefOid=$head; url="test"}
                }
                "pr checks 7 *--json *" { '[{"name":"quality","state":"PENDING","bucket":"pending"}]' }
                "pr checks 7 *--watch" {
                    $calls.watch++
                    if ($case -eq "red") { $exitCode = 1 }
                    if ($case -eq "local") { Invoke-TestGit commit -q --allow-empty -m unchecked }
                }
                "pr checks 7 --repo test/project" {}
                "pr view 7 *--json state,headRefOid,url" {
                    if ($case -eq "moved") { $head = "0" * 40 }
                    if ($case -eq "closed") { $state = "CLOSED" }
                    ConvertTo-Json -Compress @{state=$state; headRefOid=$head; url="test"}
                }
                "pr merge 7 *" {
                    $calls.merge++
                    $calls.mergeArguments = $command
                    if ($case -in "refused", "unclear") { $exitCode = 1 }
                    if ($case -ne "refused") {
                        Invoke-TestGit -C ../upstream merge -q --squash feature | Out-Null
                        Invoke-TestGit -C ../upstream commit -q -m squashed
                        Invoke-TestGit -C ../upstream branch -q -D feature
                        $calls.merged = $true
                    }
                }
                "pr view 7 *--json state,mergedAt,url" {
                    ConvertTo-Json -Compress @{state=$state; mergedAt=$null; url="test"}
                }
                default { throw "Unexpected gh $command" }
            }
            $global:LASTEXITCODE = $exitCode
        }

        $options = switch ($case) {
            "commit" { @{ Yes = $true; CommitMessage = "feat: change" } }
            "declined" { @{ CommitMessage = "feat: change" } }
            default { @{ SkipCommit = $true } }
        }
        $failure = ""
        try { & ./finish-feature.ps1 @options *> $null }
        catch { $failure = $_.Exception.Message }
        if (($expectedError -and $failure -notmatch $expectedError) -or (!$expectedError -and $failure)) {
            throw "$case unexpected outcome: '$failure' (expected '$expectedError')"
        }
        if ($calls.merge -ne $expectedMerges) {
            throw "$case unexpected merges: $($calls | ConvertTo-Json -Compress)"
        }
        if ($case -ne "main" -and $calls.check -ne ($case -notin "commit", "declined")) {
            throw "$case wrong preflight mode"
        }
        if ($calls.merged) {
            if ($calls.watch -ne 1) { throw "$case merged without waiting for CI" }
            if ($calls.mergeArguments -ne "pr merge 7 --repo test/project --delete-branch --squash") {
                throw "$case unexpected merge command: $($calls.mergeArguments)"
            }
            if ((Invoke-TestGit branch --show-current) -ne "main" -or
                (Invoke-TestGit rev-parse HEAD) -ne (Invoke-TestGit -C ../upstream rev-parse main) -or
                (Invoke-TestGit branch --list feature)) { throw "$case incomplete sync" }
            # Old main has no script, so switching to it removes the file until the fast-forward.
            if ((Get-FileHash finish-feature.ps1).Hash -ne (Get-FileHash -LiteralPath $finish).Hash -or
                (Invoke-TestGit status --porcelain)) { throw "$case lost the finish script" }
        } else {
            if ((Invoke-TestGit -C ../upstream rev-parse main) -ne $original) { throw "$case changed upstream main" }
            if ($case -ne "main" -and (Invoke-TestGit branch --show-current) -ne "feature") { throw "$case left the branch" }
            if ($case -ne "local" -and (Invoke-TestGit rev-parse HEAD) -ne $before) { throw "$case created a commit" }
            if ($case -in "main", "dirty", "declined" -and (Invoke-TestGit -C ../upstream branch --list feature)) {
                throw "$case pushed the branch"
            }
        }
        Write-Host "PASS merge $case"
    }
    finally {
        Pop-Location
        if ([IO.Path]::GetDirectoryName($root) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and
            [IO.Path]::GetFileName($root).StartsWith("finish-feature-")) {
            Remove-Item -LiteralPath $root -Recurse -Force
        }
    }
}

Test-Finish race "" 4
Test-Finish current "" 3
Test-Finish narrow "" 3
Test-Finish moving "" 3
Test-Finish late "" 3
Test-Finish locked "cannot lock ref" 4
Test-Finish network "network unavailable" 2
Test-Finish ahead "does not match" 2
Test-Finish diverged "Command failed .*merge --ff-only" 2

Test-Merge green "" 1
Test-Merge commit "" 1
Test-Merge unclear "" 1
Test-Merge declined "" 0
Test-Merge main "You are on main" 0
Test-Merge dirty "uncommitted changes, but -SkipCommit" 0
Test-Merge red "CI checks failed" 0
Test-Merge moved "Refusing to merge an unverified commit" 0
Test-Merge local "Local HEAD changed while CI was running" 0
Test-Merge closed "no longer open" 0
Test-Merge refused "Merge failed" 1
