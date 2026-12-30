<#
.SYNOPSIS
  Builds the images used by claude-box.ps1. Run again to update the agents.

.DESCRIPTION
  Always builds the two proxies and the standard agent image (claude-sandbox:local).
  Every folder agent\images\<name> with a Dockerfile is an extra agent image with more tools,
  claude-sandbox:<name>. It is built when -Images names it, and rebuilt on every later run, so
  all images have the same agent versions.
  The agents are the one chosen in the puddibox Settings tab and those built before (agents in settings.json).

.EXAMPLE
  .\Build-ClaudeSandbox.ps1
  .\Build-ClaudeSandbox.ps1 -Agents claude,codex          # both agents in every image
  .\Build-ClaudeSandbox.ps1 -Agents claude=2.1.352        # an exact version
  .\Build-ClaudeSandbox.ps1 -Update            # everything new: Debian packages, languages, tools
  .\Build-ClaudeSandbox.ps1 -Images web        # also build claude-sandbox:web
#>
[CmdletBinding()]
param(
    # File names in agent\providers, comma separated, each with an optional "=version".
    [string[]]$Agents = @(),
    # Without it, only the agents get new versions and the rest comes from the build cache.
    [switch]$Update,
    # Extra images to build: folder names in agent\images, comma separated.
    [string[]]$Images = @()
)
$ErrorActionPreference = 'Stop'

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

    if ($failed) { throw ($failed -join ' ') }
    $built = @('claude-sandbox:local') + @($extra | ForEach-Object { "claude-sandbox:$_" }) + @('claude-egress-proxy:local', 'claude-api-proxy:local')
    Write-Host "Done. Images: $($built -join ', ')"
}
finally {
    Pop-Location
}
