# puddibox: notes for AI agents

Read this if you have to explain, install, use or change puddibox. People start with [README.md](README.md).

## What it is

puddibox runs an AI coding agent (Claude Code or Codex) for one Windows project folder inside a Linux container
made by `wslc.exe` (WSL containers). The user keeps VS Code on Windows and sees the same files.

It protects against what the agent does by itself: reading other files on the PC, stealing the API key, sending code
to arbitrary hosts. It does **not** protect against code that the agent writes and the user later runs on Windows.

Parts:

| Part | Files | Role |
|---|---|---|
| Launcher | `claude-box.ps1`, `lib/*.ps1` | starts, checks and cleans up a session |
| Image build | `Build-ClaudeSandbox.ps1` | builds all images, finds the newest agent versions |
| Agent image | `agent/` | Debian, agents, start checks (`entrypoint.sh`, `check-egress.sh`), helper commands |
| Extra images | `agent/images/<name>/Dockerfile` | tools for some projects; built between the base and final stage |
| Agents | `agent/providers/<id>.json` + `<id>.sh` | API host, allowed paths, key formats, install and start |
| Egress proxy | `proxy/` | Squid; HTTPS to the domains of the allowlist only. Logs the bytes sent to each host, when a connection ends |
| API proxy | `api-proxy/api_proxy.py` | holds the real key, forwards only the model paths, blocks provider web tools, logs each request without its text |
| VS Code extension | `vscext/` | side bar (with its own settings), the puddibox page (Session, Changes, Screen, Network, Image, Storage, Settings with Windows tools; the Queue on the right), status bar |

## How a session works

```
 Windows                                 wslc
 VS Code / terminal --> claude-box.ps1 --> internal network without a route out
                                           agent container --3128--> Squid proxy --> allowed domains (HTTPS)
 D:\proj\foo <------ bind mount ---------> /workspace      --8080--> API proxy   --> API of the agent
 Credential Manager ------ key --------------------------------------^
```

1. The launcher takes the key from Windows Credential Manager and gives it only to the API proxy, by variable name.
   The agent gets a placeholder and the address of the proxy.
2. The agent container starts as root, verifies the sandbox, then drops to user `claude` (UID 1000) with no
   capabilities and `no_new_privs`. If one check fails, the session does not start.
3. When the session ends, the containers and the network are removed (if the launcher was killed, for example by closing its window, `lib/cleanup.ps1` stops the agent and removes the proxies), and the launcher reports new or changed files
   that Windows runs or trusts. Files that are exactly as in the last commit are left out: the agent cannot write `.git`,
   so the user committed them. With `-GitWritable`, or if git fails, everything is reported. The extension passes
   `-BriefCheck`: then the launcher prints only the number of findings, and the Queue shows them. The full list is still
   printed with `-GitWritable`, if git fails, and for a session that was killed.
   New or changed files that Git ignores are reported too, one item per folder: the diff does not show them. Files over 5 MB, and those
   after the first 500 MB, are compared by size and time only, which the agent can fake. With `-GitWritable` ignored files are not checked.

## Security rules (do not weaken these)

- `/workspace` is read-write. `.git`, `.vscode`, `.claude` and `.codex` in it are read-only.
- `/workspace/.venv` is a separate volume, if the image has Python or the folder exists. The Windows venv is never touched.
- The same goes for folders with dependencies or build output, at any depth (see **Isolated folders**). Nothing that the agent
  installs or builds there reaches Windows. A folder with files tracked by git is never covered.
- The settings folders of all known agents are read-only, also those that the project did not have.
- A folder in the project that holds git hooks (`core.hooksPath`, for example `.husky`) is read-only.
- The same goes for programs and settings files in the project that git uses on Windows (filters, diff drivers, `core.fsmonitor`,
  aliases, `include.path`): the folder of the program, or the file itself if it lies directly in the project folder. If such a
  file is missing or is a link, the launcher refuses to start. A program outside the project that loads project files is not found.
  The extension does not review or commit while a filter or an included settings file is in the project.
- The `.git` of repositories inside the project is read-only, up to a limit of the command line; the launcher warns about the rest.
  Changes in their files are reported after the session, because no diff shows them.
- During a session Windows cannot delete, rename or replace what lies under a mount: the launcher keeps it open. Otherwise the mount
  would be lost, and the agent would reach the real file or folder. Writing to it still works. If another program keeps such a
  file for itself, the launcher refuses to start.
- A check after a session that could not be done is never shown as "nothing found": the report has `incomplete`, the extension
  shows **Check not complete** until the user dismisses it, and the next start checks again.
- The check also covers files that git and the Explorer cannot open (paths over 260 characters, names that end in a dot or space).
- While a session starts or ends, a second start for the same project is refused.
- `.env`, `.env.*` and `.envrc` appear empty and read-only in the sandbox, unless the user shows them for the project.
  Names that end in `.example`, `.sample`, `.template`, `.dist` or `.defaults` stay readable.
  This stops accidental reading, not an agent that looks for the secret: Windows folders ignore case, so another spelling
  (`.ENV`) can lead past the cover. Not hidden: files in folders that start with a dot, files made during a session, and secrets
  in other files. In Windows Sandbox they are missing in `C:\work`, but `C:\project` is the real folder and has them; the VM has no
  network, but its output goes to the agent. Keep real secrets outside the project.
- The agent has no direct internet, no external DNS, and no way to the host, the local network or bare IP addresses.
- API hosts of all known agents, and their subdomains, are refused in the allowlist and stay closed with open internet.
- The API proxy always replaces the authentication headers, so a request with a foreign key cannot leave through it.
- The API proxy passes only exact paths and listed query parameters. Unless the user allowed web tools for the project,
  it blocks everything that the provider would run or fetch itself (web search and fetch, remote MCP, URL sources,
  code execution): Squid never sees that traffic. Unknown tool types are blocked too.
- There is no `/login`. Its credentials would lie where the agent can read them.
- The default allowlist is empty. Language kits add their package registries to one project.
- `ask-domain` only asks. The answer comes from a click of the user; API hosts of agents and `.suffix` entries are refused.
- An allowed domain that resolves to a private address is refused, so allowed servers in the own network do not work.
  The egress proxy never looks up a name that is not allowed: the DNS query could carry data out.
- An allowed domain is also a way out for data. `github.com`, for example, accepts pushes to any account.
- The extension takes no configuration from the workspace. Its settings have the scope `application`.
- A commit is made only after a click of the user, by the extension, without git hooks. It holds
  exactly the files that were reviewed; if one changed since, the user is asked. Nothing is pushed.
- Text from the agent never becomes a host shell command. Only the launcher talks to `wsb.exe`.

## Install

Requirements: Windows 11 with WSL containers (`wsl --update`, then `wslc version`), Windows Terminal, Git 2.38+.
For the extension: VS Code 1.150+ and Node.js 20+ (only to build it).

```powershell
git clone https://github.com/PuddiDuddi/puddibox $env:USERPROFILE\puddibox
cd $env:USERPROFILE\puddibox
.\Build-ClaudeSandbox.ps1                       # all images; takes a few minutes

cd vscext
npm ci --ignore-scripts                         # the exact versions of package-lock.json, without their install scripts
$vsix = "$env:TEMP\puddibox.vsix"                # outside the project: the agent could replace a file in it
npm run package -- --out $vsix
code --install-extension $vsix
```

Use a normal console, not an administrator one: wslc keeps separate images for each.

After an update from a version without isolated folders: rebuild the images. Then, with no session running, delete each
`node_modules` on Windows once and run `npm ci`: earlier sessions could write to it. Do the same with other dependency folders.

Host settings that the user should make once:

```powershell
git config --global safe.bareRepository explicit    # Git ignores a bare repository planted in a project
setx NoDefaultCurrentDirectoryInExePath 1           # cmd.exe does not run git.bat from the current folder
wslc settings                                       # set under "session:"   hostLoopback: none
wslc system session terminate                       # stops all wslc containers, then the setting applies
```

Also merge `vscode\settings.json` into the user settings of VS Code. `vscode\tasks.json` and `vscode\keybindings.json`
are only for use without the extension.

The key: **Store key** in the dock, or `claude-box.ps1 -SetToken`. The user types it into the terminal. Never ask for
the key in a chat.

| Agent | Key | Asks before commands |
|---|---|---|
| Claude Code | token from `claude setup-token`, or an API key | yes, except with Bypass |
| Codex | API key | no; the container is the limit |

## Commands

```powershell
claude-box.ps1 -Path D:\proj\foo             # start a session; the default is the current folder
claude-box.ps1 -Shell                        # bash in the sandbox, works without a key; during a session joins it
claude-box.ps1 -SetWebTools on               # web tools of the API provider for this project, from the next session
claude-box.ps1 -SetEnvFiles show             # show the .env files of this project to the agent; hide is the default
claude-box.ps1 -SetIsolated "gen|app/cache"  # more isolated folders for this project; none clears the list
claude-box.ps1 -ResetDependencies            # delete the volumes with dependencies and build output; conversations stay
claude-box.ps1 -Bypass                       # the agent does not ask before commands
claude-box.ps1 -Continue                     # the last conversation; -Resume lets the user choose one
claude-box.ps1 -Provider codex               # another agent for this start
claude-box.ps1 -Image claude-sandbox:web     # another image
claude-box.ps1 -AllowDomain pypi.org,files.pythonhosted.org
claude-box.ps1 -AgentArgs '--model opus'     # arguments for the agent
claude-box.ps1 -Install ffmpeg               # Debian package in the running session, until it ends
claude-box.ps1 -RootShell                    # root terminal with internet in the running session
claude-box.ps1 -Status -Json                 # state of a project; changes nothing
claude-box.ps1 -SetToken                     # store the key; -RemoveToken deletes it
claude-box.ps1 -GitWritable                  # risky: the agent can write .git

Build-ClaudeSandbox.ps1                      # new agent versions, the rest from the cache
Build-ClaudeSandbox.ps1 -Update              # new versions of everything
Build-ClaudeSandbox.ps1 -Images web          # also build this extra image
Build-ClaudeSandbox.ps1 -CleanCache          # empty the build cache and shrink storage.vhdx; each build already limits the cache to 10 GB
Build-ClaudeSandbox.ps1 -Agents claude=2.1.352,codex
```

Do not run two builds at the same time.

## If you run inside puddibox

- You are user `claude` in `/workspace` and cannot become root.
- You cannot commit or push, because `.git` is read-only. Propose a commit when a piece of work is done:
  `ask-commit --title "<one line>" --body "<what and why>" [<file or folder>...]`. The user reviews it as a diff in VS Code.
  The command prints the answer: committed, or notes to work on. `ask-commit --wait` waits again.
- Only allowed domains work. If one is missing: `ask-domain --reason "<why>" <host name>...`. It waits for the user, up to 4 minutes.
  The user opens it for the session or for the project. Exact host names only; the user adds a `.suffix` on the **Network** page.
- A Debian package is missing: `ask-install --reason "<why>" <package>`. It waits for the user, up to 4 minutes.
  The package is gone after the session. A language belongs in an image (the **Image** page).
- GUI tests: `gui-run <command>` starts it on a virtual X11 display, `gui-shot [label]` takes a screenshot, `xdotool`
  clicks and types. Browsers and Electron need `--no-sandbox`.
- Web search of your API provider is off unless the user allowed web tools for the project (`-SetWebTools on`).
- A web server must listen on `0.0.0.0`. The user opens it with **Open in browser** in the dock.
- `winrun` works only if the user turned on Windows Sandbox.

## Isolated folders

`lib/isolated.json` lists which folders beside which file get a volume of their own, for example `node_modules` beside `package.json`.
The launcher mounts them at the start of a session, also those that do not exist yet.

- Windows and the sandbox each have their own content. What the agent builds in `bin`, `obj`, `target` or `build` does not appear on
  Windows or in `C:\work`. For `winrun`, copy it to `/run/winq/files`; it is then in `C:\files`.
- Empty folders can appear in the project. They are mount points.
- A project file (for example `package.json`) that is created during a session gets its volume at the next start. Until then the
  check after the session reports what is new.
- Folders that Git ignores and folders that start with a dot are not searched for project files. Links are not covered.
- At most 100 folders are mounted, fewer with long paths; existing ones come first. The launcher warns about the rest.
- To add a language, add an entry: `{"markers": ["mix.exs"], "folders": ["deps", "_build"]}`. Markers can have wildcards.

## Windows Sandbox

Optional, for things that Linux cannot test: Windows APIs, installers, `.exe` files. The user turns it on in the dock or
with `-WindowsSandbox Headless|Gui`. It needs Windows 11 24H2+ with the Windows Sandbox feature.

```bash
winrun --reason "run the Windows tests" --cwd tests --timeout 900 -- "python -m pytest -q"
```

- `cmd.exe` in a disposable VM without network runs the command. Exit code 125 means that the launcher refused or failed.
- The project is copied to `C:\work` before each command; `--no-sync` uses the last copy.
- `C:\out` is `/run/wsb-out` in the container (read-only). Files in `/run/winq/files` appear in `C:\files`.
- `C:\tools` is `%USERPROFILE%\puddibox\wintools`: tools from winget (**Settings > Windows tools**) or own files.
- One VM per PC. A second project gets an error.

## Data on the host

Everything is in `%USERPROFILE%\puddibox`. `dataDir` in `settings.json` moves the data to another folder.

| Path | Content |
|---|---|
| `settings.json` | agent choice, agents in the images, data folder |
| `allowlist\<id>.txt` | extra domains of a project, one per line; saving applies them to the running session |
| `state\<id>.last-review.json` | last report after a session |
| `state\<id>.webtools.json` | provider web tools allowed for the project |
| `state\<id>.envfiles.json` | whether the agent sees the `.env` files of the project |
| `state\<id>.isolated.json` | extra isolated folders of the project |
| `state\<id>.isolated-volumes.json` | isolated folders and their volumes |
| `state\<id>.project.json` | path of the project and time of the last session start; the id holds only a hash of the path |
| `state\wintools.json` | tools from winget, with `installedAt` of each and `checkedAt`, the last check for updates |
| `state\images\` | what is in each image, time of the last full update |
| `wintools\` | tools for Windows Sandbox |

Volumes per project: `<agent>-config-<id>` (settings and conversations), `claude-venv-<id>`, `claude-uv-cache-<id>`, and
`claude-iso-<id>-<hash>` for each isolated folder. Deleting a config volume deletes the conversations. **Reset dependencies** or
`-ResetDependencies` deletes all the others.

The **Storage** page lists the volumes and files of all projects and the build cache. Files can be deleted when the project folder is
gone or unknown. Nothing is deleted automatically. Conversations need a second confirmation, and nothing of a project with a running session is deleted.
A project that had no session since this version is shown as unknown. Windows tools show when they were installed;
30 days after the last check for updates there is a reminder.

## Changing the code

```powershell
cd vscext
npm ci --ignore-scripts
npm test             # compiles, then runs all tests
npm run package -- --out $env:TEMP\puddibox.vsix   # not into the project, see Install
```

- After a change in `agent/`, `proxy/` or `api-proxy/`, rebuild the images.
- `node tests/webviews.cjs` (in `vscext`) writes test pages to `tests/*.tmp.html`. Open them in a browser: the title is
  `PASS`, or the page shows an error.
- Tests of the API proxy, `ask-commit` and the agent definitions: `python3 -m unittest discover -s tests` in the repository root.
- Rules of the egress proxy: `tests/test_squid.py`, part of the same run. It needs `squid` (`ask-install squid`) and is skipped without it.
- Test of what Windows Sandbox gets: `tests\wsb.ps1`. It does not start one.
- Test of shrinking the disk file: `tests\disk.ps1`, in Windows Sandbox only (`winrun`), because it needs administrator rights.
- Test of the isolated folders and of the launcher: `tests\mounts.ps1`, in Windows Sandbox only (`winrun`), because it writes to
  `%USERPROFILE%\puddibox`.
- Test of the dates of the Windows tools: `tests\wintools-dates.ps1`, with a stand-in for winget.
- Test of the cleanup after a killed launcher: `tests\cleanup.ps1`, with a stand-in for wslc.
- Test of the check after a session: `powershell -NoProfile -ExecutionPolicy Bypass -File tests\review.ps1` (needs git).
- PowerShell files must work in Windows PowerShell 5.1. Variable names there ignore case.
- Features must fit any language and GUI toolkit, not one stack.
- **New agent:** add `<id>.json` and `<id>.sh` in `agent/providers`. The agent must accept its own API base URL. Its variables go in
  `env`, its settings folder in `configDir` (one volume per project). List exact API paths and query parameters; each path
  needs a body format in `BODY_FORMATS` of `api_proxy.py`, or the proxy does not start. `tests/test_providers.py` checks the fields.
- **New language kit:** `vscext/src/kits.ts`. A kit writes plain Dockerfile lines and names its registries.
  If the language has a folder for dependencies or build output, add it to `lib/isolated.json`.
- **New network template:** `vscext/src/netTemplates.ts`. Never an API host of an agent.
- **New image:** a `Dockerfile` with only tools, without `USER` or `ENTRYPOINT`. It starts with `ARG BASE_IMAGE` and
  `FROM ${BASE_IMAGE}`.

## Common problems

| Problem | Meaning |
|---|---|
| the launcher refuses to start because of `.git` | no `.git` folder, or a worktree or submodule. Run `git init`, or open the main repository |
| the launcher refuses to start because of a Git setting | git on Windows would run or read a file that the agent can make. Change the setting |
| Windows says that `.env`, `node_modules` or a similar folder is used by another process | a session is running and protects it (`Lock-MountPoints`). Change it after the session |
| `cannot be protected from being replaced during the session` | another program keeps the file for itself. Close that program and start again |
| `Another window is starting or ending a sandbox` | wait for the other window of this project |
| **Check not complete** | the check after the session failed, so changes can be missing from the list. Read the reason, look at the project |
| a token or an API key is needed first | no key is stored for the chosen agent |
| the agent is not in the image | rebuild the images |
| `egress: FAIL, reachable from the sandbox` | set `hostLoopback: none` in `wslc settings` |
| other `egress: FAIL` or `sandbox: FAIL` | the isolation is not complete. Do not work around it |
| `Catastrophic failure` from wslc | often two starts in the same second. Wait and start again |
| the image is older than this launcher | rebuild the images; an older one does not check the new mounts, so the launcher refuses it |
| `sandbox: FAIL` for an isolated folder or a `.env` file | the mount did not work. Do not work around it; for `.env` there is `-SetEnvFiles show` |
| an app in the sandbox has no settings from `.env` | the files are hidden. Use test values, or `-SetEnvFiles show` |
| a build of the agent is not on Windows | its folder is isolated. Build again on Windows |
| downloads fail in the session | the domain is not in the allowlist; run `ask-domain` |
