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
| VS Code extension | `vscext/` | side bar (with its own settings), the puddibox page (Session, Changes, Screen, Network, Image, Settings with Windows tools; the Queue on the right), status bar |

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
3. When the session ends, the containers and the network are removed (`lib/cleanup.ps1` removes the proxies if the launcher was killed), and the launcher reports new or changed files
   that Windows runs or trusts. Files that are exactly as in the last commit are left out: the agent cannot write `.git`,
   so the user committed them. With `-GitWritable`, or if git fails, everything is reported. The extension passes
   `-BriefCheck`: then the launcher prints only the number of findings, and the Queue shows them. The full list is still
   printed with `-GitWritable`, if git fails, and for a session that was killed.

## Security rules (do not weaken these)

- `/workspace` is read-write. `.git`, `.vscode`, `.claude` and `.codex` in it are read-only.
- `/workspace/.venv` is a separate volume, if the image has Python or the folder exists. The Windows venv is never touched.
- The agent has no direct internet, no external DNS, and no way to the host, the local network or bare IP addresses.
- API hosts of all known agents, and their subdomains, are refused in the allowlist and stay closed with open internet.
- The API proxy always replaces the authentication headers, so a request with a foreign key cannot leave through it.
- The API proxy passes only exact paths and listed query parameters. Unless the user allowed web tools for the project,
  it blocks everything that the provider would run or fetch itself (web search and fetch, remote MCP, URL sources,
  code execution): Squid never sees that traffic. Unknown tool types are blocked too.
- There is no `/login`. Its credentials would lie where the agent can read them.
- The default allowlist is empty. Language kits add their package registries to one project.
- `ask-domain` only asks. The answer comes from a click of the user; API hosts of agents and `.suffix` entries are refused.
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
npm install
npm run package
code --install-extension (Get-ChildItem puddibox-*.vsix | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
```

Use a normal console, not an administrator one: wslc keeps separate images for each.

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
| `state\images\` | what is in each image, time of the last full update |
| `wintools\` | tools for Windows Sandbox |

Volumes per project: `<agent>-config-<id>` (settings and conversations), `claude-venv-<id>`, `claude-uv-cache-<id>`.
Deleting a config volume deletes the conversations.

## Changing the code

```powershell
cd vscext
npm install
npm test             # compiles, then runs all tests
npm run package      # makes the .vsix
```

- After a change in `agent/`, `proxy/` or `api-proxy/`, rebuild the images.
- `node tests/webviews.cjs` (in `vscext`) writes test pages to `tests/*.tmp.html`. Open them in a browser: the title is
  `PASS`, or the page shows an error.
- Tests of the API proxy, `ask-commit` and the agent definitions: `python3 -m unittest discover -s tests` in the repository root.
- Test of shrinking the disk file: `tests\disk.ps1`, in Windows Sandbox only (`winrun`), because it needs administrator rights.
- Test of the cleanup after a killed launcher: `tests\cleanup.ps1`, with a stand-in for wslc.
- Test of the check after a session: `powershell -NoProfile -ExecutionPolicy Bypass -File tests\review.ps1` (needs git).
- PowerShell files must work in Windows PowerShell 5.1. Variable names there ignore case.
- Features must fit any language and GUI toolkit, not one stack.
- **New agent:** add `<id>.json` and `<id>.sh` in `agent/providers`. The agent must accept its own API base URL. Its variables go in
  `env`, its settings folder in `configDir` (one volume per project). List exact API paths and query parameters; each path
  needs a body format in `BODY_FORMATS` of `api_proxy.py`, or the proxy does not start. `tests/test_providers.py` checks the fields.
- **New language kit:** `vscext/src/kits.ts`. A kit writes plain Dockerfile lines and names its registries.
- **New network template:** `vscext/src/netTemplates.ts`. Never an API host of an agent.
- **New image:** a `Dockerfile` with only tools, without `USER` or `ENTRYPOINT`. It starts with `ARG BASE_IMAGE` and
  `FROM ${BASE_IMAGE}`.

## Common problems

| Problem | Meaning |
|---|---|
| the launcher refuses to start because of `.git` | no `.git` folder, or a worktree or submodule. Run `git init`, or open the main repository |
| a token or an API key is needed first | no key is stored for the chosen agent |
| the agent is not in the image | rebuild the images |
| `egress: FAIL, reachable from the sandbox` | set `hostLoopback: none` in `wslc settings` |
| other `egress: FAIL` or `sandbox: FAIL` | the isolation is not complete. Do not work around it |
| `Catastrophic failure` from wslc | often two starts in the same second. Wait and start again |
| downloads fail in the session | the domain is not in the allowlist; run `ask-domain` |
