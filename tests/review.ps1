# Tests the review of the launcher: committed files are not reported again, everything else is.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\review.ps1   (or pwsh)
$ErrorActionPreference = 'Stop'
$source = Join-Path (Split-Path -Parent $PSScriptRoot) 'claude-box.ps1'
$errors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$null, [ref]$errors)
if ($errors) { throw "claude-box.ps1 does not parse: $($errors[0])" }
$AgentFolders = 'claude|codex'
foreach ($part in $tree.EndBlock.Statements) {
    if ($part -is [Management.Automation.Language.FunctionDefinitionAst] -or $part.Extent.Text.StartsWith('$ReviewPattern =')) {
        . ([scriptblock]::Create($part.Extent.Text))
    }
}

$Project = Join-Path ([IO.Path]::GetTempPath()) "puddibox review $PID"
$failed = 0
function Write-Text([string]$Name, [string]$Text) {
    $file = Join-Path $Project $Name
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $file))
    [IO.File]::WriteAllText($file, $Text, (New-Object Text.UTF8Encoding $false))
}
function Invoke-TestGit {
    $ErrorActionPreference = 'Continue'
    & git -C $Project -c user.name=t -c user.email=t@example.com -c core.autocrlf=false @args *> $null
    if ($LASTEXITCODE -ne 0) { throw "git $args" }
}
function Assert-Review([string]$Name, [string]$Expected, [bool]$GitReadOnly = $true) {
    $found = @(Show-ReviewReport $before (Get-ReviewSnapshot $Project) 'test' $GitReadOnly 6>$null 3>$null)
    $text = @($found | ForEach-Object { "$($_.change) $($_.path)$(if ($_.inGit) { ' git' })" }) -join ', '
    if ($text -ceq $Expected) { Write-Host "ok    $Name" } else {
        Write-Host "FAIL  $Name`n  expected: $Expected`n  found:    $text"
        $script:failed++
    }
}
function Assert-Output([string]$Name, [bool]$GitReadOnly, [bool]$Brief, [bool]$Listed, [string]$Expected) {
    $text = (Show-ReviewReport $before (Get-ReviewSnapshot $Project) 'test' $GitReadOnly $Brief 6>&1 3>$null | Out-String)
    $isList = $text.Contains('ALERT')
    if ($text.Contains($Expected) -and $isList -eq $Listed -and $script:ReviewListed -eq $Listed) { Write-Host "ok    $Name" } else {
        Write-Host "FAIL  $Name`n$text"
        $script:failed++
    }
}

try {
    [void][IO.Directory]::CreateDirectory($Project)
    Invoke-TestGit init
    Write-Text '.gitignore' "*.exe`n"
    Write-Text 'old.ps1' "1`n"
    Write-Text 'edit.cmd' "a`n"
    Invoke-TestGit add -A
    Invoke-TestGit commit -m one
    $before = Get-ReviewSnapshot $Project
    Assert-Review 'nothing changed' ''

    $umlaut = "gr$([char]0xFC)n $([char]0x0142).ps1"
    Write-Text $umlaut "x`r`ny`r`n"
    Write-Text 'edit.cmd' "b`n"
    Write-Text 'tool.exe' 'MZ'
    Write-Text 'app/.vscode/tasks.json' '{}'
    Assert-Review 'open changes are listed' "added app/.vscode, changed edit.cmd git, added $umlaut git, added tool.exe"

    Invoke-TestGit add -A
    Invoke-TestGit commit -m two
    Assert-Review 'committed files are left out, ignored ones are not' 'added tool.exe'
    if ($script:ReviewCommitted -ne 3) { Write-Host "FAIL  count: $script:ReviewCommitted"; $failed++ }
    Assert-Review 'with a writable .git everything is listed' "added app/.vscode, changed edit.cmd, added $umlaut, added tool.exe" $false

    Write-Text $umlaut "x`ny`n"
    Assert-Review 'a changed file is listed again' "added $umlaut git, added tool.exe"
    Write-Text $umlaut "x`r`ny`r`n"
    Write-Text 'edit.cmd' "b`r`n"
    Assert-Review 'Windows line ends are no change' 'added tool.exe'

    Write-Text 'app/.vscode/more.json' '{}'
    Assert-Review 'a new file in a committed folder' 'added app/.vscode, added tool.exe'
    Invoke-TestGit add -A
    Invoke-TestGit commit -m three

    Write-Text 'sub/.git/config' "[core]`n"
    Write-Text 'sub/run.cmd' "x`n"
    Assert-Review 'a nested repository is listed' 'added sub/.git, added sub/run.cmd, added tool.exe'
    Remove-Item -LiteralPath (Join-Path $Project 'sub') -Recurse -Force

    Write-Text '.git/hooks/pre-commit' 'x'
    Assert-Review 'hooks are listed' 'added .git/hooks/pre-commit, added tool.exe'

    # -BriefCheck: the same findings, but one line instead of the list.
    Assert-Output 'brief: one line' $true $true $false '2 item(s) to check in the Queue.'
    Assert-Output 'not brief: the list' $true $false $true 'ALERT'
    Assert-Output 'brief with a writable .git: the list' $false $true $true 'ALERT'
    function Invoke-GitRead { throw 'no git' }
    Assert-Output 'brief when git fails: the list' $true $true $true 'ALERT'
} finally {
    Remove-Item -LiteralPath $Project -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { exit 1 }
