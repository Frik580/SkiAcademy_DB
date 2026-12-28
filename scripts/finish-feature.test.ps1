# Run with pwsh -NoProfile -File scripts/finish-feature.test.ps1
$ErrorActionPreference = "Stop"
$finish = (Resolve-Path "$PSScriptRoot/../finish-feature.ps1").Path
$nativeGit = (Get-Command git -CommandType Application | Select-Object -First 1).Source

function Invoke-TestGit {
    & $nativeGit @args
    if ($LASTEXITCODE) { throw "Failed fixture command: git $args" }
}

function Test-Finish([string]$case, [string]$expectedError, [int]$expectedFetches) {
    $root = [IO.Directory]::CreateTempSubdirectory("finish-feature-").FullName
    $calls = @{ fetch = 0; merge = 0; cleanup = 0; merged = 0 }
    Push-Location $root
    try {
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
                    Write-Error "network unavailable"
                    $global:LASTEXITCODE = 1
                    return
                }
                if (($case -eq "race" -and $calls.fetch -eq 2) -or
                    ($case -eq "locked" -and $calls.fetch -ge 2)) {
                    if ($case -eq "race") { & $nativeGit fetch -q origin }
                    Write-Error "error: cannot lock ref 'refs/remotes/origin/main': is at abc but expected def"
                    $global:LASTEXITCODE = 1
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

Test-Finish race "" 4
Test-Finish current "" 3
Test-Finish narrow "" 3
Test-Finish moving "" 3
Test-Finish late "" 3
Test-Finish locked "cannot lock ref" 4
Test-Finish network "network unavailable" 2
Test-Finish ahead "does not match" 2
Test-Finish diverged "Command failed .*merge --ff-only" 2
