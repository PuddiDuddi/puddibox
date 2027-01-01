# The disk file of wslc (storage.vhdx). Deleted images and cache free space inside it, but only
# "compact vdisk" gives that space back to Windows. It needs administrator rights and a stopped wslc.

function Test-FileLocked([string]$File) {
    try { [IO.File]::Open($File, 'Open', 'ReadWrite', 'None').Dispose(); return $false }
    catch { return $true }
}

# The file of this user's wslc. Other programs and the administrator console have their own.
function Get-WslcDisk {
    $base = $env:LOCALAPPDATA
    $settings = [regex]::Match((wslc info | Out-String), '(?m)^\s*Settings file:\s*(.+?)\s*$').Groups[1].Value
    if ($settings -and (Test-Path -LiteralPath $settings)) {
        # The same reading as in vscext/src/wslcStorage.ts.
        $m = [regex]::Match((Get-Content -Raw -Encoding UTF8 -LiteralPath $settings), '(?m)^[ \t]+storagePath:[ \t]*(.+?)[ \t]*(?:#.*)?\r?$')
        $v = $m.Groups[1].Value
        if ($v -match "^'(.*)'$") { $v = $Matches[1].Replace("''", "'") }
        elseif ($v -match '^"(.*)"$') { $v = $Matches[1].Replace('\\', '\') }
        if ($v -and $v -ne 'default') { $base = $v }
    }
    $files = @(Get-ChildItem -Path (Join-Path $base 'wslc\sessions') -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'storage.vhdx' } | Where-Object { Test-Path -LiteralPath $_ })
    # wslc has just answered, so its file is the one in use.
    if ($files.Count -gt 1) { $files = @($files | Where-Object { Test-FileLocked $_ }) }
    if ($files.Count -ne 1) { throw "the disk file of wslc was not found in $base" }
    return $files[0]
}

function Test-WslcBusy {
    $rows = @(wslc container list --format json | Where-Object { "$_".Trim().StartsWith('{') })
    if ($LASTEXITCODE -ne 0) { throw 'wslc container list failed' }
    return $rows.Count -gt 0
}

# Runs as administrator. It attaches the file read-only, so wslc cannot open it meanwhile.
$DiskJob = {
    param($File, $Dir)
    function Invoke-Diskpart([string[]]$Lines) {
        $script = Join-Path $Dir 'diskpart.txt'
        [IO.File]::WriteAllLines($script, [string[]](@("select vdisk file=`"$File`"") + $Lines), [Text.Encoding]::Default)
        & "$env:SystemRoot\System32\diskpart.exe" /s $script | Out-Null
        return $LASTEXITCODE -eq 0
    }
    $until = (Get-Date).AddSeconds(60)
    while (-not (Invoke-Diskpart 'attach vdisk readonly')) {
        if ((Get-Date) -gt $until -or (Test-Path -LiteralPath (Join-Path $Dir 'stop'))) { exit 2 }
        Start-Sleep -Milliseconds 300
    }
    [IO.File]::WriteAllText((Join-Path $Dir 'attached'), '')
    $ok = Invoke-Diskpart 'compact vdisk'
    $free = Invoke-Diskpart 'detach vdisk'
    if (-not $free) { exit 4 }
    if (-not $ok) { exit 3 }
    exit 0
}

# Returns one line for the user. Never stops a running container.
function Compress-WslcDisk {
    $gb = { param($n) '{0:0.0} GB' -f ($n / 1GB) }
    $file = Get-WslcDisk
    $before = (Get-Item -LiteralPath $file).Length
    # Every container is on this disk, so df there shows what is used.
    $df = "$(wslc run --rm --network none --entrypoint df claude-egress-proxy:local -Pk / | Select-Object -Last 1)" -split '\s+'
    if ($LASTEXITCODE -eq 0 -and $df.Count -ge 6 -and $df[2] -match '^\d+$' -and $before - [long]$df[2] * 1KB -lt 5GB) {
        return "Disk file: $(& $gb $before), nothing to shrink"
    }
    $later = 'Disk file not shrunk: a container is running. Close all sessions, then press Clear again.'
    if (Test-WslcBusy) { return $later }

    $dir = Join-Path ([IO.Path]::GetTempPath()) "puddibox-disk-$([guid]::NewGuid().ToString('N'))"
    [void][IO.Directory]::CreateDirectory($dir)
    try {
        $quote = { param($s) "'" + $s.Replace("'", "''") + "'" }
        $code = "& {$DiskJob} $(& $quote $file) $(& $quote $dir)"
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
        try {
            $p = Start-Process "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs -WindowStyle Hidden -PassThru `
                -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
        } catch { return 'Disk file not shrunk: Windows did not get administrator rights.' }
        $null = $p.Handle
        # VS Code asks wslc again every few seconds, which starts it again, so stop it until the file is ours.
        while (-not $p.HasExited -and -not (Test-Path -LiteralPath (Join-Path $dir 'attached'))) {
            if (Test-FileLocked $file) {
                $busy = $false
                try { $busy = Test-WslcBusy } catch { }  # fails once the file is attached
                if ($busy) {
                    [IO.File]::WriteAllText((Join-Path $dir 'stop'), '')
                    $p.WaitForExit()
                    return $later
                }
                if (-not (Test-Path -LiteralPath (Join-Path $dir 'attached'))) { & { $ErrorActionPreference = 'Continue'; wslc system session terminate *> $null } }
            }
            Start-Sleep -Milliseconds 1000
        }
        $p.WaitForExit()
        $after = (Get-Item -LiteralPath $file).Length
        switch ($p.ExitCode) {
            0 { return "Disk file: $(& $gb $before) -> $(& $gb $after)" }
            2 { return 'Disk file not shrunk: wslc did not release it. Close other programs that use wslc, then press Clear again.' }
            4 { return "Disk file: $(& $gb $after), but Windows still holds it. Restart Windows before the next session." }
            default { return 'Disk file not shrunk: diskpart failed.' }
        }
    }
    finally { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
}
