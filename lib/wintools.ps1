# Tools for Windows Sandbox from winget (claude-box.ps1 -WinTools ...).
#
# "winget download" saves a package and does not install it. Nothing downloaded runs on the host:
# a portable package is unpacked to wintools\<id>\<version>, of any other package only the
# installer is saved, in wintools\_installers. Windows Sandbox sees wintools read-only as C:\tools.
# Needs lib\wsb.ps1 (ConvertTo-WinArgument, Get-WsbRunning, Remove-WsbEntry).

$script:WtIdRe = '^[A-Za-z0-9][A-Za-z0-9_+-]*(\.[A-Za-z0-9_+-]+){1,7}$'
$script:WtVersionRe = '^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$'
$script:WtMaxEntries = 100000
$script:WtMaxBytes = 8GB

# One JSON object per line. ASCII only, so the console code page does not matter.
function Write-WtLine($Object) {
    $json = $Object | ConvertTo-Json -Compress -Depth 6
    $json = [regex]::Replace($json, '[^\x20-\x7E]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
    [Console]::Out.WriteLine($json)
}
function Write-WtStatus([string]$Text) { Write-WtLine ([ordered]@{ type = 'status'; text = $Text }) }

# Errors for the user: "code|text".
function Stop-Wt([string]$Code, [string]$Text) { throw "wt:$Code|$Text" }

function New-WtConfig([string]$Root) {
    return @{
        Dir = Join-Path $Root 'wintools'
        # Outside wintools: Windows Sandbox does not see them.
        Index = Join-Path $Root 'state\wintools.json'
        Staging = Join-Path $Root 'state\wintools-staging'
    }
}

function Invoke-WtWinget([string[]]$CliArgs, [int]$TimeoutSec) {
    $exe = Get-Command winget.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $exe) { Stop-Wt 'no-winget' 'winget is not installed on this computer.' }
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $exe.Source
    $all = $CliArgs + @('--source', 'winget', '--disable-interactivity', '--output-locale', 'en-US')
    $psi.Arguments = (($all | ForEach-Object { ConvertTo-WinArgument $_ }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $p = [Diagnostics.Process]::Start($psi)
    try {
        $p.StandardInput.Close()
        $so = $p.StandardOutput.ReadToEndAsync()
        $se = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($TimeoutSec * 1000)) {
            try { $p.Kill() } catch { }
            Stop-Wt 'network' "winget did not finish in $TimeoutSec s."
        }
        [void]$so.Wait(5000); [void]$se.Wait(5000)
        return @{ ExitCode = $p.ExitCode; Out = ($so.Result -replace "`r", '') }
    } finally { $p.Dispose() }
}

function Stop-WtWinget($Result, [string]$Id) {
    switch ('{0:X8}' -f $Result.ExitCode) {
        '8A150011' { Stop-Wt 'hash' "The checksum of $Id does not match. Nothing was added." }
        '8A150014' { Stop-Wt 'not-found' "winget has no package $Id." }
        '8A150010' { Stop-Wt 'not-found' "$Id has no version for 64-bit Windows." }
        '8A150008' { Stop-Wt 'network' "The download of $Id failed." }
    }
    $last = @($Result.Out -split "`n" | Where-Object { $_.Trim() -and $_ -notmatch '^[\s\-\\|/]*$' }) | Select-Object -Last 1
    Stop-Wt 'failed' ("winget failed ({0:X8}): {1}" -f $Result.ExitCode, "$last".Trim())
}

# ---- Index of the tools from winget --------------------------------------------------------------

# A date of the index as ISO text in UTC, or $null. Newer PowerShell versions read such text as a date.
function Get-WtDate($Value) {
    if ($Value -is [DateTime]) { return $Value.ToUniversalTime().ToString('o') }
    $d = [DateTimeOffset]::MinValue
    if ($Value -isnot [string] -or -not [DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$d)) { return $null }
    return $d.UtcDateTime.ToString('o')
}
function Get-WtNow { return [DateTime]::UtcNow.ToString('o') }

# CheckedAt: the last check for updates. installedAt of a tool: when this version was added; older launchers
# called it addedAt. $null when it is not known.
function Read-WtIndex($T) {
    $r = @{ Tools = @(); Old = @(); CheckedAt = $null }
    if (-not (Test-Path -LiteralPath $T.Index)) { return $r }
    try { $j = [IO.File]::ReadAllText($T.Index) | ConvertFrom-Json } catch { Stop-Wt 'failed' "Cannot read $($T.Index)." }
    $r.Tools = @($j.tools | Where-Object { $_ } | ForEach-Object {
        $at = Get-WtDate $_.installedAt
        if (-not $at) { $at = Get-WtDate $_.addedAt }
        $_ | Select-Object -Property * -ExcludeProperty addedAt, installedAt | Add-Member -NotePropertyName installedAt -NotePropertyValue $at -PassThru
    })
    $r.CheckedAt = Get-WtDate $j.checkedAt
    $r.Old = @($j.old | Where-Object { $_ })
    return $r
}

function Write-WtIndex($T, $Index) {
    $json = [ordered]@{ schema = 1; checkedAt = $Index.CheckedAt; tools = @($Index.Tools); old = @($Index.Old) } | ConvertTo-Json -Depth 6
    $tmp = "$($T.Index).tmp"
    [IO.File]::WriteAllText($tmp, $json)
    if (Test-Path -LiteralPath $T.Index) { [IO.File]::Replace($tmp, $T.Index, [NullString]::Value) } else { [IO.File]::Move($tmp, $T.Index) }
}

# One process at a time changes the index. Returns $null when another one still works after the wait.
function Enter-WtLock([int]$WaitMs) {
    $mutex = New-Object Threading.Mutex($false, 'Local\puddibox-wintools')
    try { $mine = $mutex.WaitOne($WaitMs) } catch [Threading.AbandonedMutexException] { $mine = $true }
    if ($mine) { return $mutex }
    $mutex.Dispose()
    return $null
}
function Exit-WtLock($Mutex) { if ($Mutex) { $Mutex.ReleaseMutex(); $Mutex.Dispose() } }

# Notes a check for updates. The result of the check counts more than the date, so nothing here stops it.
function Save-WtCheck($T) {
    $lock = $null
    try {
        $lock = Enter-WtLock 5000
        if (-not $lock) { return }
        $index = Read-WtIndex $T
        $index.CheckedAt = Get-WtNow
        Write-WtIndex $T $index
    } catch { } finally { Exit-WtLock $lock }
}

# When wsb exists but does not answer, a sandbox may be running.
function Test-WtSandboxRuns {
    if (-not (Get-WsbExe)) { return $false }
    $running = Get-WsbRunning
    return ($null -eq $running -or @($running).Count -gt 0)
}

# Old versions wait until no Windows Sandbox can have them open. Only paths that this file wrote.
function Clear-WtOld($T, $Index) {
    if (-not $Index.Old.Count) { return }
    if (Test-WtSandboxRuns) { return }
    $left = @()
    foreach ($rel in $Index.Old) {
        $full = Join-Path $T.Dir $rel
        if ($rel -match '\.\.|:|^[\\/]' -or -not $rel) { continue }
        try {
            Remove-WsbEntry $full
            $parent = Split-Path $full -Parent
            if ((Split-Path $rel -Parent) -and (Split-Path $rel -Parent) -ne '_installers' -and
                -not [IO.Directory]::GetFileSystemEntries($parent).Count) { [IO.Directory]::Delete($parent) }
        } catch { $left += $rel }
    }
    $Index.Old = $left
    Write-WtIndex $T $Index
}

# ---- Reading winget ------------------------------------------------------------------------------

function Search-Wt([string]$Query) {
    $q = $Query.Trim()
    if (-not $q -or $q.Length -gt 100 -or $q -match '^-|[\x00-\x1F]') { Stop-Wt 'failed' 'Give a name to search for.' }
    $r = Invoke-WtWinget @('search', '--query', $q, '--count', '20') 60
    if (('{0:X8}' -f $r.ExitCode) -eq '8A150014') { return , @() }
    if ($r.ExitCode -ne 0) { Stop-WtWinget $r $q }
    $lines = @($r.Out -split "`n")
    $h = -1
    for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '^-{10,}\s*$') { $h = $i - 1; break } }
    # The progress spinner can be on the same line, before the header.
    $head = if ($h -ge 0) { [regex]::Match($lines[$h], 'Name\s+Id\s+Version.*$') } else { $null }
    if (-not $head -or -not $head.Success) { Stop-Wt 'failed' 'The answer of winget has an unknown form.' }
    $idAt = $head.Value.IndexOf(' Id') + 1
    $verAt = $head.Value.IndexOf(' Version') + 1
    $list = @()
    foreach ($l in $lines[($h + 2)..($lines.Count)]) {
        if (-not $l) { continue }
        # Wide characters in a name take two columns and move the rest: find the id by its form then.
        $m = $null
        if ($l.Length -gt $verAt) {
            $id = $l.Substring($idAt, $verAt - $idAt).Trim()
            if ($id -match $script:WtIdRe) {
                $m = @{ Name = $l.Substring(0, $idAt).Trim(); Id = $id; Version = ($l.Substring($verAt).Trim() -split '\s+')[0] }
            }
        }
        if (-not $m) {
            $x = [regex]::Match($l, '^(.+?)\s+([A-Za-z0-9][A-Za-z0-9_+-]*(?:\.[A-Za-z0-9_+-]+)+)\s+(\S*\d\S*)')
            if ($x.Success -and $x.Groups[2].Value -match $script:WtIdRe) { $m = @{ Name = $x.Groups[1].Value.Trim(); Id = $x.Groups[2].Value; Version = $x.Groups[3].Value } }
        }
        if ($m) { $list += [ordered]@{ id = $m.Id; name = $m.Name; version = $m.Version } }
    }
    return , $list
}

function Get-WtInfo([string]$Id) {
    if ($Id -notmatch $script:WtIdRe) { Stop-Wt 'not-found' 'Not a winget package id.' }
    $kind = 'portable'
    $r = Invoke-WtWinget @('show', '--id', $Id, '--exact', '--architecture', 'x64', '--installer-type', 'portable') 60
    # Without a portable form winget shows the package without a checksum, or says "no applicable
    # installer". Any other error must not turn a portable tool into an installer.
    if ($r.ExitCode -ne 0 -and ('{0:X8}' -f $r.ExitCode) -ne '8A150010') { Stop-WtWinget $r $Id }
    if ($r.ExitCode -ne 0 -or $r.Out -notmatch '(?i)\b[0-9a-f]{64}\b') {
        $kind = 'installer'
        $r = Invoke-WtWinget @('show', '--id', $Id, '--exact', '--architecture', 'x64') 60
        if ($r.ExitCode -ne 0) { Stop-WtWinget $r $Id }
    }
    function Field([string]$Name) {
        $m = [regex]::Match($r.Out, "(?m)^\s*$Name`: *(\S.*)$")
        if ($m.Success) { return $m.Groups[1].Value.Trim() } else { return $null }
    }
    $name = [regex]::Match($r.Out, '(?m)Found (.+) \[' + [regex]::Escape($Id) + '\]')
    $url = Field 'License Url'
    if ($url -notmatch '^https?://') { $url = $null }
    return [ordered]@{
        id = $Id; name = $(if ($name.Success) { $name.Groups[1].Value } else { $Id }); version = (Field 'Version')
        publisher = (Field 'Publisher'); kind = $kind; license = (Field 'License'); licenseUrl = $url
    }
}

# The few plain values that are needed from the manifest that "winget download" saves.
function Read-WtManifest([string]$File) {
    $text = [IO.File]::ReadAllText($File) -replace "`r", ''
    function Value([string]$Key, [string]$In) {
        $m = [regex]::Match($In, "(?m)^[ -]*$Key`: *(.+)$")
        if (-not $m.Success) { return $null }
        return $m.Groups[1].Value.Trim().Trim('"', "'")
    }
    $at = $text.IndexOf("`nInstallers:")
    if ($at -lt 0) { Stop-Wt 'failed' 'The manifest from winget has an unknown form.' }
    $inst = $text.Substring($at)
    $files = @()
    foreach ($m in [regex]::Matches($inst, '(?m)^ *- RelativeFilePath: *(.+)(?:\n +PortableCommandAlias: *(.+))?$')) {
        $files += @{ Path = $m.Groups[1].Value.Trim().Trim('"', "'") -replace '/', '\'; Alias = $m.Groups[2].Value.Trim().Trim('"', "'") }
    }
    $needs = @([regex]::Matches($inst, '(?m)^ *- PackageIdentifier: *(\S+)') | ForEach-Object { $_.Groups[1].Value })
    $cmd = [regex]::Match($inst, '(?m)^ *Commands:\n *- *(.+)$')
    return @{
        Version = (Value 'PackageVersion' $text); Name = (Value 'PackageName' $text); Publisher = (Value 'Publisher' $text)
        Type = (Value 'InstallerType' $inst); Nested = (Value 'NestedInstallerType' $inst); Sha256 = (Value 'InstallerSha256' $inst)
        Silent = (Value 'Silent' $inst); Custom = (Value 'Custom' $inst)
        Command = $(if ($cmd.Success) { $cmd.Groups[1].Value.Trim().Trim('"', "'") } else { $null })
        Files = $files; Needs = $needs
    }
}

# ---- Add and remove ------------------------------------------------------------------------------

# Unpacks a ZIP. Refuses everything that could land outside $Dest, and links.
function Expand-WtZip([string]$Zip, [string]$Dest) {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    [void][IO.Directory]::CreateDirectory($Dest)
    $a = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        if ($a.Entries.Count -gt $script:WtMaxEntries) { Stop-Wt 'unsafe-archive' 'The archive has too many files.' }
        $left = [long]$script:WtMaxBytes
        $buf = New-Object byte[] 1048576
        foreach ($e in $a.Entries) {
            $name = $e.FullName -replace '/', '\'
            $isDir = $name.EndsWith('\')
            $parts = @($name.TrimEnd('\') -split '\\')
            $isLink = ((($e.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) -or ($e.ExternalAttributes -band 0x400)
            $bad = $isLink -or $name -match '[\x00-\x1F:*?"<>|]'
            foreach ($p in $parts) {
                if (-not $p -or $p -match '^\.+$|[. ]$' -or $p -match '^(?i)(con|prn|aux|nul|com\d|lpt\d)(\.|$)') { $bad = $true }
            }
            if ($bad) { Stop-Wt 'unsafe-archive' "The archive has an unsafe entry: $($name -replace '[\x00-\x1F]', '?')" }
            # \\?\ allows paths over 260 characters.
            $full = "\\?\$Dest\$($parts -join '\')"
            if ($isDir) { [void][IO.Directory]::CreateDirectory($full); continue }
            [void][IO.Directory]::CreateDirectory($full.Substring(0, $full.LastIndexOf('\')))
            $in = $e.Open()
            try {
                $out = [IO.File]::Open($full, 'CreateNew', 'Write', 'None')
                try {
                    # Counts real bytes; the size in the archive can lie.
                    while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
                        $left -= $n
                        if ($left -lt 0) { Stop-Wt 'unsafe-archive' 'The archive is too large.' }
                        $out.Write($buf, 0, $n)
                    }
                } finally { $out.Dispose() }
            } finally { $in.Dispose() }
        }
    } finally { $a.Dispose() }
}

# Virus scanners keep new files open for a moment.
function Move-WtEntry([string]$From, [string]$To) {
    for ($i = 0; ; $i++) {
        try { if (Test-Path -LiteralPath $From -PathType Container) { [IO.Directory]::Move($From, $To) } else { [IO.File]::Move($From, $To) }; return }
        catch { if ($i -ge 9) { throw }; Start-Sleep -Milliseconds 500 }
    }
}

function Get-WtSilentSwitches($M) {
    $safe = '^[A-Za-z0-9 /=_.,:+-]*$'
    $default = @{ burn = '/quiet /norestart'; inno = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'; nullsoft = '/S'; wix = '/qn /norestart'; msi = '/qn /norestart' }
    $s = $M.Silent
    if (-not $s -or $s -notmatch $safe) { $s = $default[[string]$M.Type] }
    if ($s -and $M.Custom -and $M.Custom -match $safe) { $s = "$s $($M.Custom)" }
    return $s
}

function Add-Wt($T, [string]$Id) {
    Write-WtStatus "Looking up $Id"
    $info = Get-WtInfo $Id
    $index = Read-WtIndex $T
    $have = $index.Tools | Where-Object { $_.id -eq $Id } | Select-Object -First 1
    if ($have -and $have.version -eq $info.version -and (Test-Path -LiteralPath (Join-Path $T.Dir $have.path))) {
        return [ordered]@{ changed = $false; tool = $have }
    }
    Remove-WsbEntry $T.Staging
    $dl = Join-Path $T.Staging 'download'
    [void][IO.Directory]::CreateDirectory($dl)
    Write-WtStatus "Downloading $($info.name) $($info.version)"
    $a = @('download', '--id', $Id, '--exact', '--architecture', 'x64', '--skip-dependencies', '--accept-package-agreements', '--download-directory', $dl)
    if ($info.kind -eq 'portable') { $a += @('--installer-type', 'portable') }
    $r = Invoke-WtWinget $a 1800
    if ($r.ExitCode -ne 0) { Stop-WtWinget $r $Id }
    $yaml = @([IO.Directory]::GetFiles($dl, '*.yaml'))
    $file = @([IO.Directory]::GetFiles($dl) | Where-Object { $_ -notlike '*.yaml' })
    if ($yaml.Count -ne 1 -or $file.Count -ne 1) { Stop-Wt 'failed' 'winget saved unexpected files.' }
    $m = Read-WtManifest $yaml[0]
    if ($m.Version -notmatch $script:WtVersionRe -or $m.Version -match '\.$|\.\.') { Stop-Wt 'failed' 'The version number has an unknown form.' }

    Write-WtStatus 'Checking'
    # winget checked it already; this also covers the time since then.
    $sha = [Security.Cryptography.SHA256]::Create()
    $fs = [IO.File]::OpenRead($file[0])
    try { $hash = [BitConverter]::ToString($sha.ComputeHash($fs)) -replace '-', '' } finally { $fs.Dispose(); $sha.Dispose() }
    if ($hash -ne $m.Sha256) { Stop-Wt 'hash' "The checksum of $Id does not match. Nothing was added." }

    $ready = Join-Path $T.Staging 'ready'
    $bin = @()
    $run = $null
    if ($info.kind -eq 'portable') {
        Write-WtStatus 'Unpacking'
        $rel = "$Id\$($m.Version)"
        if ($m.Type -eq 'zip') {
            Expand-WtZip $file[0] $ready
            foreach ($f in $m.Files) {
                if ($f.Path -match '\.\.|:|^\\' -or -not (Test-Path -LiteralPath (Join-Path $ready $f.Path) -PathType Leaf)) { continue }
                $bin += [string](Split-Path $f.Path -Parent)
                # The package wants another command name than the file has.
                $leaf = [IO.Path]::GetFileNameWithoutExtension($f.Path)
                if ($f.Alias -match '^[A-Za-z0-9._+-]+$' -and ($f.Alias -replace '\.exe$') -ne $leaf -and $f.Path -notmatch '[%&^!"]') {
                    [void][IO.Directory]::CreateDirectory((Join-Path $ready '_alias'))
                    [IO.File]::WriteAllText((Join-Path $ready "_alias\$($f.Alias -replace '\.exe$').cmd"), "@`"%~dp0..\$($f.Path)`" %*`r`n")
                    $bin += '_alias'
                }
            }
            if (-not $bin.Count) { Stop-Wt 'failed' 'The archive does not have the programs that winget lists.' }
        } else {
            [void][IO.Directory]::CreateDirectory($ready)
            $n = if ($m.Command -match '^[A-Za-z0-9_+-]+$') { $m.Command } else { ($Id -split '\.')[-1] }
            [IO.File]::Move($file[0], (Join-Path $ready "$n.exe"))
            $bin = @('')
        }
        $bin = @($bin | Select-Object -Unique)
    } else {
        $ext = [IO.Path]::GetExtension($file[0]).ToLowerInvariant()
        $sw = Get-WtSilentSwitches $m
        if ($ext -notin '.exe', '.msi') { Stop-Wt 'failed' "$Id has a package form that is not supported ($ext)." }
        $rel = "_installers\$Id-$($m.Version)"
        [void][IO.Directory]::CreateDirectory($ready)
        [IO.File]::Move($file[0], (Join-Path $ready "setup$ext"))
        # One command for the agent; more switches can follow. Without known switches it would open a window.
        if ($sw) {
            $line = if ($ext -eq '.msi') { "msiexec /i `"%~dp0setup.msi`" $sw %*" } else { "`"%~dp0setup.exe`" $sw %*" }
            [IO.File]::WriteAllText((Join-Path $ready 'install.cmd'), "@echo off`r`n$line`r`nexit /b %errorlevel%`r`n")
            $run = "C:\tools\$rel\install.cmd"
        }
    }

    $dest = Join-Path $T.Dir $rel
    [void][IO.Directory]::CreateDirectory((Split-Path $dest -Parent))
    if (Test-Path -LiteralPath $dest) {
        # Only a folder that this file made earlier may be replaced.
        if (-not ($index.Old -contains $rel) -and -not ($have -and $have.path -eq $rel)) { Stop-Wt 'failed' "$dest already exists. Move it away first." }
        if (Test-WtSandboxRuns) { Stop-Wt 'busy' 'Windows Sandbox uses this version. Close it first.' }
        Remove-WsbEntry $dest
    }
    # Written down first: if this process is killed after the move, the next call knows the folder is ours.
    $index.Old = @(@($index.Old | Where-Object { $_ -ne $rel }) + @($rel))
    Write-WtIndex $T $index
    Move-WtEntry $ready $dest
    $tool = [ordered]@{
        id = $Id; name = $(if ($m.Name) { $m.Name } else { $info.name }); version = $m.Version; publisher = $m.Publisher
        kind = $info.kind; path = $rel; bin = @($bin); install = $run; needs = @($m.Needs); installedAt = (Get-WtNow)
    }
    $index.Old = @(@($index.Old | Where-Object { $_ -ne $rel }) + @($have | Where-Object { $_ -and $_.path -ne $rel } | ForEach-Object { $_.path }))
    $index.Tools = @(@($index.Tools | Where-Object { $_.id -ne $Id }) + @([pscustomobject]$tool))
    Write-WtIndex $T $index
    Clear-WtOld $T $index
    Remove-WsbEntry $T.Staging
    return [ordered]@{ changed = $true; tool = $tool }
}

function Remove-Wt($T, [string]$Id) {
    $index = Read-WtIndex $T
    $have = $index.Tools | Where-Object { $_.id -eq $Id } | Select-Object -First 1
    if (-not $have) { Stop-Wt 'not-found' "$Id is not in the list." }
    $index.Tools = @($index.Tools | Where-Object { $_.id -ne $Id })
    $index.Old = @(@($index.Old) + @($have.path))
    Write-WtIndex $T $index
    Clear-WtOld $T $index
}

# Files of the user: everything at the top of wintools that did not come from winget.
function Get-WtLocal($T, $Index) {
    if (-not (Test-Path -LiteralPath $T.Dir -PathType Container)) { return , @() }
    $ours = @(@($Index.Tools | ForEach-Object { $_.path }) + @($Index.Old) | Where-Object { $_ } | ForEach-Object { ($_ -split '\\')[0] }) + '_installers'
    return , @(Get-ChildItem -LiteralPath $T.Dir -Force | Where-Object { $ours -notcontains $_.Name } |
        ForEach-Object { [ordered]@{ name = $_.Name; folder = [bool]$_.PSIsContainer } })
}

# Entry point. Returns the exit code.
function Invoke-WinTools([string]$Root, [string]$Action, [string]$ToolId, [string]$Query) {
    $T = New-WtConfig $Root
    $lock = $null
    try {
        [void][IO.Directory]::CreateDirectory((Split-Path $T.Index -Parent))
        if ($Action -in 'Add', 'Remove') {
            if ($ToolId -notmatch $script:WtIdRe) { Stop-Wt 'not-found' 'Not a winget package id.' }
            $lock = Enter-WtLock 0
            if (-not $lock) { Stop-Wt 'busy' 'Another tool is being added or removed.' }
        }
        $r = [ordered]@{ type = 'result' }
        switch ($Action) {
            'Search' { $r.packages = Search-Wt $Query }
            'Info'   { $r.package = Get-WtInfo $ToolId }
            'List'   {
                $i = Read-WtIndex $T
                $r.tools = @($i.Tools); $r.checkedAt = $i.CheckedAt; $r.local = Get-WtLocal $T $i
            }
            'Updates' {
                $failed = @()
                $known = 0
                # A package that is gone from winget stays so. After any other error the check counts as not done.
                $complete = $true
                $r.updates = @(foreach ($tool in (Read-WtIndex $T).Tools) {
                    # Not $t: that is $T, which is still needed below.
                    # One package that winget no longer knows must not hide the others.
                    try { $n = (Get-WtInfo $tool.id).version } catch {
                        if ($_.Exception.Message -like 'wt:no-winget*') { throw }
                        if ($_.Exception.Message -notlike 'wt:not-found*') { $complete = $false }
                        $failed += $tool.id
                        continue
                    }
                    $known++
                    if ($n -and $n -ne $tool.version) { [ordered]@{ id = $tool.id; version = $tool.version; newVersion = $n } }
                })
                $r.failed = @($failed)
                if ($known -and $complete) { Save-WtCheck $T }
                $r.checkedAt = (Read-WtIndex $T).CheckedAt
            }
            'Add'    { $x = Add-Wt $T $ToolId; $r.changed = $x.changed; $r.tool = $x.tool }
            'Remove' { Remove-Wt $T $ToolId; $r.removed = $ToolId }
        }
        Write-WtLine $r
        return 0
    } catch {
        $code = 'failed'; $text = $_.Exception.Message
        if ($text -match '(?s)^wt:([a-z-]+)\|(.*)$') { $code = $Matches[1]; $text = $Matches[2] }
        Write-WtLine ([ordered]@{ type = 'error'; code = $code; text = $text })
        return 1
    } finally {
        if ($lock -and $Action -eq 'Add') { try { Remove-WsbEntry $T.Staging } catch { } }
        Exit-WtLock $lock
    }
}
