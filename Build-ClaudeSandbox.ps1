<#
.SYNOPSIS
  Builds the images used by claude-box.ps1. Run again to update the agents.

.DESCRIPTION
  Always builds the two proxies and the standard agent image (claude-sandbox:local).
  Every folder agent\images\<name> with a Dockerfile is an extra agent image with more tools,
  claude-sandbox:<name>. It is built when -Images names it, and rebuilt on every later run, so
  all images have the same agent versions.
  After a build, the oldest layers above 10 GB are deleted from the build cache of wslc.
  The agents are the one chosen in the puddibox Settings page and those built before (agents in settings.json).

.EXAMPLE
  .\Build-ClaudeSandbox.ps1
  .\Build-ClaudeSandbox.ps1 -Agents claude,codex          # both agents in every image
  .\Build-ClaudeSandbox.ps1 -Agents claude=2.1.352        # an exact version
  .\Build-ClaudeSandbox.ps1 -Update            # everything new: Debian packages, languages, tools
  .\Build-ClaudeSandbox.ps1 -Images web        # also build claude-sandbox:web
  .\Build-ClaudeSandbox.ps1 -CleanCache        # only empty the build cache and shrink the disk file
#>
[CmdletBinding()]
param(
    # File names in agent\providers, comma separated, each with an optional "=version".
    [string[]]$Agents = @(),
    # Without it, only the agents get new versions and the rest comes from the build cache.
    [switch]$Update,
    # Extra images to build: folder names in agent\images, comma separated.
    [string[]]$Images = @(),
    # Deletes the whole build cache, then shrinks the disk file of wslc if no container runs. Windows asks
    # for administrator rights. Builds nothing; images and volumes stay.
    [switch]$CleanCache
)
$ErrorActionPreference = 'Stop'

# wslc has no command for its build cache, and every -Update leaves the old layers there. wslc runs
# Docker in its VM, so Docker deletes them. A failure is only a warning in a build: the images are fine.
function Clear-BuildCache([string[]]$Limit = @()) {
    $out = [IO.Path]::GetTempFileName()
    $err = [IO.Path]::GetTempFileName()
    try {
        $p = Start-Process wslc -ArgumentList (@('system', 'session', 'run', '/usr/bin/docker', 'builder', 'prune', '-af') + $Limit) `
            -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
        $null = $p.Handle  # Windows PowerShell has no exit code without it.
        # "session run" can stay open after the command is done, so the last line counts too.
        $total = '(?m)^Total(?: reclaimed space)?:\s*(\S+)'
        $until = (Get-Date).AddMinutes(15)
        while (-not $p.WaitForExit(500)) {
            if ("$(Get-Content -Raw -LiteralPath $out)" -match $total) { if (-not $p.WaitForExit(3000)) { $p.Kill() }; break }
            if ((Get-Date) -gt $until) { $p.Kill(); throw 'no answer after 15 minutes' }
        }
        if ("$(Get-Content -Raw -LiteralPath $out)" -match $total) { return "Build cache: $($Matches[1]) deleted" }
        $why = "$(Get-Content -Raw -LiteralPath $err)".Trim()
        if ($p.ExitCode -ne 0) { throw $(if ($why) { $why } else { "exit code $($p.ExitCode)" }) }
        return 'Build cache: nothing to delete'
    }
    finally { Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue }
}
if ($CleanCache) {
    # Any wslc command starts the VM, which "session run" needs.
    $null = wslc image list
    if ($LASTEXITCODE -ne 0) { throw 'wslc image list failed' }
    try { $done = Clear-BuildCache }
    catch { Write-Host "The build cache was not cleared: $_"; exit 1 }
    Write-Host $done
    . (Join-Path $PSScriptRoot 'lib\disk.ps1')
    try { $disk = Compress-WslcDisk } catch { $disk = "Disk file not shrunk: $_" }
    # The page shows the last line.
    Write-Host "$done. $disk"
    return
}

# Extra images: the requested ones plus those built before. "powershell -File" passes "a,b" as
# one string, so split it here.
$imagesDir = Join-Path $PSScriptRoot 'agent\images'
$available = @(Get-ChildItem -LiteralPath $imagesDir -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'Dockerfile') } | ForEach-Object { $_.Name })
$extra = @($Images | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
foreach ($name in $extra) {
    if ($available -cnotcontains $name) {
        throw "No image '$name' in $imagesDir. Available: $(if ($available) { $available -join ', ' } else { 'none' })"
    }
}
$imageList = (wslc image list | Out-String)
if ($LASTEXITCODE -ne 0) { throw "wslc image list failed" }
foreach ($name in $available) {
    if ($imageList -match "(?m)^claude-sandbox\s+$([regex]::Escape($name))\s") { $extra += $name }
}
$extra = @($extra | Select-Object -Unique)
# "local" is the standard image; "base" and "*-tools" are the build steps of the extra images.
foreach ($name in $extra) {
    if ($name -cnotmatch '^[a-z0-9][a-z0-9-]{0,30}$' -or $name -match '^(local|latest|base)$|-tools$') {
        throw "Image name '$name' is not allowed. Use a-z, 0-9 and '-'; not local, latest, base or *-tools."
    }
}

. (Join-Path $PSScriptRoot 'lib\settings.ps1')
. (Join-Path $PSScriptRoot 'lib\providers.ps1')
$known = @(Get-Providers)
$Agents = @($Agents | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$saveAgents = [bool]$Agents
if (-not $Agents) { $Agents = @((Get-Provider '').id) + @((Get-PuddiboxSettings).agents | Where-Object { $_ }) | Select-Object -Unique }

# The exact version of each agent. A channel name such as "latest" would never change, and the
# build cache would keep the old agent.
$versions = @(foreach ($a in $Agents) {
    $id, $version = "$a" -split '=', 2
    $p = $known | Where-Object { $_.id -ceq $id }
    if (-not $p) { throw "Unknown agent '$id'. Available: $(($known | ForEach-Object { $_.id }) -join ', ')" }
    if (-not $version) {
        $r = Invoke-RestMethod $p.versionUrl -TimeoutSec 30
        $version = "$(if ($r -is [string]) { $r } else { $r.version })".Trim()
    }
    if ($version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { throw "Not a version of $($p.name): '$version'" }
    Write-Host "$($p.name) version: $version"
    "$id=$version"
})

# What is inside an image, read from the image itself, for the Images page in VS Code.
$infoDir = Join-Path (Get-DataDir) 'state\images'
function Save-ImageInfo([string]$Name) {
    $file = Join-Path $infoDir "$Name.json"
    try {
        $json = (wslc run --rm --network none --user claude --entrypoint /usr/local/bin/image-info "claude-sandbox:$Name" | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or ($json | ConvertFrom-Json).schema -ne 1) { throw "image-info failed" }
        New-Item -ItemType Directory -Force -Path $infoDir | Out-Null
        [IO.File]::WriteAllText($file, $json)
    } catch {
        # An old list would be wrong, so no list. The image itself is fine.
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
        Write-Warning "Could not read what is inside '$Name': $_"
    }
}

# The time of the last full update. It is a build argument in front of every package installation, so
# a new value makes them all run again, and the same value keeps them cached.
$refreshFile = Join-Path $infoDir 'updated.txt'
$refresh = if (Test-Path -LiteralPath $refreshFile) { "$(Get-Content -Raw -LiteralPath $refreshFile)".Trim() } else { '' }
if ($refresh -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$') { $refresh = ''; $Update = $true }
$pull = @()
if ($Update) {
    $refresh = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ', [Globalization.CultureInfo]::InvariantCulture)
    $pull = @('--pull')
    Write-Host 'Updating everything: Debian packages, languages and tools of all images. This takes a few minutes.'
}
$refreshArgs = @('--build-arg', "REFRESH=$refresh")

# Images that this run replaces keep their disk space without a name, so they are removed at the end.
function Get-OwnImages {
    $rows = @(wslc image list --no-trunc | Select-Object -Skip 1)
    if ($LASTEXITCODE -ne 0) { return @() }
    return @($rows | ForEach-Object {
        $f = "$_" -split '\s+'
        if ($f[0] -cin 'claude-sandbox', 'claude-egress-proxy', 'claude-api-proxy') { $f[2] }
    })
}
$before = @(Get-OwnImages)

Push-Location $PSScriptRoot
try {
    wslc build -t claude-egress-proxy:local @pull @refreshArgs proxy
    if ($LASTEXITCODE -ne 0) { throw "proxy image build failed" }

    wslc build -t claude-api-proxy:local @pull @refreshArgs api-proxy
    if ($LASTEXITCODE -ne 0) { throw "API proxy image build failed" }

    $agentArgs = @('--build-arg', "AGENTS=$($versions -join ' ')") + $refreshArgs
    wslc build -t claude-sandbox:local @pull @agentArgs agent
    if ($LASTEXITCODE -ne 0) { throw "agent image build failed" }
    Save-ImageInfo 'local'

    # Extra images: base stage, then the tools on top of it, then the final stage on the tools.
    # The final stage comes last, so every image ends with the same start checks.
    if ($extra) {
        wslc build -t claude-sandbox:base --target base @agentArgs agent
        if ($LASTEXITCODE -ne 0) { throw "base image build failed" }
    }
    $failed = @()
    foreach ($name in $extra) {
        Write-Host "Extra image: $name"
        wslc build -t "claude-sandbox:$name-tools" --build-arg "BASE_IMAGE=claude-sandbox:base" "agent/images/$name"
        if ($LASTEXITCODE -ne 0) {
            # One broken recipe must not keep the other images old.
            $recipe = Get-Content -Raw -LiteralPath "agent/images/$name/Dockerfile"
            $why = if ($recipe -match '\b(uv|pip3?|python3?)\b' -and $recipe -notmatch 'astral\.sh/uv') { ' Python is no longer in every image: switch on the Python kit in this image.' } else { '' }
            $failed += "image '$name': tools build failed.$why"
            continue
        }
        wslc build -t "claude-sandbox:$name" @agentArgs --build-arg "TOOLS_IMAGE=claude-sandbox:$name-tools" agent
        if ($LASTEXITCODE -ne 0) { $failed += "image '$name': agent build failed."; continue }
        Save-ImageInfo $name
    }

    New-Item -ItemType Directory -Force -Path $infoDir | Out-Null
    [IO.File]::WriteAllText($refreshFile, $refresh)
    if ($saveAgents) {
        # Later builds and the extension keep these agents in the images.
        $settings = Get-PuddiboxSettings
        $settings | Add-Member -Force -NotePropertyName agents -NotePropertyValue @($versions | ForEach-Object { ($_ -split '=', 2)[0] })
        New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE 'puddibox') | Out-Null
        [IO.File]::WriteAllText((Join-Path $env:USERPROFILE 'puddibox\settings.json'), ($settings | ConvertTo-Json -Depth 5))
    }
    $now = @(Get-OwnImages)
    if ($now) {
        # A running session still uses its image; wslc refuses to remove that one.
        $ErrorActionPreference = 'Continue'
        foreach ($old in ($before | Select-Object -Unique)) { if ($now -cnotcontains $old) { & wslc image rm $old *> $null } }
        $ErrorActionPreference = 'Stop'
    }

    # Docker keeps the layers that were used last, so the next build stays fast.
    try { Write-Host (Clear-BuildCache '--keep-storage', '10GB') }
    catch { Write-Warning "The build cache was not cleaned: $_" }

    if ($failed) { throw ($failed -join ' ') }
    $built = @('claude-sandbox:local') + @($extra | ForEach-Object { "claude-sandbox:$_" }) + @('claude-egress-proxy:local', 'claude-api-proxy:local')
    Write-Host "Done. Images: $($built -join ', ')"
}
finally {
    Pop-Location
}
