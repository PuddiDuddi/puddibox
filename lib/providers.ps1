# The agents that puddibox can run: one file per agent in agent\providers. Used by the launcher
# and the build script; the extension gets what it needs from -Status -Json.
function Get-Providers {
    $dir = Join-Path (Split-Path $PSScriptRoot -Parent) 'agent\providers'
    $all = @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File | Sort-Object Name | ForEach-Object {
        $p = Get-Content -Raw -Encoding UTF8 -LiteralPath $_.FullName | ConvertFrom-Json
        if ($p.id -cne $_.BaseName -or $p.id -cnotmatch '^[a-z0-9]{1,20}$') { throw "$($_.Name): id must be the file name (a-z, 0-9)." }
        $p
    })
    if (-not $all) { throw "No agent in $dir." }
    return $all
}

function Get-Provider([string]$Id) {
    if (-not $Id) { $Id = (Get-PuddiboxSettings).provider }
    if (-not $Id) { $Id = 'claude' }
    $p = @(Get-Providers | Where-Object { $_.id -ceq $Id })
    if (-not $p) { throw "Unknown agent '$Id'. Available: $((Get-Providers | ForEach-Object { $_.id }) -join ', ')" }
    return $p[0]
}

# The first credential format that fits, or $null.
function Get-CredentialFormat($Provider, [string]$Value) {
    foreach ($c in $Provider.credentials) { if ($Value -cmatch $c.pattern) { return $c } }
    return $null
}

# Would this allowlist entry open the API of any agent? With an open API host, a request with an
# attacker's key carries data out.
function Test-ApiDomain([string]$Domain) {
    foreach ($h in (Get-Providers | ForEach-Object { $_.apiHost })) {
        # Subdomains too: some APIs have regional hosts such as eu.api.openai.com.
        if (".$($Domain.TrimStart('.'))".EndsWith(".$h") -or ($Domain.StartsWith('.') -and $h.EndsWith($Domain))) { return $true }
    }
    return $false
}
