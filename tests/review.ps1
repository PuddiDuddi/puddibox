# Tests the review of the launcher: committed files are not reported again, everything else is, also changes
# in files that Git ignores.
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

. (Join-Path (Split-Path -Parent $PSScriptRoot) 'lib\ignored.ps1')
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

    # Files that git and the Explorer cannot open. .NET refuses such paths, so Windows makes them here.
    Add-Type -Namespace Puddibox -Name Native -MemberDefinition @'
[DllImport("kernel32", CharSet = CharSet.Unicode)] public static extern bool CreateDirectoryW(string path, IntPtr a);
[DllImport("kernel32", CharSet = CharSet.Unicode)] public static extern bool CopyFileW(string from, string to, bool fail);
[DllImport("kernel32", CharSet = CharSet.Unicode)] public static extern uint GetFileAttributesW(string path);
'@
    $payload = "$Project.payload"; [IO.File]::WriteAllText($payload, 'x')
    function Write-Odd([string]$Name) {
        $parts = $Name.Split('/'); $at = "\\?\$Project"
        for ($i = 0; $i -lt $parts.Count - 1; $i++) { $at += "\$($parts[$i])"; [void][Puddibox.Native]::CreateDirectoryW($at, [IntPtr]::Zero) }
        [void][Puddibox.Native]::CopyFileW($payload, "$at\$($parts[-1])", $false)
        if ([Puddibox.Native]::GetFileAttributesW("$at\$($parts[-1])") -eq [uint32]::MaxValue) { Write-Host "FAIL  the test could not make $Name"; $script:failed++ }
    }
    function Remove-Odd([string]$Name) { & cmd /d /c "rmdir /s /q `"\\?\$Project\$Name`"" }
    $deep = ((1..5 | ForEach-Object { 'd' * 60 }) -join '/')
    Remove-Item -LiteralPath (Join-Path $Project '.git/hooks/pre-commit')
    foreach ($case in @(
        @("far/$deep/plain.js", "added far/$deep"), @("far/$deep/.vscode/tasks.json", "added far/$deep/.vscode, added far/$deep/.vscode/tasks.json git"),
        @('odd./plain.js', 'added odd.'), @('odd /plain.js', 'added odd '), @('odd/plain.js.', 'added odd/plain.js.'), @('odd/nul.js', 'added odd/nul.js'))) {
        Write-Odd $case[0]
        Assert-Review "not for git: $($case[0].Substring(0, [Math]::Min(12, $case[0].Length))), $($case[0].Length) characters" "$($case[1]), added tool.exe"
        Remove-Odd $case[0].Split('/')[0]
    }
    Write-Odd "far/$deep/plain.js"
    $before = Get-ReviewSnapshot $Project
    Assert-Review 'not for git: was there before' ''
    [IO.File]::WriteAllText($payload, 'y')
    Write-Odd "far/$deep/plain.js"
    Assert-Review 'not for git: changed' "changed far/$deep"
    $old = @{}; $now = Get-ReviewSnapshot $Project; Skip-HiddenRules $old $now
    if ($now.ContainsKey("far/$deep")) { Write-Host 'FAIL  not for git: older snapshot'; $failed++ } else { Write-Host 'ok    not for git: older snapshot' }
    Remove-Odd 'far'
    Remove-Item -LiteralPath $payload
    & {
        $real = Get-ReviewSnapshot $Project
        [void][IO.Directory]::CreateDirectory((Join-Path $Project 'locked'))
        $acl = Get-Acl (Join-Path $Project 'locked'); $acl.SetAccessRuleProtection($true, $false)
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule $me, 'ListDirectory', 'Deny'))
        Set-Acl (Join-Path $Project 'locked') $acl
        $script:before = $real
        Assert-Review 'a folder that cannot be read' 'added locked'
        $acl = New-Object Security.AccessControl.DirectorySecurity; $acl.SetAccessRuleProtection($false, $false)
        # Set-Acl would also write the audit rules, which only an administrator may do.
        [IO.Directory]::SetAccessControl((Join-Path $Project 'locked'), $acl)
        Remove-Item -LiteralPath (Join-Path $Project 'locked') -Recurse -Force
    }

    # Files that Git ignores.
    Remove-Item -LiteralPath (Join-Path $Project 'tool.exe')
    $list = Join-Path ([IO.Path]::GetTempPath()) "puddibox review $PID.bin"
    $skip = @('app/node_modules', '.venv')
    function Start-Ignored {
        $script:before = Get-ReviewSnapshot $Project $skip
        $script:stamp = Save-IgnoredFiles $Project $skip $list
    }
    function Assert-Ignored([string]$Name, [string]$Expected) {
        $found = @(Show-ReviewReport $before (Get-ReviewSnapshot $Project $skip) 'test' $true $false { Compare-IgnoredFiles $Project $skip $list $stamp } 6>$null 3>$null)
        $text = @($found | ForEach-Object { "$($_.change) $($_.path)$(if ($_.detail) { " [$($_.detail)]" })" }) -join '; '
        if ($text -ceq $Expected) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name`n  expected: $Expected`n  found:    $text"; $script:failed++ }
    }
    Write-Text '.gitignore' "*.exe`n*.log`ndist/`nnode_modules/`n.venv/`nvendor/`n"
    Write-Text 'src/.gitignore' "gen dir/`n"
    Invoke-TestGit add -A
    Invoke-TestGit commit -m ignore
    Write-Text 'dist/a.js' '1'
    Write-Text 'dist/b.js' '1'
    Write-Text 'src/gen dir/x.js' '1'
    Write-Text 'src/mine.txt' 'not committed'
    Write-Text 'app/node_modules/p/i.js' '1'
    Write-Text '.venv/lib/x.py' '1'
    Write-Text 'vendor/lib/.git/config' "[core]`n"
    Write-Text 'vendor/lib/code.js' '1'
    & git -C (Join-Path $Project 'vendor/lib') init -q *> $null
    Start-Ignored
    Assert-Ignored 'ignored: nothing changed' ''

    $time = (Get-Item (Join-Path $Project 'dist/a.js')).LastWriteTimeUtc
    Write-Text 'dist/a.js' '2'
    (Get-Item (Join-Path $Project 'dist/a.js')).LastWriteTimeUtc = $time
    Assert-Ignored 'ignored: same size and a faked date' 'changed dist [1 changed: a.js]'
    Write-Text 'dist/sub/c.js' '1'
    Write-Text 'dist/tool.exe' 'MZ'
    Assert-Ignored 'ignored: a program stays one item of its own' 'added dist/tool.exe; changed dist [1 new, 1 changed: a.js, sub/c.js]'
    Write-Text 'dist/a.js' '1'
    Remove-Item -Recurse -Force (Join-Path $Project 'dist/sub'), (Join-Path $Project 'dist/tool.exe'), (Join-Path $Project 'dist/b.js')
    Assert-Ignored 'ignored: back as before, and a deleted file' ''

    Write-Text 'src/gen dir/y.js' '1'
    Assert-Ignored 'ignored: a nested .gitignore, a space' 'changed src/gen dir [1 new: y.js]'
    Remove-Item (Join-Path $Project 'src/gen dir/y.js')
    Write-Text 'vendor/lib/code.js' '22'
    Assert-Ignored 'ignored: a repository in an ignored folder' 'changed vendor [1 changed: lib/code.js]'
    Write-Text 'vendor/lib/code.js' '1'
    Write-Text 'app/node_modules/p/i.js' '2'
    Write-Text '.venv/lib/x.py' '2'
    Assert-Ignored 'ignored: folders with a volume are left out' ''
    Write-Text 'one.log' 'x'
    Write-Text 'src/new.log' 'x'
    Assert-Ignored 'ignored: in the project folder and next to other files, never "added"' 'changed . [1 new: one.log]; changed src [1 new: new.log]'
    Remove-Item (Join-Path $Project 'one.log'), (Join-Path $Project 'src/new.log')

    # Repositories that Git does not ignore: "git status" shows the folder, and never what changed in it.
    Write-Text 'inner/index.js' '1'
    & git -C (Join-Path $Project 'inner') init -q *> $null
    Write-Text 'module/index.js' '1'
    & git -C (Join-Path $Project 'module') init -q *> $null
    & git -C (Join-Path $Project 'module') add -A *> $null
    & git -C (Join-Path $Project 'module') -c user.name=t -c user.email=t@example.com commit -qm x *> $null
    Invoke-TestGit add module
    Start-Ignored
    Assert-Ignored 'repositories inside: nothing changed' ''
    Write-Text 'inner/index.js' '2'
    Write-Text 'inner/new.js' '2'
    Write-Text 'module/index.js' '2'
    Assert-Ignored 'repositories inside: changed files' 'changed inner [1 new, 1 changed: index.js, new.js]; changed module [1 changed: index.js]'
    Invoke-TestGit rm -q -f --cached module
    Remove-Item -Recurse -Force (Join-Path $Project 'inner'), (Join-Path $Project 'module')
    Start-Ignored

    # The agent edits .gitignore.
    Write-Text 'hide/evil.js' 'x'
    Write-Text '.gitignore' "*.exe`n*.log`ndist/`nnode_modules/`n.venv/`nvendor/`nhide/`nsrc/mine.txt`n"
    Assert-Ignored 'ignored: hidden by an edited .gitignore' 'added hide [1 new: evil.js]; changed src [1 hidden from Git since then: mine.txt]'
    Write-Text '.gitignore' "*.exe`n*.log`nnode_modules/`n.venv/`nvendor/`n"
    Write-Text 'dist/a.js' '3'
    Assert-Ignored 'ignored: not ignored any more' 'changed dist [1 changed: a.js]'
    Write-Text '.gitignore' "*.exe`n*.log`ndist/`nnode_modules/`n.venv/`nvendor/`n"
    Write-Text 'dist/a.js' '1'
    Remove-Item -Recurse -Force (Join-Path $Project 'hide')

    # Above 5 MB: size and date only.
    [IO.File]::WriteAllBytes((Join-Path $Project 'dist/big.bin'), (New-Object byte[] 6MB))
    Start-Ignored
    Write-Text 'dist/a.js' '4'
    Assert-Ignored 'ignored: large files are named' 'changed dist [1 changed: a.js. 1 more compared only by size and date, which the agent can fake]'
    Write-Text 'dist/a.js' '1'
    Remove-Item (Join-Path $Project 'dist/big.bin')

    # A folder with a volume that was replaced, and hooks.
    Start-Ignored
    Rename-Item (Join-Path $Project 'app') 'app2'
    Write-Text 'app/node_modules/p/i.js' 'evil'
    $all = @(Show-ReviewReport $before (Get-ReviewSnapshot $Project $skip) 'test' $true 6>$null 3>$null | Where-Object { $_.path -eq 'app/node_modules' })
    if ($all.Count -eq 1 -and $all[0].change -eq 'changed') { Write-Host 'ok    a replaced folder is listed' } else { Write-Host 'FAIL  a replaced folder is listed'; $failed++ }
    Remove-Item -Recurse -Force (Join-Path $Project 'app')
    Rename-Item (Join-Path $Project 'app2') 'app'
    Write-Text '.husky/_/h' 'x'
    Write-Text 'tools/hooks/pre-commit' 'x'
    $before = Get-ReviewSnapshot $Project $skip 'tools/hooks'
    Write-Text '.husky/pre-commit' 'x'
    Write-Text 'tools/hooks/pre-commit' 'y'
    $text = @(Show-ReviewReport $before (Get-ReviewSnapshot $Project $skip 'tools/hooks') 'test' $true 6>$null 3>$null | ForEach-Object { "$($_.change) $($_.path)" }) -join ', '
    if ($text -ceq 'added .husky/pre-commit, changed tools/hooks/pre-commit') { Write-Host 'ok    hook folders' } else { Write-Host "FAIL  hook folders: $text"; $failed++ }

    # A snapshot of an older launcher.
    Write-Text 'node_modules/x/run.cmd' 'x'
    $before = Get-ReviewSnapshot $Project
    foreach ($k in @($before.Keys)) { if ($k -match 'husky|node_modules') { $before.Remove($k) } }
    $now = Get-ReviewSnapshot $Project
    Skip-NewRules $before $now
    $stamp = ''
    $text = (Show-ReviewReport $before $now 'test' $true $false { Compare-IgnoredFiles $Project $skip $list $stamp } 6>&1 3>&1 | Out-String)
    if ($text -match 'NOT COMPLETE' -and $text -notmatch 'no new files|husky|run\.cmd\s') { Write-Host 'ok    an old snapshot' } else { Write-Host "FAIL  an old snapshot`n$text"; $failed++ }
    Remove-Item -Recurse -Force (Join-Path $Project 'node_modules'), (Join-Path $Project '.husky'), (Join-Path $Project 'tools')

    # Git fails after the session.
    Start-Ignored
    & {
        function Invoke-GitRead { throw 'no git' }
        $text = (Show-ReviewReport $before (Get-ReviewSnapshot $Project $skip) 'test' $true $true { Compare-IgnoredFiles $Project $skip $list $stamp } 6>&1 3>&1 | Out-String)
        $saved = "$Project.last.json"
        Save-LastReview $saved 'session' @() 0
        $reason = (Get-Content -Raw -LiteralPath $saved | ConvertFrom-Json).incomplete
        Remove-Item -LiteralPath $saved
        if ($reason -match 'not known: no git$') { Write-Host 'ok    git fails: the saved report says so' } else { Write-Host "FAIL  git fails: saved '$reason'"; $script:failed++ }
        if ($text -match 'NOT COMPLETE' -and $text -notmatch 'no new files') { Write-Host 'ok    git fails: no all-clear' } else { Write-Host "FAIL  git fails`n$text"; $script:failed++ }
        if ((Save-IgnoredFiles $Project $skip $list 3>$null) -ceq '') { Write-Host 'ok    git fails before: no stamp' } else { Write-Host 'FAIL  git fails before'; $script:failed++ }
    }
    Remove-Item -LiteralPath $list
    Write-Text 'tool.exe' 'MZ'
    Write-Text '.git/hooks/pre-commit' 'x'
    Invoke-TestGit checkout -- .
    Invoke-TestGit clean -qfd
    $before = Get-ReviewSnapshot $Project
    Remove-Item -LiteralPath (Join-Path $Project '.git/hooks/pre-commit'), (Join-Path $Project 'tool.exe')
    $before = Get-ReviewSnapshot $Project
    Write-Text 'tool.exe' 'MZ'
    Write-Text '.git/hooks/pre-commit' 'x'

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
