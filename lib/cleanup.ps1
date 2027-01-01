# Removes the proxies of a session when its launcher cannot do it: a closed terminal window kills the
# launcher without "finally", and the API proxy would go on holding the key.

# Starts a hidden process that outlives the launcher. It waits for the launcher and the agent to end and
# then removes the containers by id, never those of a newer session. It never stops a running agent.
# After a normal end they are gone already; then it only tries again what the launcher could not remove.
function Start-ProxyGuard([int]$LauncherId, [string]$AgentName, [string[]]$ContainerIds, [int]$PollMs = 3000) {
    $ids = @($ContainerIds | ForEach-Object { "$_".Trim() } | Where-Object { $_ -match '^[0-9a-f]{12,64}$' })
    if (-not $ids.Count) { return }
    if ($AgentName -notmatch '^[A-Za-z0-9_.-]+$') { throw "Unexpected container name: $AgentName" }
    $script = @'
$ErrorActionPreference = 'Continue'
$ids = 'IDS' -split ','
function Get-Running {
    $lines = & wslc container list --all --no-trunc --format json 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    return ,@($lines | Where-Object { "$_".TrimStart().StartsWith('{') } | ForEach-Object { $_ | ConvertFrom-Json })
}
try { Wait-Process -Id LAUNCHER -ErrorAction Stop } catch { }
$failed = 0
while ($failed -lt 20) {
    $all = Get-Running
    if ($null -eq $all) { $failed++ }
    elseif (-not @($all | Where-Object { $_.Names -ceq 'AGENT' -and $_.State -eq 'running' }).Count) {
        $left = @($ids | Where-Object { $id = $_; @($all | Where-Object { "$($_.ID)".StartsWith($id) }).Count })
        if (-not $left.Count) { exit 0 }
        $failed++
        foreach ($id in $left) {
            & wslc container stop -t 2 $id *> $null
            & wslc container rm $id *> $null
        }
    }
    Start-Sleep -Milliseconds POLL
}
exit 1
'@.Replace('IDS', $ids -join ',').Replace('LAUNCHER', "$LauncherId").Replace('AGENT', $AgentName).Replace('POLL', "$PollMs")
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
}
