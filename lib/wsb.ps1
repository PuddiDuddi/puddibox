# Windows Sandbox add-on for claude-box.ps1 (dot-sourced; defines functions only).
#
# Model: the agent container writes request files into a queue folder. A broker in a separate
# runspace of the launcher validates each request and runs it inside Windows Sandbox with
# "wsb exec". The agent never reaches wsb.exe. The command string is interpreted only by
# cmd.exe inside the sandbox; on the host it is one argument of wsb.exe.

$script:WsbGuidRe = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$script:WsbMaxRequestBytes = 16384
$script:WsbMaxCommandChars = 8192

# ---- wsb.exe helpers ---------------------------------------------------------------------------

function Get-WsbExe {
    if (-not $script:WsbExePath) {
        $cmd = Get-Command wsb.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        $script:WsbExePath = if ($cmd) { $cmd.Source } else { $null }
    }
    return $script:WsbExePath
}

# CommandLineToArgvW quoting: Windows PowerShell 5.1 does not escape embedded double quotes
# when it passes arguments to a native program, so the launcher builds the string itself.
function ConvertTo-WinArgument([string]$Arg) {
    if ($Arg.Length -gt 0 -and $Arg -notmatch '[\s"]') { return $Arg }
    $sb = New-Object Text.StringBuilder
    [void]$sb.Append('"')
    $bs = 0
    foreach ($c in $Arg.ToCharArray()) {
        if ($c -eq [char]'\') { $bs++; continue }
        if ($c -eq [char]'"') {
            [void]$sb.Append('\', $bs * 2 + 1)
            [void]$sb.Append('"')
            $bs = 0
            continue
        }
        if ($bs) { [void]$sb.Append('\', $bs); $bs = 0 }
        [void]$sb.Append($c)
    }
    # Backslashes before the closing quote must not escape it.
    if ($bs) { [void]$sb.Append('\', $bs * 2) }
    [void]$sb.Append('"')
    return $sb.ToString()
}

# Runs wsb.exe and returns @{ ExitCode; Out; Err; TimedOut }. At the deadline the host process
# is killed. Stop (shared flag) aborts the wait the same way.
function Invoke-WsbCli([string[]]$CliArgs, [int]$TimeoutSec = 60, [hashtable]$Shared = $null) {
    $exe = Get-WsbExe
    if (-not $exe) { throw 'wsb.exe not found' }
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.Arguments = (($CliArgs | ForEach-Object { ConvertTo-WinArgument $_ }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $p = [Diagnostics.Process]::Start($psi)
    $so = $p.StandardOutput.ReadToEndAsync()
    $se = $p.StandardError.ReadToEndAsync()
    if ($Shared) { $Shared.ExecPid = $p.Id }
    $timedOut = $false
    try {
        $deadline = (Get-Date).AddSeconds($TimeoutSec)
        while (-not $p.WaitForExit(200)) {
            if (($Shared -and $Shared.Stop) -or (Get-Date) -gt $deadline) { $timedOut = $true; break }
        }
        if (-not $p.HasExited) {
            try { $p.Kill() } catch { }
            [void]$p.WaitForExit(2000)
        }
        $code = if ($p.HasExited) { $p.ExitCode } else { -1 }
        $out = if ($so.Wait(2000)) { $so.Result } else { '' }
        $err = if ($se.Wait(2000)) { $se.Result } else { '' }
        return @{ ExitCode = $code; Out = $out; Err = $err; TimedOut = $timedOut }
    } finally {
        if ($Shared) { $Shared.ExecPid = 0 }
        $p.Dispose()
    }
}

# Ids of running Windows Sandbox instances, or $null when wsb cannot be queried.
function Get-WsbRunning {
    if (-not (Get-WsbExe)) { return $null }
    try {
        $r = Invoke-WsbCli @('list', '--raw') 15
        if ($r.ExitCode -ne 0) { return $null }
        $j = $r.Out | ConvertFrom-Json
        # The leading comma keeps an empty list from collapsing to $null (null = wsb failed).
        return , @(@($j.WindowsSandboxEnvironments) | ForEach-Object { if ($_.Id) { $_.Id } else { "$_" } } | Where-Object { $_ })
    } catch { return $null }
}

function Assert-WsbAvailable {
    if (-not (Get-WsbExe)) {
        throw "Windows Sandbox is not available: wsb.exe not found. Enable the 'Windows Sandbox' feature and update it (wsb needs Windows 11 24H2 or newer)."
    }
    $r = Invoke-WsbCli @('--version') 15
    if ($r.ExitCode -ne 0 -or -not $r.Out.Trim()) {
        throw "Windows Sandbox is not available: 'wsb --version' failed (exit $($r.ExitCode))."
    }
}

# ---- Files and folders -------------------------------------------------------------------------

# Deletes a file, a link or a folder without ever following a link. Links on a shared folder
# can be planted by the agent; Remove-Item -Recurse in Windows PowerShell 5.1 can follow them.
function Remove-WsbEntry([string]$Path) {
    try { $a = [IO.File]::GetAttributes($Path) } catch { return }
    $isDir = [bool]($a -band [IO.FileAttributes]::Directory)
    $isLink = [bool]($a -band [IO.FileAttributes]::ReparsePoint)
    if ($isDir -and -not $isLink) {
        foreach ($c in [IO.Directory]::GetFileSystemEntries($Path)) { Remove-WsbEntry $c }
        [IO.Directory]::Delete($Path)
    } elseif ($isDir) {
        [IO.Directory]::Delete($Path)
    } else {
        [IO.File]::Delete($Path)
    }
}

# True when the path exists and is a link (or a link to a folder). Links that the agent makes
# in its mounts are WSL links that Windows does not follow (tested), but never rely on that.
function Test-WsbIsLink([string]$Path) {
    try { return [bool]([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) } catch { return $false }
}

function Clear-WsbFolder([string]$Dir) {
    # The agent can replace a queue folder with a link; remove the link itself, never its target.
    if (Test-WsbIsLink $Dir) { Remove-WsbEntry $Dir }
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
    foreach ($c in [IO.Directory]::GetFileSystemEntries($Dir)) { Remove-WsbEntry $c }
}

# Builds the config object shared by the launcher and the broker.
function New-WsbConfig([string]$Id, [string]$Project, [string]$StateRoot, [string]$Mode, [string]$ToolsDir, [bool]$Ask = $false) {
    $own = Join-Path $StateRoot $Id
    return @{
        Id = $Id; Project = $Project; Mode = $Mode; Ask = $Ask
        StateRoot = $StateRoot
        WinqDir = Join-Path $own 'winq'
        ReqDir = Join-Path $own 'winq\req'
        ResDir = Join-Path $own 'winq\res'
        FilesDir = Join-Path $own 'winq\files'
        OutDir = Join-Path $own 'wsb-out'
        BrokerLog = Join-Path $own 'wsb-broker.log'
        # Permission to use Windows. Both files are outside the folders that containers see.
        AskFile = Join-Path $own 'wsb-ask.json'
        AnswerFile = Join-Path $own 'wsb-answer.json'
        LockFile = Join-Path $StateRoot 'wsb.lock'
        ToolsDir = $(if ($ToolsDir -and (Test-Path -LiteralPath $ToolsDir -PathType Container)) { $ToolsDir } else { $null })
    }
}

# Creates the per-project folders (empty) before the agent container starts.
function Initialize-WsbFolders([hashtable]$Cfg) {
    foreach ($d in @($Cfg.ReqDir, $Cfg.ResDir, $Cfg.FilesDir, $Cfg.OutDir)) { Clear-WsbFolder $d }
    # An answer counts for one session only.
    Remove-WsbEntry $Cfg.AskFile
    Remove-WsbEntry $Cfg.AnswerFile
}

# ---- Lock: one Windows Sandbox per machine ------------------------------------------------------

function Get-WsbProcessStart {
    return [Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks
}

function Test-WsbLockAlive($Lock) {
    try {
        $p = [Diagnostics.Process]::GetProcessById([int]$Lock.pid)
        return ($p.StartTime.ToUniversalTime().Ticks -eq [long]$Lock.processStart)
    } catch { return $false }
}

function Read-WsbLock([string]$File) {
    try { return (Get-Content -LiteralPath $File -Raw -ErrorAction Stop | ConvertFrom-Json) } catch { return $null }
}

# Project id that holds the lock, or $null (no lock, unreadable, or a dead launcher). No side effects.
function Get-WsbLockHolder([string]$File) {
    if (-not (Test-Path -LiteralPath $File)) { return $null }
    $lock = Read-WsbLock $File
    if ($lock -and (Test-WsbLockAlive $lock)) { return [string]$lock.project }
    return $null
}

function Write-WsbLock([string]$File, [string]$Project, [string]$SandboxId, [bool]$Create) {
    $json = [ordered]@{
        project = $Project; pid = $PID; processStart = (Get-WsbProcessStart)
        sandboxId = $SandboxId; startedAt = (Get-Date).ToUniversalTime().ToString('o')
    } | ConvertTo-Json -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $mode = if ($Create) { 'CreateNew' } else { 'Create' }
    $fs = [IO.File]::Open($File, $mode, 'Write', 'None')
    try { $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
}

# A lock whose launcher is dead may name a sandbox that the dead launcher started. Stop it (only
# an id from our own lock is ever stopped), then remove the lock. Returns $true if no live lock remains.
function Clear-WsbStaleLock([string]$File) {
    if (-not (Test-Path -LiteralPath $File)) { return $true }
    $lock = Read-WsbLock $File
    if ($lock -and (Test-WsbLockAlive $lock)) { return $false }
    if ($lock -and $lock.sandboxId -and ((Get-WsbRunning) -contains [string]$lock.sandboxId)) {
        [void](Invoke-WsbCli @('stop', '--id', [string]$lock.sandboxId) 60)
    }
    try { [IO.File]::Delete($File) } catch { }
    return (-not (Test-Path -LiteralPath $File))
}

# Returns $null when the lock is ours now, or the id of the project that holds it.
function Enter-WsbLock([hashtable]$Cfg) {
    for ($i = 0; $i -lt 3; $i++) {
        try { Write-WsbLock $Cfg.LockFile $Cfg.Id $null $true; return $null } catch [IO.IOException] { }
        $lock = Read-WsbLock $Cfg.LockFile
        if ($lock -and (Test-WsbLockAlive $lock)) {
            if ([string]$lock.project -eq $Cfg.Id -and [int]$lock.pid -eq $PID) { return $null }
            return [string]$lock.project
        }
        [void](Clear-WsbStaleLock $Cfg.LockFile)
    }
    return 'unknown'
}

function Exit-WsbLock([hashtable]$Cfg) {
    $lock = Read-WsbLock $Cfg.LockFile
    if ($lock -and [string]$lock.project -eq $Cfg.Id -and [int]$lock.pid -eq $PID) {
        try { [IO.File]::Delete($Cfg.LockFile) } catch { }
    }
}

# ---- Sandbox ------------------------------------------------------------------------------------

function New-WsbConfigXml([hashtable]$Cfg) {
    function Esc([string]$s) { return [Security.SecurityElement]::Escape($s) }
    function Folder([string]$h, [string]$s, [bool]$ro) {
        return "<MappedFolder><HostFolder>$(Esc $h)</HostFolder><SandboxFolder>$(Esc $s)</SandboxFolder><ReadOnly>$($ro.ToString().ToLowerInvariant())</ReadOnly></MappedFolder>"
    }
    $folders = @(
        (Folder $Cfg.Project 'C:\project' $true),
        (Folder $Cfg.OutDir 'C:\out' $false)
    )
    if ($Cfg.ToolsDir) { $folders += (Folder $Cfg.ToolsDir 'C:\tools' $true) }
    return '<Configuration><Networking>Disable</Networking><vGPU>Disable</vGPU>' +
        '<ClipboardRedirection>Disable</ClipboardRedirection><PrinterRedirection>Disable</PrinterRedirection>' +
        '<AudioInput>Disable</AudioInput><VideoInput>Disable</VideoInput>' +
        '<MappedFolders>' + ($folders -join '') + '</MappedFolders></Configuration>'
}

# Folders under C:\tools for PATH of each command: the tools that wintools.ps1 added, then the files
# of the user (C:\tools itself, and each folder there with programs in it or in its "bin").
function Get-WsbToolPath([hashtable]$Cfg) {
    if (-not $Cfg.ToolsDir) { return '' }
    $rel = @()
    $known = @('_installers')
    try {
        foreach ($t in @(([IO.File]::ReadAllText((Join-Path $Cfg.StateRoot 'wintools.json')) | ConvertFrom-Json).tools | Sort-Object id)) {
            $known += ($t.path -split '\\')[0]
            if ($t.kind -eq 'portable') { foreach ($b in @($t.bin)) { $rel += ("$($t.path)\$b").TrimEnd('\') } }
        }
    } catch { }   # no tools from winget
    $rel += ''
    foreach ($d in @(Get-ChildItem -LiteralPath $Cfg.ToolsDir -Directory -ErrorAction SilentlyContinue | Sort-Object Name)) {
        if ($known -contains $d.Name) { continue }
        foreach ($sub in '', '\bin') {
            if (Get-ChildItem -Path "$([Management.Automation.WildcardPattern]::Escape($d.FullName + $sub))\*" -File -Include *.exe, *.cmd, *.bat -ErrorAction SilentlyContinue | Select-Object -First 1) {
                $rel += "$($d.Name)$sub"
            }
        }
    }
    $path = ''
    foreach ($r in $rel) {
        # It becomes part of a cmd.exe line, which has a limit of 8191 characters.
        if ($r -notmatch '^[\p{L}\p{N} ._()+,@~\\-]*$' -or $r -match '\.\.') { continue }
        $one = ";C:\tools\$r".TrimEnd('\')
        if ($path.Length + $one.Length -le 1500) { $path += $one }
    }
    return $path
}

function Get-WsbRole([hashtable]$Cfg) {
    if ($Cfg.Mode -eq 'Gui') { return 'ExistingLogin' } else { return 'System' }
}

# Runs one command line in the sandbox. Returns @{ Ok; ExitCode; Error }.
# On a timeout the guest process keeps running: taskkill and WMI do not work for System in the
# sandbox ("user name or password is incorrect"), so the caller stops the sandbox instead.
function Invoke-WsbExec([hashtable]$Cfg, [hashtable]$Shared, [string]$CommandLine, [string]$Dir, [int]$TimeoutSec) {
    $a = @('exec', '--id', $Shared.SandboxId, '-r', (Get-WsbRole $Cfg))
    if ($Dir) { $a += @('-d', $Dir) }
    $a += @('-c', $CommandLine, '--raw')
    $r = Invoke-WsbCli $a $TimeoutSec $Shared
    if ($r.TimedOut) {
        return @{ Ok = $false; ExitCode = $null; Error = "timeout after $TimeoutSec s" }
    }
    $text = ($r.Out + ' ' + $r.Err).Trim()
    $j = $null
    try { $j = $r.Out | ConvertFrom-Json } catch { }
    if ($r.ExitCode -eq 0 -and $j -and $null -ne $j.ExitCode) {
        return @{ Ok = $true; ExitCode = [int]$j.ExitCode; Error = $null }
    }
    if ($text.Length -gt 400) { $text = $text.Substring(0, 400) }
    if ($text -match '0x80070520' -and $Cfg.Mode -eq 'Gui') {
        $text = 'Gui mode: the sandbox has no signed-in user session. Open the RDP window (wsb connect) and sign in, then retry. ' + $text
    }
    return @{ Ok = $false; ExitCode = $null; Error = "wsb exec failed: $text" }
}

# Lazy start. Returns $null on success, or an error text.
function Start-WsbSandbox([hashtable]$Cfg, [hashtable]$Shared) {
    $holder = Enter-WsbLock $Cfg
    if ($holder) { return "Windows Sandbox is used by project $holder" }
    $xml = New-WsbConfigXml $Cfg
    # 0x800705AA (insufficient resources) is seen right after another sandbox was stopped.
    for ($try = 0; $try -lt 4; $try++) {
        $r = Invoke-WsbCli @('start', '--raw', '-c', $xml) 90
        if (($r.Out + $r.Err) -notmatch '0x800705AA') { break }
        Start-Sleep -Seconds 4
    }
    $id = $null
    try { $id = ($r.Out | ConvertFrom-Json).Id } catch { }
    if ($r.ExitCode -ne 0 -or -not $id -or $id -notmatch $script:WsbGuidRe) {
        Exit-WsbLock $Cfg
        $t = ($r.Out + ' ' + $r.Err).Trim()
        if ($t -match '0x800401F6') { return 'Windows Sandbox is already running and was not started by puddibox (close it first)' }
        if ($t.Length -gt 400) { $t = $t.Substring(0, 400) }
        return "wsb start failed: $t"
    }
    $Shared.SandboxId = $id
    $Shared.ShareCount = 0
    Write-WsbLock $Cfg.LockFile $Cfg.Id $id $false
    if ($Cfg.Mode -eq 'Gui') {
        # Opens the RDP window; do not wait for it.
        $psi = New-Object Diagnostics.ProcessStartInfo
        $psi.FileName = (Get-WsbExe)
        $psi.Arguments = "connect --id $id"
        $psi.UseShellExecute = $false
        try { [void][Diagnostics.Process]::Start($psi) } catch { }
    }
    # Wait until exec works.
    $limit = if ($Cfg.Mode -eq 'Gui') { 180 } else { 90 }
    $deadline = (Get-Date).AddSeconds($limit)
    $last = ''
    while ((Get-Date) -lt $deadline) {
        if ($Shared.Stop) { return 'stopped' }
        $e = Invoke-WsbExec $Cfg $Shared 'cmd.exe /d /c exit 0' $null 20
        if ($e.Ok) {
            $Shared.Synced = $false
            $Shared.FilesCopied = $null
            $Shared.ToolPath = Get-WsbToolPath $Cfg
            # Smart App Control asks the internet about each installer. Without network an installer
            # hangs for minutes. Off only in this throwaway machine; the host is not touched.
            $sac = 'reg add HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy /v VerifiedAndReputablePolicyState /t REG_DWORD /d 0 /f & echo.| CiTool.exe --refresh'
            $a = @('exec', '--id', $id, '-r', 'System', '-c', "cmd.exe /d /s /c `"($sac) > nul 2>&1`"", '--raw')
            $s = Invoke-WsbCli $a 30 $Shared
            if ($s.ExitCode -ne 0) { Write-WsbBrokerLog $Cfg 'Smart App Control could not be switched off in the sandbox; installers can hang' }
            return $null
        }
        $last = $e.Error
        Start-Sleep -Milliseconds 1500
    }
    Stop-WsbSandbox $Cfg $Shared
    return "sandbox started but exec did not become ready: $last"
}

function Stop-WsbSandbox([hashtable]$Cfg, [hashtable]$Shared) {
    if ($Shared.SandboxId) {
        [void](Invoke-WsbCli @('stop', '--id', [string]$Shared.SandboxId) 60)
        $Shared.SandboxId = $null
        $Shared.ShareCount = 0
    }
    Exit-WsbLock $Cfg
}

# ---- Requests -----------------------------------------------------------------------------------

function Write-WsbBrokerLog([hashtable]$Cfg, [string]$Text) {
    try { Add-Content -LiteralPath $Cfg.BrokerLog -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('o'), $Text) } catch { }
}

# Response file: the agent may have planted a link at the target, so remove it first and
# create the new file exclusively (never writes through a link).
function Write-WsbResponse([hashtable]$Cfg, [string]$Id, $ExitCode, [string]$Started, [string]$Finished, [string]$ErrorText) {
    $logName = "$Id.log"
    $log = if (Test-Path -LiteralPath (Join-Path $Cfg.OutDir $logName) -PathType Leaf) { $logName } else { $null }
    $json = [ordered]@{
        schema = 1; id = $Id; exitCode = $ExitCode; startedAt = $Started; finishedAt = $Finished
        log = $log; error = $(if ($ErrorText) { $ErrorText } else { $null })
    } | ConvertTo-Json -Compress
    $final = Join-Path $Cfg.ResDir "$Id.json"
    $tmp = Join-Path $Cfg.ResDir "$Id.tmp"
    Remove-WsbEntry $tmp
    Remove-WsbEntry $final
    $bytes = New-Object Text.UTF8Encoding($false)
    $fs = [IO.File]::Open($tmp, 'CreateNew', 'Write', 'None')
    try { $b = $bytes.GetBytes($json); $fs.Write($b, 0, $b.Length) } finally { $fs.Dispose() }
    [IO.File]::Move($tmp, $final)
}

# Validates a parsed request. Returns an error text, or $null and fills $Out.
function Test-WsbRequest($Req, [string]$FileId, [hashtable]$Out) {
    function Prop($o, [string]$n) { $p = $o.PSObject.Properties[$n]; if ($p) { return $p.Value } else { return $null } }
    function IsInt($v) {
        return (($v -is [int] -or $v -is [long]) -or (($v -is [double] -or $v -is [decimal]) -and $v -eq [math]::Floor($v)))
    }
    if ($Req -isnot [psobject] -or $Req -is [string]) { return 'request is not a JSON object' }
    $schema = Prop $Req 'schema'
    if (-not (IsInt $schema) -or [int]$schema -ne 1) { return 'unsupported schema (expected 1)' }
    $id = Prop $Req 'id'
    if ($id -isnot [string] -or $id -cne $FileId) { return 'id does not match the file name' }
    $cmd = Prop $Req 'command'
    if ($cmd -isnot [string] -or $cmd.Length -lt 1) { return 'command missing' }
    if ($cmd.Length -gt $script:WsbMaxCommandChars) { return "command longer than $($script:WsbMaxCommandChars) characters" }
    if ($cmd -cmatch '[\x00-\x08\x0A-\x1F\x7F]') { return 'command contains control characters' }
    $cwd = Prop $Req 'cwd'
    if ($null -eq $cwd) { $cwd = '.' }
    if ($cwd -isnot [string]) { return 'cwd is not a string' }
    if ($cwd.Length -lt 1 -or $cwd.Length -gt 200) { return 'cwd length is not 1..200' }
    if ($cwd -match '\.\.' -or $cwd.Contains(':') -or $cwd -match '^[\\/]') { return 'cwd must be a relative path without .. or :' }
    if ($cwd -notmatch '^[\p{L}\p{N}_.@+,=~() \\/-]+$') { return 'cwd has characters outside the safe set' }
    $t = Prop $Req 'timeoutSec'
    if ($null -eq $t) { $t = 600 }
    if (-not (IsInt $t) -or [int]$t -lt 1 -or [int]$t -gt 3600) { return 'timeoutSec must be an integer 1..3600' }
    $sync = Prop $Req 'sync'
    if ($null -eq $sync) { $sync = $true }
    if ($sync -isnot [bool]) { return 'sync must be a boolean' }
    $reason = Prop $Req 'reason'
    if ($null -eq $reason) { $reason = '' }
    if ($reason -isnot [string]) { return 'reason is not a string' }
    if ($reason.Length -gt 200) { return 'reason longer than 200 characters' }
    if ($reason -cmatch '[\x00-\x1F\x7F]') { return 'reason contains control characters' }
    $Out.Reason = $reason
    $Out.Command = $cmd
    $Out.Cwd = ($cwd -replace '/', '\').Trim()
    $Out.TimeoutSec = [int]$t
    $Out.Sync = $sync
    return $null
}

# Reads at most MaxRequestBytes + 1 bytes; never follows a link (checked before, and the
# content is only parsed, never executed or returned).
function Read-WsbRequestFile([System.IO.FileSystemInfo]$Item) {
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return @{ Error = 'request is a link' } }
    if ($Item.Attributes -band [IO.FileAttributes]::Directory) { return @{ Error = 'request is a folder' } }
    if ($Item.Length -gt $script:WsbMaxRequestBytes) { return @{ Error = "request larger than $($script:WsbMaxRequestBytes) bytes" } }
    $buf = New-Object byte[] ($script:WsbMaxRequestBytes + 1)
    $fs = [IO.File]::Open($Item.FullName, 'Open', 'Read', 'ReadWrite')
    try { $n = $fs.Read($buf, 0, $buf.Length) } finally { $fs.Dispose() }
    if ($n -gt $script:WsbMaxRequestBytes) { return @{ Error = "request larger than $($script:WsbMaxRequestBytes) bytes" } }
    return @{ Text = [Text.Encoding]::UTF8.GetString($buf, 0, $n) }
}

# ---- Permission (-WindowsSandboxAsk) --------------------------------------------------------------

$script:WsbAskSeconds = 240

# Reads and removes the answer of the user. Returns 'session', 'no' or $null. The extension writes
# the file: {"schema":1,"id":"<request id, or * for any>","answer":"session|no"}.
function Read-WsbAnswer([hashtable]$Cfg, [string]$Id) {
    if (-not (Test-Path -LiteralPath $Cfg.AnswerFile -PathType Leaf)) { return $null }
    $a = $null
    # A half-written file does not parse; it is read again at the next poll.
    try { $a = [IO.File]::ReadAllText($Cfg.AnswerFile) | ConvertFrom-Json } catch { return $null }
    Remove-WsbEntry $Cfg.AnswerFile
    if (-not $a -or $a.schema -ne 1 -or ($a.id -cne '*' -and $a.id -cne $Id)) { return $null }
    if ($a.answer -ceq 'session' -or $a.answer -ceq 'no') { return [string]$a.answer }
    return $null
}

# Returns $null when the agent may use Windows in this session, or the reason of the refusal.
# The user is asked once per session: "no" also holds, until an answer with id "*" changes it.
function Request-WsbPermission([hashtable]$Cfg, [hashtable]$Shared, [string]$Id, [hashtable]$Req) {
    if (-not $Cfg.Ask) { return $null }
    $answer = Read-WsbAnswer $Cfg $Id
    if ($answer) { $Shared.Permission = $answer }
    if (-not $Shared.Permission) {
        $now = (Get-Date).ToUniversalTime()
        $json = [ordered]@{
            schema = 1; id = $Id; reason = $Req.Reason; command = $Req.Command
            askedAt = $now.ToString('o'); expiresAt = $now.AddSeconds($script:WsbAskSeconds).ToString('o')
        } | ConvertTo-Json -Compress
        # Written aside and renamed, so the extension never reads half a file.
        $tmp = "$($Cfg.AskFile).tmp"
        [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding($false)))
        Remove-WsbEntry $Cfg.AskFile
        [IO.File]::Move($tmp, $Cfg.AskFile)
        Write-WsbBrokerLog $Cfg "$Id waits for permission"
        try {
            $deadline = (Get-Date).AddSeconds($script:WsbAskSeconds)
            while (-not $Shared.Stop -and (Get-Date) -lt $deadline) {
                $answer = Read-WsbAnswer $Cfg $Id
                if ($answer) { $Shared.Permission = $answer; break }
                Start-Sleep -Milliseconds 300
            }
        } finally { Remove-WsbEntry $Cfg.AskFile }
        Write-WsbBrokerLog $Cfg "$Id permission: $(if ($answer) { $answer } else { 'no answer' })"
    }
    if ($Shared.Permission -eq 'session') { return $null }
    if ($Shared.Permission -eq 'no') { return 'the user did not allow Windows in this session. Do not ask again; continue without it and say what stays untested.' }
    return 'the user did not answer the permission question. Continue without Windows and say what stays untested.'
}

# Makes a folder in the sandbox equal to a host folder. Returns $null, or an error text.
# A mapped folder shows host changes unreliably after the guest first read it (new files stay
# hidden for minutes, measured). A share made now shows the current state, so every copy uses a
# fresh share; the same sandbox path cannot be refreshed.
function Copy-WsbFolder([hashtable]$Cfg, [hashtable]$Shared, [string]$HostDir, [string]$GuestDir, [string]$Options, [string]$LogName, [int]$TimeoutSec) {
    $n = [int]$Shared.ShareCount + 1
    $sh = Invoke-WsbCli @('share', '--id', [string]$Shared.SandboxId, '-f', $HostDir, '-s', "C:\snap$n", '--raw') 30 $Shared
    if ($sh.ExitCode -ne 0) { return "wsb share: $(($sh.Out + ' ' + $sh.Err).Trim())" }
    $Shared.ShareCount = $n
    $cl = "cmd.exe /d /s /c `"robocopy C:\snap$n $GuestDir /MIR $Options /NFL /NDL /NJH /NJS > C:\out\$LogName 2>&1`""
    $s = Invoke-WsbExec $Cfg $Shared $cl $null $TimeoutSec
    if (-not $s.Ok) { return $s.Error }
    if ($s.ExitCode -ge 8) { return "robocopy exit $($s.ExitCode), see $LogName" }
    return $null
}

# What is not copied to C:\work: the volumes, and the environment files that the agent does not see either.
# Only plain names: the text goes into a command line. This stops reading by accident. C:\project still has them.
function Get-WsbCopyOptions([hashtable]$Cfg) {
    $names = @($Cfg.HiddenEnv | Where-Object { $_ } | ForEach-Object { $_.Split('/')[-1].ToLowerInvariant() } | Where-Object { $_ -match '^[\w.-]+$' } | Sort-Object -Unique)
    return '/XD .venv node_modules' + $(if ($names) { " /XF $($names -join ' ')" } else { '' })
}

function Invoke-WsbRequestItem([hashtable]$Cfg, [hashtable]$Shared, [System.IO.FileSystemInfo]$Item) {
    $m = [regex]::Match($Item.Name, '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$', 'None')
    if (-not $m.Success) {
        # Not a valid request name (a half-written ".tmp" file does not match the *.json filter).
        Write-WsbBrokerLog $Cfg "ignored and removed: bad name"
        Remove-WsbEntry $Item.FullName
        return
    }
    $id = $m.Groups[1].Value
    $started = (Get-Date).ToUniversalTime().ToString('o')
    $read = Read-WsbRequestFile $Item
    Remove-WsbEntry $Item.FullName
    $fail = {
        param($text)
        Write-WsbBrokerLog $Cfg "$id rejected: $text"
        Write-WsbResponse $Cfg $id $null $started ((Get-Date).ToUniversalTime().ToString('o')) $text
    }
    if ($read.Error) { & $fail $read.Error; return }
    $req = $null
    try { $req = $read.Text | ConvertFrom-Json } catch { & $fail 'invalid JSON'; return }
    $v = @{}
    $bad = Test-WsbRequest $req $id $v
    if ($bad) { & $fail $bad; return }

    $refused = Request-WsbPermission $Cfg $Shared $id $v
    if ($refused) { & $fail $refused; return }

    Write-WsbBrokerLog $Cfg "$id run: cwd=$($v.Cwd) timeout=$($v.TimeoutSec) sync=$($v.Sync) command=$($v.Command)"
    # Every runtime share costs a little; a fresh sandbox resets the count.
    if ($Shared.SandboxId -and [int]$Shared.ShareCount -ge 100) { Stop-WsbSandbox $Cfg $Shared }
    if (-not $Shared.SandboxId) {
        $err = Start-WsbSandbox $Cfg $Shared
        if ($err) { & $fail $err; return }
    }
    if ($v.Sync -or -not $Shared.Synced) {
        # The first run always syncs: C:\work does not exist yet.
        $err = Copy-WsbFolder $Cfg $Shared $Cfg.Project 'C:\work' (Get-WsbCopyOptions $Cfg) "$id.sync.log" $v.TimeoutSec
        if ($err) { & $fail "sync failed: $err"; return }
        $Shared.Synced = $true
    }
    # C:\files on every run, also with --no-sync. An empty folder is copied once, or to empty the copy.
    if (Test-WsbIsLink $Cfg.FilesDir) { & $fail 'the files folder is a link'; return }
    $any = @(Get-ChildItem -LiteralPath $Cfg.FilesDir -Force -ErrorAction SilentlyContinue | Select-Object -First 1).Count -gt 0
    if ($any -or $Shared.FilesCopied -ne 'empty') {
        $err = Copy-WsbFolder $Cfg $Shared $Cfg.FilesDir 'C:\files' '' "$id.files.log" $v.TimeoutSec
        if ($err) { & $fail "copy of the files folder failed: $err"; return }
        $Shared.FilesCopied = $(if ($any) { 'full' } else { 'empty' })
    }
    # Parentheses make the redirection apply to the whole command line (a & b | c).
    # The tools come last in PATH, so they never replace a Windows command.
    $set = if ($Shared.ToolPath) { "set `"PATH=%PATH%$($Shared.ToolPath)`"& " } else { '' }
    $cl = "cmd.exe /d /s /c `"$set($($v.Command)) > C:\out\$id.log 2>&1`""
    $dir = if ($v.Cwd -eq '.') { 'C:\work' } else { "C:\work\$($v.Cwd)" }
    $e = Invoke-WsbExec $Cfg $Shared $cl $dir $v.TimeoutSec
    $finished = (Get-Date).ToUniversalTime().ToString('o')
    if ($e.Ok) {
        Write-WsbBrokerLog $Cfg "$id done: exit $($e.ExitCode)"
        Write-WsbResponse $Cfg $id $e.ExitCode $started $finished $null
        return
    }
    if ($Shared.Stop) { return }
    Write-WsbBrokerLog $Cfg "$id failed: $($e.Error)"
    Write-WsbResponse $Cfg $id $null $started $finished $e.Error
    # A timed out command may still run in the guest: stop the sandbox; the next request starts a new one.
    if ($e.Error -like 'timeout*') { Stop-WsbSandbox $Cfg $Shared }
}

function Invoke-WsbBroker([hashtable]$Cfg, [hashtable]$Shared) {
    $ErrorActionPreference = 'Stop'
    Write-WsbBrokerLog $Cfg "broker started (mode $($Cfg.Mode))"
    while (-not $Shared.Stop) {
        try {
            if ((Test-WsbIsLink $Cfg.WinqDir) -or (Test-WsbIsLink $Cfg.ReqDir) -or (Test-WsbIsLink $Cfg.ResDir)) {
                # Never read or write through a queue folder that became a link.
                if (-not $Shared.LinkWarned) { Write-WsbBrokerLog $Cfg 'queue folder is a link; requests are ignored'; $Shared.LinkWarned = $true }
                Start-Sleep -Milliseconds 1000
                continue
            }
            foreach ($item in @(Get-ChildItem -LiteralPath $Cfg.ReqDir -Force -Filter '*.json' -ErrorAction SilentlyContinue)) {
                if ($Shared.Stop) { break }
                try { Invoke-WsbRequestItem $Cfg $Shared $item } catch { Write-WsbBrokerLog $Cfg "request error: $_" }
            }
        } catch { Write-WsbBrokerLog $Cfg "loop error: $_" }
        Start-Sleep -Milliseconds 300
    }
    Write-WsbBrokerLog $Cfg 'broker stopped'
}

# ---- Broker lifecycle (called by the launcher) ----------------------------------------------------

function Start-WsbBroker([hashtable]$Cfg, [string]$LibPath) {
    $shared = [hashtable]::Synchronized(@{ Stop = $false; SandboxId = $null; ExecPid = 0; Synced = $false; ShareCount = 0; Permission = $null })
    $rs = [runspacefactory]::CreateRunspace()
    $rs.Open()
    $ps = [powershell]::Create()
    $ps.Runspace = $rs
    [void]$ps.AddScript({
        param($lib, $cfg, $shared)
        . $lib
        Invoke-WsbBroker $cfg $shared
    }).AddArgument($LibPath).AddArgument($Cfg).AddArgument($shared)
    $handle = $ps.BeginInvoke()
    return @{ Ps = $ps; Runspace = $rs; Handle = $handle; Shared = $shared; Cfg = $Cfg }
}

# Stops the broker, then the sandbox this launcher started, then releases the lock.
function Stop-WsbBroker($Broker) {
    if (-not $Broker) { return }
    $Broker.Shared.Stop = $true
    if (-not $Broker.Handle.AsyncWaitHandle.WaitOne(20000)) {
        $execPid = [int]$Broker.Shared.ExecPid
        if ($execPid) { try { [Diagnostics.Process]::GetProcessById($execPid).Kill() } catch { } }
        try { $Broker.Ps.Stop() } catch { }
    }
    try { $Broker.Ps.Dispose() } catch { }
    try { $Broker.Runspace.Dispose() } catch { }
    # The runspace is gone; its sandbox id and the lock are cleaned up from here.
    Stop-WsbSandbox $Broker.Cfg $Broker.Shared
}

# ---- Self test (claude-box.ps1 -TestWindowsSandbox) ----------------------------------------------

# Starts a sandbox like a session would, runs a few commands, prints their output, stops it.
# Uses an empty test project, so no project files reach the sandbox. Returns 0 on success.
function Invoke-WsbSelfTest([string]$StateRoot, [string]$Mode) {
    $root = Join-Path $StateRoot 'wsb-selftest'
    $proj = Join-Path $root 'project'
    Clear-WsbFolder $proj
    Set-Content -LiteralPath (Join-Path $proj 'hello.txt') -Value 'hello from the host'
    $cfg = New-WsbConfig 'wsb-selftest' $proj $StateRoot $Mode $null
    $cfg.WinqDir = Join-Path $root 'winq'; $cfg.ReqDir = Join-Path $root 'winq\req'; $cfg.ResDir = Join-Path $root 'winq\res'
    $cfg.FilesDir = Join-Path $root 'winq\files'; $cfg.OutDir = Join-Path $root 'wsb-out'; $cfg.BrokerLog = Join-Path $root 'wsb-broker.log'
    Initialize-WsbFolders $cfg
    $shared = [hashtable]::Synchronized(@{ Stop = $false; SandboxId = $null; ExecPid = 0; Synced = $false; ShareCount = 0; Permission = $null })
    $watch = [Diagnostics.Stopwatch]::StartNew()
    Write-Host "Windows Sandbox test ($Mode): starting..."
    try {
        $err = Start-WsbSandbox $cfg $shared
        if ($err) { Write-Host "FAIL: $err" -ForegroundColor Red; return 1 }
        Write-Host ("Started in {0:N1} s (id {1})" -f $watch.Elapsed.TotalSeconds, $shared.SandboxId)
        $cl = 'cmd.exe /d /s /c "(ver & whoami & type C:\project\hello.txt & ipconfig) > C:\out\selftest.log 2>&1"'
        $e = Invoke-WsbExec $cfg $shared $cl 'C:\' 60
        if (-not $e.Ok) { Write-Host "FAIL: $($e.Error)" -ForegroundColor Red; return 1 }
        Write-Host "--- output (exit $($e.ExitCode)) ---"
        Get-Content -LiteralPath (Join-Path $cfg.OutDir 'selftest.log') -ErrorAction SilentlyContinue | Where-Object { $_.Trim() } | ForEach-Object { Write-Host "  $_" }
        Write-Host "---"
        Write-Host ("OK in {0:N1} s. 'Windows IP Configuration' with no adapter below it means: no network." -f $watch.Elapsed.TotalSeconds) -ForegroundColor Green
        if ($Mode -eq 'Gui') { [void](Read-Host 'The desktop window is open. Press Enter to stop the sandbox') }
        return 0
    } finally {
        Stop-WsbSandbox $cfg $shared
        Write-Host 'Sandbox stopped.'
    }
}
