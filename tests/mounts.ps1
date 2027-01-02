# Tests which folders get a volume of their own, the folder with Git hooks, and the launcher with a stand-in for wslc.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File tests\mounts.ps1   (needs git; only in Windows Sandbox,
# because it writes to %USERPROFILE%\puddibox)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $repo 'claude-box.ps1'
$tree = [Management.Automation.Language.Parser]::ParseFile($launcher, [ref]$null, [ref]$null)
foreach ($part in $tree.EndBlock.Statements) {
    if ($part -is [Management.Automation.Language.FunctionDefinitionAst]) { . ([scriptblock]::Create($part.Extent.Text)) }
}
. (Join-Path $repo 'lib\ignored.ps1')
. (Join-Path $repo 'lib\mounts.ps1')
$temp = Join-Path ([IO.Path]::GetTempPath()) "puddibox mounts $PID"
$Project = Join-Path $temp "my proj$([char]0x0142)"
$failed = 0
function Assert-Same([string]$Name, $Found, [string]$Expected) {
    $text = @($Found) -join ', '
    if ($text -ceq $Expected) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name`n  expected: $Expected`n  found:    $text"; $script:failed++ }
}
function Assert-Throws([string]$Name, [scriptblock]$Do, [string]$Match) {
    try { $null = & $Do; $text = 'no error' } catch { $text = "$_" }
    if ($text -match $Match) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name`n  found: $text"; $script:failed++ }
}
function Write-Text([string]$Name, [string]$Text = 'x') {
    $file = Join-Path $Project $Name
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $file))
    [IO.File]::WriteAllText($file, $Text)
}
function Invoke-TestGit {
    $ErrorActionPreference = 'Continue'
    & git -C $Project -c user.name=t -c user.email=t@example.com -c core.autocrlf=false @args *> $null
    if ($LASTEXITCODE -ne 0) { throw "git $args" }
}
function Get-Plan([string[]]$Extra = @(), [int]$MaxChars = 14000) {
    Get-MountPlan $Project (Get-TrackedFolders $Project) (Get-GitList '-o -i --exclude-standard --directory') $Extra $MaxChars
}

try {
    [void][IO.Directory]::CreateDirectory($Project)
    Invoke-TestGit init
    Write-Text '.gitignore' "node_modules/`nthird/`nout/`ntarget/`nobj/`nbin/`n"
    Write-Text 'package.json'
    Write-Text 'web app/package.json'
    Write-Text 'web app/node_modules/p/package.json'
    Write-Text 'loose/node_modules/a.js'
    Write-Text 'third/lib/package.json'
    Write-Text 'third/lib/.env'
    Write-Text 'py/pyproject.toml'
    Write-Text 'py2/requirements.txt'
    Write-Text 'py2/venv/x'
    Write-Text 'net/My.App.CSPROJ'
    Write-Text 'net/BIN/tool.sh'
    Write-Text 'rust/Cargo.toml'
    Write-Text 'php/composer.json'
    Write-Text 'php/vendor/own.php'
    Write-Text 'droid/build.gradle.kts'
    Write-Text '.hidden/package.json'
    foreach ($e in '.env', '.env.local', '.ENV.Example', '.env.template', '.envrc', '.environment', 'web app/.env') { Write-Text $e 'S=1' }
    Invoke-TestGit add php
    Invoke-TestGit add -f net/BIN
    Invoke-TestGit commit -m one
    [void](New-Item -ItemType Junction -Path (Join-Path $Project 'rust/target') -Target (Join-Path $Project 'loose'))
    $plan = Get-Plan
    Assert-Same 'folders, existing ones first' $plan.folders 'loose/node_modules, py2/venv, web app/node_modules, node_modules, droid/.gradle, droid/build, net/obj, py/.venv, py2/.venv'
    Assert-Same 'nothing over files of Git' $plan.tracked 'net/BIN, php/vendor'
    Assert-Same 'nothing over a link' $plan.linked 'rust/target'
    Assert-Same '.env files' $plan.envFiles '.env, .env.local, .envrc, third/lib/.env, web app/.env'
    Assert-Same 'the limit' (Get-Plan -MaxChars 260).skipped 'web app/node_modules, node_modules, droid/.gradle, droid/build, net/obj, py/.venv, py2/.venv'
    $plan = Get-Plan @('out', 'loose', 'rust/target/x', 'php', 'web app/node_modules/p')
    Assert-Same 'added folders' $plan.folders 'loose, py2/venv, web app/node_modules, node_modules, out, droid/.gradle, droid/build, net/obj, py/.venv, py2/.venv'
    Assert-Same 'added folders: tracked and linked' ($plan.tracked + $plan.linked) 'net/BIN, php, php/vendor, rust/target, rust/target/x'
    Invoke-TestGit init
    Remove-Item -Recurse -Force (Join-Path $Project 'php/vendor')
    Assert-Same 'deleted files of Git' (@((Get-Plan).folders) -contains 'php/vendor') 'False'

    foreach ($bad in '', '/x', 'a/../b', 'a\b', 'C:/x', 'a//b', '.git', 'x/.vscode', '.claude/x', '.venv', 'a|b', 'a.') {
        if (-not (Test-IsolatedPath $bad 'claude|codex')) { Write-Host "FAIL  accepted: '$bad'"; $failed++ }
    }
    Assert-Same 'a good path' (Test-IsolatedPath 'out/My App' 'claude|codex') ''
    Assert-Same 'one volume whatever the case' ((Get-IsolatedVolume 'p-1' 'A/Node_Modules') -ceq (Get-IsolatedVolume 'p-1' 'a/node_modules')) 'True'

    # Hooks
    Assert-Same 'hooks: not set' (Get-HookFolder $Project) ''
    foreach ($case in @(
        @('.husky/_', '.husky'), @('app/.husky/_', 'app/.husky'), @('Tools/Hooks/', 'Tools/Hooks'), @('./a b/../hooks', 'hooks'), @('.git/hooks', ''), @('../elsewhere', ''),
        @('~/hooks', ''), @("$($Project.Replace('\', '/'))/abs", 'abs'), @((('/' + $Project.Replace('\', '/').Remove(1, 1)).ToUpperInvariant() + '/msys'), 'msys'), @('node_modules/h', ''))) {
        Invoke-TestGit config core.hooksPath $case[0]
        Assert-Same "hooks: $($case[0])" (Get-HookFolder $Project @('node_modules')) $case[1]
    }
    foreach ($case in @(@('.', 'project folder itself'), @('..', 'above it'), @('rust/target/h', 'is a link'), @('package.json', 'is a file'))) {
        Invoke-TestGit config core.hooksPath $case[0]
        Assert-Throws "hooks refused: $($case[0])" { Get-HookFolder $Project } $case[1]
    }
    & {
        function Invoke-GitRead { throw 'no git' }
        Assert-Throws 'git fails: no start' { Get-TrackedFolders $Project } 'Refusing to start'
        Assert-Throws 'git fails: no start without the hooks' { Get-HookFolder $Project } 'Refusing to start'
    }

    Invoke-TestGit config --unset core.hooksPath

    # Programs and settings files of Git in the project.
    function Get-Programs { $p = Get-GitProgramPaths $Project @('node_modules'); "$($p.folders -join ',')|$($p.files -join ',')" }
    Assert-Same 'git programs: none' (Get-Programs) '|'
    Write-Text 'tools/clean.py'; Write-Text 'tools/deep/x.sh'; Write-Text 'root.py'; Write-Text 'a b/c d.py'; Write-Text 'shared.gitconfig' "[alias]`n`tst = status`n"
    foreach ($case in @(
        @('filter.x.clean', 'python tools/clean.py %f', 'tools|'), @('filter.x.process', '"./tools/deep/x.sh" --all', 'tools/deep|'), @('diff.x.textconv', 'python root.py', '|root.py'),
        @('core.fsmonitor', "$($Project.Replace('\', '/'))/tools/clean.py", 'tools|'), @('alias.x', '!sh tools/deep/x.sh', 'tools/deep|'),
        @('filter.x.clean', "python '$($Project.Replace('\', '/'))/tools/clean.py' %f", 'tools|'), @('filter.x.clean', "python 'a b/c d.py'", 'a b|'), @('filter.x.clean', "sh -c 'python tools/clean.py'", 'tools|'),
        @('include.path', '../shared.gitconfig', '|shared.gitconfig'),
        @('filter.lfs.process', 'git-lfs filter-process', '|'), @('alias.x', 'log tools/clean.py', '|'), @('core.editor', 'root.py --wait', '|'), @('filter.x.clean', 'sed s/a/b/', '|'),
        @('merge.x.driver', 'node node_modules/x/cli.js', '|'), @('include.path', '~/elsewhere', '|'))) {
        Invoke-TestGit config $case[0] $case[1]
        Assert-Same "git programs: $($case[0]) $($case[1])" (Get-Programs) $case[2]
        Invoke-TestGit config --unset $case[0]
    }
    # Programs outside the project. What follows the space in the path looks like a file of the project.
    # Files of the project in the same command still count.
    $tool = "$temp/my tools/bin/run.exe".Replace('\', '/')
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $tool)); [IO.File]::WriteAllText($tool, 'x')
    $slashTool = $tool -replace '^([A-Za-z]):', '/$1'
    # Windows PowerShell needs \" to pass a quote to git.
    Invoke-TestGit config core.editor "\`"$tool\`" --wait"
    Assert-Same 'git programs: the quotes reach git' (& git -C $Project config --get core.editor) "`"$tool`" --wait"
    Invoke-TestGit config --unset core.editor
    foreach ($case in @(
        @('gpg.program', $tool, '|'), @('gpg.program', $tool.Replace('/', '\'), '|'), @('gpg.program', $slashTool, '|'),
        @('core.editor', "\`"$tool\`" --wait", '|'), @('core.editor', "'$tool' --wait", '|'), @('core.editor', "'$slashTool' --wait", '|'),
        @('filter.x.clean', "'$tool' tools/clean.py", 'tools|'), @('filter.x.clean', "\`"$tool\`" root.py", '|root.py'))) {
        Invoke-TestGit config $case[0] $case[1]
        Assert-Same "git programs outside: $($case[0]) $($case[1])" (Get-Programs) $case[2]
        Invoke-TestGit config --unset $case[0]
    }
    # $HOME is the folder of the user only where a shell replaces it.
    foreach ($case in @(@('core.editor', '$HOME/bin/tool'), @('filter.x.clean', '${HOME}/bin/tool.sh %f'), @('alias.x', '!$HOME/bin/tool'), @('core.editor', '\"$HOME/bin/tool\" --wait'),
        @('filter.x.clean', 'sh $HOME/bin/tool.sh'))) {
        Invoke-TestGit config $case[0] $case[1]
        Assert-Same "git programs in HOME: $($case[0]) $($case[1])" (Get-Programs) '|'
        Invoke-TestGit config --unset $case[0]
    }
    $oldHome = $env:HOME
    try {
        Invoke-TestGit config filter.x.clean '$HOME/tools/clean.py'
        foreach ($form in $Project, ($Project.Replace('\', '/') -replace '^([A-Za-z]):', '/$1')) {
            $env:HOME = $form
            Assert-Same "git programs: HOME is the project, $form" (Get-Programs) 'tools|'
        }
    } finally { $env:HOME = $oldHome }
    Invoke-TestGit config --unset filter.x.clean
    foreach ($case in @(@('include.path', '../missing.gitconfig'), @('filter.x.clean', 'sh tools/missing.sh'),
        @('core.fsmonitor', 'tools/missing'), @('alias.x', '!./tools/missing --all'), @('gpg.program', "$($Project.Replace('\', '/'))/tools/missing"),
        @('filter.x.clean', "'$tool' tools/missing.py"), @('gpg.program', '$HOME/bin/tool'), @('core.askpass', '$HOME/bin/tool'),
        @('filter.x.clean', '''$HOME/bin/tool'' %f'), @('include.path', '../$HOME/x.gitconfig'), @('core.editor', '$HOMER/bin/tool'))) {
        Invoke-TestGit config $case[0] $case[1]
        Assert-Throws "git programs refused: $($case[1])" { Get-Programs } 'does not exist, so the agent could make it'
        Invoke-TestGit config --unset $case[0]
    }

    # ---- The launcher itself ------------------------------------------------------------------
    $global:calls = New-Object Collections.ArrayList
    $global:agentRuns = { }
    $global:volumesKept = @()
    $global:containerUp = $false
    function global:wslc {
        $line = $args -join ' '
        [void]$global:calls.Add(@($args))
        $global:LASTEXITCODE = 0
        if ($line -match '^network create .*--help') { return '--internal' }
        if ($line -match '^image list') { return "claude-sandbox local`nclaude-egress-proxy local`nclaude-api-proxy local" }
        if ($line -match '^exec ') { $global:LASTEXITCODE = 1; return }
        if ($line -match '^container inspect') { if (-not $global:containerUp) { $global:LASTEXITCODE = 1 }; return }
        if ($line -match '^container logs') { return "Accepting HTTP Socket connections`napi-proxy: listening on :8080, web tools blocked" }
        if ($line -match '^volume (rm|inspect) (.+)$') {
            $there = $global:volumesKept -contains $Matches[2]
            if (($Matches[1] -eq 'rm') -eq $there) { $global:LASTEXITCODE = 1 }
            return
        }
        if ($line -match '^run -d') { return 'abc123' }
        if ($line -match '^run -e PUDDIBOX') { & $global:agentRuns; return }
    }
    function Get-BoxStatus { (& $launcher -Path $Project -Status -Json 6>$null) }
    function Invoke-Box { $global:calls.Clear(); (& $launcher -Path $Project @args 6>&1 3>&1 | Out-String) }
    function Assert-Match([string]$Name, [string]$Text, [string]$Match) {
        if ($Text -match $Match) { Write-Host "ok    $Name" } else { Write-Host "FAIL  $Name`n$Text"; $script:failed++ }
    }
    Invoke-TestGit config core.hooksPath '.husky/_'
    Invoke-TestGit config filter.x.clean 'python tools/clean.py'
    Invoke-TestGit config include.path '../shared.gitconfig'
    Write-Text 'inner/a.js'; & git -C (Join-Path $Project 'inner') init -q *> $null
    Write-Text 'tree/.git' 'gitdir: C:/nowhere'
    Assert-Match 'status: arrays with nothing in them' (Get-BoxStatus) '"isolated":\[\].*"isolatedExtra":\[\].*"envFiles":"hidden"'
    Assert-Match 'set one folder' (Invoke-Box -SetIsolated 'my out') 'my out'
    Assert-Match 'status: an array with one item' (Get-BoxStatus) '"isolatedExtra":\["my out"\]'
    Assert-Throws 'a bad folder' { Invoke-Box -SetIsolated 'ok|../x' } 'Nothing was changed'
    Assert-Match 'still the old list' (Get-BoxStatus) '"isolatedExtra":\["my out"\]'

    $state = Split-Path (Get-BoxStatus | ConvertFrom-Json).stateDir
    Assert-Same 'status writes no project.json' (Test-Path (Join-Path $state "$((Get-BoxStatus | ConvertFrom-Json).id).project.json")) 'False'
    $global:agentRuns = { Write-Text 'out/new.js'; Write-Text '.husky/pre-commit'; Write-Text 'x.vsix' }
    $text = Invoke-Box -Shell
    $run = @($global:calls | Where-Object { $_[0] -eq 'run' -and $_[1] -eq '-e' })[0]
    Assert-Match 'session: volumes' ($run -join "`n") '(?s)claude-iso-my-proj--[0-9a-f]{8}-[0-9a-f]{8}:/workspace/web app/node_modules\n'
    Assert-Match 'session: added folder' ($run -join "`n") '(?m)^claude-iso-[^:]+:/workspace/my out$'
    Assert-Match 'session: list for the container' ($run -join "`n") '(?m)^ISOLATED_DIRS=loose/node_modules\|py2/venv\|'
    Assert-Match 'session: hooks' ($run -join "`n") '(?m)^HOOK_DIRS=\.husky\|tools\|inner/\.git$'
    Assert-Match 'session: hooks are read-only' ($run -join "`n") '(?m)\\\.husky:/workspace/\.husky:ro$'
    Assert-Match 'session: read-only files' ($run -join "`n") '(?m)^READONLY_FILES=shared\.gitconfig\|tree/\.git$'
    foreach ($ro in '.git', '.vscode', '.claude', '.codex', 'tools', 'inner/.git', 'tree/.git', 'shared.gitconfig') {
        Assert-Same "session: $ro is read-only" @($run | Where-Object { $_.EndsWith(":/workspace/${ro}:ro") }).Count '1'
        Assert-Same "session: $ro is not mounted writable" @($run | Where-Object { $_.EndsWith(":/workspace/$ro") }).Count '0'
    }
    foreach ($check in 'GIT_READONLY=1', 'VSCODE_READONLY=1', 'EGRESS_MODE=proxy', 'PROJECT_DIRS_READONLY=.claude .codex') { Assert-Same "session: the container checks $check" ($run -ccontains $check) 'True' }
    $networks = @($global:calls | Where-Object { $_[0] -eq 'network' -and $_[1] -eq 'create' -and $_ -notcontains '--help' })
    Assert-Same 'session: one network, without a way out' "$($networks.Count) $($networks[0] -contains '--internal')" '1 True'
    Assert-Same 'session: the agent is in that network only' "$(@($run | Where-Object { $_ -eq '--network' }).Count) $($run[[Array]::IndexOf($run, '--network') + 1] -eq $networks[0][-1])" '1 True'
    Assert-Match 'session: .env' ($run -join "`n") '(?m)\\state\\empty-env:/workspace/web app/\.env:ro$'
    Assert-Match 'session: mount points were made' "$(Test-Path (Join-Path $Project 'droid\.gradle')) $(Test-Path (Join-Path $Project '.husky'))" 'True True'
    Assert-Match 'session: findings' $text '(?s)added +\.husky/pre-commit.*added +x\.vsix.*added +out  1 new: new\.js'
    Assert-Match 'session: mount points are no findings' "$($text -match 'droid|replaced')" 'False'
    $last = (Get-BoxStatus | ConvertFrom-Json)
    Assert-Same 'status: the volumes' $last.volumes.isolated.Count '10'
    Assert-Match 'the saved report' ($last.lastReview.changes | Where-Object { $_.path -eq 'out' } | ForEach-Object { $_.change }) 'added'

    # What lies under a mount cannot be replaced during a session, or the mount would be lost. Writing to it works.
    $global:held = [ordered]@{}
    $global:agentRuns = {
        foreach ($f in '.git', '.vscode', '.claude', '.husky', 'tools', 'inner/.git', 'tree/.git', 'shared.gitconfig', 'node_modules', '.env', 'web app/.env', 'web app') {
            $from = Join-Path $Project $f
            try { if (Test-Path -LiteralPath $from -PathType Container) { [IO.Directory]::Move($from, "$from.moved") } else { [IO.File]::Move($from, "$from.moved") }; $global:held[$f] = 'moved' } catch { $global:held[$f] = 'held' }
        }
        [IO.File]::WriteAllText("$temp\new.env", 'S=2')
        try { [IO.File]::Replace("$temp\new.env", (Join-Path $Project '.env'), [NullString]::Value); $global:held['replace'] = 'replaced' } catch { $global:held['replace'] = 'held' }
        try { [IO.File]::WriteAllText((Join-Path $Project '.env'), 'S=3'); Write-Text 'node_modules/own.js'; $global:held['write'] = 'works' } catch { $global:held['write'] = "$_" }
    }
    $null = Invoke-Box -Shell
    foreach ($f in @($global:held.Keys)) { Assert-Same "under a mount: $f" $global:held[$f] $(if ($f -eq 'write') { 'works' } else { 'held' }) }
    Assert-Same 'under a mount: all were tried' $global:held.Count '14'
    [IO.File]::Move((Join-Path $Project '.env'), (Join-Path $Project '.env.moved')); [IO.File]::Move((Join-Path $Project '.env.moved'), (Join-Path $Project '.env'))
    Write-Host 'ok    under a mount: free again after the session'
    $busy = [IO.File]::Open((Join-Path $Project '.env'), 'Open', 'Read', 'None')
    try { Assert-Throws 'a file that another program keeps for itself: no start' { Invoke-Box -Shell } "'\.env' cannot be protected" } finally { $busy.Dispose() }
    Assert-Same 'no start: no container ran' @($global:calls | Where-Object { $_[0] -eq 'run' }).Count '0'

    # A killed session: the snapshot stays, and the next start reports.
    $global:agentRuns = { Write-Text 'out/new.js' 'second'; Copy-Item (Join-Path $state "$($last.id).review.json") "$temp\r.json"; Copy-Item (Join-Path $state "$($last.id).ignored.bin") "$temp\i.bin" }
    $infoFile = Join-Path $state "$($last.id).project.json"
    $first = Get-Content -Raw -Encoding UTF8 -LiteralPath $infoFile | ConvertFrom-Json
    Assert-Same 'project.json: the path' $first.path $Project
    Assert-Match 'project.json: the time' ([IO.File]::ReadAllText($infoFile)) '"lastSession":"\d{4}-\d\d-\d\dT[\d:.]+Z"}$'
    $firstText = [IO.File]::ReadAllText($infoFile)
    $null = Invoke-Box -Shell
    Assert-Same 'project.json: written again, no other file left' "$([IO.File]::ReadAllText($infoFile) -ne $firstText) $(@(Get-ChildItem $state -Filter '*.tmp').Count)" 'True 0'
    Copy-Item "$temp\r.json" (Join-Path $state "$($last.id).review.json"); Copy-Item "$temp\i.bin" (Join-Path $state "$($last.id).ignored.bin")
    $global:agentRuns = { }
    Assert-Match 'a killed session is checked' (Invoke-Box -Shell) '(?s)ended without a check.*changed +out  1 changed: new\.js.*Check: no new files'

    # A check that could not be done is never "nothing changed". The next start repeats it.
    $pending = Join-Path $state "$($last.id).review.json"
    $global:agentRuns = { Write-Text 'out/new.js' 'hidden change'; Copy-Item (Join-Path $state "$($last.id).ignored.bin") "$temp\keep.bin"; Set-Content (Join-Path $state "$($last.id).ignored.bin") 'broken' }
    Assert-Match 'a failed check: a warning' (Invoke-Box -Shell -BriefCheck) 'CHECK NOT COMPLETE.*'
    Assert-Match 'a failed check: in the report' (Get-BoxStatus | ConvertFrom-Json).lastReview.incomplete 'not known'
    Assert-Same 'a failed check: the list stays' (Test-Path -LiteralPath $pending) 'True'
    Copy-Item "$temp\keep.bin" (Join-Path $state "$($last.id).ignored.bin")
    $global:agentRuns = { }
    Assert-Match 'a failed check: done at the next start' (Invoke-Box -Shell) 'changed +out  1 changed: new\.js'
    Assert-Same 'a complete check: no reason, nothing pending' "$((Get-BoxStatus | ConvertFrom-Json).lastReview.incomplete)$(Test-Path -LiteralPath $pending)" 'False'

    # Two starts at once. A process of its own holds the lock, as another window does.
    $held = "$temp\held"
    $holder = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-Command', "`$m = New-Object Threading.Mutex(`$false, 'Local\puddibox-session-$($last.id)'); [void]`$m.WaitOne(); [IO.File]::WriteAllText('$held', 'x'); Start-Sleep 60"
    for ($i = 0; $i -lt 100 -and -not (Test-Path -LiteralPath $held); $i++) { Start-Sleep -Milliseconds 100 }
    Assert-Throws 'a second start is refused' { Invoke-Box -Shell } 'Another window is starting'
    Assert-Same 'a second start removes nothing' @($global:calls | Where-Object { "$_" -match ' (rm|stop) .*(proxy|api)' }).Count '0'
    $holder.Kill(); $holder.WaitForExit()
    Assert-Match 'a start after a killed launcher' (Invoke-Box -Shell) 'Check'

    # Images that are older than the launcher.
    $imageFile = Join-Path $state 'images\local.json'
    $null = New-Item -ItemType Directory -Force -Path (Split-Path $imageFile)
    foreach ($checks in '', '"checks":2,') {
        Set-Content -LiteralPath $imageFile "{`"schema`":1,$checks`"agents`":[{`"id`":`"claude`"}],`"languages`":[]}"
        Assert-Throws "an old image is refused: '$checks'" { Invoke-Box -Shell } 'older than this launcher.*Build-ClaudeSandbox\.ps1'
        Assert-Same 'an old image: no container ran' @($global:calls | Where-Object { $_[0] -eq 'run' }).Count '0'
    }
    Set-Content -LiteralPath $imageFile '{"schema":1,"checks":3,"agents":[{"id":"claude"}],"languages":[]}'
    $text = Invoke-Box -Shell
    Assert-Match 'a new image starts without a warning' "$(@($global:calls | Where-Object { $_[0] -eq 'run' -and $_[1] -eq '-e' }).Count) $($text -match 'It is not known')" '^1 False$'
    Remove-Item -LiteralPath $imageFile
    $text = Invoke-Box -Shell
    Assert-Match 'an unknown image: a warning, and it starts' "$(@($global:calls | Where-Object { $_[0] -eq 'run' -and $_[1] -eq '-e' }).Count) $(($text -replace '\s+', ' ') -match 'It is not known what is in the image')" '^1 True$'

    Assert-Match 'show .env' (Invoke-Box -SetEnvFiles show) 'can read'
    $null = Invoke-Box -Shell
    $run = @($global:calls | Where-Object { $_[0] -eq 'run' -and $_[1] -eq '-e' })[0]
    Assert-Match 'shown .env: no mount' "$(($run -join "`n") -match 'empty-env')" 'False'
    Assert-Match 'status: shown' (Get-BoxStatus) '"envFiles":"shown"'

    $global:containerUp = $true
    $text = Invoke-Box -ResetDependencies; $code = $LASTEXITCODE
    Assert-Match 'reset: refused during a session' "$code $text" '(?s)^1 .*running'
    Assert-Same 'reset: nothing deleted' @($global:calls | Where-Object { $_[0] -eq 'volume' -and $_[1] -eq 'rm' }).Count '0'
    $global:containerUp = $false
    $global:volumesKept = @($last.volumes.isolated[2])
    $text = Invoke-Box -ResetDependencies; $code = $LASTEXITCODE
    Assert-Match 'reset: says what is left' "$code $text" "(?s)^1 .*$($last.volumes.isolated[2])"
    $removed = @($global:calls | Where-Object { $_[0] -eq 'volume' -and $_[1] -eq 'rm' } | ForEach-Object { $_[2] })
    Assert-Same 'reset: never the conversations' ("$($removed -contains $last.volumes.config) $($removed -contains $last.volumes.venv) $($removed -contains $last.volumes.uvCache) $($removed.Count)") 'False True True 12'
    Assert-Match 'status: one volume is still an array' (Get-BoxStatus) "`"isolated`":\[`"$($last.volumes.isolated[2])`"\]"
    $global:volumesKept = @()
    $text = Invoke-Box -ResetDependencies; $code = $LASTEXITCODE
    Assert-Match 'reset' "$code $text" '(?s)^0 .*are deleted'
    Assert-Match 'status: empty again' (Get-BoxStatus) '"isolated":\[\]'
} finally {
    Remove-Item -Path Function:\wslc -ErrorAction SilentlyContinue
    # First the link, or its target would be emptied.
    $link = Join-Path $Project 'rust/target'
    if (Test-Path -LiteralPath $link) { [IO.Directory]::Delete($link) }
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { Write-Host "$failed failed"; exit 1 }
Write-Host 'all ok'
