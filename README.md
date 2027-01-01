<p align="center">
  <img src="img/hero.svg" width="100%" alt="puddibox. AI agents work on your project, not on the rest of your PC. In a terminal an agent tries to read Windows files, reach the internet, commit to Git and read the API key. Every attempt fails while a stern caramel pudding watches.">
</p>

<p align="center">
  <b>Claude Code and Codex in a locked box on Windows, run from VS Code.</b><br>
  <a href="#get-started">Get started</a> &nbsp;·&nbsp; <a href="#how-it-works">How it works</a> &nbsp;·&nbsp; <a href="#what-it-does-not-do">What it does not do</a> &nbsp;·&nbsp; <a href="AGENTS.md">For AI agents</a>
</p>

An AI agent runs commands on your computer. One bad package or web page can turn it against you.
puddibox lets it work on **one project folder** and keeps it away from everything else. The picture above shows real answers from a session.

## One panel for everything

<img src="img/dock.png" align="right" width="300" alt="The puddibox panel in VS Code: the session is running, the agent asks to open a domain and proposes a commit, and a picture shows the app it is testing.">

**It asks, you click.** The agent needs a site or a package? You see the name and the reason, and you decide: for this session, for the project, or no.

**You see what it sees.** When it tests an app with a window, the picture is in the panel. You can take over the mouse.

**Nothing slips in.** The agent cannot commit. Every changed file waits for you. Files that Windows runs by itself and Git does not show are listed on their own.

**It can test on real Windows.** Turn on Windows Sandbox and the agent gets a throwaway Windows without internet for installers and `.exe` files.

**It feels like home.** The files stay in your folder and VS Code stays as it is. Press `Ctrl+Alt+R` and the agent starts.

<br clear="right">

## See the whole session at a glance

**Maximize** opens the full page: the last hour of traffic, the changes, the test screen, the containers of all projects, your usage and the disk.
What waits for you is always in the **Queue** on the right.

<img src="img/session.png" alt="The Session page: a graph of tokens, connections and blocked requests, tiles for changes, screen, containers, usage and disk, the settings of the session, and the queue with a commit proposal.">

## Review it like a pull request

The agent proposes a commit. You read the differences, pick the files, send comments back, or click **Commit**.
It all happens in your local Git: no GitHub needed, and nothing is pushed.

<img src="img/changes.png" alt="The Changes page: a proposed commit with the differences of each file, buttons to open, discard or comment on a file, and the queue with a request to open a domain.">

## Click together the tools it needs

Python, Node.js, Go, Rust, Java, C++, .NET or any Debian package. One button updates everything, and you get a reminder after 7 days.

<img src="img/images.png" alt="The Image page: languages as switches, packages as a list, build commands, and what every image already has.">

## Open only the sites it needs

Everything is closed at the start. Templates open npm, PyPI, Cargo and others with one click. You see what was blocked,
how much data went to each site, and each request to the AI service with its model, tokens and time. The log never holds your conversation.

<img src="img/network.png" alt="The Network page: a graph of the last hour, blocked and open domains with their connections and the data sent, and ready sets of domains for package managers.">

Web search by the AI service itself is off, because it would go around this list. You can allow it for a project.

## How it works

<img src="img/how-it-works.svg" width="100%" alt="The agent runs in a box and shares one project folder with your PC. It reaches the outside only through two guards: one opens the sites you allow, the other adds your key and talks to the AI service.">

The box is a Linux container from WSL. It checks its own walls at every start. If one check fails, the agent does not start.

## Get started

You need Windows 11, [VS Code](https://code.visualstudio.com), [Git](https://git-scm.com), [Node.js](https://nodejs.org) 20 or newer, and Windows Terminal.
Use a normal PowerShell window, not an administrator one.

**1. Build the box** (a few minutes)

```powershell
wsl --update
git clone https://github.com/PuddiDuddi/puddibox $env:USERPROFILE\puddibox
cd $env:USERPROFILE\puddibox
Set-ExecutionPolicy -Scope Process Bypass
.\Build-ClaudeSandbox.ps1
```

**2. Add the panel to VS Code**

```powershell
cd vscext
npm install
npm run package
code --install-extension (Get-ChildItem puddibox-*.vsix | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
```

**3. Lock the back doors on Windows** (once)

```powershell
git config --global safe.bareRepository explicit
setx NoDefaultCurrentDirectoryInExePath 1
wslc settings                    # in the file, under "session:", set   hostLoopback: none
wslc system session terminate
```

Then copy the entries from `vscode\settings.json` into your VS Code user settings.
These steps stop files in a project from running on Windows by themselves.

**4. Start**

Restart VS Code and open a project with a Git repository. Press `Ctrl+Alt+P`. The panel shows what is still missing. Click **Store key**, then **Start session**.

- **Claude Code:** a token from `claude setup-token` (subscription) or an API key.
- **Codex:** an API key. Codex does not ask before it runs commands.

Stuck? Ask your AI agent: *“Read AGENTS.md and help me set up puddibox.”*

## Try to break out

Do not take our word for it. In the panel, open **⋯ → Shell** and type the commands from the picture at the top. You get the same view as the agent.

## What it does not do

- **It does not check the code.** Read the changes before you run them on Windows. Outside the box, nothing holds them back.
- **It does not watch the sites you allow.** The agent can send your code to any of them, so keep the list short.
- **It is not a security product.** It is a hobby project, and as strong as WSL containers are.

One more thing: for the usage bar, the extension can read the Windows login of Claude Code when no session gives the data.
Turn it off with `puddibox.usage.autoReadLogin`.

---

<sub>[MIT](LICENSE) · Unofficial, not affiliated with Anthropic or OpenAI · Network design and Squid rules from [pisinger/wslc-agent-sandbox](https://github.com/pisinger/wslc-agent-sandbox) by Pit Singert · [Third-party notices](THIRD_PARTY_NOTICES.md) · Screenshots show sample projects</sub>
