import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { randomUUID } from 'crypto';
import { currentProjectPath, getProjectStatus, launcherPath, isApiDomain } from './launcher';
import {
  externalImages,
  dockerfile,
  editAgentImage,
  getAgentImage,
  imagesDir,
  imageRef,
  listAgentImages,
} from './agentImage';
import { SessionWatcher } from './types';
import { panel } from './panels';
import { windowsTools } from './winTools';
import { imageName, parseRecipe, writeRecipe, Recipe } from './recipes';
import { KITS, kitDomains } from './kits';
import { NET_TEMPLATES } from './netTemplates';
import { Contents, readContents } from './contents';
import { checkPackages, loadPackages, searchPackages } from './packages';
import { useImage } from './useImage';
import { buildLock, script } from './jobs';
import { getExtraDomains, openAllowlist, saveDomains } from './allowlist';
import { agentName } from './provider';
import { lastUpdate, updatedText } from './updates';
import { isInternetOpen } from './internet';
import { buildScriptPath } from './terminal';
import { addScreen, dockMessage, isDockVisible, refreshDock } from './dock/view';
import { settingsPage } from './settings';
import { invalidateImages, listImages } from './dock/data';
import { regular } from './localTools';

/** The page that a click in the dock asks for. The arrow in its header opens the overview. */
const pageOf = (arg: unknown): string =>
  arg === 'winTools' ? 'windows' : arg === 'network' || arg === 'settings' ? arg : arg === 'setup' ? 'overview' : 'images';

export function registerStudio(ctx: vscode.ExtensionContext, watcher: SessionWatcher) {
  let opened: { project: string; show: (arg: any) => void; dispose: () => void } | undefined;
  let build: ReturnType<typeof script> | undefined;
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 9);
  status.command = 'puddibox.images';
  ctx.subscriptions.push(
    status,
    {
      dispose() {
        build?.cancel();
        opened?.dispose();
      },
    },
    vscode.commands.registerCommand('puddibox.images', async (arg = 'images') => {
      try {
        // Without a project images can still be edited and built; only choosing one needs a project.
        const project = currentProjectPath() || '';
        if (opened?.project === project) {
          opened.show(arg);
          return;
        }
        if (opened) {
          vscode.window.showInformationMessage('Close the Setup tab of the other project first.');
          return;
        }
        const launcher = launcherPath();
        const st = await getProjectStatus(project || os.homedir());
        if (opened) return;
        const p = panel(ctx, 'images', 'puddibox · Setup', '<main id="studio"></main>', 'studio');
        let closed = false,
          initial = arg,
          selected = getAgentImage(ctx, project),
          name = selected,
          original: string | undefined,
          recipe: Recipe | undefined,
          creating = false,
          newKit = false,
          maximized = false;
        let pending = false,
          hadDock = false,
          expandedGroup = false;
        const post = (m: object) => {
          if (!closed) void p.webview.postMessage(m);
        };
        const win = windowsTools(post, !!st?.features?.includes('winTools'));
        const running = () => !!watcher.sessions.find((s) => s.running && s.id === st?.id);
        let built: Map<string, string> | null = null;
        const settings = settingsPage(ctx, post, watcher);
        async function network(saved?: { ok: boolean; text: string }) {
          if (!project || !st) return post({ type: 'network', failed: !!project });
          const session = watcher.sessions.find((s) => s.running && s.id === st.id);
          const internet = session ? await isInternetOpen(session) : undefined;
          post({
            type: 'network',
            project: path.basename(project),
            domains: getExtraDomains(ctx, project, st.id),
            templates: NET_TEMPLATES,
            running: !!session,
            internet,
            saved,
          });
        }
        const names = () => listAgentImages().map((i) => i.name);
        function read(n: string) {
          if (n === 'local') return;
          if (!imageName.test(n) || !names().includes(n)) throw Error('Image not found.');
          const file = dockerfile(n);
          for (const dir of [path.dirname(imagesDir()), imagesDir(), path.dirname(file)]) regular(dir);
          if (regular(file).size > 1048576) throw Error('Dockerfile too large.');
          return fs.readFileSync(file, 'utf8');
        }
        const named = (c: Contents | undefined) => c && { ...c, agents: c.agents.map((a) => ({ ...a, name: agentName(st, a.name) })) };
        /** Lines outside our blocks. They can add a package source that the Debian list does not know. */
        const byHand = () => /^\s*(RUN|COPY|ADD)\b/im.test((original ?? '').replace(/^# puddibox:(packages|commands)[^]*?^# puddibox:end$/gm, ''));
        /** soft: keeps what the user is editing. */
        function send(soft = false) {
          const updated = lastUpdate();
          post({
            type: 'state',
            name,
            selected,
            recipe,
            creating,
            project: path.basename(project),
            running: running(),
            available: st?.windowsSandbox?.wsbAvailable === true,
            enabled: !!st?.features?.includes('winTools'),
            names: names(),
            built: built?.get(imageRef(name)),
            kits: KITS,
            description: recipe ? undefined : listAgentImages().find((i) => i.name === name)?.description,
            standard: named(readContents('local')),
            contents: !creating && (!built || built.has(imageRef(name))) ? named(readContents(name)) : undefined,
            byHand: byHand(),
            soft,
            updated: updated && { text: updatedText(updated), due: updated.due },
            used: watcher.sessions.some((s) => s.running && s.image === name),
          });
        }
        function load(n: string) {
          if (n !== name) newKit = false;
          const src = read(n);
          original = src;
          name = n;
          recipe = src !== undefined ? parseRecipe(src) : undefined;
          creating = false;
          send();
        }
        async function create(duplicate: boolean) {
          const n = await vscode.window.showInputBox({
            title: duplicate ? 'Duplicate image' : 'New image',
            prompt: 'Lowercase letters, digits and hyphens. Up to 31 characters.',
            validateInput: (v) =>
              !imageName.test(v)
                ? 'Use 1–31 lowercase letters, digits or hyphens. Avoid local, latest, base, reserved device names and the suffix -tools.'
                : fs.existsSync(path.dirname(dockerfile(v)))
                  ? 'Image already exists'
                  : null,
          });
          if (!externalImages()) throw Error('Keep the launcher outside workspace folders.');
          if (!n || closed || !imageName.test(n) || launcher !== launcherPath()) return;
          if (duplicate && original !== undefined) {
            fs.mkdirSync(path.dirname(dockerfile(n)));
            fs.writeFileSync(dockerfile(n), original, { flag: 'wx' });
            load(n);
            refreshDock();
            return;
          }
          name = n;
          original = undefined;
          recipe = { packages: [], commands: '' };
          creating = true;
          send();
        }
        function save(r: Recipe) {
          if (!externalImages()) throw Error('Keep the launcher outside workspace folders.');
          if (name === 'local') return;
          const target = dockerfile(name);
          if (
            vscode.workspace.textDocuments.some(
              (d) => d.uri.fsPath.toLowerCase() === target.toLowerCase() && d.isDirty,
            )
          )
            throw Error('Save the open Dockerfile first.');
          if (!creating && read(name) !== original)
            throw Error('Dockerfile changed. Select the image again to reload.');
          if (!recipe) return;
          const next = writeRecipe(original, r);
          // A kit switched on now opens its registries, also when it was here before and taken out.
          const had = kitDomains(original === undefined ? undefined : parseRecipe(original));
          newKit ||= kitDomains(parseRecipe(next)).some((d) => !had.includes(d));
          if (creating) {
            fs.mkdirSync(imagesDir(), { recursive: true });
            regular(imagesDir());
            regular(path.dirname(imagesDir()));
            fs.mkdirSync(path.dirname(target));
          }
          const tmp = target + '.' + randomUUID();
          fs.writeFileSync(tmp, next, { flag: 'wx' });
          fs.renameSync(tmp, target);
          creating = false;
          original = next;
          recipe = parseRecipe(next);
        }
        async function select() {
          if (!project || !names().includes(name)) return send();
          await useImage(ctx, project, st?.id, name, selected !== name || newKit);
          newKit = false;
          selected = name;
          refreshDock();
          send();
        }
        /** Builds the shown image, or with undefined updates everything in all images. */
        async function run(r: Recipe | undefined) {
          if (build || pending) throw Error('A build is in progress.');
          pending = true;
          let lock;
          try {
            lock = await buildLock();
            if (closed || launcherPath() !== launcher) return;
            if (r && name !== 'local' && Array.isArray(r?.packages) && !byHand()) {
              const checked = checkPackages(r.packages);
              const kit = checked.find((v) => v.status === 'kit');
              if (kit && 'text' in kit) throw Error(kit.text + '. Switch it on under Languages.');
              const wrong = checked.filter((v) => v.status === 'missing').map((v) => v.name);
              if (wrong.length) throw Error('Not in Debian: ' + wrong.join(', ') + '. Remove it or pick another name.');
              r = { ...r, packages: checked.filter((v) => v.status !== 'included').map((v) => v.name) };
            }
            if (r) save(r);
            const title = r ? name : 'all images';
            const started = Date.now();
            const lines: string[] = [];
            let useful = '';
            function progress() {
              status.text = '$(sync~spin) ' + title + ' · ' + Math.floor((Date.now() - started) / 1000) + 's';
              post({ type: 'build', started, lines: lines.slice(-200) });
            }
            const task = script(
              buildScriptPath(),
              !r ? ['-Update'] : name === 'local' ? [] : ['-Images', name],
              (line) => {
                const lost = /E: Unable to locate package ([a-z0-9+.-]+)/.exec(line);
                if (lost) useful = 'Debian has no package ' + lost[1] + '.';
                lines.push(line.slice(-2048));
                if (lines.length > 200) lines.shift();
              },
              3600000,
            );
            build = task;
            progress();
            status.show();
            const timer = setInterval(progress, 500);
            let code = 1;
            try {
              code = await task.done;
            } catch (e) {
              send(!r);
              throw e;
            } finally {
              clearInterval(timer);
              status.hide();
              build = undefined;
            }
            if (!code) {
              invalidateImages();
              built = await listImages();
              if (r) await select();
              else send(true);
              refreshDock(true);
            } else send(!r);
            post({
              type: 'built',
              ok: code === 0,
              lines,
              error: useful || lines.filter((l) => /error|failed|^E:/i.test(l)).at(-1) || lines.at(-1),
              running: running(),
            });
          } finally {
            lock?.close();
            pending = false;
          }
        }
        async function action(m: any) {
          if (!m || typeof m.action !== 'string' || closed) return;
          if (launcher !== launcherPath()) throw Error('Launcher changed. Reopen Setup.');
          if (m.action === 'ready') {
            load(typeof initial?.name === 'string' && names().includes(initial.name) ? initial.name : selected);
            post({ type: 'show', page: pageOf(initial) });
            if (initial === 'createImage') await create(false);
            if (initial === 'updateImages') void action({ action: 'updateAll' }).catch((e) => post({ type: 'error', text: String(e) }));
            built = await listImages();
            post({ type: 'dates', items: Object.fromEntries(built ?? []) });
            if (built?.has('claude-sandbox:local')) void loadPackages().then(() => post({ type: 'packagesReady' }));
            return;
          }
          if (m.action === 'findPackage' && typeof m.arg === 'string') {
            return post({ type: 'found', query: m.arg, items: searchPackages(m.arg.slice(0, 100)) });
          }
          if (m.action === 'checkPackages' && Array.isArray(m.arg)) {
            const list = m.arg.filter((n: unknown) => typeof n === 'string').slice(0, 500);
            return post({ type: 'checked', items: checkPackages(list) });
          }
          if (m.action === 'settings') return settings.handle(m.kind, m.arg);
          if (m.action === 'network') return network();
          if (m.action === 'internet' && project && typeof m.arg === 'boolean') {
            await vscode.commands.executeCommand('puddibox.setInternet', m.arg, project);
            return network();
          }
          if (m.action === 'domainFile' && project && st) return openAllowlist(ctx, project, st.id);
          if (m.action === 'saveDomains' && project && st) {
            const list = (x: unknown) => (Array.isArray(x) && x.every((d) => typeof d === 'string') ? (x as string[]) : []);
            const domains = [...new Set(list(m.arg?.domains))];
            try {
              const api = domains.find(isApiDomain);
              if (api) throw Error(`${api} would open the API of an agent, and code could leave through it. Remove it from the list.`);
              saveDomains(ctx, project, st.id, list(m.arg?.before), domains);
            } catch (e) {
              return network({ ok: false, text: e instanceof Error ? e.message : String(e) });
            }
            return network(
              (await vscode.commands.executeCommand<{ ok: boolean; text: string }>('puddibox.applyAllowlist', st.id)) ?? {
                ok: false,
                text: 'Saved, but not applied to the running session.',
              },
            );
          }
          if (m.action === 'maximize') {
            if (!maximized) {
              maximized = true;
              hadDock = isDockVisible();
              expandedGroup = vscode.window.tabGroups.all.length > 1;
              if (hadDock) await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
              if (expandedGroup)
                await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
            } else {
              maximized = false;
              if (expandedGroup)
                await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
              if (hadDock) await vscode.commands.executeCommand('puddibox.dock.focus');
              p.reveal();
            }
            post({ type: 'max', value: maximized });
            return;
          }
          if (m.action === 'win' && st?.windowsSandbox?.wsbAvailable === true && typeof m.kind === 'string')
            return win.handle(m.kind, m.arg);
          if (m.action === 'cancelBuild') {
            build?.cancel();
            return;
          }
          if (pending) return;
          switch (m.action) {
            case 'select':
              if (typeof m.arg === 'string' && names().includes(m.arg)) load(m.arg);
              return;
            case 'new':
            case 'duplicate':
              return create(m.action === 'duplicate');
            case 'use':
              if (!creating) await select();
              return;
            case 'file':
              if (name !== 'local') {
                save(m.arg);
                send();
                await editAgentImage(name);
              }
              return;
            case 'delete': {
              if (name === 'local') return;
              const n = name;
              if (
                (await vscode.window.showWarningMessage(
                  'Delete ' + n + '? Projects using this image fall back to Standard.',
                  { modal: true },
                  'Delete',
                )) !== 'Delete'
              )
                return;
              await watcher.refresh();
              if (n !== name || pending || launcher !== launcherPath()) return;
              if (!creating) {
                if (watcher.sessions.some((s) => s.running && s.image === name))
                  throw Error('A running session uses this image.');
                read(name);
                await vscode.workspace.fs.delete(vscode.Uri.file(path.dirname(dockerfile(n))), {
                  recursive: true,
                  useTrash: true,
                });
              }
              selected = getAgentImage(ctx, project);
              load(selected);
              refreshDock();
              return;
            }
            case 'build':
              return run(m.arg ?? { packages: [], commands: '' });
            case 'updateAll':
              return run(undefined);
          }
        }
        p.webview.onDidReceiveMessage(
          (m) =>
            void (m?.dock ? dockMessage(m.dock) : action(m)).catch((e) =>
              post({ type: 'error', action: m?.action, kind: m?.kind, text: String(e) }),
            ),
        );
        opened = {
          project,
          show(a) {
            p.reveal();
            if (typeof a === 'object' && a && typeof a.name === 'string' && names().includes(a.name) && !pending) {
              load(a.name);
              post({ type: 'show', page: 'images' });
            } else if (a === 'updateImages') {
              post({ type: 'show', page: 'images' });
              void action({ action: 'updateAll' }).catch((e) => post({ type: 'error', text: String(e) }));
            } else if (a === 'createImage') {
              post({ type: 'show', page: 'images' });
              void action({ action: 'new' }).catch((e) => post({ type: 'error', text: String(e) }));
            } else post({ type: 'show', page: pageOf(a) });
          },
          dispose: () => p.dispose(),
        };
        const saved = vscode.workspace.onDidSaveTextDocument((d) => {
          if (!pending && name !== 'local' && d.uri.fsPath === dockerfile(name)) load(name);
          if (st && path.basename(d.uri.fsPath) === st.id + '.txt') void network();
        });
        const sessions = watcher.onDidChange(() => void network());
        // The internet switch is also in the dock.
        p.onDidChangeViewState(() => {
          if (p.active) void network();
        });
        // The Overview page is the dock on a second screen.
        const removeScreen = addScreen({ get visible() { return !closed && p.visible; }, post: (dock) => post({ dock }) });
        p.onDidDispose(() => {
          if (maximized && hadDock) void vscode.commands.executeCommand('puddibox.dock.focus');
          closed = true;
          win.dispose();
          saved.dispose();
          sessions.dispose();
          removeScreen();
          opened = undefined;
          build?.cancel();
        });
      } catch (e) {
        void vscode.window.showErrorMessage(String(e));
      }
    }),
  );
}
