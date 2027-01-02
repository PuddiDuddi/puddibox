# Ends a session when its launcher cannot do it: a closed terminal window kills the launcher without "finally".
# wslc does not stop a container when its window closes, so the agent would work on without anyone who sees it,
# and the API proxy would go on holding the key.

# Starts a hidden process that outlives the launcher. It waits for the launcher to end. Then it stops the agent with the
# label of this session, and removes the proxies by id: never the containers of a newer session.
# After a normal end they are gone already; then it only tries again what the launcher could not remove.
function Start-ProxyGuard([int]$LauncherId, [string]$SessionId, [string[]]$ContainerIds, [int]$PollMs = 3000) {
    $ids = @($ContainerIds | ForEach-Object { "$_".Trim() } | Where-Object { $_ -match '^[0-9a-f]{12,64}$' })
    if (-not $ids.Count) { return }
    if ($SessionId -notmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') { throw "Unexpected session id: $SessionId" }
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
    else {
        # The agent first: without its proxies it would only fail.
        $left = @($all | Where-Object { "$($_.Labels)".Contains('puddibox.session=SESSION') } | ForEach-Object { $_.ID })
        $left += @($ids | Where-Object { $id = $_; @($all | Where-Object { "$($_.ID)".StartsWith($id) }).Count })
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
'@.Replace('IDS', $ids -join ',').Replace('LAUNCHER', "$LauncherId").Replace('SESSION', $SessionId).Replace('POLL', "$PollMs")
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
}
