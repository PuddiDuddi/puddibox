import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { spawn } from 'child_process';
import { wslcPath } from './wslc';

export function panel(
  ctx: vscode.ExtensionContext,
  id: string,
  title: string,
  body: string,
  script: string,
) {
  const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
  const p = vscode.window.createWebviewPanel(
    'puddibox.' + id,
    title,
    vscode.ViewColumn.Active,
    { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: id === 'images' },
  );
  const w = p.webview,
    nonce = randomBytes(16).toString('hex');
  // The queue of the puddibox page is built from the parts that the side bar uses too.
  const scripts = id === 'images' ? ['shared', 'logic', 'status', 'settings', 'storage', 'queue', 'session', 'live', script] : [script];
  const url = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(media, f));
  w.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${w.cspSource}; img-src blob: data:; connect-src 'none'; frame-src 'none'"><link rel="stylesheet" href="${url('base.css')}"><link rel="stylesheet" href="${url('studio.css')}"></head><body>${body}${scripts.map((f) => `<script nonce="${nonce}" type="module" src="${url(f + '.js')}"></script>`).join('')}</body></html>`;
  return p;
}
/** Connects the live view of the page with the screen of a session. `agent` names its container, if one runs. */
export function liveBridge(agent: () => string | undefined, post: (m: object) => void) {
  let proc: ReturnType<typeof spawn> | undefined;
  function stop() {
    const old = proc;
    proc = undefined;
    old?.kill();
  }
  function receive(m: any) {
    if (m?.type === 'ready') {
      stop();
      const name = agent();
      if (!name) return post({ closed: true });
      const c = spawn(wslcPath(), ['exec', '-i', '-u', 'claude', name, '/usr/local/bin/gui-ctl', 'view'], {
        shell: false,
        windowsHide: true,
      });
      proc = c;
      c.stderr.resume();
      c.stdin.on('error', () => {
        if (proc === c) c.kill();
      });
      const ended = () => {
        if (proc !== c) return;
        proc = undefined;
        post({ closed: true });
      };
      c.on('error', ended);
      c.on('close', ended);
      c.stdout.on('data', (b: Buffer) => {
        if (proc !== c) return;
        c.stdout.pause();
        post({ bytes: Uint8Array.from(b).buffer });
      });
    } else if (m?.type === 'ack') proc?.stdout?.resume();
    else if (m?.type === 'stop') stop();
    else if (m?.type === 'send' && m.data instanceof ArrayBuffer && m.data.byteLength <= 1048576 && proc?.stdin?.writable) {
      if (proc.stdin.writableLength > 4194304) stop();
      else proc.stdin.write(Buffer.from(m.data));
    }
  }
  return { receive, stop };
}
