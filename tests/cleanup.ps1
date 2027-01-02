# Tests the cleanup after a launcher that was killed, with a stand-in for wslc.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\cleanup.ps1
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'lib\cleanup.ps1')
$dir = Join-Path ([IO.Path]::GetTempPath()) "puddibox-cleanup-$PID"
[void][IO.Directory]::CreateDirectory($dir)
# One file per container: its name is the id, its text the labels of the container.
Set-Content -LiteralPath (Join-Path $dir 'wslc.cmd') -Encoding ASCII -Value '@powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0fake.ps1" %*'
Set-Content -LiteralPath (Join-Path $dir 'fake.ps1') -Encoding ASCII -Value @'
Add-Content -LiteralPath (Join-Path $PSScriptRoot 'log.txt') "$args"
$boxes = Join-Path $PSScriptRoot 'boxes'
if ($args[1] -eq 'list') {
    Get-ChildItem $boxes | ForEach-Object { @{ ID = $_.Name; Labels = [IO.File]::ReadAllText($_.FullName).Trim(); State = 'running' } | ConvertTo-Json -Compress }
} elseif ($args[1] -eq 'rm') {
    if (Test-Path (Join-Path $PSScriptRoot 'refuse')) { Remove-Item (Join-Path $PSScriptRoot 'refuse'); exit 1 }
    Remove-Item (Join-Path $boxes $args[2])
}
exit 0
'@
$env:PATH = "$dir;$env:PATH"
$boxes = Join-Path $dir 'boxes'
$api = 'a' * 64; $egress = 'b' * 64; $newer = 'c' * 64; $agent = 'd' * 64; $newAgent = 'e' * 64
$session = [guid]::NewGuid().ToString()
$failed = 0
function Assert([string]$Name, [bool]$Ok) {
    if ($Ok) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name"; $script:failed++ }
}
function Reset-Boxes([string[]]$Ids) {
    Remove-Item $boxes, (Join-Path $dir 'log.txt') -Recurse -Force -ErrorAction SilentlyContinue
    [void][IO.Directory]::CreateDirectory($boxes)
    foreach ($i in $Ids) { Set-Content -LiteralPath (Join-Path $boxes $i) $(if ($i -eq $agent) { "puddibox.role=agent,puddibox.session=$session" } elseif ($i -eq $newAgent) { "puddibox.role=agent,puddibox.session=$([guid]::NewGuid())" } else { 'puddibox.role=api' }) }
}
$has = { param($i) Test-Path (Join-Path $boxes $i) }
$calls = { Get-Content (Join-Path $dir 'log.txt') -ErrorAction SilentlyContinue }
function Start-FakeLauncher { Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 300' }
$guards = @(); $launchers = @()
try {
    Reset-Boxes $api, $egress, $newer, $agent, $newAgent
    $l = Start-FakeLauncher; $launchers += $l
    $g = Start-ProxyGuard $l.Id $session @("$api`n", $egress) 300; $guards += $g
    Start-Sleep 3
    Assert 'nothing happens while the launcher runs' (-not (& $calls))
    Set-Content -LiteralPath (Join-Path $dir 'refuse') 'x'
    $l.Kill()
    Assert 'the guard ends' $g.WaitForExit(40000)
    Assert 'the agent of the session is stopped first, also after a first refusal' (-not (& $has $agent) -and (& $calls | Where-Object { $_ -match '^container stop' } | Select-Object -First 1) -match $agent)
    Assert 'both proxies are removed' (-not (& $has $api) -and -not (& $has $egress))
    Assert 'a container of a newer session stays' (& $has $newer)
    Assert 'the agent of a newer session is not touched' ((& $has $newAgent) -and -not (& $calls | Where-Object { $_ -match $newAgent }))

    Reset-Boxes $newer
    $l = Start-FakeLauncher; $launchers += $l
    $g = Start-ProxyGuard $l.Id $session @($api, $egress) 300; $guards += $g
    $l.Kill()
    Assert 'after a normal end it only looks and ends' ($g.WaitForExit(30000) -and (& $has $newer) -and -not (& $calls | Where-Object { $_ -match '^container (stop|rm) ' }))
    Assert 'text that is no id starts nothing' ($null -eq (Start-ProxyGuard $PID $session @('error: x', '')))
} finally {
    foreach ($p in $guards + $launchers) { try { $p.Kill() } catch { } }
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { throw "$failed failed" }
Write-Host 'all passed'
