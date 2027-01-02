# Tests the dates of the Windows tools (installed, last check for updates), with a stand-in for winget.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\wintools-dates.ps1
$ErrorActionPreference = 'Stop'
$lib = Join-Path (Split-Path -Parent $PSScriptRoot) 'lib'
. (Join-Path $lib 'wsb.ps1')
. (Join-Path $lib 'wintools.ps1')
$dir = Join-Path ([IO.Path]::GetTempPath()) "puddibox-wintools-$PID"
$index = Join-Path $dir 'state\wintools.json'
$failed = 0
function Assert([string]$Name, [bool]$Ok) {
    if ($Ok) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name"; $script:failed++ }
}

# ---- Stand-ins ----
$latest = @{}     # id -> newest version
$broken = @{}     # id -> exit code of winget
$lines = New-Object Collections.ArrayList
function Write-WtLine($Object) { [void]$script:lines.Add(($Object | ConvertTo-Json -Compress -Depth 6)) }
function Test-WtSandboxRuns { return $false }
function Invoke-WtWinget([string[]]$CliArgs, [int]$TimeoutSec) {
    $id = $CliArgs[[array]::IndexOf($CliArgs, '--id') + 1]
    if ($script:broken[$id]) { return @{ ExitCode = $script:broken[$id]; Out = 'error' } }
    $v = $script:latest[$id]
    $bytes = [Text.Encoding]::ASCII.GetBytes("$id $v")
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = [BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', ''
    $sha.Dispose()
    if ($CliArgs[0] -eq 'show') { return @{ ExitCode = 0; Out = "Found Tool [$id]`nVersion: $v`nInstaller SHA256: $hash`n" } }
    $to = $CliArgs[[array]::IndexOf($CliArgs, '--download-directory') + 1]
    [IO.File]::WriteAllBytes((Join-Path $to 'tool.exe'), $bytes)
    [IO.File]::WriteAllText((Join-Path $to 'tool.yaml'), "PackageIdentifier: $id`nPackageVersion: $v`nPackageName: Tool`nInstallerType: portable`nInstallers:`n- Architecture: x64`n  InstallerSha256: $hash`n")
    return @{ ExitCode = 0; Out = '' }
}
# The last line that the extension would read. $code: the exit code, $text: the line.
function Invoke-Test([string]$Action, [string]$Id = '') {
    $script:lines.Clear()
    $script:code = Invoke-WinTools $dir $Action $Id ''
    $script:text = $script:lines[$script:lines.Count - 1]
    return $script:text | ConvertFrom-Json
}
function Set-Index([string]$Json) { [IO.File]::WriteAllText($index, $Json) }
function Test-Recent($Value) {
    $t = Get-WtDate $Value
    if (-not $t) { return $false }
    $age = ([DateTimeOffset]::UtcNow - [DateTimeOffset]::Parse($t, [Globalization.CultureInfo]::InvariantCulture)).TotalSeconds
    return ($age -ge 0 -and $age -lt 60)
}
$old = '2026-01-02T03:04:05.0000000Z'

try {
    $r = Invoke-Test 'List'
    Assert 'no tools: no date of a check' ($code -eq 0 -and -not @($r.tools | Where-Object { $_ }).Count -and $text -match '"checkedAt":null')
    $r = Invoke-Test 'Updates'
    Assert 'a check without tools is not noted' ($code -eq 0 -and $null -eq $r.checkedAt)

    $latest['Test.One'] = '1.0'; $latest['Test.Two'] = '2.0'
    $r = Invoke-Test 'Add' 'Test.One'
    Assert 'a new tool has the date of its installation' ($code -eq 0 -and $r.changed -and (Test-Recent $r.tool.installedAt))
    $r = Invoke-Test 'List'
    Assert 'the list has it too, and a first installation is no check' ((Test-Recent $r.tools[0].installedAt) -and $null -eq $r.checkedAt)

    # An index of an older launcher: one tool with its old date, one without, one with nonsense.
    Set-Index @"
{"schema":1,"tools":[{"id":"Test.One","name":"Tool","version":"1.0","kind":"portable","path":"Test.One\\1.0","bin":[""],"needs":[],"addedAt":"$old"},
{"id":"Test.Two","name":"Two","version":"2.0","kind":"portable","path":"Test.Two\\2.0","bin":[""],"needs":[]},
{"id":"Test.Bad","name":"Bad","version":"1","kind":"portable","path":"Test.Bad\\1","bin":[""],"needs":[],"addedAt":"soon"}],"old":[]}
"@
    $r = Invoke-Test 'List'
    Assert 'an old index: the old date is used' ($r.tools.Count -eq 3 -and (Get-WtDate $r.tools[0].installedAt) -eq $old -and $text -notmatch 'addedAt')
    Assert 'an old index: a missing or bad date is null' ($null -eq $r.tools[1].installedAt -and $null -eq $r.tools[2].installedAt -and $null -eq $r.checkedAt -and $text -match '"installedAt":null')
    Assert 'the rest of an entry stays' ($r.tools[0].path -eq 'Test.One\1.0' -and @($r.tools[0].bin).Count -eq 1)

    $broken['Test.Bad'] = [int]0x8A150014
    $broken['Test.Two'] = [int]0x8A150008
    $r = Invoke-Test 'Updates'
    Assert 'a check with a network error is not noted' ($code -eq 0 -and $null -eq $r.checkedAt -and @($r.failed).Count -eq 2)
    $broken.Remove('Test.Two'); $latest['Test.One'] = '1.1'
    $r = Invoke-Test 'Updates'
    Assert 'a check is noted, also when winget lost one package' ((Test-Recent $r.checkedAt) -and @($r.updates).Count -eq 1 -and @($r.failed).Count -eq 1)
    $r = Invoke-Test 'List'
    Assert 'a check changes no installation date' ((Test-Recent $r.checkedAt) -and (Get-WtDate $r.tools[0].installedAt) -eq $old -and $null -eq $r.tools[1].installedAt)

    Set-Index ([IO.File]::ReadAllText($index) -replace '("checkedAt": *)"[^"]*"', "`$1`"$old`"")
    $r = Invoke-Test 'List'
    Assert 'the date of the check can be read back' ((Get-WtDate $r.checkedAt) -eq $old)
    $broken['Test.One'] = [int]0x8A150008
    $r = Invoke-Test 'Updates'
    Assert 'a failed check keeps the last date' ((Get-WtDate $r.checkedAt) -eq $old)
    $broken.Remove('Test.One')

    $r = Invoke-Test 'Add' 'Test.One'
    $l = Invoke-Test 'List'
    $one = $l.tools | Where-Object { $_.id -eq 'Test.One' }
    Assert 'an update has a new installation date; the other tools were not checked' ($r.changed -and $one.version -eq '1.1' -and (Test-Recent $one.installedAt) -and (Get-WtDate $l.checkedAt) -eq $old)
    $was = Get-WtDate $one.installedAt
    $r = Invoke-Test 'Add' 'Test.One'
    Assert 'the newest version again changes nothing' (-not $r.changed -and (Get-WtDate $r.tool.installedAt) -eq $was)
    $null = Invoke-Test 'Remove' 'Test.Two'
    $r = Invoke-Test 'List'
    Assert 'removing a tool keeps the other dates' ($code -eq 0 -and $r.tools.Count -eq 2 -and (Get-WtDate $r.checkedAt) -eq $old)

    # Another process holds the lock: the result of the check still comes, and the index stays as it is.
    $ready = Join-Path $dir 'locked'
    $p = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-Command',
        "`$m = New-Object Threading.Mutex(`$false, 'Local\puddibox-wintools'); [void]`$m.WaitOne(); Set-Content -LiteralPath '$ready' x; Start-Sleep 60"
    try {
        for ($i = 0; $i -lt 100 -and -not (Test-Path -LiteralPath $ready); $i++) { Start-Sleep -Milliseconds 100 }
        $was = [IO.File]::ReadAllText($index)
        $r = Invoke-Test 'Updates'
        Assert 'a check while a tool is being added changes no file' ((Test-Path -LiteralPath $ready) -and $code -eq 0 -and $r.type -eq 'result' -and [IO.File]::ReadAllText($index) -ceq $was)
        $r = Invoke-Test 'Add' 'Test.One'
        Assert 'two installations at once are refused' ($code -eq 1 -and $r.code -eq 'busy')
    } finally { if (-not $p.HasExited) { $p.Kill() }; $p.WaitForExit() }
} finally {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { Write-Host "$failed failed"; exit 1 }
Write-Host 'all passed'
