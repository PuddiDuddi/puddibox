# What the launcher puts over the project: volumes over folders with packages and build output, read-only
# folders with Git hooks and programs of Git, and an empty file over each environment file. Functions only, so tests can load this
# file. They need Invoke-GitRead of claude-box.ps1 and lib\ignored.ps1.

# A real .env holds secrets; the examples next to it do not.
$EnvFilePattern = '^\.env($|\.)|^\.envrc$'
$EnvExamplePattern = '\.(example|sample|template|dist|defaults)$'

# Windows runs what is in these folders (npm, VS Code, a build). The table names them per kind of project.
function Get-IsolatedTable {
    # ConvertFrom-Json of Windows PowerShell returns an array as one object.
    $json = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'isolated.json') | ConvertFrom-Json
    return @($json | ForEach-Object { $_ })
}

function Test-Link([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    return [bool]($item -and $item.LinkType -and $item.LinkType -ne 'HardLink')
}

# The first part of a relative path that is a link, or ''.
function Get-LinkInPath([string]$Root, [string]$Rel) {
    $at = ''
    foreach ($part in $Rel.Split('/')) {
        $at = $(if ($at) { "$at/$part" } else { $part })
        if (Test-Link (Join-Path $Root $at.Replace('/', '\'))) { return $at }
    }
    return ''
}

function Test-Under([string]$Path, [string[]]$Folders) {
    foreach ($f in $Folders) {
        if ($f -and ($Path -eq $f -or $Path.StartsWith("$f/", [StringComparison]::OrdinalIgnoreCase))) { return $true }
    }
    return $false
}

# Paths of files that Git tracks, and their folders. Nothing may be mounted over them: the agent would see them
# deleted. A project outside of any repository has none.
function Get-TrackedFolders([string]$Root) {
    Initialize-FileScan
    $repository = $false
    for ($at = $Root; $at; $at = Split-Path -Parent $at) { if (Test-Path -LiteralPath (Join-Path $at '.git')) { $repository = $true; break } }
    if (-not $repository) { return , [PuddiboxFiles]::Tracked([string[]]@()) }
    try { return , [PuddiboxFiles]::Tracked((Get-GitList '-c')) }
    catch { throw "Refusing to start: Git could not list the files of the project, so the launcher does not know which folders it may separate from Windows. $_" }
}

# Folders that the user added. '' when the path is fine, else the reason why not.
function Test-IsolatedPath([string]$Rel, [string]$AgentFolders) {
    if (-not $Rel -or $Rel -match '[\x00-\x1f:*?"<>|\\]' -or $Rel.StartsWith('/')) { return 'not a folder relative to the project' }
    foreach ($part in $Rel.Split('/')) { if (-not $part -or $part -match '[. ]$') { return 'not a folder relative to the project' } }
    if ($Rel -match "(?i)(^|/)\.(git|vscode|$AgentFolders)(/|$)") { return 'this folder is protected in another way' }
    if ($Rel -match '(?i)^\.venv(/|$)') { return 'this folder has a volume already' }
    return ''
}

function Read-IsolatedExtra([string]$File, [string]$AgentFolders) {
    try { $extra = (Get-Content -Raw -Encoding UTF8 -LiteralPath $File -ErrorAction Stop | ConvertFrom-Json).extra } catch { return }
    @($extra) | Where-Object { $_ -is [string] -and -not (Test-IsolatedPath $_ $AgentFolders) } | Select-Object -First 100
}

# Walks the project once. Links are not followed; isolated folders and folders that start with a dot are not entered.
#   folders   get a volume, existing ones first; they may not exist yet
#   skipped   the same, but over the limit
#   tracked   stay shared, because Git tracks files in them
#   linked    stay shared, because they are links or behind one
#   envFiles  environment files to hide
#   unread    folders that could not be read
#   gitFolders, gitFiles  the .git of repositories inside the project
# Paths are relative to the project, with '/'. Tracked: of Get-TrackedFolders. Ignored: folders that Git ignores;
# a project file in one of them (a downloaded library) says nothing about this project.
# MaxChars: room in the command line of wslc, which Windows limits.
function Get-MountPlan([string]$Root, $Tracked, [string[]]$Ignored = @(), [string[]]$Extra = @(), [int]$MaxChars = 14000, [int]$Limit = 100) {
    $table = Get-IsolatedTable
    $markers = '^(' + ((@($table | ForEach-Object { $_.markers }) | ForEach-Object { [regex]::Escape($_).Replace('\*', '.*') }) -join '|') + ')$'
    $ignoredSet = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($i in $Ignored) { if ($i.EndsWith('/')) { [void]$ignoredSet.Add($i.TrimEnd('/')) } }
    $found = [ordered]@{}; $envFiles = @(); $unread = @(); $trackedOut = @(); $linked = @(); $gitFolders = @(); $gitFiles = @()
    $stack = New-Object System.Collections.Stack
    $stack.Push(@('', $false))
    while ($stack.Count -gt 0) {
        $rel, $inIgnored = $stack.Pop()
        if ($rel -and $ignoredSet.Contains($rel)) { $inIgnored = $true }
        $dir = $(if ($rel) { Join-Path $Root $rel.Replace('/', '\') } else { $Root })
        $at = $(if ($rel) { "$rel/" } else { '' })
        try { $info = New-Object IO.DirectoryInfo $dir; $files = $info.GetFiles(); $dirs = $info.GetDirectories() }
        catch { $unread += $(if ($rel) { $rel } else { '.' }); continue }
        $here = @()
        foreach ($f in $files) {
            $name = $f.Name
            if ($name -match $markers) { $here += $name }
            elseif ($rel -and $name -eq '.git') { $gitFiles += "$at$name" }
            elseif ($name -match $EnvFilePattern -and $name -notmatch $EnvExamplePattern -and -not (Test-Link $f.FullName)) { $envFiles += "$at$name" }
        }
        # Name of the folder -> whether it is made when it is missing.
        $wanted = @{ 'node_modules' = $false }
        if ($here -and -not $inIgnored) {
            foreach ($t in $table) {
                if (-not ($t.markers | Where-Object { $m = $_; $here | Where-Object { $_ -like $m } })) { continue }
                foreach ($name in $t.folders) { $wanted[$name] = $name -ne 'venv' }
            }
        }
        if (-not $rel) { $wanted.Remove('.venv') }   # has its own rule in the launcher
        foreach ($d in $dirs) {
            $name = $d.Name
            $isLink = [bool]($d.Attributes -band [IO.FileAttributes]::ReparsePoint) -and (Test-Link $d.FullName)
            if ($wanted.ContainsKey($name)) {
                $wanted.Remove($name)
                if ($isLink) { $linked += "$at$name"; continue }
                if (-not $Tracked.Contains("$at$name")) { $found["$at$name"] = $true; continue }
                $trackedOut += "$at$name"
            }
            if ($rel -and $name -eq '.git' -and -not $isLink) { $gitFolders += "$at$name" }
            if (-not $isLink -and -not $name.StartsWith('.')) { $stack.Push(@("$at$name", $inIgnored)) }
        }
        foreach ($name in @($wanted.Keys)) {
            # A file, or files that Git has and that are deleted here.
            if ($wanted[$name] -and -not $Tracked.Contains("$at$name") -and -not (Test-Path -LiteralPath (Join-Path $dir $name))) { $found["$at$name"] = $false }
        }
    }
    foreach ($e in $Extra) {
        $full = Join-Path $Root $e.Replace('/', '\')
        if (Get-LinkInPath $Root $e) { $linked += $e }
        elseif ($Tracked.Contains($e)) { $trackedOut += $e }
        elseif (-not (Test-Path -LiteralPath $full -PathType Leaf)) { $found[$e] = Test-Path -LiteralPath $full }
    }
    $all = @($found.Keys)
    # A folder inside an isolated one is in its volume already.
    $outer = @($all | Where-Object {
        $inside = $false
        for ($i = $_.LastIndexOf('/'); $i -gt 0 -and -not $inside; $i = $_.LastIndexOf('/', $i - 1)) { $inside = $found.Contains($_.Substring(0, $i)) }
        -not $inside
    })
    $byDepth = @{ Expression = { -not $found[$_] } }, @{ Expression = { $_.Split('/').Count } }, @{ Expression = { $_ } }
    $take = @(); $skipped = @(); $chars = 0
    foreach ($f in @($outer | Sort-Object $byDepth)) {
        # The path is in the command line twice, next to the name of the volume.
        $cost = 2 * $f.Length + 90
        if ($take.Count -ge $Limit -or $chars + $cost -gt $MaxChars) { $skipped += $f; continue }
        $chars += $cost
        $take += $f
    }
    return [pscustomobject]@{ folders = $take; skipped = $skipped; tracked = @($trackedOut | Sort-Object); linked = @($linked | Sort-Object); envFiles = @($envFiles | Sort-Object); unread = $unread; gitFolders = @($gitFolders | Sort-Object); gitFiles = @($gitFiles | Sort-Object) }
}

# One volume per folder. Windows paths ignore case, so the name does too.
function Get-IsolatedVolume([string]$ProjectId, [string]$Rel) {
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $bytes = $hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($Rel.ToLowerInvariant())) } finally { $hasher.Dispose() }
    return "claude-iso-$ProjectId-" + (($bytes[0..3] | ForEach-Object { $_.ToString('x2') }) -join '')
}

# When Windows deletes, renames or replaces a file or folder under a mount, the mount is gone in the running sandbox, and
# the agent reaches the real one. Many editors save by replacing the file. So the launcher keeps everything under a mount
# open until the session ends, and Windows refuses such a change. Returns the handles; throws when one is not possible.
function Lock-MountPoints([string]$Root, [string[]]$Paths) {
    Initialize-FileScan
    $handles = New-Object Collections.ArrayList
    try {
        foreach ($p in @($Paths | Where-Object { $_ } | Select-Object -Unique)) {
            $full = Join-Path $Root $p.Replace('/', '\')
            for ($try = 1; ; $try++) {
                try { [void]$handles.Add([PuddiboxFiles]::Hold($full)); break }
                catch {
                    # A virus scanner or an editor can hold a file for a moment.
                    if ($try -ge 10) { throw "Refusing to start: '$p' cannot be protected from being replaced during the session, because another program uses it. Close that program and start again. $($_.Exception.GetBaseException().Message)" }
                    Start-Sleep -Milliseconds 200
                }
            }
        }
    } catch { Unlock-MountPoints $handles; throw }
    return , $handles
}

function Unlock-MountPoints($Handles) {
    foreach ($h in @($Handles)) { if ($h) { $h.Dispose() } }
}

# The folders that had a volume so far, also those that are gone: their volumes still take space.
function Read-IsolatedList([string]$File) {
    try { $list = Get-Content -Raw -Encoding UTF8 -LiteralPath $File -ErrorAction Stop | ConvertFrom-Json } catch { return }
    foreach ($f in @($list.folders)) {
        if ($f.path -is [string] -and $f.volume -is [string] -and $f.volume -cmatch '^claude-iso-[a-z0-9_.-]+$') { $f }
    }
}

function Write-IsolatedList([string]$File, [object[]]$Folders) {
    $rows = @($Folders | Where-Object { $_ } | ForEach-Object { [ordered]@{ path = $_.path; volume = $_.volume } })
    [ordered]@{ folders = $rows } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $File -Encoding UTF8
}

function Add-IsolatedList([string]$File, [object[]]$Mounted) {
    $names = @($Mounted | ForEach-Object { $_.volume })
    $old = @(Read-IsolatedList $File)
    if (-not $Mounted -and -not $old) { return }
    Write-IsolatedList $File (@($Mounted) + @($old | Where-Object { $names -cnotcontains $_.volume }))
}

# The id in the names of volumes and files holds only a hash of the path, so the path is kept for the
# maintenance page of the extension. Written in one step: the extension never reads half a file.
function Save-ProjectInfo([string]$File, [string]$Root) {
    $text = [ordered]@{ path = $Root; lastSession = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress
    $temp = "$File.$PID.tmp"
    try {
        [IO.File]::WriteAllText($temp, $text, (New-Object Text.UTF8Encoding $false))
        if (Test-Path -LiteralPath $File) { [IO.File]::Replace($temp, $File, [NullString]::Value) } else { [IO.File]::Move($temp, $File) }
    } catch {
        Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
        Write-Warning "The path of the project was not saved for the maintenance page: $_"
    }
}

# The folder of the project in which Git looks for hooks (core.hooksPath), to mount read-only, or ''.
# Throws when it cannot be protected. Covered: folders that are not shared with Windows anyway.
function Get-HookFolder([string]$Root, [string[]]$Covered = @()) {
    try { $value = (Invoke-GitRead 'config --path --get core.hooksPath' '').Trim("`r", "`n") }
    catch { throw "Refusing to start: Git could not say where its hooks are. $_" }
    if (-not $value) { return '' }
    $no = "Refusing to start: Git runs hooks from '$value' (core.hooksPath), and"
    $hint = 'Windows git runs them at a commit. Choose another folder, or pass -GitWritable to accept the risk.'
    # Git for Windows also takes /d/proj and //?/D:/proj.
    $path = $value.Replace('/', '\') -replace '^\\\\[?.]\\', '' -replace '^\\([A-Za-z])(\\|$)', '$1:\'
    try { $full = [IO.Path]::GetFullPath([IO.Path]::Combine($Root, $path)).TrimEnd('\') }
    catch { throw "$no the launcher cannot read this path. $hint" }
    $top = $Root.TrimEnd('\')
    if ("$top\".StartsWith("$full\", [StringComparison]::OrdinalIgnoreCase)) { throw "$no that is the project folder itself or a folder above it, which cannot be read-only. $hint" }
    if (-not $full.StartsWith("$top\", [StringComparison]::OrdinalIgnoreCase)) { return '' }
    $rel = $full.Substring($top.Length + 1).Replace('\', '/')
    # .git is read-only as a whole.
    if ($rel -match '^\.git(/|$)') { return '' }
    # Husky: the files in .husky are the hooks, those in .husky/_ only call them.
    if ($rel -match '^((?:.*/)?\.husky)(/|$)') { $rel = $Matches[1] }
    $link = Get-LinkInPath $Root $rel
    if ($link) { throw "$no $link is a link, which cannot be read-only. $hint" }
    if (Test-Under $rel $Covered) { return '' }
    if (Test-Path -LiteralPath (Join-Path $Root $rel.Replace('/', '\')) -PathType Leaf) { throw "$no $rel is a file. $hint" }
    return $rel
}

# Programs and settings files inside the project that Git uses on Windows: filters, diff and merge drivers, file system
# monitors, aliases, included files. The agent could change them, and already "git status" or a diff can run them.
# Returns folders and files (only for the project folder itself) to mount read-only. Throws when that is not possible.
# A program is found by its path in the command; one that a program outside of the project loads is not.
$GitProgramKeys = '^(filter\..+\.(clean|smudge|process)|diff\.(external|.+\.(command|textconv))|merge\..+\.driver|(merge|diff)tool\..+\.(cmd|path)|' +
    'core\.(fsmonitor|sshcommand|editor|pager|askpass|gitproxy|alternaterefscommand)|sequence\.editor|gpg\.(.+\.)?program|gpg\.ssh\.defaultkeycommand|' +
    'credential\.(.+\.)?helper|pager\..+|alias\..+|trailer\..+\.(cmd|command)|hook\..+\.command|interactive\.difffilter|submodule\..+\.update|remote\..+\.(uploadpack|receivepack))$'
# Git runs these without a shell, so $HOME in them is the name of a folder.
$GitNoShellKeys = '^(gpg\.|core\.(askpass|gitproxy)$|(merge|diff)tool\..+\.path$)'
function Get-GitProgramPaths([string]$Root, [string[]]$Covered = @()) {
    try { $list = (Invoke-GitRead 'config --list -z --show-origin' '').Split([char]0) }
    catch { throw "Refusing to start: Git could not list its settings. $_" }
    $top = $Root.TrimEnd('\')
    $userHome = $(if ($env:HOME) { $env:HOME } else { $env:USERPROFILE }).Replace('/', '\').TrimEnd('\').Replace('$', '$$')
    # Relative to the project, or '' when it is somewhere else. Git for Windows also takes /d/proj.
    function Get-Inside([string]$Path, [string]$From) {
        $p = $Path.Replace('/', '\') -replace '^~(?=\\|$)', $userHome -replace '^\\\\[?.]\\', '' -replace '^\\([A-Za-z])(\\|$)', '$1:\'
        try { $full = [IO.Path]::GetFullPath([IO.Path]::Combine($From, $p)).TrimEnd('\') } catch { return '' }
        if (-not $full.StartsWith("$top\", [StringComparison]::OrdinalIgnoreCase)) { return '' }
        $rel = $full.Substring($top.Length + 1).Replace('\', '/')
        # .git is read-only as a whole.
        if ($rel -match '^\.git(/|$)' -or (Test-Under $rel $Covered)) { return '' }
        return $rel
    }
    # NEW: one full path to an existing file outside the project. The agent cannot create or change it.
    function Test-OutsideProgram([string]$Path) {
        $p = $Path.Replace('/', '\') -replace '^\\([A-Za-z])\\', '$1:\'
        if ($p -notmatch '^[A-Za-z]:\\') { return $false }
        try { $full = [IO.Path]::GetFullPath($p) } catch { return $false }
        if ($full.StartsWith("$top\", [StringComparison]::OrdinalIgnoreCase)) { return $false }
        return (Test-Path -LiteralPath $full -PathType Leaf)
    }
    $use = {
        param($Rel, $Key)
        $no = "Refusing to start: the Git setting $Key uses '$Rel' in the project, and"
        $hint = 'Git on Windows would run or read what the agent writes there. Change the setting, or pass -GitWritable to accept the risk.'
        $link = Get-LinkInPath $Root $Rel
        if ($link) { throw "$no $link is a link, which cannot be read-only. $hint" }
        if (-not (Test-Path -LiteralPath (Join-Path $Root $Rel.Replace('/', '\')) -PathType Leaf)) { throw "$no this file does not exist, so the agent could make it. $hint" }
        $i = $Rel.LastIndexOf('/')
        if ($i -gt 0) { $script:GitFolders += $Rel.Substring(0, $i) } else { $script:GitFiles += $Rel }
    }
    $script:GitFolders = @(); $script:GitFiles = @()
    for ($i = 0; $i + 1 -lt $list.Count; $i += 2) {
        $origin = $list[$i]; $key, $value = $list[$i + 1].Split([char[]]"`n", 2)
        $value = "$value"
        $file = $(if ($origin.StartsWith('file:')) { $origin.Substring(5) } else { '' })
        if ($file) {
            $rel = Get-Inside $file $top
            if ($rel) { & $use $rel 'include.path' }
        }
        if ($key -match '^include(if\..+)?\.path$') {
            $from = $(if ($file) { Split-Path -Parent ([IO.Path]::GetFullPath([IO.Path]::Combine($top, $file.Replace('/', '\')))) } else { $top })
            $rel = Get-Inside $value $from
            if ($rel) { & $use $rel $key }
        } elseif ($key -match $GitProgramKeys -and ($key -notmatch '^(alias|submodule)\.' -or $value.StartsWith('!'))) {
            # NEW: the whole value is one program outside the project, for example gpg.program with spaces and no quotes.
            if (Test-OutsideProgram $value) { continue }
            # The shell replaces $HOME at the start of a word, but not in single quotes.
            if ($key -notmatch $GitNoShellKeys -and -not $value.Contains("'")) { $value = $value -creplace '(?<=(?:^!?|[\s=])"?)\$(HOME|\{HOME\})(?=[\\/])', '~' }
            # A word without a slash at the start comes from PATH; as an argument it can be a file of the project.
            # The path of the project can have spaces, and so can a name in quotes.
            $command = $value.TrimStart('!').Replace('\', '/')
            foreach ($form in $top.Replace('\', '/'), ($top.Replace('\', '/') -replace '^([A-Za-z]):', '/$1')) { $command = $command -replace ([regex]::Escape($form) + '(?=/)'), '.' }
            $command = [regex]::Replace($command, '"([^"]*\s[^"]*)"|''([^'']*\s[^'']*)''', {
                param($m)
                $name = $m.Groups[1].Value + $m.Groups[2].Value
                $rel = Get-Inside $name $top
                if ($rel -and (Test-Path -LiteralPath (Join-Path $Root $rel.Replace('/', '\')) -PathType Leaf)) { & $use $rel $key; return ' - ' }
                # NEW: a quoted program outside the project, for example "C:/Program Files/Notepad++/notepad++.exe".
                if (Test-OutsideProgram $name) { return ' - ' }
                return $m.Value
            })
            $words = @($command -split '[\s"'';|&()<>=]+' | Where-Object { $_ })
            for ($w = 0; $w -lt $words.Count; $w++) {
                $slash = $words[$w] -match '[\\/]'
                if ($w -eq 0 -and -not $slash) { continue }
                $rel = Get-Inside $words[$w] $top
                if (-not $rel) { continue }
                # CHANGED: a program in the project (first word) is always checked, also without a file extension.
                if ($w -eq 0 -or (Test-Path -LiteralPath (Join-Path $Root $rel.Replace('/', '\')) -PathType Leaf) -or ($slash -and $words[$w] -match '\.(sh|bash|py|js|cjs|mjs|ts|ps1|bat|cmd|exe|rb|pl|php)$')) { & $use $rel $key }
            }
        }
    }
    $folders = @($script:GitFolders | Sort-Object -Unique)
    return [pscustomobject]@{
        folders = @($folders | Where-Object { $f = $_; -not (Test-Under $f @($folders | Where-Object { $_ -ne $f })) })
        files   = @($script:GitFiles | Sort-Object -Unique)
    }
}

# Deletes the volumes of the list and the given ones. Returns 0, or 1 when some are still there.
function Reset-Dependencies([string]$Agent, [string[]]$Volumes, [string]$File) {
    if (-not (Invoke-WslcQuiet volume list)) { Write-Host 'wslc does not answer, so nothing was deleted.' -ForegroundColor Red; return 1 }
    # A stopped leftover can be removed; a running container cannot.
    if (Invoke-WslcQuiet container inspect $Agent) {
        $null = Invoke-WslcQuiet container rm $Agent
        if (Invoke-WslcQuiet container inspect $Agent) { Write-Host 'A session of this project is running. Close it first. Nothing was deleted.' -ForegroundColor Red; return 1 }
    }
    $listed = @(Read-IsolatedList $File)
    $left = @(foreach ($v in $Volumes + @($listed | ForEach-Object { $_.volume })) {
        if (-not (Invoke-WslcQuiet volume rm $v) -and (Invoke-WslcQuiet volume inspect $v)) { $v }
    })
    $keep = @($listed | Where-Object { $left -ccontains $_.volume })
    if ($keep) { Write-IsolatedList $File $keep }
    elseif (Test-Path -LiteralPath $File) { Remove-Item -LiteralPath $File -Force }
    if ($left) { Write-Host "Could not be deleted: $($left -join ', ')" -ForegroundColor Red; return 1 }
    Write-Host 'Packages and build output of the sandbox are deleted. The next session installs them again. Conversations and settings were kept.'
    return 0
}
