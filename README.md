# puddibox

<p align="center">
  <img src="img/puddibox.png" alt="A pixel-art pudding guard with a flashlight watches a crab with a terminal face. The crab works on a laptop inside a fenced sandbox." width="800">
</p>

**A playpen for AI coding agents on Windows.** Claude Code or Codex works on your project, but it cannot get to the rest of your PC.

## Why?

An AI agent runs commands on your computer. One bad web page or package can trick it into reading your files or leaking your keys.
puddibox puts the agent in a locked box:

- 📁 **It sees one folder**: your project. Not your documents, not your other projects.
- 🔑 **It never sees your key.** A guard outside the box adds the key to each request.
- 🌍 **It has no internet**, except the sites you allow. One click adds npm, pip, Cargo and others.
- 🧾 **It cannot commit.** You look at the changes in VS Code and decide.

You keep working in VS Code on Windows as usual.

## Start

You need Windows 11, [VS Code](https://code.visualstudio.com), [Git](https://git-scm.com), [Node.js](https://nodejs.org) 20+ and Windows Terminal.

**1. Get it.** In PowerShell (not as administrator):

```powershell
wsl --update
git clone https://github.com/PuddiDuddi/puddibox $env:USERPROFILE\puddibox
cd $env:USERPROFILE\puddibox
.\Build-ClaudeSandbox.ps1
```

The last line builds the box. It takes a few minutes. If Windows blocks the script, first run
`Set-ExecutionPolicy -Scope Process Bypass`.

**2. Add the VS Code extension:**

```powershell
cd vscext
npm install
npm run package
code --install-extension (Get-ChildItem puddibox-*.vsix | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
```

**3. Close two gaps on Windows.** They stop files in a project from running by themselves:

```powershell
git config --global safe.bareRepository explicit
setx NoDefaultCurrentDirectoryInExePath 1
wslc settings        # in the file that opens, set under "session:"   hostLoopback: none
wslc system session terminate
```

Then copy the entries from `vscode\settings.json` to your VS Code user settings.

**4. Go.** Restart VS Code, open a project that has a Git repository, and press `Ctrl+Alt+P` for the puddibox panel.
Click **Store key**, then **Start**.

| Agent | Which key |
|---|---|
| Claude Code | run `claude setup-token` (subscription), or use an API key |
| Codex | an API key. Codex does not ask before it runs commands |

## Every day

| I want to… | Do this |
|---|---|
| start the agent | `Ctrl+Alt+C` |
| start it without questions | `Ctrl+Alt+Shift+C` |
| see what it changed | **Review all** in the panel |
| add Python, Node.js, Go, Rust, Java, C++ or .NET | **Setup → Images → New image** |
| let it reach a site | **Setup → Network** |
| see its web page or app window | the preview in the panel |
| test on real Windows | turn on **Windows Sandbox** in the panel |
| get new versions | **Setup → Images → Update everything** (it reminds you after 7 days) |

## Good to know

- **Read the changes before you run them on Windows.** The box stops the agent, not the code you take out of it.
- **Every site you allow is also a way out.** The agent could send your code there. Allow only what you need.
- For the usage bar, the extension reads the Windows login of Claude Code when no session gives the data.
  Turn it off with `puddibox.usage.autoReadLogin`.
- This is a hobby project, not a security product. It is as strong as WSL containers are.

## More

- [AGENTS.md](AGENTS.md): all details, options and problems. Written for AI agents, so you can also ask yours:
  *“Read AGENTS.md and help me set up puddibox.”*
- [vscext/README.md](vscext/README.md): the VS Code extension.

## Credits

The network design and the Squid configuration come from [pisinger/wslc-agent-sandbox](https://github.com/pisinger/wslc-agent-sandbox)
by Pit Singert (MIT). Other parts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The picture was made with ChatGPT.

[MIT License](LICENSE). Unofficial: not affiliated with Anthropic or OpenAI.
