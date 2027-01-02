<#
.SYNOPSIS
  Starts an AI coding agent (Claude Code, Codex) for a project folder inside an isolated WSL container (wslc).

.DESCRIPTION
  - The project folder is bind-mounted at /workspace.
  - With Python in the image, or an existing .venv, /workspace/.venv is overlaid with a
    per-project volume: the agent never sees or touches your Windows .venv.
  - Folders with packages and build output (node_modules, target, ...; table in lib\isolated.json) are overlaid
    with a volume each: what the agent installs or builds is not what npm, VS Code or a build run on Windows.
  - Environment files (.env, .env.*, .envrc) look empty in the sandbox, except examples such as
    .env.example. -SetEnvFiles show turns this off for a project.
  - .git, .vscode and the settings folder of the agent (.claude, .codex) are mounted read-only:
    git config, VS Code tasks and agent hooks run on your host. So does a folder of the project in which
    git looks for hooks (core.hooksPath, for example .husky).
    Without a .git folder, or with a .git file (worktree, submodule), the launcher refuses to
    start unless you pass -GitWritable.
  - Network: the agent sits on an internal network with no route out. The only exit is a squid
    proxy that allows HTTPS to an allowlist of domains. The container verifies this at startup
    and refuses to start if it is not true.
  - Agent settings, conversations and caches are per project (no shared state between projects).
  - The token or API key of the agent is in Windows Credential Manager (-SetToken). The agent gets
    only a placeholder: an API proxy container holds the real key and adds it to each request.
    The API hosts of all known agents are closed for the agent, so a request with an attacker's
    key cannot carry data out. Without a stored key only -Shell starts.
  - Windows Sandbox (optional, -WindowsSandbox Headless|Gui): the agent gets the "winrun"
    command. The launcher runs each request in a disposable Windows Sandbox without network.
    The agent never reaches wsb.exe. See AGENTS.md, section "Windows Sandbox".
  - After the session the launcher checks for new or changed files that Windows tools execute or
    trust (a nested .git, .vscode, .bat, .vsix, links, ...) and for changes in files that git ignores, and
    lists them. If the session was killed,
    the list is shown at the next start for the same project. With -BriefCheck (used by the
    VS Code extension) it prints only their number, because the Queue shows them.

.EXAMPLE
  .\claude-box.ps1                       # current folder, normal permission prompts
  .\claude-box.ps1 -Path D:\proj\foo -Bypass
  .\claude-box.ps1 -Shell                # bash in the same sandbox instead of the agent
  .\claude-box.ps1 -Provider codex       # another agent; the default is chosen in the puddibox Settings page
  .\claude-box.ps1 -AllowDomain github.com,.githubusercontent.com   # also opens an exfiltration path
  .\claude-box.ps1 -Continue             # continue the last conversation
  .\claude-box.ps1 -Resume               # pick a conversation to resume
  .\claude-box.ps1 -AgentArgs '--model opus --append-system-prompt "be brief"'
  .\claude-box.ps1 -ConfigVolume claude-config   # share login and settings between projects
  .\claude-box.ps1 -Pause                # wait for Enter at the end (for a separate window)
  .\claude-box.ps1 -SetToken             # store the token or API key of the agent, used by all projects
  .\claude-box.ps1 -RemoveToken          # delete the stored token (also with -Provider)
  .\claude-box.ps1 -Path D:\proj\foo -Status -Json   # project id, names and state; changes nothing
  .\claude-box.ps1 -WindowsSandbox Headless      # the agent can run Windows commands with "winrun"
  .\claude-box.ps1 -WindowsSandbox Headless -WindowsSandboxAsk   # the same, after the user allows it in VS Code
  .\claude-box.ps1 -Image claude-sandbox:web    # agent image with more tools, see agent\images
  .\claude-box.ps1 -Install ffmpeg,libgtk-3-0    # Debian packages for the running sandbox of this project
  .\claude-box.ps1 -RootShell                    # root terminal with internet in the running sandbox
  .\claude-box.ps1 -Shell                        # during a session: a second shell in the running sandbox
  .\claude-box.ps1 -SetWebTools on               # allow the web tools of the API provider for this project
  .\claude-box.ps1 -SetEnvFiles show             # the agent can read the .env files of this project; hide = back to the default
  .\claude-box.ps1 -SetIsolated 'dist|out/app'   # more folders with a volume of their own; none = clear the list
  .\claude-box.ps1 -ResetDependencies            # delete the volumes with packages and build output; conversations stay
  .\claude-box.ps1 -WinTools Add -ToolId astral-sh.uv   # tool for Windows Sandbox from winget; also List, Search, Info, Updates, Remove
  .\claude-box.ps1 -Timing                       # print the time of each start step
  .\claude-box.ps1 -TestWindowsSandbox [-WindowsSandbox Gui]   # start a sandbox, run ver, stop it
#>
[CmdletBinding()]
param(
    [string]$Path = (Get-Location).Path,
    [switch]$Bypass,
    [switch]$Shell,
    [switch]$GitWritable,
    [switch]$ClaudeDirWritable,
    [string[]]$AllowDomain = @(),
    [string]$Image = "claude-sandbox:local",
    [string]$ProxyImage = "claude-egress-proxy:local",
    [string]$ApiProxyImage = "claude-api-proxy:local",
    [string]$ConfigVolume = "",
    [switch]$Resume,
    [switch]$Continue,
    [Alias('ClaudeArgs')]
    [string]$AgentArgs = "",
    # File name in agent\providers. Empty: the choice in settings.json, else claude.
    [string]$Provider = "",
    [switch]$Pause,
    # The VS Code extension shows the findings of the check, so the launcher prints only their number.
    [switch]$BriefCheck,
    [switch]$SetToken,
    [switch]$RemoveToken,
    # Web search, web fetch and other tools that run at the API provider, for this project.
    [ValidateSet('', 'on', 'off')]
    [string]$SetWebTools = '',
    # Whether the sandbox sees the content of .env files of this project.
    [ValidateSet('', 'show', 'hide')]
    [string]$SetEnvFiles = '',
    # More folders with a volume of their own, separated by |. Empty or "none" clears the list.
    [string]$SetIsolated = '',
    [switch]$ResetDependencies,
    [switch]$Status,
    [switch]$Json,
    [ValidateSet('None', 'Headless', 'Gui')]
    [string]$WindowsSandbox = 'None',
    [switch]$WindowsSandboxAsk,
    [switch]$Timing,
    [switch]$TestWindowsSandbox,
    [string[]]$Install = @(),
    [switch]$RootShell,
    # The question of the agent (ask-install) that -Install or -RootShell answers.
    [string]$RequestId = '',
    # Tools for Windows Sandbox from winget (lib\wintools.ps1). Needs no project.
    [ValidateSet('', 'List', 'Search', 'Info', 'Updates', 'Add', 'Remove')]
    [string]$WinTools = '',
    [string]$ToolId = '',
    [string]$ToolQuery = ''
)

$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'lib\wsb.ps1')
. (Join-Path $PSScriptRoot 'lib\settings.ps1')
. (Join-Path $PSScriptRoot 'lib\providers.ps1')
. (Join-Path $PSScriptRoot 'lib\cleanup.ps1')
. (Join-Path $PSScriptRoot 'lib\ignored.ps1')
. (Join-Path $PSScriptRoot 'lib\mounts.ps1')
$DataDir = Get-DataDir
$Agent = Get-Provider $Provider

# -Timing: one line per start step, with the time since the previous step.
$TimingWatch = [Diagnostics.Stopwatch]::StartNew()
$TimingLast = 0
function Write-Timing([string]$Step) {
    if (-not $Timing) { return }
    $now = $TimingWatch.ElapsedMilliseconds
    Write-Host ("timing: {0,-26} {1,6} ms   (total {2} ms)" -f $Step, ($now - $script:TimingLast), $now) -ForegroundColor DarkGray
    $script:TimingLast = $now
}

# Windows Terminal closes a window by itself only after exit code 0; after any other code it stays
# and asks for Ctrl+D. With -Pause the user has already seen the result, so the code is 0 there.
# The VS Code terminal closes after any code, and the extension reads the code (vscext/src/keys.ts).
# A window that only waits for Enter must not stop the next session.
$StartLock = $null
function Exit-StartLock {
    if (-not $script:StartLock) { return }
    try { $script:StartLock.ReleaseMutex() } catch { }
    $script:StartLock.Dispose()
    $script:StartLock = $null
}

function Exit-Launcher([int]$Code) {
    if ($Pause -and $env:TERM_PROGRAM -ne 'vscode') { exit 0 }
    exit $Code
}

# In a separate window (-Pause) keep errors and the findings readable before the window closes.
trap {
    Exit-StartLock
    if ($Pause) {
        Write-Host "ERROR: $_" -ForegroundColor Red
        [void](Read-Host "Press Enter to close")
        Exit-Launcher 1
    }
    break
}

# Settings folders of AI agents: those that puddibox runs, and others that people start on Windows.
$AgentFolders = (@('gemini', 'agents', 'cursor', 'grok', 'opencode', 'pi', 'qwen', 'vibe') +
    @(Get-Providers | ForEach-Object { $_.projectDir.TrimStart('.') }) | Select-Object -Unique) -join '|'

# Files that Windows runs or trusts WITHOUT the user reading them, and that have no place in
# normal work: the git diff does not show them, or they hide in folders nobody opens. Ordinary
# project files (pyproject.toml, conftest.py, package.json, ...) are left to the git diff.
# Every link is recorded too (see Get-ReviewSnapshot). Matched against the path relative to
# the project, with '/' separators. The root .git is handled separately (config, hooks, info).
$ReviewPattern = '(?ix)
    (^|/)\.git(/|$)
  | (^|/)\.(vscode|AGENT_FOLDERS|idea|devcontainer)(/|$)
  | (^|/)\.(mcp|devcontainer)\.json$
  | (^|/)\.husky(/|$)
  | ^\.venv$
  | \.code-workspace$
  | (^|/)\.env[^/]*$
  | (^|/)(sitecustomize|usercustomize)\.py$
  | \.(pth|pyc|pyo|bat|cmd|com|exe|dll|scr|msi|lnk|ps1|psm1|vbs|wsf|hta|vsix)$
'.Replace('AGENT_FOLDERS', $AgentFolders)

# Why a path is in the review: one sentence for the user. Order matters (most specific first).
function Get-ReviewReason([string]$Path, [string]$Value) {
    if ($Value -like 'link*') { return 'Link. On Windows it can point outside the project.' }
    if ($Value -like 'mounted*') { return 'This folder was replaced during the session, by you or by the agent. Its content is not from your own installation or build.' }
    if ($Value -like 'hidden*') { return 'Git and the Explorer cannot open files here (a path over 260 characters, or an odd name), so no diff shows them. Other programs can still run them.' }
    if ($Value -eq 'unread') { return 'This folder can no longer be read, so it is not known what is in it.' }
    if ($Value -like 'hook*' -and $Path -notmatch '(?i)hook|(^|/)\.husky/') { return 'Git on Windows runs or reads this file (a setting in .git/config).' }
    if ($Value -like 'hook*' -or $Path -match '(^|/)\.husky(/|$)') { return 'Git hooks. Windows git runs them at a commit.' }
    if ($Path -match '^\.git/') { return 'Git settings or hooks. Windows git runs them.' }
    if ($Path -match '(^|/)\.git(/|$)') { return 'Nested git repository. Windows git and VS Code run commands from its config.' }
    if ($Path -match '(^|/)\.vscode(/|$)|\.code-workspace$') { return 'VS Code settings or tasks. VS Code runs them on Windows.' }
    if ($Path -match '(^|/)\.mcp\.json$') { return 'MCP server list. Editors and agents on Windows start the programs in it.' }
    if ($Path -match '(^|/)\.idea(/|$)') { return 'JetBrains IDE settings. The IDE can run programs from them on Windows.' }
    if ($Path -match '(^|/)\.devcontainer(/|\.json$|$)') { return 'Dev container settings. VS Code can run commands from them on Windows.' }
    if ($Path -match "(^|/)\.($AgentFolders)(/|`$)") { return 'Settings of an AI agent. Its hooks run when you start that agent on Windows.' }
    if ($Path -eq '.venv') { return 'New Python environment. VS Code can start programs from it on Windows.' }
    if ($Path -match '(^|/)\.env[^/]*$') { return 'Environment file. The Python extension loads it for runs and tests (PYTHONSTARTUP, PYTHONPATH).' }
    if ($Path -match '\.pth$|(^|/)(sitecustomize|usercustomize)\.py$') { return 'Python runs this at every start.' }
    if ($Path -match '\.vsix$') { return 'VS Code extension. Once installed, it runs on Windows without limits.' }
    if ($Path -match '\.py[co]$') { return 'Compiled Python. The sandbox writes none, so the agent made it on purpose.' }
    return 'Program or script that Windows can run.'
}

# Entries of an older snapshot that the current rules no longer watch are ignored.
function Test-ReviewEntry([string]$Path, [string]$Value) {
    return ($Value -match '^(link|mounted |hook |hidden |unread$)') -or ($Path -match $ReviewPattern) -or ($Path -match '^\.git/(config|commondir|hooks|info)')
}

# Windows PowerShell 5.1 turns redirected stderr lines of a native command into errors, and
# 'Stop' then aborts the script. Helpers that redirect wslc output run with 'Continue'
# (the assignment is local to the function).
function Invoke-WslcQuiet {
    $ErrorActionPreference = 'Continue'
    & wslc @args *> $null
    return ($LASTEXITCODE -eq 0)
}

function Get-WslcOutput {
    $ErrorActionPreference = 'Continue'
    return ((& wslc @args 2>&1 | ForEach-Object { "$_" }) -join "`n")
}

function Assert-Wslc([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "wslc failed: $Step (exit $LASTEXITCODE)" }
}

function Remove-WslcContainer([string]$Name) {
    # Best effort; errors (e.g. "no such container") are expected and ignored.
    # They keep nothing that a longer wait could save.
    $null = Invoke-WslcQuiet container stop -t 2 $Name
    $null = Invoke-WslcQuiet container rm $Name
}

# Waits until every container prints its ready line. Items: @{ Name; Pattern; Fail }.
# Polls fast at first (the ready lines usually appear within a second or two) and reads only
# the end of each log.
function Wait-ContainerReady([hashtable[]]$Items, [int]$TimeoutSec) {
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $pending = @($Items)
    while ($true) {
        $still = @()
        foreach ($it in $pending) {
            $log = Get-WslcOutput container logs -n 200 $it.Name
            if ($log -match $it.Pattern) { continue }
            if (($log -match $it.Fail) -or ((Get-Date) -gt $deadline)) {
                Write-Host $log
                throw "$($it.Name) did not become ready"
            }
            $still += $it
        }
        if (-not $still) { return }
        $pending = $still
        Start-Sleep -Milliseconds $(if ($watch.ElapsedMilliseconds -lt 5000) { 200 } else { 500 })
    }
}

# .NET instead of Get-FileHash: that cmdlet is missing when powershell.exe inherits the
# module path of pwsh (for example when VS Code or pwsh starts it).
function Get-Sha256([string]$File) {
    Initialize-FileScan
    return [PuddiboxFiles]::Sha($File)
}

function Test-InFolder([string]$Path, [string[]]$Folders) {
    foreach ($f in $Folders) { if ($Path.StartsWith("$f/", [StringComparison]::OrdinalIgnoreCase)) { return $true } }
    return $false
}

# Mounted: the folders that had a volume over them. The agent could not write into them, so they are not
# walked. But it can rename the folder above and make a new one, so the time of creation is kept.
# Hooks: folders with Git hooks or programs of Git, separated by |; every file in them counts.
# Files that git and most programs cannot open (a path over 260 characters, a name that ends in a dot or a space)
# are in no diff and no list of git. So each folder with such files counts, whatever the files are.
function Get-ReviewSnapshot([string]$Root, [string[]]$Mounted = @(), [string]$Hooks = '') {
    $snap = @{}
    # Root-level folders that are not walked: the host venv (hidden from the agent) and the
    # read-only .git (handled below).
    $prune = @('.venv', '.git')
    Initialize-FileScan
    $hookFolders = @($Hooks.Split('|') | Where-Object { $_ })
    $top = $Root.TrimEnd('\')
    $hidden = @{}; $room = 500MB
    $stack = New-Object System.Collections.Stack
    # The folder, and the first part of its path with an odd name.
    $stack.Push(@('', ''))
    while ($stack.Count -gt 0) {
        $rel, $odd = $stack.Pop()
        $dir = if ($rel) { "$top\$($rel.Replace('/', '\'))" } else { $top }
        try { $items = [PuddiboxFiles]::List($dir) } catch { $snap[$(if ($rel) { $rel } else { '.' })] = 'unread'; continue }
        foreach ($item in $items) {
            $r = if ($rel) { "$rel/$($item.Name)" } else { $item.Name }
            $full = "$dir\$($item.Name)"
            $oddHere = $(if ($odd) { $odd } elseif ([PuddiboxFiles]::OddName($item.Name)) { $r } else { '' })
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                # Links can point outside the project on Windows; record all of them, do not follow.
                $target = $(try { (Get-Item -LiteralPath $full -Force -ErrorAction Stop).Target } catch { '(not readable)' })
                $snap[$r] = "link -> $target"
                continue
            }
            $isFolder = [bool]($item.Attributes -band [IO.FileAttributes]::Directory)
            $key = $(if ($oddHere) { $oddHere } elseif (-not $isFolder -and $full.Length -ge 260) { $(if ($rel) { $rel } else { $r }) } else { '' })
            if ($key) {
                if (-not $hidden.ContainsKey($key)) { $hidden[$key] = New-Object Collections.Generic.List[string] }
                $state = $(if ($isFolder) { 'dir' } elseif ($item.Size -gt 5MB -or $item.Size -gt $room) { "$($item.Size) $($item.Written)" } else { $room -= $item.Size; [PuddiboxFiles]::Sha($full) })
                $hidden[$key].Add("$r $state")
            }
            if ($isFolder) {
                if ($r -eq '.venv') { $snap[$r] = 'dir' }
                if (-not $rel -and $prune -contains $item.Name) { continue }
                if ($Mounted -contains $r) {
                    # Ticks, as older launchers wrote them.
                    $snap[$r] = "mounted $([DateTime]::FromFileTimeUtc($item.Created).Ticks)"
                    continue
                }
                if ($r -match $ReviewPattern) { $snap[$r] = 'dir' }
                $stack.Push(@($r, $oddHere))
            } elseif ($oddHere) {
                continue
            } elseif ($hookFolders -and (Test-InFolder $r $hookFolders)) {
                $snap[$r] = "hook $(Get-Sha256 $full)"
            } elseif ($r -match $ReviewPattern) {
                $snap[$r] = Get-Sha256 $full
            }
        }
    }
    foreach ($key in $hidden.Keys) {
        $lines = $hidden[$key].ToArray()
        [Array]::Sort($lines, [StringComparer]::Ordinal)
        $snap[$key] = "hidden $([PuddiboxFiles]::ShaText($lines -join "`n"))"
    }
    # Root .git folder: only the parts git executes or trusts. A .git file was handled above.
    $git = Join-Path $Root '.git'
    if (Test-Path -LiteralPath $git -PathType Container) {
        foreach ($sub in @('config', 'commondir', 'hooks', 'info')) {
            $p = Join-Path $git $sub
            if (Test-Path -LiteralPath $p -PathType Leaf) {
                $snap[".git/$sub"] = Get-Sha256 $p
                continue
            }
            foreach ($f in @(Get-ChildItem -LiteralPath $p -File -Force -ErrorAction SilentlyContinue)) {
                $snap[".git/$sub/$($f.Name)"] = Get-Sha256 $f.FullName
            }
        }
    }
    return $snap
}

# A snapshot of an older launcher does not have what only the newer rules record. Nothing is known about those
# files, so they are not findings.
function Skip-NewRules([hashtable]$Before, [hashtable]$Now) {
    foreach ($k in @($Now.Keys)) {
        if (-not $Before.ContainsKey($k) -and $k -match '(^|/)\.husky(/|$)|\.vsix$|^node_modules/') { $Now.Remove($k) }
    }
}
# The same for a snapshot without "?rules": it says nothing about files that git cannot open.
function Skip-HiddenRules([hashtable]$Before, [hashtable]$Now) {
    foreach ($k in @($Now.Keys)) { if (-not $Before.ContainsKey($k) -and $Now[$k] -match '^(hidden |unread$)') { $Now.Remove($k) } }
}

function Read-ReviewSnapshot([string]$File) {
    $snap = @{}
    $obj = Get-Content -LiteralPath $File -Raw | ConvertFrom-Json
    foreach ($p in $obj.PSObject.Properties) { $snap[$p.Name] = [string]$p.Value }
    return $snap
}

# Windows Credential Manager (generic credential, this user on this machine). Same store as
# gh, glab and Git Credential Manager; Windows encrypts it with DPAPI for the current user.
$TokenTarget = $Agent.credentialTarget

function Initialize-CredApi {
    if ('PuddiboxCred' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PuddiboxCred {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct CREDENTIAL {
        public int Flags; public int Type; public string TargetName; public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
        public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
    }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredReadW(string target, int type, int flags, out IntPtr cred);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredWriteW(ref CREDENTIAL cred, int flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CredDeleteW(string target, int type, int flags);
    [DllImport("advapi32.dll")]
    static extern void CredFree(IntPtr cred);
    const int GENERIC = 1, PERSIST_LOCAL_MACHINE = 2;

    public static string Read(string target) {
        IntPtr p;
        if (!CredReadW(target, GENERIC, 0, out p)) return null;
        try {
            var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
            var bytes = new byte[c.CredentialBlobSize];
            Marshal.Copy(c.CredentialBlob, bytes, 0, bytes.Length);
            return Encoding.Unicode.GetString(bytes);
        } finally { CredFree(p); }
    }
    public static void Write(string target, string user, string secret) {
        // UTF-16, like the Credential Manager panel and cmdkey, so a token added there works too.
        var bytes = Encoding.Unicode.GetBytes(secret);
        var c = new CREDENTIAL { Type = GENERIC, TargetName = target, UserName = user,
            Persist = PERSIST_LOCAL_MACHINE, CredentialBlobSize = bytes.Length,
            CredentialBlob = Marshal.AllocHGlobal(bytes.Length) };
        try {
            Marshal.Copy(bytes, 0, c.CredentialBlob, bytes.Length);
            if (!CredWriteW(ref c, 0)) throw new Exception("CredWrite failed, error " + Marshal.GetLastWin32Error());
        } finally { Marshal.FreeHGlobal(c.CredentialBlob); }
    }
    public static bool Delete(string target) { return CredDeleteW(target, GENERIC, 0); }
}
'@
}

# Runs git in the project, only to read. Text goes in and out as UTF-8; paths never become arguments.
function Invoke-GitRead([string]$Arguments, [string]$Text, [int[]]$Ok = @(0, 1)) {
    $exe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $exe
    $info.Arguments = '-c core.fsmonitor=false -c core.quotePath=false -c core.longpaths=true -C "' + $Project.Replace('\', '/') + '" ' + $Arguments
    $info.WorkingDirectory = [IO.Path]::GetTempPath()
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $info.RedirectStandardOutput = $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = New-Object System.Text.UTF8Encoding $false
    $git = [System.Diagnostics.Process]::Start($info)
    try {
        # Both outputs are read while git still gets its input, or full pipes would block it.
        $out = $git.StandardOutput.ReadToEndAsync()
        $err = $git.StandardError.ReadToEndAsync()
        $bytes = (New-Object System.Text.UTF8Encoding $false).GetBytes($Text)
        $git.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $git.StandardInput.Close()
        if (-not $git.WaitForExit(60000)) { $git.Kill(); throw 'git did not answer' }
        # check-ignore: 1 = nothing is ignored; config: 1 = not set
        if ($git.ExitCode -notin $Ok) { throw "git failed: $($err.Result.Trim())" }
        return $out.Result
    } finally { $git.Dispose() }
}

# Whether a file is the blob of a commit: byte for byte, or a text file with Windows line ends.
function Test-GitBlob([string]$File, [string]$Blob) {
    if ($File.Length -lt 260 -and (Get-Item -LiteralPath $File -Force).Length -gt 64MB) { return $false }
    $bytes = [PuddiboxFiles]::ReadAll($File)
    $sha = $(if ($Blob.Length -eq 64) { [Security.Cryptography.SHA256]::Create() } else { [Security.Cryptography.SHA1]::Create() })
    try {
        $versions = @(, $bytes)
        if ([Array]::IndexOf($bytes, [byte]0) -lt 0) {
            $latin = [Text.Encoding]::GetEncoding(28591)   # one character per byte
            $versions += , $latin.GetBytes($latin.GetString($bytes).Replace("`r`n", "`n"))
        }
        foreach ($v in $versions) {
            $start = [Text.Encoding]::ASCII.GetBytes("blob $($v.Length)`0")
            $sha.Initialize()
            [void]$sha.TransformBlock($start, 0, $start.Length, $null, 0)
            [void]$sha.TransformFinalBlock($v, 0, $v.Length)
            if ([BitConverter]::ToString($sha.Hash).Replace('-', '') -eq $Blob) { return $true }
        }
        return $false
    } finally { $sha.Dispose() }
}

# Nobody has to review a file twice. The agent cannot write .git, so a file that is exactly as in the
# last commit was committed by the user: it is left out and counted in ReviewCommitted. The others get
# inGit: git lists the file as a change, so the review of the changes shows it too.
function Select-ReviewOpen([object[]]$Changes, [hashtable]$After) {
    # Files of a nested repository are not in the list of git. The folder alone is.
    $nested = @($After.Keys | Where-Object { $_ -match '^(.+/)\.git$' } | ForEach-Object { $_.Substring(0, $_.Length - 4) })
    $plain = @($Changes | Where-Object {
        $p = $_.path
        $After[$p] -notmatch '^(dir$|link|mounted |hidden |unread$)' -and $p -notmatch '(^|/)\.git(/|$)|[\x00-\x1f]' -and -not ($nested | Where-Object { $p.StartsWith($_) })
    })
    if (-not $plain) { return $Changes }
    # The first line is a dummy: .NET can put a byte order mark in front of it.
    $blobs = @((Invoke-GitRead 'cat-file --batch-check' ("-`n" + (@($plain | ForEach-Object { "HEAD:$($_.path)`n" }) -join ''))) -split "`n")
    $ignored = @((Invoke-GitRead 'check-ignore -z --stdin' ("-`0" + (@($plain | ForEach-Object { "$($_.path)`0" }) -join ''))) -split "`0")
    $committed = @{}
    for ($i = 0; $i -lt $plain.Count; $i++) {
        $path = $plain[$i].path
        if ($blobs[$i + 1] -match '^([0-9a-f]{40,64}) blob \d+$' -and (Test-GitBlob (Join-Path $Project $path) $Matches[1])) {
            $committed[$path] = $true
        } elseif ($ignored -cnotcontains $path) {
            $plain[$i].inGit = $true
        }
    }
    $script:ReviewCommitted = $committed.Count
    $open = @($Changes | Where-Object { -not $committed[$_.path] })
    # A new folder (.vscode) is done when every file in it is committed.
    return @($open | Where-Object {
        $p = "$($_.path)/"
        $After[$_.path] -ne 'dir' -or $p -match '(^|/)\.(git|venv)/$' -or ($open | Where-Object { $_.path.StartsWith($p) }) -or
            -not ($committed.Keys | Where-Object { $_.StartsWith($p) })
    })
}

# Prints the alerts and returns them as objects (change, path, detail, reason, inGit); none = no output.
# Removed entries are not reported: deleting a hook or a link cannot make Windows run anything.
# GitReadOnly: the agent could not write .git in that session.
# Brief: one line instead of the list. Not with a writable .git or when git failed: VS Code runs git too, so
# the user must know before going back to it. ReviewListed tells whether the list was printed,
# ReviewIncomplete why the check is not complete ('' when it is). Then "nothing found" must not look like "nothing changed".
# Ignored: reads the changes in files that Git ignores (Compare-IgnoredFiles), or $null when they are not compared.
function Show-ReviewReport([hashtable]$Before, [hashtable]$After, [string]$Title, [bool]$GitReadOnly, [bool]$Brief, [scriptblock]$Ignored = $null) {
    $script:ReviewCommitted = 0
    $script:ReviewListed = $false
    $script:ReviewIncomplete = ''
    $gitFailed = $false
    $changes = @(foreach ($k in (@($Before.Keys) + @($After.Keys) | Sort-Object -Unique)) {
        if (-not $After.ContainsKey($k) -or -not (Test-ReviewEntry $k $After[$k])) { continue }
        $detail = $(if ($After[$k] -like 'link*') { $After[$k] } else { '' })
        $reason = Get-ReviewReason $k $After[$k]
        if (-not $Before.ContainsKey($k) -or -not (Test-ReviewEntry $k $Before[$k])) {
            [pscustomobject]@{ change = 'added'; path = $k; detail = $detail; reason = $reason; inGit = $false }
        } elseif ($Before[$k] -ne $After[$k]) {
            [pscustomobject]@{ change = 'changed'; path = $k; detail = $detail; reason = $reason; inGit = $false }
        }
    })
    if ($changes -and $GitReadOnly) {
        $all = $changes
        try { $changes = @(Select-ReviewOpen $all $After) } catch {
            $script:ReviewCommitted = 0
            $changes = $all
            $gitFailed = $true
            Write-Warning "Git could not be asked which files you committed, so all are listed: $_"
        }
        if ($script:ReviewCommitted -and -not $Brief) { Write-Host "Check: $($script:ReviewCommitted) file(s) that you committed are not listed." }
    }
    # A new folder (a nested .git) is one alert, not one per file inside it.
    $newDirs = @($changes | Where-Object { $_.change -eq 'added' -and $After[$_.path] -eq 'dir' } | ForEach-Object { "$($_.path)/" })
    $changes = @($changes | Where-Object { $p = $_.path; -not ($newDirs | Where-Object { $p.StartsWith($_) }) })
    $notCompared = $false
    if ($Ignored) {
        try {
            $changes += @(& $Ignored)
            if ([PuddiboxFiles]::Weak) { Write-Host "Check: $([PuddiboxFiles]::Weak) ignored file(s) were compared only by size and date, because they are large or were not readable." }
        } catch {
            $notCompared = $true
            $script:ReviewIncomplete = "Changes in files that Git ignores are not known: $_" -replace '[\x00-\x1f]+', ' '
            if ($script:ReviewIncomplete.Length -gt 300) { $script:ReviewIncomplete = $script:ReviewIncomplete.Substring(0, 300) }
            Write-Warning "CHECK NOT COMPLETE: changes in files that Git ignores (build output, downloaded packages) are not known. $_"
        }
    }
    if (-not $changes) {
        if ($notCompared) { Write-Host "Check: nothing found in the other files." }
        else { Write-Host "Check: no new files that Windows would run without you reading them." }
        return
    }
    if ($Brief -and $GitReadOnly -and -not $gitFailed) {
        Write-Host "$($changes.Count) item(s) to check in the Queue." -ForegroundColor Yellow
        return $changes
    }
    $script:ReviewListed = $true
    Write-Host ""
    Write-Host "=== ALERT: CHECK BEFORE YOU RUN ANYTHING ON WINDOWS ===" -ForegroundColor Red
    Write-Host $Title -ForegroundColor Red
    foreach ($c in $changes) {
        Write-Host ("  {0,-7}  {1}  {2}" -f $c.change, $c.path, $c.detail).TrimEnd() -ForegroundColor Red
        Write-Host "           $($c.reason)" -ForegroundColor DarkYellow
    }
    Write-Host "Delete what you did not ask for. With the VS Code extension, the Queue of puddibox shows these items too." -ForegroundColor Yellow
    Write-Host ""
    return $changes
}

# The findings stay in a file, so the VS Code extension can show them after the window closes.
function Save-LastReview([string]$File, [string]$Kind, [object[]]$Changes, [int]$ExitCode) {
    [ordered]@{
        schema   = 1
        at       = (Get-Date).ToUniversalTime().ToString('o')
        kind     = $Kind
        exitCode = $ExitCode
        committed = $script:ReviewCommitted
        incomplete = "$script:ReviewIncomplete"
        changes  = @($Changes)
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $File -Encoding UTF8
}

# ---- Token management (no sandbox) ----------------------------------------------------------

if ($SetToken -and $RemoveToken) { throw "Use -SetToken or -RemoveToken, not both." }
if ($SetToken) {
    Initialize-CredApi
    Write-Host "$($Agent.name) ($($Agent.vendor)). $($Agent.credentialHelp)"
    $secure = Read-Host -AsSecureString "Token"
    $token = ([Net.NetworkCredential]::new('', $secure).Password).Trim()
    $format = Get-CredentialFormat $Agent $token
    if (-not $format) { throw "This does not look like a key for $($Agent.name). Nothing was stored. $($Agent.credentialHelp)" }
    [PuddiboxCred]::Write($TokenTarget, "puddibox $($Agent.id)", $token)
    $token = $null
    Write-Host "Stored: $($format.kind). It is in Windows Credential Manager as '$TokenTarget', and all projects use it from the next start."
    if ($Pause) { [void](Read-Host 'Press Enter to close') }
    exit 0
}
if ($RemoveToken) {
    Initialize-CredApi
    if ([PuddiboxCred]::Delete($TokenTarget)) { Write-Host "Token removed." } else { Write-Host "No stored token." }
    Write-Host "Also revoke it at $($Agent.vendor) if it may have leaked."
    if ($Pause) { [void](Read-Host 'Press Enter to close') }
    exit 0
}

# ---- Windows Sandbox self test (no project, no container) ----------------------------------

if ($TestWindowsSandbox) {
    Assert-WsbAvailable
    $testMode = if ($WindowsSandbox -eq 'None') { 'Headless' } else { $WindowsSandbox }
    $rc = Invoke-WsbSelfTest (Join-Path $DataDir 'state') $testMode
    if ($Pause) { [void](Read-Host 'Press Enter to close') }
    Exit-Launcher $rc
}

# ---- Tools for Windows Sandbox (no project, no container) ----------------------------------

if ($WinTools) {
    . (Join-Path $PSScriptRoot 'lib\wintools.ps1')
    exit (Invoke-WinTools $DataDir $WinTools $ToolId $ToolQuery)
}

# ---- Arguments ---------------------------------------------------------------------------

if ($Resume -and $Continue) { throw "Use -Resume or -Continue, not both." }

if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
    throw "Project folder not found: $Path"
}
$Project = (Resolve-Path -LiteralPath $Path).Path.TrimEnd('\')

# Stable per-project id: readable folder name + short hash of the full path.
$leaf = (Split-Path $Project -Leaf).ToLowerInvariant() -replace '[^a-z0-9_.-]', '-'
$leaf = ($leaf -replace '^[^a-z0-9]+', '')
if (-not $leaf) { $leaf = 'project' }
if ($leaf.Length -gt 30) { $leaf = $leaf.Substring(0, 30) }
$sha = [System.Security.Cryptography.SHA256]::Create()
$hashBytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Project.ToLowerInvariant()))
$hash = (($hashBytes | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 8)
$Id = "$leaf-$hash"

$AgentName  = "claude-$Id"
$ProxyName  = "claude-proxy-$Id"
$ApiName    = "claude-api-$Id"
$NetName    = "claude-int-$Id"
$PreviewName = "claude-preview-$Id"   # port forwarder that the extension starts for a web preview
$InstallName = "claude-install-$Id"   # temporary proxy of -Install and -RootShell
$VenvVol    = "claude-venv-$Id"
# Per project: a shared volume would let one project plant hooks, commands or poisoned
# packages for all others, and read their conversation history.
$UvCacheVol = "claude-uv-cache-$Id"
if (-not $ConfigVolume) { $ConfigVolume = "$($Agent.id)-config-$Id" }

$StateDir = Join-Path $DataDir 'state'
# -Status changes nothing, and the extension asks it about the home folder when no project is open.
if (-not $Status -and "$DataDir\".StartsWith("$($Project.TrimEnd('\'))\", [StringComparison]::OrdinalIgnoreCase)) {
    throw "The data folder $DataDir is inside the project, where the agent could change it. Choose another one in the puddibox Settings page."
}
# Earlier versions kept the state in %LOCALAPPDATA%\claude-sandbox. Move this project's files once.
$OldStateDir = Join-Path $env:LOCALAPPDATA 'claude-sandbox'
if (-not $Status -and (Test-Path -LiteralPath $OldStateDir)) {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    Get-ChildItem -LiteralPath $OldStateDir -Filter "$Id.*.json" -File | ForEach-Object {
        $dest = Join-Path $StateDir $_.Name
        if (-not (Test-Path -LiteralPath $dest)) { Move-Item -LiteralPath $_.FullName -Destination $dest }
    }
}
$PendingReview = Join-Path $StateDir "$Id.review.json"
$LastReview = Join-Path $StateDir "$Id.last-review.json"
$IgnoredFile = Join-Path $StateDir "$Id.ignored.bin"

# Choice of the user for this project. In the data folder, where the agent cannot write it.
# Anything but a clear "true" means blocked.
$WebToolsFile = Join-Path $StateDir "$Id.webtools.json"
function Get-WebTools {
    try { return (Get-Content -Raw -LiteralPath $WebToolsFile -ErrorAction Stop | ConvertFrom-Json).webTools -eq $true }
    catch { return $false }
}

if ($SetWebTools) {
    if ($Status) { throw "Use -SetWebTools or -Status, not both." }
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    [ordered]@{ webTools = ($SetWebTools -eq 'on') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $WebToolsFile -Encoding UTF8
    Write-Host "Web tools of the API provider for ${Project}: $($SetWebTools.ToLowerInvariant()). This applies from the next session start."
    if ($Pause) { [void](Read-Host 'Press Enter to close') }
    exit 0
}

# The same for the content of .env files: anything but a clear "true" means hidden.
$EnvFilesFile = Join-Path $StateDir "$Id.envfiles.json"
function Get-ShowEnvFiles {
    try { return (Get-Content -Raw -LiteralPath $EnvFilesFile -ErrorAction Stop | ConvertFrom-Json).show -eq $true }
    catch { return $false }
}
if ($SetEnvFiles) {
    if ($Status) { throw "Use -SetEnvFiles or -Status, not both." }
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    [ordered]@{ show = ($SetEnvFiles -eq 'show') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $EnvFilesFile -Encoding UTF8
    Write-Host "Environment files (.env) of ${Project}: $(if ($SetEnvFiles -eq 'show') { 'the agent can read them' } else { 'hidden from the agent' }). This applies from the next session start."
    if ($Pause) { [void](Read-Host 'Press Enter to close') }
    exit 0
}

# Folders with a volume of their own: those that the user added, and the volumes made so far.
$IsolatedExtraFile = Join-Path $StateDir "$Id.isolated.json"
$IsolatedListFile = Join-Path $StateDir "$Id.isolated-volumes.json"
if ($PSBoundParameters.ContainsKey('SetIsolated')) {
    if ($Status) { throw "Use -SetIsolated or -Status, not both." }
    $extra = @()
    if ($SetIsolated -ne 'none') {
        foreach ($p in $SetIsolated.Split('|')) {
            $p = $p.Trim().Replace('\', '/').TrimEnd('/') -replace '^(\./)+', ''
            if (-not $p) { continue }
            $why = Test-IsolatedPath $p $AgentFolders
            if ($why) { throw "-SetIsolated: '$p' is not possible, $why. Nothing was changed." }
            if ($extra -notcontains $p) { $extra += $p }
        }
    }
    if ($extra.Count -gt 100) { throw "-SetIsolated takes up to 100 folders. Nothing was changed." }
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    [ordered]@{ extra = $extra } | ConvertTo-Json -Compress | Set-Content -LiteralPath $IsolatedExtraFile -Encoding UTF8
    Write-Host "Added folders that are separate from Windows in ${Project}: $(if ($extra) { $extra -join ', ' } else { 'none' }). This applies from the next session start."
    if ($Pause) { [void](Read-Host 'Press Enter to close') }
    exit 0
}

# The open question of the broker (-WindowsSandboxAsk), or $null.
function Get-WsbAsk([string]$File) {
    try { $a = [IO.File]::ReadAllText($File) | ConvertFrom-Json } catch { return $null }
    if ($a.schema -ne 1 -or ([DateTime]$a.expiresAt).ToUniversalTime() -lt (Get-Date).ToUniversalTime()) { return $null }
    return $a
}

# ---- Status (no side effects: no wslc, no images, no files written) ------------------------

if ($Status) {
    Initialize-CredApi
    $stored = $null -ne [PuddiboxCred]::Read($TokenTarget)
    $last = $null
    if (Test-Path -LiteralPath $LastReview) {
        try { $last = Get-Content -Raw -LiteralPath $LastReview | ConvertFrom-Json } catch { $last = $null }
    }
    $info = [ordered]@{
        schema        = 1
        project       = $Project
        id            = $Id
        containers    = [ordered]@{ agent = $AgentName; apiProxy = $ApiName; egressProxy = $ProxyName }
        network       = $NetName
        volumes       = [ordered]@{ config = $ConfigVolume; venv = $VenvVol; uvCache = $UvCacheVol
            isolated = [string[]]@(Read-IsolatedList $IsolatedListFile | ForEach-Object { $_.volume }) }
        isolatedExtra = [string[]]@(Read-IsolatedExtra $IsolatedExtraFile $AgentFolders)
        tokenStored   = $stored
        provider      = $Agent.id
        providers     = @(Get-Providers | ForEach-Object {
            [ordered]@{ id = $_.id; name = $_.name; apiHost = $_.apiHost; usage = [bool]$_.usage; asks = [bool]$_.asks; projectDir = $_.projectDir
                tokenStored = ($null -ne [PuddiboxCred]::Read($_.credentialTarget)) }
        })
        reviewPending = [bool]((Test-Path -LiteralPath $PendingReview) -or
                               (Test-Path -LiteralPath (Join-Path $OldStateDir "$Id.review.json")))
        images        = [ordered]@{ agent = $Image; egressProxy = $ProxyImage; apiProxy = $ApiProxyImage }
        lastReview    = $last
        # What this launcher can do, so that the extension never passes an unknown parameter.
        features      = @('gui', 'windowsSandboxAsk', 'install', 'winTools', 'providers', 'webTools', 'attachShell', 'briefCheck', 'cleanCache', 'envFiles', 'isolated', 'resetDependencies')
        webTools      = [bool](Get-WebTools)
        envFiles      = $(if (Get-ShowEnvFiles) { 'shown' } else { 'hidden' })
        stateDir      = (Join-Path $StateDir $Id)
        windowsSandbox = [ordered]@{
            wsbAvailable = [bool](Get-WsbExe)
            lockHeldBy   = (Get-WsbLockHolder (Join-Path $StateDir 'wsb.lock'))
            ask          = (Get-WsbAsk (Join-Path $StateDir "$Id\wsb-ask.json"))
            running      = $(if (Get-WsbExe) { $r = Get-WsbRunning; if ($null -eq $r) { $null } else { @($r).Count -gt 0 } } else { $false })
        }
    }
    if ($Json) {
        $info | ConvertTo-Json -Compress -Depth 6
    } else {
        Write-Host "Project:        $Project"
        Write-Host "Id:             $Id"
        Write-Host "Agent:          $AgentName"
        Write-Host "API proxy:      $ApiName"
        Write-Host "Egress proxy:   $ProxyName"
        Write-Host "Network:        $NetName"
        Write-Host "Volumes:        $((@($ConfigVolume, $VenvVol, $UvCacheVol) + $info.volumes.isolated) -join ', ')"
        Write-Host "Agent program:  $($Agent.name)"
        Write-Host "Token stored:   $stored"
        Write-Host "Web tools:      $(if ($info.webTools) { 'allowed' } else { 'blocked' })"
        Write-Host ".env files:     $($info.envFiles)"
        if ($info.isolatedExtra) { Write-Host "Added folders:  $($info.isolatedExtra -join ', ')" }
        Write-Host "Check pending:  $($info.reviewPending)"
        if ($last) { Write-Host "Last check:     $($last.at), $(@($last.changes).Count) change(s)" }
        Write-Host "Images:         $Image, $ProxyImage, $ApiProxyImage"
        $w = $info.windowsSandbox
        Write-Host "Windows Sandbox: available=$($w.wsbAvailable), running=$($w.running), lock held by: $(if ($w.lockHeldBy) { $w.lockHeldBy } else { '-' })"
    }
    exit 0
}

# ---- Delete the volumes with packages and build output ------------------------------------
#
# A bad package would come back from the cache of uv, so that goes too. The volume with the settings and the
# conversations of the agent stays.

if ($ResetDependencies) {
    $rc = Reset-Dependencies $AgentName @($VenvVol, $UvCacheVol) $IsolatedListFile
    if ($Pause) { [void](Read-Host 'Press Enter to close') }
    exit $rc
}

# ---- A second shell in the running sandbox ------------------------------------------------
#
# "wslc exec" does not pass through entrypoint.sh: it has the environment of the container, but
# would keep the capabilities of its user. So it starts as root, drops them like the entrypoint,
# and the shell checks the result before it starts. Full paths only: the PATH of the image begins
# with a folder that the agent can write, and this command starts as root.
if ($Shell -and (Invoke-WslcQuiet exec $AgentName /bin/true)) {
    # No double quotes: Windows PowerShell 5.1 passes them badly to native programs.
    $check = 'if [[ $(/usr/bin/id -u) = 1000 && -n $HTTPS_PROXY ]] && ' +
        '/usr/bin/grep -Eq ''^NoNewPrivs:[[:space:]]+1$'' /proc/self/status && ' +
        '! /usr/bin/grep -Eq ''^Cap[A-Za-z]+:.*[1-9a-f]'' /proc/self/status; ' +
        'then exec /bin/bash; fi; echo ''sandbox: FAIL, this shell is not restricted'' >&2; exit 1'
    Write-Host "Shell in the running sandbox of $Project. It ends with the session."
    wslc exec -it -u 0 -w /workspace $AgentName /usr/bin/setpriv --reuid=claude --regid=claude --init-groups --inh-caps=-all --bounding-set=-all --no-new-privs -- /bin/bash --norc --noprofile -c $check
    $rc = $LASTEXITCODE
    # The exit code is that of the last command typed; only a failed start is worth keeping open.
    if ($Pause -and $rc -ne 0) { [void](Read-Host "Shell ended (exit code $rc). Press Enter to close") }
    Exit-Launcher $rc
}

# ---- Install something in the running sandbox ---------------------------------------------
#
# -Install: Debian packages, without questions. -RootShell: a terminal for the user. Both get their
# own way to the internet: a second proxy that exists only meanwhile and wants a random password.
# The agent does not have it, so its network does not change.

if ($Install -or $RootShell) {
    if ($Install -and $RootShell) { throw "Use -Install or -RootShell, not both." }
    $packages = @($Install | ForEach-Object { $_ -split '[,\s]+' } | Where-Object { $_ })
    foreach ($p in $packages) {
        # The same rule as tools-ctl. A name that ends with "-" would mean "remove" to apt.
        if ($p -cnotmatch '^[a-z0-9]([a-z0-9+.-]{0,98}[a-z0-9+.])?$') { throw "Not a Debian package name: $p" }
    }
    if ($Install -and ($packages.Count -lt 1 -or $packages.Count -gt 20)) { throw "Give 1 to 20 package names." }
    if ($RequestId -and $RequestId -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') { throw "Bad -RequestId." }
    if (-not (Invoke-WslcQuiet exec -u claude $AgentName /usr/local/bin/tools-ctl status)) {
        throw "No running sandbox for this project, or its image is too old (run Build-ClaudeSandbox.ps1)."
    }
    function Set-RequestState([string]$State) {
        if ($RequestId) { $null = Invoke-WslcQuiet exec -u 0 $AgentName /usr/local/bin/tools-ctl state $RequestId $State }
    }
    $mutex = New-Object Threading.Mutex($false, "Local\puddibox-install-$Id")
    $mine = $false
    try { $mine = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $mine = $true }
    if (-not $mine) { throw "Another installation or terminal is open for this project. Finish it first." }
    $rc = 1
    $result = 'failed'
    $guard = $null
    $saved = @{ PUDDIBOX_INSTALL_PASSWORD = $env:PUDDIBOX_INSTALL_PASSWORD; http_proxy = $env:http_proxy }
    try {
        Set-RequestState 'started'
        Remove-WslcContainer $InstallName
        $bytes = New-Object byte[] 24
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $password = ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
        # Passed by variable name only, never on a command line.
        $env:PUDDIBOX_INSTALL_PASSWORD = $password
        $proxyId = wslc run -d --rm --name $InstallName --label "puddibox.id=$Id" --label 'puddibox.role=install' -e PUDDIBOX_INSTALL_PASSWORD $ProxyImage | Select-Object -Last 1
        Assert-Wslc "install proxy run"
        $env:PUDDIBOX_INSTALL_PASSWORD = $saved.PUDDIBOX_INSTALL_PASSWORD
        # A closed terminal window kills this launcher without "finally". This hidden process then closes
        # the proxy (by container id, never a newer one) and answers the agent, which would wait on.
        $clean = "try { Wait-Process -Id $PID -ErrorAction Stop } catch { }; "
        if ("$proxyId".Trim() -match '^[0-9a-f]{12,64}$') { $clean += "wslc container stop -t 1 $("$proxyId".Trim()); " }
        if ($RootShell) { $clean += "wslc exec -u 0 $AgentName /usr/local/bin/tools-ctl close-shell; " }
        if ($RequestId) {
            $endState = $(if ($RootShell) { 'done' } else { 'failed' })
            $clean += "wslc exec -u 0 $AgentName /usr/local/bin/tools-ctl state $RequestId $endState"
        }
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($clean))
        $guard = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
        wslc network connect $NetName $InstallName; Assert-Wslc "install proxy network connect"
        # An old proxy image ignores the password and allows nothing.
        Wait-ContainerReady @(@{ Name = $InstallName; Pattern = 'Accepting HTTP Socket connections'; Fail = 'allowlist empty|FATAL' }) 30
        $env:http_proxy = "http://install:${password}@${InstallName}:3128"
        if ($RootShell) {
            wslc exec -it -u 0 -w /root -e http_proxy $AgentName /usr/local/bin/tools-ctl shell
            # The exit code is that of the last command the user typed; it says nothing.
            $rc = 0
            $result = 'done'
        } else {
            wslc exec -u 0 -w / -e http_proxy $AgentName /usr/local/bin/tools-ctl install @packages
            $rc = $LASTEXITCODE
            if ($rc -eq 0) { $result = 'installed' }
        }
    } finally {
        $env:PUDDIBOX_INSTALL_PASSWORD = $saved.PUDDIBOX_INSTALL_PASSWORD
        $env:http_proxy = $saved.http_proxy
        Remove-WslcContainer $InstallName
        Set-RequestState $result
        if ($guard) { try { $guard.Kill() } catch { } }
        $mutex.ReleaseMutex()
        $mutex.Dispose()
    }
    if ($Pause -and $rc -ne 0) { [void](Read-Host "It failed (exit code $rc). Press Enter to close") }
    Exit-Launcher $rc
}

# One sandbox per project at a time. A stopped leftover can be removed; a running one cannot
# (assumes "wslc container rm" refuses a running container, like docker).
if (Invoke-WslcQuiet container inspect $AgentName) {
    $null = Invoke-WslcQuiet container rm $AgentName
    if (Invoke-WslcQuiet container inspect $AgentName) {
        throw "A sandbox for this project is already running ($AgentName). Close it first, or ask the agent there to run your command."
    }
}

# The container shows up only at the end of the start. Until then a second start would remove the proxies of the
# first one and replace its list for the check. Windows frees the lock when this process ends, also a killed one.
$StartLock = New-Object Threading.Mutex($false, "Local\puddibox-session-$Id")
try { $lockIsMine = $StartLock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $lockIsMine = $true }
if (-not $lockIsMine) { $StartLock.Dispose(); $StartLock = $null; throw 'Another window is starting or ending a sandbox for this project. Wait until it is done.' }

# ---- Prerequisites -----------------------------------------------------------------------

if ((Get-WslcOutput network create '--help') -notmatch '--internal') {
    throw "This wslc has no 'network create --internal'; the agent cannot be isolated. Run 'wsl --update'."
}

if ($WindowsSandboxAsk -and $WindowsSandbox -ne 'None') {
    # Only an offer, so a missing Windows Sandbox must not stop the session.
    try { Assert-WsbAvailable } catch { Write-Warning "$_ This session has no winrun."; $WindowsSandbox = 'None' }
} elseif ($WindowsSandbox -ne 'None') { Assert-WsbAvailable }

Initialize-CredApi
$token = [PuddiboxCred]::Read($TokenTarget)
$format = $null
if ($token) {
    $token = $token.Trim()
    $format = Get-CredentialFormat $Agent $token
    if (-not $format) { throw "The stored key '$TokenTarget' does not fit $($Agent.name). Run -SetToken again." }
} elseif (-not $Shell) {
    throw "No token or API key for $($Agent.name) is stored. Store it in the puddibox Settings page, or run .\claude-box.ps1 -Provider $($Agent.id) -SetToken."
}
$TokenMode = [bool]$token
$WebTools = [bool](Get-WebTools)
$LabelMode = if ($Shell) { 'shell' } elseif ($Bypass) { 'bypass' } else { 'normal' }
$LabelAuth = if ($TokenMode) { 'token' } else { 'none' }
# Tag of our own image ("local", "web", ...). A label, because the image column of a container
# shows only an id after the image is rebuilt.
$LabelImage = if ($Image -match '^claude-sandbox:([a-z0-9-]+)$') { $Matches[1] } else { 'custom' }
$images = @($Image, $ProxyImage)
if ($TokenMode) { $images += $ApiProxyImage }

Write-Timing 'prereqs'
$imageList = Get-WslcOutput image list
foreach ($img in $images) {
    $repo, $tag = $img -split ':', 2
    if (-not $tag) { $tag = 'latest' }
    $re = "(?m)(^|[\s/])$([regex]::Escape($repo))(\s+|:)$([regex]::Escape($tag))(\s|$)"
    if ($imageList -notmatch $re) {
        $buildArg = if ($img -match '^claude-sandbox:(?!local$)([a-z0-9-]+)$') { " -Images $($Matches[1])" } else { '' }
        throw "Image '$img' not found. Run .\Build-ClaudeSandbox.ps1$buildArg first."
    }
}

# What Build-ClaudeSandbox.ps1 found in the image. Unknown for a custom image; the start checks in
# the container then decide.
$ImageInfo = $null
if ($LabelImage -ne 'custom') {
    try { $ImageInfo = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $DataDir "state\images\$LabelImage.json") | ConvertFrom-Json } catch { }
}
if ($ImageInfo -and @($ImageInfo.agents | ForEach-Object { $_.id }) -cnotcontains $Agent.id) {
    throw "$($Agent.name) is not in the image '$LabelImage' yet. Rebuild the images (Rebuild in VS Code, or .\Build-ClaudeSandbox.ps1)."
}
# An older image does not check the volumes, and the agent could not write to them. See agent\image-info.
$NeedChecks = 3
if (-not $ImageInfo) {
    Write-Warning "It is not known what is in the image '$Image'. If it is older than this launcher, folders with packages may not work and are not checked. Run .\Build-ClaudeSandbox.ps1."
} elseif (($ImageInfo.checks -as [int]) -lt $NeedChecks) {
    throw "The image '$LabelImage' is older than this launcher and does not have its start checks. Rebuild the images (Rebuild in VS Code, or .\Build-ClaudeSandbox.ps1$(if ($LabelImage -ne 'local') { " -Images $LabelImage" }))."
}

Write-Timing 'image check'

# Git state. Windows git and VS Code execute settings from .git (for example core.fsmonitor),
# so the agent must not be able to create or change it.
$gitDir = Join-Path $Project '.git'
$gitIsDir = Test-Path -LiteralPath $gitDir -PathType Container
if (-not $gitIsDir -and -not $GitWritable) {
    $why = if (Test-Path -LiteralPath $gitDir -PathType Leaf) {
        '.git is a file (worktree or submodule) and cannot be mounted read-only; the agent could point it at a git folder it controls'
    } else {
        'the project has no .git folder; the agent could create one'
    }
    throw "Refusing to start: $why. Windows git then runs commands from that git config. Pass -GitWritable to accept this risk, and read the list after the session."
}
$gitReadOnly = $gitIsDir -and -not $GitWritable

# Mount points that must exist on the host so they can be overlaid / mounted read-only.
# A project without Python gets no .venv folder; the review reports one that appears.
$UseVenv = (Test-Path -LiteralPath (Join-Path $Project '.venv')) -or -not $ImageInfo -or
    @($ImageInfo.languages | ForEach-Object { $_.name }) -contains 'Python'
$mountDirs = @('.vscode')
if ($UseVenv) { $mountDirs += '.venv' }
# Settings folders of all known agents, also those that are missing: the agent could make one with hooks for another
# agent on Windows.
$agentDirs = @()
if (-not $ClaudeDirWritable) {
    $agentDirs = @(Get-Providers | ForEach-Object { $_.projectDir })
    $mountDirs += $agentDirs
}
foreach ($d in $mountDirs) {
    $p = Join-Path $Project $d
    if (-not (Test-Path -LiteralPath $p)) {
        New-Item -ItemType Directory -Path $p | Out-Null
        Write-Host "Created empty $d in the project (mount point for the sandbox)."
    }
}

# No domain is open by default. The agent reaches its API only through the API proxy.
$domains = @(($AllowDomain | ForEach-Object { $_ -split ',' }) |
    ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ } | Select-Object -Unique)
foreach ($d in $domains) {
    if (Test-ApiDomain $d) { throw "The domain $d would open the API of an agent, and code could leave through it. Remove it from the allowed domains." }
}
# squid does not accept a domain that a ".suffix" entry already covers.
$domains = @($domains | Where-Object {
    $d = $_
    -not ($domains | Where-Object { $_ -ne $d -and $_.StartsWith('.') -and ".$($d.TrimStart('.'))".EndsWith($_) })
})
$BlockedTestHost = Get-BlockedTestHost $domains
$ProxyUrl = "http://${ProxyName}:3128"
$ApiUrl = "http://${ApiName}:8080"
$NoProxy = "localhost,127.0.0.1"
if ($TokenMode) { $NoProxy += ",$ApiName" }

# ---- Check left over from a session that was killed without teardown ----------------------
# Always the full list: the report of this session replaces the saved one.

New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
$leftoverChanges = @()
$leftoverIncomplete = ''
if (Test-Path -LiteralPath $PendingReview) {
    $old = Read-ReviewSnapshot $PendingReview
    # What was mounted in that session, not in this one.
    $oldMounted = @("$($old['?isolated'])".Split('|') | Where-Object { $_ })
    $now = Get-ReviewSnapshot $Project $oldMounted "$($old['?hooks'])"
    if (-not $old.ContainsKey('?isolated')) { Skip-NewRules $old $now }
    if (-not $old.ContainsKey('?rules')) { Skip-HiddenRules $old $now }
    $oldSkip = $oldMounted + @("$($old['?venv'])" | Where-Object { $_ })
    $oldStamp = "$($old['?ignored'])"
    $leftoverChanges = @(Show-ReviewReport $old $now `
        "The previous session ended without a check. Changes since its start (your own edits included):" `
        ($old['?git'] -eq 'read-only' -and $gitReadOnly) $false $(if ($gitReadOnly) { { Compare-IgnoredFiles $Project $oldSkip $IgnoredFile $oldStamp } }))
    Save-LastReview $LastReview 'leftover' $leftoverChanges -1
    $leftoverIncomplete = $script:ReviewIncomplete
}

# ---- Clean up leftovers from a session that was killed without teardown --------------------

Remove-WslcContainer $ProxyName
Remove-WslcContainer $ApiName
Remove-WslcContainer $PreviewName
Remove-WslcContainer $InstallName
$null = Invoke-WslcQuiet network rm $NetName

Write-Timing 'review + cleanup'

# Windows Sandbox: per-project queue folders (empty at every start) and the broker settings.
$WsbCfg = $null
if ($WindowsSandbox -ne 'None') {
    $WsbCfg = New-WsbConfig $Id $Project $StateDir $WindowsSandbox (Join-Path $DataDir 'wintools') ([bool]$WindowsSandboxAsk)
    Initialize-WsbFolders $WsbCfg
    # A dead launcher may have left a sandbox that its lock names. Only that one is stopped.
    [void](Clear-WsbStaleLock $WsbCfg.LockFile)
}

# Labels that the VS Code extension reads to find sandboxes.
function Get-PuddiboxLabel([string]$Role) {
    return @('--label', "puddibox.id=$Id", '--label', "puddibox.role=$Role",
             '--label', "puddibox.mode=$LabelMode", '--label', "puddibox.auth=$LabelAuth")
}

# ---- Folders with a volume, hooks and .env ------------------------------------------------
# After the check of a killed session, which must see the folders as that session left them.

$tracked = Get-TrackedFolders $Project
$ignoredFolders = @(if (Test-Path -LiteralPath $gitDir) { try { Get-GitList '-o -i --exclude-standard --directory' | ForEach-Object { $_ } } catch { throw "Refusing to start: Git could not list the ignored folders. $_" } })
# About 14000 characters stay for the rest of the command line, which Windows limits to 32767.
$room = 14000 - $AgentArgs.Length
$MountPlan = Get-MountPlan $Project $tracked $ignoredFolders @(Read-IsolatedExtra $IsolatedExtraFile $AgentFolders) $room
if ($MountPlan.unread) { Write-Warning "$($MountPlan.unread.Count) folder(s) could not be read, for example $($MountPlan.unread[0]). What is in them is not protected." }
$HookFolder = ''
# Folders and files that only Windows may change: programs and settings files of Git, and the .git of repositories inside.
$GitPrograms = @(); $ReadOnlyFolders = @(); $ReadOnlyFiles = @()
if ($gitReadOnly) {
    $covered = $MountPlan.folders + $agentDirs + @('.vscode') + @(if ($UseVenv) { '.venv' })
    $HookFolder = Get-HookFolder $Project $covered
    $programs = Get-GitProgramPaths $Project ($covered + @($HookFolder | Where-Object { $_ }))
    $GitPrograms = @($programs.folders)
    $ReadOnlyFolders = @(@($HookFolder) + $GitPrograms | Where-Object { $_ })
    $ReadOnlyFiles = @($programs.files)
    $chars = 0; $left = 0
    foreach ($g in @($MountPlan.gitFolders) + @($MountPlan.gitFiles)) {
        if (Test-Under $g ($MountPlan.folders + $ReadOnlyFolders)) { continue }
        $chars += 3 * $g.Length + $Project.Length + 20
        if ($chars -gt 4000) { $left++; continue }
        if ($MountPlan.gitFolders -contains $g) { $ReadOnlyFolders += $g } else { $ReadOnlyFiles += $g }
    }
    if ($left) { Write-Warning "$left repositories inside the project are over the limit: the agent can change their .git. The check after the session reports it. Do not run Git in them before." }
}
foreach ($d in @($HookFolder) + $MountPlan.folders) {
    if (-not $d) { continue }
    $p = Join-Path $Project $d.Replace('/', '\')
    if (-not (Test-Path -LiteralPath $p)) { New-Item -ItemType Directory -Path $p | Out-Null }
}
$IsolatedMounts = @($MountPlan.folders | ForEach-Object { [pscustomobject]@{ path = $_; volume = (Get-IsolatedVolume $Id $_) } })
Add-IsolatedList $IsolatedListFile $IsolatedMounts
Save-ProjectInfo (Join-Path $StateDir "$Id.project.json") $Project
function Get-Some([string[]]$List) { return "$(@($List | Select-Object -First 5) -join ', ')$(if ($List.Count -gt 5) { ', ...' })" }
if ($MountPlan.skipped) { Write-Warning "$($MountPlan.skipped.Count) folder(s) with packages or build output are over the limit and stay shared with Windows. The check after the session covers them: $(Get-Some $MountPlan.skipped)" }
$shared = @($MountPlan.tracked) + @($MountPlan.linked)
if ($shared) { Write-Host "Shared with Windows, because Git tracks files in them or they are links: $(Get-Some $shared)" }

$HiddenEnv = @(if (-not (Get-ShowEnvFiles)) { $MountPlan.envFiles })
if ($WsbCfg) { $WsbCfg.HiddenEnv = $HiddenEnv }
$EmptyFile = Join-Path $StateDir 'empty-env'
if ($HiddenEnv) {
    $chars = 0
    foreach ($f in $HiddenEnv) { $chars += 2 * $f.Length + $EmptyFile.Length + 25 }
    if ($chars -gt 5000) { throw "This project has $($HiddenEnv.Count) environment files, too many to hide. Move them, or let the agent read them: claude-box.ps1 -SetEnvFiles show" }
    if (-not (Test-Path -LiteralPath $EmptyFile) -or (Get-Item -LiteralPath $EmptyFile).Length) { [IO.File]::WriteAllBytes($EmptyFile, (New-Object byte[] 0)) }
}
Write-Timing 'folders + .env'

# ---- Start -------------------------------------------------------------------------------

$IsolatedFolders = @($MountPlan.folders)
$WatchedFolders = @(@($HookFolder) + $GitPrograms | Where-Object { $_ }) -join '|'
$before = Get-ReviewSnapshot $Project $IsolatedFolders $WatchedFolders
$before['?rules'] = '2'
$before['?isolated'] = $IsolatedFolders -join '|'
$before['?hooks'] = $WatchedFolders
$before['?venv'] = $(if ($UseVenv) { '.venv' } else { '' })
# With a writable .git the agent could make Git run something, so Git is not asked after such a session.
$IgnoredSkip = $IsolatedFolders + @(if ($UseVenv) { '.venv' })
$IgnoredStamp = $(if ($gitReadOnly) { Save-IgnoredFiles $Project $IgnoredSkip $IgnoredFile } else { '' })
$before['?ignored'] = $IgnoredStamp
if (-not $gitReadOnly) { Write-Warning 'With -GitWritable, changes in files that Git ignores are not checked after the session.' }
# "?" cannot be in a file name. The next start reads this if the session ends without a check.
$before['?git'] = $(if ($gitReadOnly) { 'read-only' } else { 'writable' })
$before | ConvertTo-Json -Depth 2 | Set-Content -LiteralPath $PendingReview -Encoding UTF8
Write-Timing 'snapshot'

$exitCode = 1
$WsbBroker = $null
$MountLocks = $null
# The cleanup process finds the agent of this session by it, and never that of a newer one.
$SessionId = [guid]::NewGuid().ToString()
try {
    Write-Host "Sandbox for $Project (image $Image)"
    $MountLocks = Lock-MountPoints $Project ($mountDirs + @(if ($gitReadOnly) { '.git' }) + $ReadOnlyFolders + $ReadOnlyFiles + $IsolatedFolders + $HiddenEnv)
    wslc network create --internal $NetName | Out-Null; Assert-Wslc "network create"
    Write-Timing 'network create'

    # Both proxies start on the default (internet) network, then join the internal one. Their
    # ready waits overlap, so the start takes as long as the slower proxy, not the sum.
    $egressLabels = Get-PuddiboxLabel egress
    $proxyIds = @(wslc run -d --name $ProxyName @egressLabels -e "PROXY_ALLOW_DOMAINS=$($domains -join ' ')" $ProxyImage | Select-Object -Last 1)
    Assert-Wslc "proxy run"
    Write-Timing 'egress proxy run'

    if ($TokenMode) {
        # The key goes to wslc by variable name only, never on a command line. The variable is
        # set for this process only for the run command.
        $apiProfile = [ordered]@{ host = $Agent.apiHost; paths = @($Agent.paths); header = $format.header; prefix = $format.prefix; beta = $format.beta
            query = @($Agent.query); webTools = $WebTools }
        $env:API_PROFILE = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($apiProfile | ConvertTo-Json -Compress)))
        try {
            $env:API_CREDENTIAL = $token
            $apiLabels = Get-PuddiboxLabel api
            $proxyIds += wslc run -d --name $ApiName @apiLabels -e API_CREDENTIAL -e API_PROFILE $ApiProxyImage | Select-Object -Last 1
            Assert-Wslc "API proxy run"
        } finally {
            $env:API_CREDENTIAL = $null
            $token = $null
        }
        Write-Timing 'api proxy run'
    }
    # Without it the session still works, and this launcher cleans up as before.
    try { $null = Start-ProxyGuard $PID $SessionId $proxyIds }
    catch { Write-Warning "The cleanup process did not start: $_. Close this window only after the session ended." }

    wslc network connect $NetName $ProxyName; Assert-Wslc "proxy network connect"
    if ($TokenMode) { wslc network connect $NetName $ApiName; Assert-Wslc "API proxy network connect" }
    Write-Timing 'network connect'
    $ready = @(@{ Name = $ProxyName; Pattern = 'Accepting HTTP Socket connections'; Fail = 'proxy: rejected|FATAL' })
    # An older API proxy image says nothing about web tools and would not filter them.
    if ($TokenMode) { $ready += @{ Name = $ApiName; Pattern = 'api-proxy: listening[^\n]*web tools'; Fail = 'api-proxy: FATAL|Traceback|api-proxy: listening on :\d+, upstream' } }
    try { Wait-ContainerReady $ready 30 }
    catch { throw "$_. If the images are older than the launcher, run .\Build-ClaudeSandbox.ps1." }
    Write-Timing 'proxies ready'
    Write-Host "Allowed domains: $(if ($domains) { $domains -join ', ' } else { 'none' })"
    if ($TokenMode) {
        Write-Host "$($Agent.name): $($format.kind), through $ApiUrl (the agent does not have it)"
        Write-Host "Web tools of $($Agent.vendor): $(if ($WebTools) { 'allowed, they can reach any address' } else { 'blocked' })"
    }
    else { Write-Host "Shell without an API: no key for $($Agent.name) is stored" }
    if ($IsolatedMounts) { Write-Host "Separate from Windows: $($IsolatedMounts.Count) folder(s) with packages or build output" }
    if ($HookFolder) { Write-Host "Read-only, because Git runs hooks from it: $HookFolder" }
    if ($GitPrograms) { Write-Host "Read-only, because Git runs or reads files in it: $($GitPrograms -join ', ')" }
    if ($HiddenEnv) { Write-Host "Environment files: $($HiddenEnv.Count) hidden, they look empty to the agent (-SetEnvFiles show changes it)" }
    elseif ($MountPlan.envFiles) { Write-Host "Environment files: the agent can read $($MountPlan.envFiles.Count)" }

    $runArgs = @(
        '--rm', '-it',
        '--name', $AgentName,
        '--label', "puddibox.id=$Id", '--label', 'puddibox.role=agent', '--label', "puddibox.session=$SessionId",
        '--label', "puddibox.mode=$LabelMode", '--label', "puddibox.auth=$LabelAuth", '--label', "puddibox.provider=$($Agent.id)",
        '--label', "puddibox.wsb=$WindowsSandbox", '--label', "puddibox.wsbask=$(if ($WsbCfg -and $WindowsSandboxAsk) { '1' } else { '0' })", '--label', "puddibox.image=$LabelImage",
        '--network', $NetName,
        # Chromium needs more shared memory than the default 64 MB. The process limit counts all
        # sandboxes together (same user id), so it only stops a runaway.
        '--shm-size', '1g', '--ulimit', 'nproc=16384',
        '-e', "HTTPS_PROXY=$ProxyUrl", '-e', "HTTP_PROXY=$ProxyUrl", '-e', "NO_PROXY=$NoProxy",
        '-e', "https_proxy=$ProxyUrl", '-e', "http_proxy=$ProxyUrl", '-e', "no_proxy=$NoProxy",
        '-e', 'EGRESS_MODE=proxy', '-e', "EGRESS_BLOCKED_TEST_HOST=$BlockedTestHost",
        '-e', "GIT_READONLY=$(if ($gitReadOnly) { '1' } else { '0' })",
        '-e', 'VSCODE_READONLY=1',
        '-e', "AGENT=$($Agent.id)",
        '-e', "PUDDIBOX_WEB_TOOLS=$(if ($WebTools) { '1' } else { '0' })",
        '-e', "PROJECT_DIRS_READONLY=$($agentDirs -join ' ')",
        '-e', "VENV_VOLUME=$(if ($UseVenv) { '1' } else { '0' })",
        '-e', "ISOLATED_DIRS=$($IsolatedFolders -join '|')",
        '-e', "HOOK_DIRS=$($ReadOnlyFolders -join '|')",
        '-e', "READONLY_FILES=$($ReadOnlyFiles -join '|')",
        '-e', "HIDDEN_ENV_FILES=$($HiddenEnv -join '|')",
        '-e', "API_HOSTS=$((Get-Providers | ForEach-Object { $_.apiHost }) -join ' ')",
        # Order matters: the project first, then the paths nested inside it.
        '-v', "${Project}:/workspace",
        '-v', "$(Join-Path $Project '.vscode'):/workspace/.vscode:ro"
    )
    if ($UseVenv) { $runArgs += @('-v', "${VenvVol}:/workspace/.venv", '-v', "${UvCacheVol}:/home/claude/.cache/uv") }
    foreach ($d in $ReadOnlyFolders + $ReadOnlyFiles) { $runArgs += @('-v', "$(Join-Path $Project $d.Replace('/', '\')):/workspace/${d}:ro") }
    foreach ($m in $IsolatedMounts) { $runArgs += @('-v', "$($m.volume):/workspace/$($m.path)") }
    foreach ($f in $HiddenEnv) { $runArgs += @('-v', "${EmptyFile}:/workspace/${f}:ro") }
    if ($WsbCfg) {
        # Outside /workspace, so nothing shows up in diffs or in the post-session review.
        # The queue is writable (requests); the sandbox output is read-only for the agent.
        $runArgs += @('-e', 'WINQ=1',
            '-v', "$($WsbCfg.WinqDir):/run/winq",
            '-v', "$($WsbCfg.OutDir):/run/wsb-out:ro")
    }
    if ($TokenMode) {
        # The placeholder makes the agent start; the API proxy replaces it.
        $runArgs += @(
            '-e', "API_PROXY_URL=$ApiUrl",
            '-e', "$($Agent.baseUrl.env)=$ApiUrl$($Agent.baseUrl.suffix)",
            '-e', "$($format.env)=$($format.placeholder)"
        )
    }
    if ($Agent.env) { foreach ($e in $Agent.env.PSObject.Properties) { $runArgs += @('-e', "$($e.Name)=$($e.Value)") } }
    foreach ($d in $agentDirs) { $runArgs += @('-v', "$(Join-Path $Project $d):/workspace/${d}:ro") }
    if ($gitReadOnly) {
        $runArgs += @('-v', "${gitDir}:/workspace/.git:ro")
    }
    $runArgs += @(
        '-v', "${ConfigVolume}:$($Agent.configDir)",
        '-w', '/workspace',
        $Image
    )

    $addPrompt = ''
    if ($Shell) {
        $runArgs += @('bash')
    } else {
        $runArgs += @($Agent.command)
        if ($Resume)   { $runArgs += @($Agent.resume) }
        if ($Continue) { $runArgs += @($Agent.continue) }
        $runArgs += @(if ($Bypass) { $Agent.bypass } else { $Agent.normal })
        # Split on whitespace, but keep "double quoted" parts as one argument.
        $userArgs = @()
        foreach ($m in [regex]::Matches($AgentArgs, '"([^"]*)"|(\S+)')) {
            $userArgs += $(if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value })
        }
        # Added to the system prompt. Single lines without double quotes: Windows PowerShell 5.1
        # passes quotes in native arguments badly.
        $prompts = @('GUI and browser tests run in this Linux container, with any language or toolkit. Prefer the headless mode of the toolkit or test tool if it has one. ' +
            'When a test needs real windows, use: gui-run <command> (runs it on a virtual X11 display; it blocks until the program ends), then xdotool for input and gui-shot [label] for a screenshot. ' +
            'The user sees frames in VS Code: after a visual change add one with gui-shot, or with gui-shot --file <png> for an image that a test tool made. ' +
            'Browsers and Electron work only with --no-sandbox, because the container is the sandbox. ' +
            'If a Debian package is missing, run: ask-install --reason <short why> <package>... It asks the user and waits; the package is there at once and until the session ends. Give that shell call a timeout of 600000 ms, because a stopped command withdraws the question. For languages use their own package manager first; a language that is missing here belongs in an image, so tell the user to add it in the puddibox Image tab. ' +
            'After GUI work say that it was tested on Linux and that Windows look, dialogs and DPI were not checked.')
        if ($WsbCfg) {
            $prompts += 'Windows Sandbox is available. Use it only for what Linux cannot test (Windows APIs, native dialogs, installers, .exe builds). Run Windows commands (cmd.exe syntax) with: winrun --reason <short why> [--no-sync] [--cwd <relpath>] [--timeout <sec>] -- <command>. ' +
                'It is a separate Windows VM without network. By default the project is copied to C:\work before each run (changes in C:\work are discarded by the next copy; --no-sync reuses the copy). ' +
                'Write output files to C:\out (you see them read-only in /run/wsb-out). Tools are in C:\tools if present (dir C:\tools); programs there are in PATH. Folders in C:\tools\_installers hold setup files: when a test needs one, run its install.cmd once per session; further switches can follow. ' +
                'To send files to Windows (a wheelhouse, for example) put them in /run/winq/files; they appear as C:\files. ' +
                'winrun prints the output and exits with the exit code of the command (125 = the launcher refused the request).'
            if ($WindowsSandboxAsk) { $prompts += 'The first winrun asks the user for permission and waits up to 4 minutes, so give that shell call a timeout of 600000 ms. If it is refused, do not try again.' }
        }
        $prompts += 'The network is closed except for the domains that the user allowed; others fail with 403 from the proxy. If you need one, run: ask-domain --reason <short why> <host name>... It asks the user, waits up to 4 minutes and opens it at once. Give that shell call a timeout of 600000 ms, because a stopped command withdraws the question. Ask only for exact host names that the work needs. If the user says no, go on without them.'
        if ($gitReadOnly) {
            $prompts += 'You cannot commit, because .git is read-only; the user commits in VS Code after a review. When a piece of work is finished and tested, propose the commit: ask-commit --title <one line> --body <what and why> [<file or folder>...]. Without files it takes all changes of the project, so name the files if others changed too. Make one proposal for each separate piece of work and wait for its answer before the next one. ' +
                'The command waits for the user and prints the answer: committed, or notes on what to change; then make the changes and run ask-commit again. If you can run a shell command in the background, do that with --timeout 28800; otherwise give the call a timeout of 600000 ms. If it ends without an answer, the question stays open: say so and stop, and use ask-commit --wait when the user comes back.'
        }
        if (-not $WebTools) { $prompts += 'Web search and other tools that run at the API provider are off for this project. If you need them, the user can allow web tools for the project.' }
        if ($IsolatedMounts) {
            $prompts += 'Folders with packages and build output (the list, separated by |, is in the variable ISOLATED_DIRS) are volumes of the sandbox, separate from Windows, and stay for the next session. If one is empty, install or build again. Such a folder itself cannot be deleted or renamed, only its content.'
            if ($WsbCfg) { $prompts += 'winrun does not get these folders in C:\work. Copy what you built for it to /run/winq/files, which is C:\files there.' }
        }
        if ($HiddenEnv) { $prompts += 'Environment files such as .env look empty here on purpose, because they can hold secrets. Do not look for their content in another way. If you need values, ask the user for test values; the user can also show the files to you with claude-box.ps1 -SetEnvFiles show.' }
        $addPrompt = $prompts -join ' '
        # Subcommands (claude mcp list) reject the option.
        $flag = $Agent.instructionsFlag
        $isSubcommand = $userArgs.Count -and $Agent.subcommands -ccontains $userArgs[0]
        if ($flag -and -not $isSubcommand) {
            # If the user also gave the option, join the two texts.
            $idx = [array]::IndexOf($userArgs, $flag)
            if ($idx -ge 0 -and $idx + 1 -lt $userArgs.Count) { $userArgs[$idx + 1] = $userArgs[$idx + 1] + ' ' + $addPrompt }
            else { $userArgs += @($flag, $addPrompt) }
        }
        $runArgs += $userArgs
    }
    # By name only, like the key: agents without a command line option read it at the start.
    $env:PUDDIBOX_INSTRUCTIONS = $addPrompt
    Write-Timing 'agent args'

    if ($WsbCfg) {
        # Before the agent starts: its first winrun finds the broker already polling.
        $WsbBroker = Start-WsbBroker $WsbCfg (Join-Path $PSScriptRoot 'lib\wsb.ps1')
        Write-Host "Windows Sandbox: $WindowsSandbox mode, starts at the first winrun request"
    }
    Write-Timing 'ready to run agent'

    $runWatch = [Diagnostics.Stopwatch]::StartNew()
    wslc run -e PUDDIBOX_INSTRUCTIONS @runArgs
    $exitCode = $LASTEXITCODE
    if ($HiddenEnv -and $exitCode -ne 0 -and $runWatch.Elapsed.TotalSeconds -lt 20) {
        Write-Host "If the error is about mounting a .env file, this wslc cannot hide them. claude-box.ps1 -SetEnvFiles show lets the agent read them instead." -ForegroundColor Yellow
    }
}
finally {
    $ErrorActionPreference = 'Continue'
    # Broker first: it stops the sandbox this launcher started and removes the lock.
    if ($WsbBroker) { Stop-WsbBroker $WsbBroker }
    # Gone already after a normal end. If only the connection to it broke, it must not work on behind the check.
    Remove-WslcContainer $AgentName
    Unlock-MountPoints $MountLocks
    Remove-WslcContainer $ProxyName
    Remove-WslcContainer $ApiName
    Remove-WslcContainer $PreviewName
    Remove-WslcContainer $InstallName
    $null = Invoke-WslcQuiet network rm $NetName
    $reviewChanges = @()
    $reviewFailed = $false
    try {
        $reviewChanges = @(Show-ReviewReport $before (Get-ReviewSnapshot $Project $IsolatedFolders $WatchedFolders) "This session created or changed files that Windows would run without you reading them:" $gitReadOnly ([bool]$BriefCheck) `
            $(if ($gitReadOnly) { { Compare-IgnoredFiles $Project $IgnoredSkip $IgnoredFile $IgnoredStamp } }))
        Save-LastReview $LastReview 'session' $reviewChanges $exitCode
        if ($script:ReviewIncomplete -and $IgnoredStamp) {
            # The lists from before the session stay, so the next start can compare once more.
            Write-Warning 'The check runs again at the next start for this project.'
        } else {
            Remove-Item -LiteralPath $PendingReview -Force
            Remove-Item -LiteralPath $IgnoredFile -Force -ErrorAction SilentlyContinue
        }
    } catch {
        $reviewFailed = $true
        Write-Warning "The check for changed files failed: $_. It runs again at the next start for this project."
    }
}
Exit-StartLock
# -Pause waits only when there is something to read: a printed list, a failed check, or an
# unusual exit. 0 = the agent exited, 130 = Ctrl+C, 137/143 = stopped (SIGKILL/SIGTERM).
# Errors before this point stop at the trap above.
if ($Pause) {
    if ($script:ReviewListed -or $script:ReviewIncomplete -or $leftoverIncomplete -or $leftoverChanges.Count -or $reviewFailed -or $exitCode -notin 0, 130, 137, 143) {
        [void](Read-Host "Session ended (exit code $exitCode). Press Enter to close")
    } else {
        Write-Host "Session ended (exit code $exitCode). This window closes in 5 s."
        Start-Sleep -Seconds 5
    }
}
Exit-Launcher $exitCode
