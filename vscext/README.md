# puddibox VS Code extension

Starts and controls puddibox sessions. Install it as described in the [main README](../README.md).
It needs the puddibox folder in `%USERPROFILE%\puddibox`; for another place set `puddibox.launcherPath`.

## Side bar (`Ctrl+Alt+P`)

**Start session** and **Stop**, and what needs you now:

- requests of the agent: a domain, a Debian package, or a command in Windows Sandbox
- **Commit proposal**, uncommitted changes after a session, and changes outside Git. **Review ↗** opens them on the page.
- blocked domains, web servers, the test screen, and sessions of other projects

**⚙** opens the settings in the side bar. While the page is on screen, the side bar shows only the sessions.

## The puddibox page (**Maximize ↗**)

The menu on the left has one status line for each page. The **Queue** on the right holds the requests of the agent and what
waits for a decision. It can be folded and resized. `Ctrl+K` searches pages and actions.

| Page | What it does |
|---|---|
| Session | the last hour as a graph; changes, screen or web servers, containers of all projects, usage and disk; agent, image, commands, Windows Sandbox, **Web search**, **All public sites** |
| Changes | everything that differs from the last commit, with the differences, and the commit |
| Screen | screenshots and their comparison, the live view, ports of web servers |
| Network | traffic and data sent for each domain, one field to find or add a domain, ready sets, **API requests** |
| Image | what is in each image, new images from language kits and Debian packages, **Update all**, **Clear** for the build cache |
| Settings | agent and key, folders, volumes, Windows Sandbox and its tools from winget |

**Changes** is one review. A proposal of the agent only picks the files and gives the title. The box next to a file puts it in the
commit or leaves it out, **Comment** writes to the agent, and **Open in editor** shows all files as one diff, where `+` comments on a line.
**Commit** saves exactly what you saw, without Git hooks. Nothing is pushed. **Outside Git** lists files that Windows runs by itself and Git does not show.

**↑** next to a domain is the data that the agent sent there. A connection counts when it ends.

**API requests** lists the requests of the running session to the AI service: time, model, status, tokens and duration.
`Refused` means that the proxy stopped a request before it left. The log never holds text of the conversation and ends with the session.

After an update of puddibox, rebuild the images too: the agent's side of these features is in them.

## Shortcuts

`Ctrl+Alt+R` starts the agent, `Ctrl+Alt+Shift+R` starts it without questions. Everything else is in the Command Palette under `puddibox`.

## Settings

All of them are user settings, so a project cannot change them.

| Setting | Default | |
|---|---|---|
| `puddibox.launcherPath` | empty | full path of `claude-box.ps1`; keep it outside your projects |
| `puddibox.terminal` | `windowsTerminal` | or `integrated` |
| `puddibox.usage.enabled` | `true` | subscription usage in the status bar |
| `puddibox.usage.autoReadLogin` | `true` | see below |

Usage comes from the API proxy of a session. Without one, the extension reads the token in `~/.claude/.credentials.json`
(the Windows login of Claude Code), at most every 5 minutes, and sends it only to Anthropic. With `autoReadLogin` off it does
this only when you click the usage item.

The extension never reads the key you stored for the sandbox. **Store key** opens a terminal for it.
