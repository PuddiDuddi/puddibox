import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { launcherPath } from './launcher';
import { script } from './jobs';
import { runLauncher } from './terminal';
import { addLocal, ensureTools, publishLocal, regular, safeChild, toolsDir, unpack } from './localTools';

const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9_+-]*(\.[A-Za-z0-9_+-]+){1,7}$/.test(id);
export function windowsTools(post: (m: object) => void, enabled: boolean) {
  let local = new Set<string>(),
    installed = new Set<string>(),
    results = new Set<string>(),
    info: any,
    seq = 0;
  let active: ReturnType<typeof script> | undefined;
  const jobs = new Set<ReturnType<typeof script>>();
  let transfer: { dir: string; name: string } | undefined;
  let disposed = false;
  async function invoke(action: 'List' | 'Info' | 'Search' | 'Add' | 'Remove' | 'Updates', arg = '') {
    if (!enabled || disposed) throw Error('Windows tools are unavailable.');
    const exclusive = action === 'Add' || action === 'Remove';
    if (exclusive && active) throw Error('Another tool operation is in progress.');
    let result: any;
    const task = script(
      launcherPath(),
      ['-WinTools', action, ...(arg ? [action === 'Search' ? '-ToolQuery' : '-ToolId', arg] : [])],
      (line) => {
        try {
          const obj = JSON.parse(line);
          if (obj?.type === 'status' && exclusive && typeof obj.text === 'string')
            post({ type: 'progress', text: obj.text });
          else if (obj?.type === 'result' || obj?.type === 'error') result = obj;
        } catch {}
      },
    );
    jobs.add(task);
    if (exclusive) {
      active = task;
      post({ type: 'progress', text: action === 'Remove' ? 'Removing tool…' : 'Preparing download…' });
    }
    try {
      const code = await task.done;
      if (result?.code === 'no-winget') post({ type: 'missingWinget' });
      if (code || result?.type !== 'result')
        throw Error(typeof result?.text === 'string' ? result.text : 'WinGet operation failed.');
      return result;
    } finally {
      jobs.delete(task);
      if (active === task) {
        active = undefined;
        post({ type: 'progress', text: '' });
      }
    }
  }
  async function list() {
    const data = enabled ? await invoke('List') : null;
    const tools = Array.isArray(data?.tools)
      ? data.tools.filter((t: any) => validId(t?.id) && ['portable', 'installer'].includes(t.kind))
      : [];
    installed = new Set(tools.map((t: any) => t.id));
    const files: { name: string; folder: boolean; size: number }[] = [];
    if (fs.existsSync(toolsDir)) {
      regular(toolsDir);
      const raw = enabled
        ? Array.isArray(data.local)
          ? data.local.map((x: any) => x?.name)
          : []
        : fs.readdirSync(toolsDir);
      for (const name of raw) {
        try {
          const f = safeChild(toolsDir, name),
            st = regular(f);
          files.push({ name, folder: st.isDirectory(), size: st.size });
        } catch {}
      }
    }
    local = new Set(files.map((x) => x.name));
    if (
      enabled &&
      process.platform === 'win32' &&
      !(process.env.PATH ?? '')
        .split(path.delimiter)
        .some((folder) => path.isAbsolute(folder) && fs.existsSync(path.join(folder, 'winget.exe')))
    )
      post({ type: 'missingWinget' });
    post({ type: 'tools', tools, files, enabled });
  }
  function clearTransfer() {
    const tmp = transfer;
    transfer = undefined;
    if (tmp) void fs.promises.rm(tmp.dir, { recursive: true, force: true }).catch(() => {});
  }
  async function handle(action: string, arg: unknown) {
    switch (action) {
      case 'list':
        return list();
      case 'updates':
        if (enabled) {
          const data = await invoke('Updates');
          post({ type: 'updates', items: data.updates });
        }
        return;
      case 'search': {
        if (typeof arg !== 'string' || !arg.trim() || arg.length > 100 || /^-|[\x00-\x1f]/.test(arg))
          throw Error('Invalid search query.');
        const id = ++seq;
        info = undefined;
        results.clear();
        const data = await invoke('Search', arg);
        if (id !== seq) return;
        const items = Array.isArray(data.packages)
          ? data.packages.filter((x: any) => validId(x?.id)).slice(0, 20)
          : [];
        results = new Set(items.map((x: any) => x.id));
        post({ type: 'results', items, query: arg });
        return;
      }
      case 'info': {
        if (!validId(arg) || !results.has(arg)) return;
        const id = ++seq;
        info = undefined;
        const data = (await invoke('Info', arg)).package;
        if (seq !== id || data?.id !== arg || !['installer', 'portable'].includes(data.kind)) return;
        info = data;
        post({ type: 'info', item: info });
        return;
      }
      case 'license':
        if (info?.id === arg && typeof info?.licenseUrl === 'string' && /^https?:\/\//i.test(info.licenseUrl))
          await vscode.env.openExternal(vscode.Uri.parse(info.licenseUrl));
        return;
      case 'add':
      case 'update':
      case 'remove': {
        if (!validId(arg) || (action === 'add' ? info?.id !== arg : !installed.has(arg))) return;
        if (
          action === 'remove' &&
          (await vscode.window.showWarningMessage(
            'Remove ' + arg + ' from all projects?',
            { modal: true },
            'Remove',
          )) !== 'Remove'
        )
          return;
        await invoke(action === 'remove' ? 'Remove' : 'Add', arg);
        info = undefined;
        results.clear();
        await list();
        post({ type: 'toolDone' });
        return;
      }
      case 'cancel':
        active?.cancel();
        return;
      case 'test':
        await runLauncher(['-TestWindowsSandbox'], 'puddibox: Windows Sandbox test');
        return;
      case 'folder':
        ensureTools();
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(toolsDir));
        return;
      case 'local': {
        const choice = await vscode.window.showQuickPick(['Files', 'Folders'], {
          title: 'Add to Windows Sandbox',
        });
        if (choice) {
          await addLocal(choice === 'Folders');
          await list();
        }
        return;
      }
      case 'unpack':
      case 'trash': {
        if (typeof arg !== 'string' || !local.has(arg)) return;
        await list();
        if (!local.has(arg)) return;
        const f = safeChild(toolsDir, arg);
        regular(f);
        if (action === 'unpack') await unpack(arg);
        else if (
          (await vscode.window.showWarningMessage(
            'Move ' + arg + ' to the Recycle Bin?',
            { modal: true },
            'Remove',
          )) === 'Remove'
        )
          await vscode.workspace.fs.delete(vscode.Uri.file(f), { recursive: true, useTrash: true });
        await list();
        return;
      }
      case 'dropStart': {
        if (typeof arg !== 'string' || transfer) return;
        ensureTools();
        safeChild(toolsDir, arg);
        transfer = { dir: fs.mkdtempSync(path.join(path.dirname(toolsDir), 'drop-')), name: arg };
        post({ type: 'ack' });
        return;
      }
      case 'dropDir': {
        if (!transfer || !Array.isArray(arg) || arg.length > 64) throw Error('Invalid transfer.');
        fs.mkdirSync(arg.reduce(safeChild, path.join(transfer.dir, 'content')), { recursive: true });
        post({ type: 'ack' });
        return;
      }
      case 'chunk': {
        const chunk = arg as { path: string[]; data: ArrayBuffer; first: boolean };
        if (
          !transfer ||
          !Array.isArray(chunk?.path) ||
          chunk.path.length > 64 ||
          !(chunk.data instanceof ArrayBuffer) ||
          chunk.data.byteLength > 524288
        )
          throw Error('Invalid transfer.');
        const file = chunk.path.reduce(safeChild, path.join(transfer.dir, 'content'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(chunk.data), { flag: chunk.first ? 'wx' : 'a' });
        post({ type: 'ack' });
        return;
      }
      case 'dropEnd': {
        const t = transfer;
        if (!t) return;
        try {
          await publishLocal(t.name, (dest) => fs.promises.rename(path.join(t.dir, 'content'), dest));
          await list();
          post({ type: 'ack' });
        } finally {
          clearTransfer();
        }
        return;
      }
      case 'dropAbort':
        clearTransfer();
        return;
    }
  }
  return {
    handle,
    dispose() {
      disposed = true;
      clearTransfer();
      for (const t of jobs) t.cancel();
    },
  };
}
