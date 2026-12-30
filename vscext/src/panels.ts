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
  beside = false,
) {
  const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
  const p = vscode.window.createWebviewPanel(
    'puddibox.' + id,
    title,
    beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
    { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: id === 'images' },
  );
  const w = p.webview,
    nonce = randomBytes(16).toString('hex');
  // The puddibox page builds its "Now" tab from the parts that the side bar uses too.
  const scripts = id === 'images' ? ['shared', 'now', script] : [script];
  const url = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(media, f));
  w.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${w.cspSource}; img-src blob: data:; connect-src 'none'; frame-src 'none'"><link rel="stylesheet" href="${url('base.css')}"><link rel="stylesheet" href="${url('studio.css')}"></head><body>${body}${scripts.map((f) => `<script nonce="${nonce}" type="module" src="${url(f + '.js')}"></script>`).join('')}</body></html>`;
  return p;
}
export function liveView(ctx: vscode.ExtensionContext, agent: string) {
  const p = panel(
    ctx,
    'live',
    'Sandbox · Live',
    '<header>Sandbox <span id="mode">View only</span><i></i><button id="take">Take control</button></header><main id="screen"></main>',
    'live',
    true,
  );
  let proc: ReturnType<typeof spawn> | undefined;
  function stop() {
    const old = proc;
    proc = undefined;
    old?.kill();
  }
  p.onDidDispose(stop);
  p.onDidChangeViewState(() => {
    if (!p.visible) stop();
    else if (!p.active) void p.webview.postMessage({ release: true });
  });
  p.webview.onDidReceiveMessage((m) => {
    if (!p.visible) return;
    if (m?.type === 'ready') {
      stop();
      const c = spawn(wslcPath(), ['exec', '-i', '-u', 'claude', agent, '/usr/local/bin/gui-ctl', 'view'], {
        shell: false,
        windowsHide: true,
      });
      proc = c;
      c.stderr.resume();
      c.stdin.on('error', () => {
        if (proc === c) c.kill();
      });
      c.on('error', () => {});
      c.on('close', () => {
        if (proc === c) {
          proc = undefined;
          void p.webview.postMessage({ closed: true });
        }
      });
      c.stdout.on('data', (b: Buffer) => {
        if (proc !== c) return;
        c.stdout.pause();
        void p.webview.postMessage({ bytes: Uint8Array.from(b).buffer });
      });
    } else if (m?.type === 'ack') proc?.stdout?.resume();
    else if (m?.type === 'stop') stop();
    else if (
      m?.type === 'send' &&
      m.data instanceof ArrayBuffer &&
      m.data.byteLength <= 1048576 &&
      proc?.stdin?.writable
    ) {
      if (proc.stdin.writableLength > 4194304) stop();
      else proc.stdin.write(Buffer.from(m.data));
    }
  });
  return p;
}
