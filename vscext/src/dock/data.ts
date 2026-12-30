import * as path from 'path';
import * as vscode from 'vscode';
import * as fs from 'fs';
import { AgentImage, getAgentImage, imageRef, listAgentImages } from '../agentImage';
import { getExtraDomains } from '../allowlist';
import { isInternetOpen } from '../internet';
import { sessionName } from '../names';
import { domainLines } from '../netTemplates';
import { lastUpdate, updatedText } from '../updates';
import { agentInImage, agentName, chosenProvider } from '../provider';
import { WebServers, previewPort, webServers } from '../preview';
import { FileChange, listChanges } from '../gitChanges';
import { dataDir, isLocalFolder } from '../home';
import { isChange, openAlerts } from '../reviewState';
import { access, WsbMode, getWsbMode } from '../wsbMode';
import { currentProjectPath, getProjectStatus, launcherPath, statusError } from '../launcher';
import { runWslc } from '../wslc';
import { LastReview, ProjectStatus, ReviewChange, SessionInfo, SessionMode, SessionWatcher } from '../types';

/** Files listed in the dock; "Review all" always opens every change. */
const MAX_FILES = 5;

export type VolumeKind = 'config' | 'venv' | 'uvCache';
export const VOLUME_KINDS: readonly VolumeKind[] = ['config', 'venv', 'uvCache'];
const VOLUME_LABEL: Record<VolumeKind, string> = { config: 'config', venv: 'venv', uvCache: 'uv cache' };

/** Everything the dock shows. Plain JSON: it is posted to the webview, which renders text only. */
export interface DockState {
  /** Version of the running extension code. */
  version: string;
  theme: 'atrament' | 'vscode';
  terminalIntegrated: boolean;
  /** Set when there is nothing project-specific to show. */
  problem?: { title: string; detail: string; settings: boolean };
  project?: { name: string; path: string; id: string };
  /** The launcher lives inside a sandboxed project folder (rule 6). */
  launcherInProject?: string;
  session?: { mode: SessionMode; auth: string; since?: string; containers: { role: string; name: string }[] };
  /** Web servers in the running session, and the port that the preview shows. */
  web?: WebServers & { previewPort?: number };
  /** Whether the running session reaches every site. Absent when unknown or without a session. */
  internetOpen?: boolean;
  /** All running sessions, the one of this project first. */
  sessions: { id: string; name: string; path?: string; mode: SessionMode; provider: string; image?: string; internet?: boolean; since?: string; agent: string; mine: boolean; canOpen: boolean }[];
  /** The chosen agent. Absent with an older launcher. */
  provider?: { id: string; name: string; inImage: boolean; asks: boolean };
  providers?: { id: string; name: string }[];
  /** Uncommitted changes. Absent without a git repository in the project folder. */
  changes?: { total: number; files: FileChange[] };
  /** Open alerts of the last review (checked or deleted ones are gone). */
  alerts?: {
    when: string;
    kind: 'session' | 'leftover';
    items: {
      change: 'added' | 'changed';
      path: string;
      detail: string;
      reason: string;
      /** What is on disk now. */
      entry: 'file' | 'dir' | 'link' | 'missing';
      canDelete: boolean;
    }[];
  };
  volumes: { kind: VolumeKind; label: string; name: string; removable: boolean }[];
  tokenStored: boolean;
  images: { state: 'ok' | 'missing' | 'unknown'; built: string; missing: string[] };
  /** The domains as the dock lists them, with templates in one line. */
  domainLines?: { name: string; title?: string }[];
  /** Set when the last full update of the images is 7 days old or more. */
  updateDue?: string;
  /** Agent image of this project. Absent when the project status is unknown. */
  agentImage?: {
    selected: string;
    options: (AgentImage & { /** Undefined when wslc gave no image list. */ built?: boolean })[];
    /** Image of the running session of this project, if its launcher reported it. */
    sessionImage?: string;
  };
  domains: { name: string; note: string }[];
  /** Absent with a launcher that does not report Windows Sandbox. */
  features?:string[];
  windowsSandbox?: {
 policy?:string;
    available: boolean; running: boolean; lockHeldBy: string | null; mode: WsbMode; hasLog: boolean;
    /** Mode of the running session of this project; undefined without a session. */
    sessionMode?: WsbMode;
  };
}

/** The review whose alerts the dock shows; the alert actions read it. */
let shownReview: { project: string; review: LastReview; changes: ReviewChange[] } | undefined;

export function getShownReview(): typeof shownReview {
  return shownReview;
}

function hhmm(d: Date | undefined): string | undefined {
  if (!d || isNaN(d.getTime())) return undefined;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** What is at a path now, without following a link. */
export function entryKind(full: string): 'file' | 'dir' | 'link' | 'missing' {
  try {
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) return 'link';
    if (st.isDirectory()) return 'dir';
    return st.isFile() ? 'file' : 'link';
  } catch {
    return 'missing';
  }
}

/** The root .git and its files are never deleted from the dock. */
export function isRootGit(rel: string): boolean {
  const r = rel.replace(/\\/g, '/').toLowerCase();
  return r === '.git' || r.startsWith('.git/');
}

/** Absolute path of a change, or undefined when it points outside the project. */
export function changePath(project: string, rel: string): string | undefined {
  const root = path.resolve(project);
  const full = path.resolve(root, rel);
  return full.toLowerCase().startsWith(root.toLowerCase() + path.sep) ? full : undefined;
}

export function reviewWhen(r: LastReview): string {
  const at = new Date(r.at);
  return isNaN(at.getTime()) ? r.at : at.toLocaleString();
}

function isInside(file: string, folder: string): boolean {
  const f = path.resolve(file).toLowerCase();
  const d = path.resolve(folder).toLowerCase();
  return f === d || f.startsWith(d.endsWith(path.sep) ? d : d + path.sep);
}

export async function listImages(): Promise<Map<string, string> | null> {
  const r = await runWslc(['image', 'list', '--format', 'json']);
  if (r.code !== 0) return null;
  const map = new Map<string, string>();
  for (const line of r.stdout.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const o = JSON.parse(t);
      if (typeof o.Repository === 'string' && typeof o.Tag === 'string' && o.Repository !== '<none>') {
        const m = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.exec(String(o.CreatedAt ?? ''));
        map.set(`${o.Repository}:${o.Tag}`, m ? m[0] : '');
      }
    } catch { /* skip a malformed line */ }
  }
  return map;
}

/** Broker log of a project: %USERPROFILE%\puddibox\state\<id>\wsb-broker.log. The id comes from the launcher. */
export function wsbLogPath(id: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9_.-]{0,60}$/.test(id) || id.includes('..')) return undefined;
  return path.join(dataDir, 'state', id, 'wsb-broker.log');
}

function wsbInfo(ctx: vscode.ExtensionContext, project: string, st: ProjectStatus): DockState['windowsSandbox'] {
  // Optional field from newer launchers; validate every value, the file is ours but stay strict.
  const w = (st as unknown as { windowsSandbox?: Record<string, unknown> }).windowsSandbox;
  if (!w || typeof w !== 'object') return undefined;
  const lock = typeof w.lockHeldBy === 'string' && /^[a-z0-9_.-]{1,60}$/.test(w.lockHeldBy) ? w.lockHeldBy : null;
  const log = wsbLogPath(st.id);
  return {
    policy:st.features?.includes('windowsSandboxAsk')?access(ctx,project):undefined, available: w.wsbAvailable === true, running: w.running === true, lockHeldBy: lock,
    mode: getWsbMode(ctx, project), hasLog: !!log && fs.existsSync(log),
  };
}

/** Images are slow to list (wslc); cache them for a while and refresh on demand. */
let imageCache: { at: number; value: Map<string, string> | null } | undefined;
const IMAGE_TTL_MS = 60_000;

export function invalidateImages(): void {
  imageCache = undefined;
}

export async function buildDockState(ctx: vscode.ExtensionContext, watcher: SessionWatcher, force = false): Promise<DockState> {
  const cfg = vscode.workspace.getConfiguration('puddibox');
  const base: DockState = {
    version: String(ctx.extension.packageJSON.version),
    theme: cfg.get<string>('dock.theme') === 'vscode' ? 'vscode' : 'atrament',
    terminalIntegrated: cfg.get<string>('terminal') === 'integrated',
    sessions: [],
    volumes: [],
    tokenStored: false,
    images: { state: 'unknown', built: '', missing: [] },
    domains: [],
  };
  const running = watcher.sessions.filter((s) => s.running);
  const project = currentProjectPath();
  if (!project) {
    shownReview = undefined;
    base.problem = { title: 'No project folder open', detail: 'Open a local folder to start a sandbox.', settings: false };
    base.sessions = await rows(ctx, running);
    return base;
  }
  const st = await getProjectStatus(project, force);
  if (!st) {
    shownReview = undefined;
    base.problem = {
      title: 'Launcher status failed',
      detail: `${statusError(project) ?? 'unknown error'} (${launcherPath()})`,
      settings: true,
    };
    base.sessions = await rows(ctx, running);
    return base;
  }
  base.features=Array.isArray(st.features)?st.features:[];
  const mine = running.find((s) => s.id === st.id);
  const idle = !mine;
  base.project = { name: sessionName(ctx, st.id, path.basename(project) || project), path: project, id: st.id };
  const folders = new Set<string>([project]);
  for (const s of running) if (s.projectPath) folders.add(s.projectPath);
  base.launcherInProject = [...folders].find((f) => isInside(launcherPath(), f));
  if (mine) {
    const rows: [string, string | undefined][] = [['agent', mine.agentContainer], ['api', mine.apiContainer], ['egress', mine.egressContainer]];
    base.session = {
      mode: mine.mode,
      auth: mine.auth,
      since: hhmm(mine.startedAt),
      containers: rows.filter((r): r is [string, string] => !!r[1]).map(([role, name]) => ({ role, name })),
    };
  }
  if (mine) base.web = { ...(webServers(mine.agentContainer) ?? { open: [], loopback: [] }), previewPort: previewPort(mine.id) };
  if (mine) base.internetOpen = await isInternetOpen(mine);
  base.sessions = await rows(ctx, running, st);

  shownReview = undefined;
  const r = st.lastReview;
  if (r && typeof r.at === 'string') {
    const changes = (Array.isArray(r.changes) ? r.changes : []).filter(isChange);
    shownReview = { project, review: r, changes };
    const open = openAlerts(ctx, project, r);
    if (open.length) {
      base.alerts = {
        when: reviewWhen(r),
        kind: r.kind === 'leftover' ? 'leftover' : 'session',
        items: open.map((c) => {
          const full = changePath(project, c.path);
          const entry = full ? entryKind(full) : 'missing';
          return {
            change: c.change === 'changed' ? 'changed' : 'added',
            path: c.path.replace(/\\/g, '/'),
            detail: typeof c.detail === 'string' ? c.detail.slice(0, 300) : '',
            reason: typeof c.reason === 'string' && c.reason ? c.reason.slice(0, 200) : 'Windows can run or trust this file.',
            entry,
            canDelete: !!full && c.change === 'added' && entry !== 'missing' && !isRootGit(c.path),
          };
        }),
      };
    }
  }

  const changes = await listChanges(project);
  if (changes) base.changes = { total: changes.length, files: changes.slice(0, MAX_FILES) };

  base.volumes = VOLUME_KINDS.map((k) => ({ kind: k, label: VOLUME_LABEL[k], name: st.volumes[k], removable: idle }));
  base.tokenStored = st.tokenStored;
  base.providers = st.providers?.map((p) => ({ id: p.id, name: p.name }));

  if (force || !imageCache || Date.now() - imageCache.at > IMAGE_TTL_MS) imageCache = { at: Date.now(), value: await listImages() };
  const found = imageCache.value;
  const options = listAgentImages();
  const selected = getAgentImage(ctx, project, options);
  const agentRef = imageRef(selected);
  if (st.provider) base.provider = { id: st.provider, name: agentName(st, st.provider), inImage: agentInImage(selected, st.provider), asks: chosenProvider(st)?.asks !== false };
  base.agentImage = {
    selected,
    options: options.map((o) => ({ ...o, built: found ? found.has(imageRef(o.name)) : undefined })),
    sessionImage: mine?.image,
  };
  if (found) {
    const names = [agentRef, st.images.egressProxy, st.images.apiProxy];
    const missing = names.filter((n) => !found.has(n));
    base.images = { state: missing.length ? 'missing' : 'ok', built: found.get(agentRef) ?? '', missing };
  }

  for (const d of getExtraDomains(ctx, project, st.id)) base.domains.push({ name: d, note: 'project' });
  base.domainLines = domainLines(base.domains.map((d) => d.name));
  const updated = lastUpdate();
  if (updated?.due) base.updateDue = updatedText(updated);
  base.windowsSandbox = wsbInfo(ctx, project, st);
  if (base.windowsSandbox && mine) base.windowsSandbox.sessionMode = mine.wsb ?? 'None';
  return base;
}

async function rows(ctx: vscode.ExtensionContext, running: SessionInfo[], st?: ProjectStatus): Promise<DockState['sessions']> {
  const all = await Promise.all(running.map(async (s) => ({
    id: s.id,
    name: sessionName(ctx, s.id, s.projectPath ? path.basename(s.projectPath) : s.id),
    path: s.projectPath,
    mode: s.mode,
    provider: agentName(st, s.provider),
    image: s.image,
    internet: await isInternetOpen(s),
    since: hhmm(s.startedAt),
    agent: s.agentContainer,
    mine: s.id === st?.id,
    canOpen: s.id !== st?.id && isLocalFolder(s.projectPath),
  })));
  return all.sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
}
