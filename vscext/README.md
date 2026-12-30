# puddibox VS Code extension

Starts and controls puddibox sessions. Install it as described in the [main README](../README.md).
It needs the puddibox folder in `%USERPROFILE%\puddibox`; for another place set `puddibox.launcherPath`.

## Side bar (`Ctrl+Alt+P`)

What needs you now:

- questions of the agent: a domain, a Debian package, or a command in Windows Sandbox
- **Commit:** a commit that the agent proposes. **Review** opens it as one diff. The `+` next to a line adds a note, **Send notes**
  sends them to the agent, and **Commit** saves exactly what you reviewed, without Git hooks. Nothing is pushed.
- **Changes** since the last commit. `runs code` marks files that tests, builds, installs or CI execute.
- **Check these:** the agent left files that Windows runs by itself.
- blocked domains, web servers, the test screen, and sessions of other projects

## The puddibox page (**⚙**)

| Tab | What it does |
|---|---|
| Now | changes with their differences, the session, and what the next session uses |
| Network | domains of the project, ready templates, blocked domains, **API requests**, provider web search, **Allow all sites** for one session |
| Image | what is in each image, new images from language kits and Debian packages, **Update all** |
| Settings | agent and key, folders, look, volumes, Windows Sandbox and its tools from winget |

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
