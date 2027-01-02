import * as path from 'path';
import * as vscode from 'vscode';
import * as fs from 'fs';
import { AgentImage, getAgentImage, imageRef, listAgentImages } from '../agentImage';
import { getExtraDomains } from '../allowlist';
import { covers } from '../domains';
import { sessionDomains } from '../sessionDomains';
import { HostChecks, hostChecks } from '../hostChecks';
import { Minutes, lastHour, parseProxyLog } from '../proxyLog';
import { Disk, disk } from '../disk';
import { usageNow } from '../usage';
import { ApiLog, parseApiLog } from '../apiLog';
import { isInternetOpen } from '../internet';
import { sessionName } from '../names';
import { isStarting } from '../starting';
import { lastUpdate, updatedText } from '../updates';
import { agentInImage, agentName, chosenProvider } from '../provider';
import { WebServers, previewPort, webServers } from '../preview';
import { changedPaths, gitPath } from '../gitChanges';
import { trackedPaths } from '../gitCommit';
import { Dependencies, dependencies, envFiles } from '../projectOptions';
import { ReviewState, reviewState } from '../review';
import { dataDir, isLocalFolder } from '../home';
import { toolsDue } from '../toolDates';
import { INCOMPLETE, allChanges, markChecked, openAlerts } from '../reviewState';
import { access, WsbMode, getWsbMode } from '../wsbMode';
import { currentProjectPath, getProjectStatus, isApiDomain, launcherPath, statusError } from '../launcher';
import { runWslc } from '../wslc';
import { proxyState } from '../sessions';
import { LastReview, ProjectStatus, ReviewChange, SessionInfo, SessionMode, SessionWatcher } from '../types';

/** Lines of the log that are read; older requests drop out of the counts. */
const LOG_LINES = 2000;
const API_LOG_LINES = 2000;

export type VolumeKind = 'config' | 'venv' | 'uvCache';
export const VOLUME_KINDS: readonly VolumeKind[] = ['config', 'venv', 'uvCache'];

/** Everything the dock shows. Plain JSON: it is posted to the webview, which renders text only. */
export interface DockState {
  /** The puddibox page of this project is on screen, so the side bar is only the session list. */
  wide?: boolean;
  /** The side bar is on screen. */
  sidebar?: boolean;
  /** Everything that differs from the last commit. Absent without changes, or without a git repository in the folder. */
  review?: ReviewState;
  /** What a start still needs; absent while a session runs. Undefined done: could not be checked. */
  setup?: SetupStep[];
  /** The last session of this project that the launcher reviewed. */
  lastSession?: { when: string; flagged: number; leftover: boolean; /** Files that the check left out, because they were committed. */ committed: number };
  /** From the log of the egress proxy of the running session: hosts it denied, and requests per host. */
  net?: { blocked: { domain: string; count: number }[]; requests: [string, number][]; /** Connections per minute of the last hour, per host. */ flow: [string, Minutes][]; /** Bytes sent to each host: in total, and per minute of the last hour. */ sent: [string, number, Minutes][] };
  /** Subscription usage: percent, and when the window ends (ms). A window that ended has no values yet. */
  usage?: { at: number; fiveHour?: { percent: number; resets: number }; sevenDay?: { percent: number; resets: number } };
  /** The disk file of wslc and its drive. */
  disk?: Disk;
  /** Provider web search and fetch for this project. Absent with an older launcher. */
  webTools?: boolean;
  /** Requests of the running session to the API of the agent, from the log of the API proxy. */
  api?: ApiLog;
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
  /** A start was clicked and the container is not there yet. */
  starting?: boolean;
  /** Web servers in the running session, and the port that the preview shows. */
  web?: WebServers & { previewPort?: number };
  /** Whether the running session reaches every site. Absent when unknown or without a session. */
  internetOpen?: boolean;
  /** The agent and its two proxies: of this project, and of every other one where something runs. This project comes first. */
  containers?: { name: string; mine: boolean; agent: boolean; api: boolean; egress: boolean; /** The session has no key, so it needs no API proxy. */ noKey?: boolean; /** The proxies run without the agent. */ proxies?: 'starting' | 'stopping' | 'left' }[];
  /** All running sessions, the one of this project first. */
  sessions: { id: string; name: string; path?: string; mode: SessionMode; provider: string; image?: string; internet?: boolean; since?: string; agent: string; mine: boolean; canOpen: boolean }[];
  /** The chosen agent. Absent with an older launcher. */
  provider?: { id: string; name: string; inImage: boolean; asks: boolean };
  providers?: { id: string; name: string }[];
  /** Open findings of the check after the session that are not in `review`: what Git does not list. */
  alerts?: {
    when: string;
    kind: 'session' | 'leftover';
    items: {
      change: 'added' | 'changed';
      path: string;
      detail: string;
      reason: string;
      /** What is on disk now. */
      entry: 'file' | 'dir' | 'link' | 'missing' | 'odd';
      canDelete: boolean;
    }[];
  };
  /** Why a check was not complete, until the user dismisses it. */
  incomplete?: string;
  volumes: { kind: VolumeKind; name: string; removable: boolean }[];
  /** What the next session sees of the .env files. Absent with an older launcher. */
  envFiles?: 'hidden' | 'shown' | 'saving';
  /** What "Reset dependencies" is about. Absent with an older launcher. */
  dependencies?: Dependencies;
  tokenStored: boolean;
  images: { state: 'ok' | 'missing' | 'unknown'; built: string; missing: string[] };
  /** Set when the last full update of the images is 7 days old or more. */
  updateDue?: string;
  /** Set when the Windows tools from winget were not checked for updates for 30 days. */
  toolsDue?: string;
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

export interface SetupStep { id: 'wslc' | 'host' | 'git' | 'images' | 'key'; done?: boolean; missing?: string[] }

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

/** Explorer and VS Code stop at this length. */
const MAX_PATH = 248;
/**
 * False for a path that Windows programs read as another one or not at all: a part that ends in a dot or a
 * space ("a.exe." means "a.exe"), a device name, a stream, or a very long path. It is shown, never opened or deleted.
 */
export function isPlainPath(project: string, rel: string): boolean {
  return path.resolve(project).length + 1 + rel.length <= MAX_PATH
    && !slashes(rel).split('/').some((x) => x !== '.' && (/[. ]$|[:*?"<>|\x00-\x1f]/.test(x) || /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3]) *(\.|$)/i.test(x)));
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

/**
 * The open findings of the last check that no commit can hold. A file that Git lists is in the review of the
 * changes, so it is not shown twice. One that Git listed and that is now in the index without a change was
 * committed by the user: the launcher sets inGit only when the agent could not write .git.
 */
export async function outsideGit(ctx: vscode.ExtensionContext, project: string, r: LastReview): Promise<ReviewChange[]> {
  // A file that is gone cannot run. It is listed again if it comes back.
  const open = openAlerts(ctx, project, r).filter((c) => {
    const full = changePath(project, c.path);
    return c.path === INCOMPLETE || !full || !isPlainPath(project, c.path) || entryKind(full) !== 'missing';
  });
  const listed = open.length ? await changedPaths(project) : undefined;
  if (!listed) return open;
  const inReview = new Set(listed.map((f) => f.path));
  const rest = open.filter((c) => !inReview.has(slashes(c.path)) || !isPlainPath(project, c.path));
  // A submodule is in the index too, but a commit does not hold what changed in it.
  const isDir = (c: ReviewChange): boolean => { const full = changePath(project, c.path); return !!full && entryKind(full) === 'dir'; };
  const maybe = rest.filter((c) => c.inGit === true && !isDir(c)).map((c) => slashes(c.path));
  const git = maybe.length ? await gitPath() : undefined;
  if (!git) return rest;
  const done = new Set(await trackedPaths(git, project, maybe).catch(() => []));
  const committed = rest.filter((c) => c.inGit === true && !isDir(c) && done.has(slashes(c.path)));
  if (!committed.length) return rest;
  await markChecked(ctx, project, r.at, committed.map((c) => c.path));
  return rest.filter((c) => !committed.includes(c));
}
const slashes = (p: string): string => p.replace(/\\/g, '/');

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

let hostCache: { at: number; value: HostChecks } | undefined;
const HOST_TTL_MS = 60_000;

async function host(force: boolean): Promise<HostChecks> {
  if (force || !hostCache || Date.now() - hostCache.at > HOST_TTL_MS) hostCache = { at: Date.now(), value: await hostChecks(await gitPath()) };
  return hostCache.value;
}

const logCache = new Map<string, { at: number; text: string }>();

/** The end of the log of a container, at most 4 s old. */
async function logText(container: string, lines: number): Promise<string> {
  const now = Date.now();
  for (const [name, c] of logCache) if (now - c.at > 4000) logCache.delete(name);
  let text = logCache.get(container)?.text;
  if (text === undefined) {
    // The agent chooses the addresses, so lines can be long.
    const r = await runWslc(['container', 'logs', '-n', String(lines), container], { maxBuffer: 32 * 1024 * 1024 });
    text = r.code === 0 ? `${r.stdout}\n${r.stderr}` : '';
    logCache.set(container, { at: Date.now(), text });
  }
  return text;
}

/** Blocked hosts and request counts of the running session. */
async function network(egress: string, domains: string[], open: boolean): Promise<DockState['net']> {
  const log = parseProxyLog(await logText(egress, LOG_LINES));
  const blocked = open ? [] : [...log.denied]
    .filter(([d]) => !covers(domains, d) && !isApiDomain(d))
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));
  const now = Date.now();
  const flow = [...log.flow].map(([host, m]): [string, Minutes] => [host, lastHour(m, now)]).filter(([, m]) => m.length);
  const sent = [...log.sent].map(([host, m]): [string, number, Minutes] => [host, [...m.values()].reduce((a, b) => a + b, 0), lastHour(m, now)]);
  return { blocked, requests: [...log.allowed], flow, sent };
}

function usage(): DockState['usage'] {
  const u = usageNow();
  if (!u) return undefined;
  const part = (w: { utilization: number; resetsAt: number } | undefined) =>
    w && w.resetsAt * 1000 > Date.now() ? { percent: Math.round(Math.min(Math.max(w.utilization, 0), 1) * 100), resets: w.resetsAt * 1000 } : undefined;
  return { at: u.observedAt, fiveHour: part(u.fiveHour), sevenDay: part(u.sevenDay) };
}

/** Git checks the project folder itself; the launcher refuses a project without its own .git folder. */
function hasGit(project: string): boolean {
  try { return fs.lstatSync(path.join(project, '.git')).isDirectory(); } catch { return false; }
}

async function setupSteps(project: string, st: ProjectStatus, images: DockState['images'], wslc: boolean, force: boolean): Promise<SetupStep[]> {
  const h = await host(force);
  const checks = [h.safeBare, h.noCwdExe, h.loopback];
  const missing = [
    h.safeBare === false ? 'safeBare' : '',
    h.noCwdExe === false ? 'noCwdExe' : '',
    h.loopback === false ? 'loopback' : '',
  ].filter(Boolean);
  return [
    { id: 'wslc', done: wslc },
    { id: 'host', done: missing.length ? false : checks.every((x) => x === true) ? true : undefined, missing },
    { id: 'git', done: hasGit(project) },
    { id: 'images', done: images.state === 'unknown' ? undefined : images.state === 'ok' },
    { id: 'key', done: st.tokenStored },
  ];
}

/** What the check after the last session found, as the dock shows it. */
export async function lastCheck(ctx: vscode.ExtensionContext, project: string, r: LastReview): Promise<Pick<DockState, 'lastSession' | 'alerts' | 'incomplete'>> {
  const out: Pick<DockState, 'lastSession' | 'alerts' | 'incomplete'> = {};
  const changes = allChanges(ctx, project, r);
  const all = await outsideGit(ctx, project, r);
  const open = all.filter((c) => c.path !== INCOMPLETE);
  out.incomplete = all.find((c) => c.path === INCOMPLETE)?.detail;
  out.lastSession = { when: reviewWhen(r), flagged: open.length, leftover: r.kind === 'leftover', committed: typeof r.committed === 'number' ? r.committed : 0 };
  shownReview = { project, review: r, changes };
  if (open.length) {
    out.alerts = {
      when: reviewWhen(r),
      kind: r.kind === 'leftover' ? 'leftover' : 'session',
      items: open.map((c) => {
        const full = changePath(project, c.path);
        const entry = full ? (isPlainPath(project, c.path) ? entryKind(full) : 'odd') : slashes(c.path) === '.' ? 'dir' : 'missing';
        return {
          change: c.change === 'changed' ? 'changed' : 'added',
          path: slashes(c.path),
          detail: typeof c.detail === 'string' ? c.detail.slice(0, 300) : '',
          reason: typeof c.reason === 'string' && c.reason ? c.reason.slice(0, 200) : 'Windows can run or trust this file.',
          entry,
          canDelete: !!full && c.change === 'added' && entry !== 'missing' && entry !== 'odd' && !isRootGit(c.path),
        };
      }),
    };
  }
  return out;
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
  if (idle) base.starting = isStarting(project);
  base.project = { name: sessionName(ctx, st.id, path.basename(project) || project), path: project, id: st.id };
  const folders = new Set<string>([project]);
  for (const s of running) if (s.projectPath) folders.add(s.projectPath);
  base.launcherInProject = [...folders].find((f) => isInside(launcherPath(), f));
  base.containers = [...new Set([st.id, ...watcher.parts.filter((p) => p.running).map((p) => p.id)])].map((id) => {
    const up = (role: string) => watcher.parts.some((p) => p.id === id && p.role === role && p.running), s = running.find((x) => x.id === id);
    // Proxies do not know their folder; the id is its name and a hash.
    const name = id === st.id ? base.project!.name : sessionName(ctx, id, s?.projectPath ? path.basename(s.projectPath) : id.replace(/-[0-9a-f]{8}$/, ''));
    return { name, mine: id === st.id, agent: up('agent'), api: up('api'), egress: up('egress'), noKey: s?.auth === 'none' || undefined, proxies: proxyState(watcher.parts, id, watcher.ended.get(id)) };
  }).sort((a, b) => Number(b.mine) - Number(a.mine) || Number(b.proxies === 'left') - Number(a.proxies === 'left') || a.name.localeCompare(b.name));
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
  if (r && typeof r.at === 'string') Object.assign(base, await lastCheck(ctx, project, r));

  base.review = await reviewState(project, r?.at);

  base.volumes = VOLUME_KINDS.map((k) => ({ kind: k, name: st.volumes[k], removable: idle }));
  base.envFiles = envFiles(st);
  base.dependencies = dependencies(st, !idle);
  base.tokenStored = st.tokenStored;
  base.usage = usage();
  base.disk = await disk(force);
  if (base.features?.includes('webTools')) base.webTools = st.webTools === true;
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
  if (mine) for (const d of sessionDomains(mine)) if (!base.domains.some((x) => x.name === d)) base.domains.push({ name: d, note: 'session' });
  const updated = lastUpdate();
  if (updated?.due) base.updateDue = updatedText(updated);
  base.toolsDue = toolsDue(st.features);
  const [net, api] = await Promise.all([
    mine?.egressContainer ? network(mine.egressContainer, base.domains.map((d) => d.name), base.internetOpen === true) : undefined,
    mine?.apiContainer ? logText(mine.apiContainer, API_LOG_LINES).then(parseApiLog) : undefined,
  ]);
  if (net) base.net = net;
  if (api) base.api = api;
  if (!mine) base.setup = await setupSteps(project, st, base.images, !!found, force);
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
