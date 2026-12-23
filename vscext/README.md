# puddibox VS Code extension

The extension adds a dock for the puddibox sandbox of the current project, and shows the sandbox state
and the subscription usage in the status bar. It starts sessions through `claude-box.ps1`.

## Install

Requirements: VS Code 1.150 or later, Node.js 20 or later (only to build the package), and the puddibox kit in
`%USERPROFILE%\puddibox` (see the main README).

```powershell
cd $env:USERPROFILE\puddibox\vscext
npm install
npm run compile
npm run package
code --install-extension (Get-ChildItem puddibox-*.vsix | Select-Object -Last 1).FullName
```

Then run **Developer: Reload Window**.

- If the kit is in another folder, set `puddibox.launcherPath` in your user settings.
- Remove the task shortcuts for `ctrl+alt+c` and `ctrl+alt+shift+c` from your `keybindings.json`.
  User shortcuts override the shortcuts of the extension.

## Status bar

Left side, for the project of the active editor:

| Item | Meaning |
|---|---|
| `$(vm-outline) sandbox` | no session for this project |
| `$(vm-running) sandbox` | Claude Code runs in the sandbox |
| `$(warning) sandbox: bypass` | Claude Code with `--dangerously-skip-permissions` (warning background) |
| `$(terminal) sandbox: shell` | bash in the sandbox |
| `$(report) N` | N open alerts from the last review; see the dock |
| `+N` | N sandboxes of other projects run |
| `sandbox ?` | the launcher did not answer `-Status`; the tooltip shows why |

Click the item to show or hide the dock.

Right side:

| Item | Meaning |
|---|---|
| `$(zap) ███░░░░░ 34%` | 5-hour usage window, data from the last 10 minutes |
| `$(claude) █░░░░░░░ 12%` | 7-day usage window |
| `$(account)` at the end | the data comes from the Windows Claude Code login, not from the sandbox |
| dimmed bar with an age, `34% · 40 min` | historical data and its age |
| dimmed empty bar with `—` | no data, or the window has reset since the last read |

### Usage sources

1. **Sandbox (default).** In token mode, `api-proxy` reads the `anthropic-ratelimit-unified-*`
   response headers and writes `api-proxy: usage {...}` to its log. The extension reads the log every
   60 seconds while a session runs. The token never leaves `api-proxy`. These header names come from
   community reports, not from official documentation, so they can change.
2. **Windows login (on request).** Without fresh sandbox data, a click on the usage item reads usage one
   time from `api/oauth/usage` with the token in `~/.claude/.credentials.json`. That is a second,
   full-scope token in a plain file, so by default the extension reads it only after your click. With
   `puddibox.usage.autoReadLogin` set to `true`, the extension also reads it in the background: at the
   start, then at most every 5 minutes. After HTTP 429 it waits for `retry-after`.
3. **Last value.** The extension keeps the last value and shows it as historical data.

The token from `claude setup-token` does not work with `api/oauth/usage` (HTTP 403,
`oauth_scope_insufficient`: the token has no `user:profile` scope). The tooltip shows the state of the
sandbox source, so you can see why the data comes from the Windows login.

## Dock

The dock is in the Secondary Side Bar. `Ctrl+Alt+P` shows or hides it. It shows the current project:

- **Session**: **Start Claude**, **Bypass** and **Shell**, or the running session with **Stop**
  (then choose **Stop**: SIGTERM and 10 s to exit, or **Kill now**: SIGKILL at once). The launcher window
  cleans up and shows the review. Sandboxes of other projects are listed below.
- **Alerts**: files from the last session that Windows would run without you reading them, with the
  reason. **Open** or **Diff** shows the file, **Delete** removes a new file (after a confirmation),
  **OK** hides an alert that you checked.
- **Changes**: the uncommitted files of the project, from the built-in Git extension. A click opens the diff
  of one file, **Review all** opens all of them in one diff. `runs code` marks files that tests, a build, an
  install or CI can run code from.
- **Image**: the agent image for the next session of this project. **Edit** opens its Dockerfile, **New…**
  creates an image from a template, **Rebuild** builds the images and updates Claude Code.
- **Windows Sandbox (experimental)**: **Off**, **No window** or **With desktop** for the next session of
  this project, a **Test** button and the command log. See the main README.
- **Project**: the project id and its volumes. You can remove a volume only when no session runs.
- **Token**: stored or not stored, with buttons for `-SetToken` and `-RemoveToken` (in a terminal;
  the extension never sees the token).
- **Allowlist**: the default domains and the extra domains of this project. **Edit project
  domains** opens them as a file, `%USERPROFILE%\puddibox\allowlist\<project>.txt`, outside the project. A
  save also applies to the running session.

The version of the extension is in the bottom right corner.

## Commands and shortcuts

- `Ctrl+Alt+C`: start Claude Code in the sandbox.
- `Ctrl+Alt+Shift+C`: start with bypass permissions (after a confirmation).
- `Ctrl+Alt+P`: show or hide the dock.
- Command Palette, category `puddibox`: shell, stop, all sessions, token, rebuild images,
  extra domains, review changes, edit or create an agent image.

## Settings

All settings have the `application` scope. A project `.vscode/settings.json` cannot change them.

| Setting | Default | |
|---|---|---|
| `puddibox.launcherPath` | `%USERPROFILE%\puddibox\claude-box.ps1` | keep it outside every sandboxed project |
| `puddibox.wslcPath` | `wslc` | |
| `puddibox.terminal` | `windowsTerminal` | or `integrated` (VS Code terminal) |
| `puddibox.pollIntervalSeconds` | `30` | fallback refresh in addition to `wslc events` |
| `puddibox.usage.enabled` | `true` | |
| `puddibox.usage.autoReadLogin` | `false` | `true`: also read usage in the background with the Windows login |
| `puddibox.dock.theme` | `atrament` | dock colors; `vscode` follows the VS Code theme |

## Security

- The extension uses no settings from the workspace. It opens or deletes project files only when
  you click a file, **Review all**, or a button of an alert. Git reads the project through the built-in VS Code extension.
- The dock has a strict content security policy, shows agent text only as plain text, and can start only a
  fixed list of actions.
- The extension does not touch the `setup-token` token.
- Processes start without a shell. Logs and names from containers are parsed strictly; tooltips allow
  only the usage refresh command.
- If `puddibox.launcherPath` is inside a project folder with a running sandbox, the start shows a
  warning: the agent could change the launcher that runs with your rights.
