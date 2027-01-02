# Tests what Windows Sandbox gets from the project, without starting one.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\wsb.ps1
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'lib\wsb.ps1')
$temp = Join-Path ([IO.Path]::GetTempPath()) "puddibox wsb $PID"
$failed = 0
function Assert-Same([string]$Name, $Found, [string]$Expected) {
    $text = @($Found) -join ', '
    if ($text -ceq $Expected) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name`n  expected: $Expected`n  found:    $text"; $script:failed++ }
}
try {
    $cfg = New-WsbConfig 'p-1' 'D:\a & b' $temp 'Headless' ''
    $xml = [xml](New-WsbConfigXml $cfg)
    Assert-Same 'no network, clipboard, printer, microphone or camera' ('Networking', 'ClipboardRedirection', 'PrinterRedirection', 'AudioInput', 'VideoInput' | ForEach-Object { $xml.Configuration.$_ }) 'Disable, Disable, Disable, Disable, Disable'
    Assert-Same 'folders' ($xml.Configuration.MappedFolders.MappedFolder | ForEach-Object { "$($_.SandboxFolder) $($_.ReadOnly)" }) 'C:\project true, C:\out false'
    Assert-Same 'the project path is text' $xml.Configuration.MappedFolders.MappedFolder[0].HostFolder 'D:\a & b'

    Assert-Same 'copy: no hidden files' (Get-WsbCopyOptions $cfg) '/XD .venv node_modules'
    $cfg.HiddenEnv = @('.env', 'web app/.env', 'web app/.ENV.local', 'x/.env.a&b')
    $options = Get-WsbCopyOptions $cfg
    Assert-Same 'copy: names once, only plain ones' $options '/XD .venv node_modules /XF .env .env.local'
    foreach ($f in '.env', 'web app\.env.local', 'web app\.env.example', 'web app\a.js') {
        $full = Join-Path "$temp\from" $f
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $full)); [IO.File]::WriteAllText($full, 'x')
    }
    & cmd /d /c "robocopy `"$temp\from`" `"$temp\to`" /MIR $options /NFL /NDL /NJH /NJS >nul"
    Assert-Same 'copy: environment files stay out, templates do not' (Get-ChildItem "$temp\to" -Recurse -Force -File | ForEach-Object { $_.Name } | Sort-Object) '.env.example, a.js'
} finally { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue }
if ($failed) { Write-Host "$failed failed"; exit 1 }
Write-Host 'all passed'
