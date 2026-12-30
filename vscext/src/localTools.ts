import * as path from 'path';
import { dataDir } from './home';
import * as fs from 'fs';
import * as os from 'os';
import * as vscode from 'vscode';
import * as zip from 'yauzl';
import { pipeline } from 'stream/promises';
export const toolsDir = path.join(dataDir, 'wintools');
export function safeChild(dir: string, n: string) {
  if (
    typeof n !== 'string' ||
    !n ||
    /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(n) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) ||
    n.toLowerCase() === '_installers'
  )
    throw Error('Unsafe file name.');
  return path.join(dir, n);
}
export function regular(f: string) {
  const stat = fs.lstatSync(f);
  if (stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) throw Error('Links are not supported.');
  return stat;
}
export function ensureTools() {
  fs.mkdirSync(toolsDir, { recursive: true });
  regular(toolsDir);
}
export async function publishLocal(name: string, fill: (dir: string) => Promise<void>) {
  ensureTools();
  const target = safeChild(toolsDir, name);
  const tmp = await fs.promises.mkdtemp(path.join(path.dirname(toolsDir), 'import-'));
  try {
    const dest = path.join(tmp, 'content');
    await fill(dest);
    if (fs.existsSync(target)) throw Error('A tool with this name already exists.');
    await fs.promises.rename(dest, target);
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true });
  }
}
async function copy(src: string, dest: string) {
  const stat = regular(src);
  if (stat.isDirectory()) {
    await fs.promises.mkdir(dest);
    for (const name of await fs.promises.readdir(src)) await copy(path.join(src, name), safeChild(dest, name));
  } else await fs.promises.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
}
export async function addLocal(folder: boolean) {
  const items = await vscode.window.showOpenDialog({
    canSelectFiles: !folder,
    canSelectFolders: folder,
    canSelectMany: true,
    openLabel: 'Add to Windows Sandbox',
    defaultUri: vscode.Uri.file(os.homedir()),
  });
  for (const uri of items ?? []) {
    if (uri.scheme !== 'file') continue;
    const src = uri.fsPath,
      rel = path.relative(src, toolsDir);
    if (!rel || (!path.isAbsolute(rel) && !rel.startsWith('..' + path.sep)))
      throw Error('Choose a folder outside the tools directory.');
    await publishLocal(path.basename(src), (dest) => copy(src, dest));
  }
}
export async function unpack(name: string) {
  if (!/\.zip$/i.test(name)) return;
  const src = safeChild(toolsDir, name);
  regular(src);
  await publishLocal(name.slice(0, -4), async (dest) => {
    await fs.promises.mkdir(dest);
    await new Promise<void>((resolve, reject) =>
      zip.open(src, { lazyEntries: true, strictFileNames: true }, (err, z) => {
        if (err || !z) {
          reject(err);
          return;
        }
        let total = 0,
          count = 0;
        z.on('error', reject);
        z.on('end', resolve);
        z.on('entry', async (e: zip.Entry) => {
          try {
            total += e.uncompressedSize;
            if (
              ++count > 100000 ||
              total > 8 * 1024 ** 3 ||
              ((e.externalFileAttributes >>> 16) & 0xf000) === 0xa000 ||
              (e.externalFileAttributes & 0x400) !== 0
            )
              throw Error('Unsafe archive or size limit exceeded.');
            const folder = e.fileName.endsWith('/');
            const file = e.fileName.replace(/\/$/, '').split('/').reduce(safeChild, dest);
            await fs.promises.mkdir(folder ? file : path.dirname(file), { recursive: true });
            if (!folder)
              await new Promise<void>((ok, fail) =>
                z.openReadStream(e, (error, stream) => {
                  if (error || !stream) {
                    fail(error);
                    return;
                  }
                  pipeline(stream, fs.createWriteStream(file, { flags: 'wx' })).then(ok, fail);
                }),
              );
            z.readEntry();
          } catch (error) {
            z.close();
            reject(error);
          }
        });
        z.readEntry();
      }),
    );
  });
}
