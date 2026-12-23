<#
.SYNOPSIS
  Builds the images used by claude-box.ps1. Run again to update Claude Code.

.DESCRIPTION
  Always builds the two proxies and the standard agent image (claude-sandbox:local).
  Every folder agent\images\<name> with a Dockerfile is an extra agent image with more tools,
  claude-sandbox:<name>. It is built when -Images names it, and rebuilt on every later run, so
  all images have the same Claude Code version.

.EXAMPLE
  .\Build-ClaudeSandbox.ps1
  .\Build-ClaudeSandbox.ps1 -PythonVersions "3.11 3.12 3.13"
  .\Build-ClaudeSandbox.ps1 -PythonVersions "3.12 3.12.5 3.13" -DefaultPython 3.12
  .\Build-ClaudeSandbox.ps1 -ClaudeVersion 2.1.352
  .\Build-ClaudeSandbox.ps1 -Images web        # also build claude-sandbox:web
#>
[CmdletBinding()]
param(
    [string]$PythonVersions = "3.12 3.13",
    # Gets the plain "python" and "python3" commands; must be one of PythonVersions.
    [string]$DefaultPython = "3.12",
    # "latest", "stable", or an exact version such as "2.1.352".
    [string]$ClaudeVersion = "latest",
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

# Resolve the channel to an exact version. With a channel name the build argument would never
# change, and the build cache would keep the old Claude Code.
if ($ClaudeVersion -in 'latest', 'stable') {
    $channel = $ClaudeVersion
    $ClaudeVersion = "$(Invoke-RestMethod "https://downloads.claude.ai/claude-code-releases/$channel" -TimeoutSec 30)".Trim()
}
if ($ClaudeVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
    throw "Not a Claude Code version: '$ClaudeVersion'"
}
Write-Host "Claude Code version: $ClaudeVersion"

Push-Location $PSScriptRoot
try {
    wslc build -t claude-egress-proxy:local proxy
    if ($LASTEXITCODE -ne 0) { throw "proxy image build failed" }

    wslc build -t claude-api-proxy:local api-proxy
    if ($LASTEXITCODE -ne 0) { throw "API proxy image build failed" }

    $agentArgs = @(
        '--build-arg', "PYTHON_VERSIONS=$PythonVersions",
        '--build-arg', "DEFAULT_PYTHON=$DefaultPython",
        '--build-arg', "CLAUDE_CODE_VERSION=$ClaudeVersion"
    )
    wslc build -t claude-sandbox:local @agentArgs agent
    if ($LASTEXITCODE -ne 0) { throw "agent image build failed" }

    # Extra images: base stage, then the tools on top of it, then the final stage on the tools.
    # The final stage comes last, so every image ends with the same start checks.
    if ($extra) {
        wslc build -t claude-sandbox:base --target base @agentArgs agent
        if ($LASTEXITCODE -ne 0) { throw "base image build failed" }
    }
    foreach ($name in $extra) {
        Write-Host "Extra image: $name"
        wslc build -t "claude-sandbox:$name-tools" --build-arg "BASE_IMAGE=claude-sandbox:base" "agent/images/$name"
        if ($LASTEXITCODE -ne 0) { throw "image '$name': tools build failed" }
        wslc build -t "claude-sandbox:$name" @agentArgs --build-arg "TOOLS_IMAGE=claude-sandbox:$name-tools" agent
        if ($LASTEXITCODE -ne 0) { throw "image '$name': agent build failed" }
    }

    $built = @('claude-sandbox:local') + @($extra | ForEach-Object { "claude-sandbox:$_" }) + @('claude-egress-proxy:local', 'claude-api-proxy:local')
    Write-Host "Done. Images: $($built -join ', ')"
}
finally {
    Pop-Location
}
