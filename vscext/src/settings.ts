import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { imagesDir } from './agentImage';
import { DEFAULT_HOME, dataDir, isLocalFolder, writeSettings } from './home';
import { currentProjectPath, getProjectStatus, launcherPath } from './launcher';
import { Result, maintenance } from './maintenance';
import { sessionName } from './names';
import { setProvider } from './provider';
import { isStarting } from './starting';
import { SessionWatcher } from './types';
import { vhdSize, wslcFile } from './disk';
import { runWslc } from './wslc';
import { storagePathOf, withStoragePath } from './wslcStorage';

// The Settings page of the full tab.

/** VS Code settings that the page may change, with their allowed values. */
const OPTIONS: Record<string, readonly (string | boolean)[]> = {
  terminal: ['windowsTerminal', 'integrated'],
  'dock.theme': ['atrament', 'vscode'],
  'usage.enabled': [true, false],
};
const PARTS = ['state', 'allowlist', 'wintools'];

export function settingsPage(ctx: vscode.ExtensionContext, post: (m: object) => void, watcher: SessionWatcher) {
  const cfg = () => vscode.workspace.getConfiguration('puddibox');

  async function send(note?: { ok: boolean; text: string }): Promise<void> {
    const file = await wslcFile();
    let storage: string | undefined;
    try { storage = file && (storagePathOf(fs.readFileSync(file, 'utf8')) ?? process.env.LOCALAPPDATA); } catch { /* shown as unknown */ }
    const st = await getProjectStatus(currentProjectPath() || os.homedir());
    post({
      type: 'settings',
      note,
      storage,
      storageSize: storage ? vhdSize(storage) : 0,
      data: dataDir,
      images: imagesDir(),
      launcher: launcherPath(),
      token: st ? !!st.tokenStored : undefined,
      provider: st?.provider,
      providers: st?.providers?.map((p) => ({ id: p.id, name: p.name, asks: p.asks !== false, tokenStored: p.tokenStored })),
      options: Object.fromEntries(Object.keys(OPTIONS).map((k) => [k, cfg().get(k)])),
    });
  }

  async function pick(title: string, now: string): Promise<string | undefined> {
    const r = await vscode.window.showOpenDialog({ title, openLabel: 'Use this folder', canSelectFiles: false, canSelectFolders: true, defaultUri: vscode.Uri.file(now) });
    const dir = r?.[0]?.fsPath.replace(/^[a-z]:/, (d) => d.toUpperCase());
    if (!dir) return undefined;
    if (!isLocalFolder(dir)) throw Error('Choose a folder on a local drive.');
    // The agent can write to a project, so nothing that puddibox trusts may be in one.
    for (const w of vscode.workspace.workspaceFolders ?? []) {
      const rel = path.relative(w.uri.fsPath, dir);
      if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw Error('Choose a folder outside your projects. The agent can change files inside a project.');
    }
    return dir;
  }
  async function idle(): Promise<void> {
    await watcher.refresh();
    if (watcher.sessions.some((s) => s.running)) throw Error('Stop all sessions first.');
  }

  async function changeStorage(): Promise<void> {
    const file = await wslcFile();
    if (!file || !fs.existsSync(file)) throw Error('The settings file of wslc was not found. Run "wslc settings" once.');
    const text = fs.readFileSync(file, 'utf8');
    const now = storagePathOf(text) ?? process.env.LOCALAPPDATA ?? os.homedir();
    const dir = await pick('Folder for images, containers and volumes', now);
    if (!dir || path.relative(now, dir) === '') return;
    await idle();
    const go = await vscode.window.showWarningMessage(`Keep images in ${dir}?`, {
      modal: true,
      detail: 'This is a setting of wslc, so it applies to all your wslc containers.\n\nNothing is moved. Images have to be built again there, and logins and chat history of your projects stay in the old folder:\n' + now + '\n\nSelect the old folder again to get them back.',
    }, 'Change');
    if (go !== 'Change') return;
    if (fs.readFileSync(file, 'utf8') !== text) throw Error('The settings file of wslc changed meanwhile. Try again.');
    const next = withStoragePath(text, dir);
    if (!next) throw Error('storagePath could not be set. Run "wslc settings" and set it there.');
    fs.writeFileSync(`${file}.puddibox-backup`, text);
    fs.writeFileSync(file, next);
    return send({ ok: true, text: 'Saved. It applies when wslc starts again: about half a minute after its last container stops.' });
  }

  async function changeData(): Promise<void> {
    const chosen = await pick('Folder for puddibox data', dataDir);
    if (!chosen) return;
    // A folder of its own, so that it never mixes with other files.
    const dir = path.basename(chosen).toLowerCase() === 'puddibox' ? chosen : path.join(chosen, 'puddibox');
    if (path.relative(dataDir, dir) === '') return;
    await idle();
    const there = PARTS.filter((p) => fs.existsSync(path.join(dir, p)));
    const go = await vscode.window.showWarningMessage(`Keep puddibox data in ${dir}?`, {
      modal: true,
      detail: there.length
        ? 'This folder already has puddibox data. It is used as it is, and nothing is copied.'
        : `Reports, allowlists and Windows tools are copied there. The old copy stays in ${dataDir}, and you can delete it later.`,
    }, 'Change');
    if (go !== 'Change') return;
    if (!there.length) {
      fs.mkdirSync(dir, { recursive: true });
      for (const p of PARTS) {
        const from = path.join(dataDir, p);
        if (fs.existsSync(from)) await fs.promises.cp(from, path.join(dir, p), { recursive: true, errorOnExist: true, force: false });
      }
    }
    writeSettings({ dataDir: path.relative(DEFAULT_HOME, dir) === '' ? undefined : dir });
    const reload = await vscode.window.showInformationMessage('puddibox: the new data folder is used after a window reload.', 'Reload Window');
    if (reload) await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }

  const upkeep = maintenance({
    dataDir,
    run: runWslc,
    async known() {
      const project = currentProjectPath(), st = await getProjectStatus(project || os.homedir());
      const agents = [st?.provider, ...(st?.providers ?? []).map((p) => p.id)].filter((a): a is string => typeof a === 'string' && /^[a-z0-9]{1,20}$/.test(a));
      return { agents: [...new Set(['claude', ...agents])], current: project && st ? { id: st.id, path: project } : undefined };
    },
    nameOf: (id, folder) => sessionName(ctx, id, folder),
    starting: isStarting,
    stat: (p) => fs.promises.lstat(p),
    ask: async (title, detail, button) => (await vscode.window.showWarningMessage(title, { modal: true, detail }, button)) === button,
  });
  let working = false;
  /** Runs one action of the Storage page and sends the list as it is after it. */
  async function keepUp(action?: () => Promise<Result | undefined>): Promise<void> {
    if (working && action) return;
    if (action) working = true;
    let note: Result | undefined;
    try {
      note = await action?.();
    } catch (e) {
      note = { ok: false, text: e instanceof Error ? e.message : String(e) };
    } finally {
      if (action) working = false;
    }
    try {
      post({ type: 'maintenance', ...(await upkeep.overview()), note, done: !!action });
    } catch (e) {
      post({ type: 'maintenance', projects: [], volumeError: e instanceof Error ? e.message : String(e), note, done: !!action });
    }
  }

  async function handle(kind: unknown, arg: any): Promise<void> {
    switch (kind) {
      case 'maintenance': return keepUp();
      case 'measure': return keepUp(upkeep.measure);
      case 'deleteData': return keepUp(() => upkeep.remove(arg));
      case 'load': return send();
      case 'storage': return changeStorage();
      case 'data': return changeData();
      case 'launcher':
        await vscode.commands.executeCommand('workbench.action.openSettings', 'puddibox.launcherPath');
        return;
      case 'open': {
        const file = arg === 'storage' ? await wslcFile() : undefined;
        const dir = arg === 'data' ? dataDir : arg === 'images' ? imagesDir() : file ? storagePathOf(fs.readFileSync(file, 'utf8')) ?? process.env.LOCALAPPDATA : undefined;
        if (dir && fs.existsSync(dir)) await vscode.env.openExternal(vscode.Uri.file(dir));
        return;
      }
      case 'setToken':
      case 'removeToken':
        await vscode.commands.executeCommand('puddibox.' + kind);
        return send();
      case 'provider':
        if (typeof arg === 'string') await setProvider(ctx, currentProjectPath() || os.homedir(), arg);
        return send();
      case 'option':
        if (typeof arg?.name === 'string' && Object.hasOwn(OPTIONS, arg.name) && OPTIONS[arg.name].includes(arg.value))
          await cfg().update(arg.name, arg.value, vscode.ConfigurationTarget.Global);
        return send();
    }
  }
  const keyChanged = (stored: boolean) => send({ ok: true, text: stored ? 'Key stored.' : 'Key removed.' });
  return { handle, keyChanged };
}
