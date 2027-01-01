# Tests Clear (-CleanCache) with a real virtual disk and a stand-in for wslc. Needs Windows and administrator
# rights, so run it in Windows Sandbox: powershell -NoProfile -ExecutionPolicy Bypass -File tests\disk.ps1
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP "puddibox disk $PID"
$bin = Join-Path $root 'bin'
$vhd = Join-Path $root 'local\wslc\sessions\wslc-cli-me\storage.vhdx'
[void][IO.Directory]::CreateDirectory($bin)
[void][IO.Directory]::CreateDirectory((Split-Path -Parent $vhd))
# "image list" starts a process that keeps the file open, as the VM of wslc does; "terminate" ends it.
Add-Type -OutputAssembly (Join-Path $bin 'wslc.exe') -OutputType ConsoleApplication -TypeDefinition @'
using System; using System.Diagnostics; using System.IO; using System.Threading;
class P { static int Main(string[] a) {
  string c = string.Join(" ", a), r = Environment.GetEnvironmentVariable("FAKE_ROOT"), v = Environment.GetEnvironmentVariable("FAKE_VHD"), pid = Path.Combine(r, "vm.pid");
  if (c == "vm") { using (File.Open(v, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { File.WriteAllText(pid, Process.GetCurrentProcess().Id.ToString()); Thread.Sleep(600000); } return 0; }
  if (c.EndsWith("terminate")) { File.AppendAllText(Path.Combine(r, "terminated"), "x"); try { var p = Process.GetProcessById(int.Parse(File.ReadAllText(pid))); p.Kill(); p.WaitForExit(); } catch { } return 0; }
  bool free = true; try { File.Open(v, FileMode.Open, FileAccess.ReadWrite, FileShare.None).Dispose(); } catch { free = false; }
  if (free) { var i = new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName, "vm"); i.UseShellExecute = true; i.WindowStyle = ProcessWindowStyle.Hidden; Process.Start(i); Thread.Sleep(700); }
  if (c.Contains("builder prune")) Console.WriteLine("Total:\t41.2GB");
  if (c.StartsWith("run ")) Console.WriteLine("overlay 1 " + Environment.GetEnvironmentVariable("FAKE_USED") + " 1 1% /");
  if (c.StartsWith("container list") && Environment.GetEnvironmentVariable("FAKE_BUSY") == "1") Console.WriteLine("{\"Names\":\"x\"}");
  return 0; } }
'@
function Invoke-Disk([string[]]$Lines) {
    $f = Join-Path $root 'dp.txt'
    [IO.File]::WriteAllLines($f, $Lines)
    $o = diskpart /s $f
    if ($LASTEXITCODE -ne 0) { throw "diskpart: $($o -join ' ')" }
}
$failed = 0
function Assert([string]$Name, [bool]$Ok, $Info) {
    if ($Ok) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name`n  $Info"; $script:failed++ }
}
function Invoke-Clear { (powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path (Split-Path -Parent $PSScriptRoot) 'Build-ClaudeSandbox.ps1') -CleanCache | Out-String).Trim() }
try {
    Invoke-Disk "create vdisk file=`"$vhd`" maximum=3000 type=expandable", "select vdisk file=`"$vhd`"", 'attach vdisk', 'create partition primary', 'format fs=ntfs quick', 'assign letter=T'
    $bytes = New-Object byte[] (1MB); (New-Object Random 1).NextBytes($bytes)
    $s = [IO.File]::Create('T:\big'); for ($i = 0; $i -lt 400; $i++) { $s.Write($bytes, 0, $bytes.Length) }; $s.Flush($true); $s.Dispose()
    [IO.File]::WriteAllText('T:\keep.txt', 'chat')
    Remove-Item T:\big
    Invoke-Disk "select vdisk file=`"$vhd`"", 'detach vdisk'
    $env:FAKE_ROOT = $root; $env:FAKE_VHD = $vhd; $env:LOCALAPPDATA = Join-Path $root 'local'; $env:Path = "$bin;$env:Path"
    $size = { (Get-Item -LiteralPath $vhd).Length }
    $full = & $size
    Assert 'the test data is in the file' ($full -gt 400MB) $full

    $env:FAKE_USED = '1'; $env:FAKE_BUSY = '0'
    $o = Invoke-Clear
    Assert 'small gain: left alone' ($o -match 'nothing to shrink' -and (& $size) -eq $full) $o
    # df without a number: the gain is unknown, so it is shrunk.
    $env:FAKE_USED = '-'; $env:FAKE_BUSY = '1'
    $o = Invoke-Clear
    Assert 'running container: not stopped' ($o -match 'Close all sessions' -and (& $size) -eq $full -and -not (Test-Path (Join-Path $root 'terminated'))) $o
    $env:FAKE_BUSY = '0'
    $o = Invoke-Clear
    Assert 'shrinks' ($o -match '41\.2GB deleted\. Disk file: .+ -> ' -and (& $size) -lt $full / 2) "$o ($full -> $(& $size))"
    wslc system session terminate
    Invoke-Disk "select vdisk file=`"$vhd`"", 'attach vdisk'
    Start-Sleep 2
    Assert 'the content is unchanged' ((Get-Content 'T:\keep.txt' -ErrorAction SilentlyContinue) -eq 'chat') 'T:\keep.txt'
    Invoke-Disk "select vdisk file=`"$vhd`"", 'detach vdisk'
}
finally { try { & (Join-Path $bin 'wslc.exe') system session terminate } catch { } }
if ($failed) { exit 1 }
