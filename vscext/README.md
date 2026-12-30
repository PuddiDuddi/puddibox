# puddibox VS Code extension

Starts and controls puddibox sessions. Install it as described in the [main README](../README.md).
It needs the puddibox folder in `%USERPROFILE%\puddibox`; for another place set `puddibox.launcherPath`.

## Panel (`Ctrl+Alt+P`)

- **Session:** start, stop, preview of windows and web servers, and **Changes** with **Review all**.
  `runs code` marks files that tests, builds, installs or CI execute.
- **Setup:** agent and key, image, network, Windows Sandbox, volumes.
- **ALERT** appears when the agent left files that Windows runs by itself.

## Setup tab

| Page | What it does |
|---|---|
| Overview | all running sessions, with names you can change |
| Images | what is in each image, new images from language kits and Debian packages, **Update everything** |
| Windows tools | tools from winget for Windows Sandbox |
| Network | domains of the project, ready templates, **Allow all sites** for one session |
| Settings | agent, key, folders, look |

## Shortcuts

`Ctrl+Alt+C` starts the agent, `Ctrl+Alt+Shift+C` starts it without questions. Everything else is in the Command Palette under `puddibox`.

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
