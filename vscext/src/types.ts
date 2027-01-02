import * as vscode from 'vscode';

export type SessionMode = 'normal' | 'bypass' | 'shell';
export type AuthMode = 'token' | 'none';
export type ContainerRole = 'agent' | 'api' | 'egress';

/** Output of `claude-box.ps1 -Path <p> -Status -Json` (schema 1). */
export interface ProjectStatus {
  schema: 1;
  features?: string[]; stateDir?: string; windowsSandbox?: {wsbAvailable?:boolean; running?:boolean};
  project: string;
  id: string;
  containers: { agent: string; apiProxy: string; egressProxy: string };
  network: string;
  volumes: { config: string; venv: string; uvCache: string; /** One per folder; with the feature 'isolated'. */ isolated?: string[] };
  /** Folders that the user added to the isolated ones; with the feature 'isolated'. */
  isolatedExtra?: string[];
  /** What the next session sees of the .env files; with the feature 'envFiles'. */
  envFiles?: 'hidden' | 'shown';
  /** For the chosen agent. */
  tokenStored: boolean;
  /** Id of the chosen agent, and all agents in agent/providers. Absent with an older launcher. */
  provider?: string;
  providers?: Provider[];
  reviewPending: boolean;
  /** Provider web search and fetch for this project; with the feature 'webTools'. */
  webTools?: boolean;
  images: { agent: string; egressProxy: string; apiProxy: string };
  /** Last finished review, from %USERPROFILE%\puddibox\state\<id>.last-review.json. */
  lastReview?: LastReview | null;
}

export interface Provider {
  id: string;
  name: string;
  apiHost: string;
  /** The API reports subscription usage. */
  usage: boolean;
  /** Asks the user before commands, unless started with Bypass. */
  asks?: boolean;
  tokenStored: boolean;
}

export interface ReviewChange {
  change: 'added' | 'removed' | 'changed';
  /** Relative to the project, "/" separated. Written by the launcher, names come from the agent. */
  path: string;
  detail: string;
  /** Why Windows would run it; from newer launchers. */
  reason?: string;
  /** Git lists the file as a change, so a review of the changes shows it too; from newer launchers. */
  inGit?: boolean;
}

export interface LastReview {
  schema: 1;
  /** ISO time (UTC). */
  at: string;
  /** "session": at the end of a session; "leftover": at the start, for a session killed earlier. */
  kind: 'session' | 'leftover';
  exitCode: number;
  /** Files left out, because they are exactly as in the last commit; from newer launchers. */
  committed?: number;
  /** Why the check was not complete; then "no changes" is not known. Can hold text of the agent. */
  incomplete?: string;
  changes: ReviewChange[];
}

/** One line of `wslc container list --format json`, only the fields we use. */
export interface WslcContainer {
  ID: string;
  Names: string;
  Image: string;
  State: string;
  Status: string;
  CreatedAt: string;
  Networks: string;
  Command: string;
  Labels: string;
}

/** One sandbox (agent container plus its proxies), running or not. */
export interface SessionInfo {
  id: string;
  mode: SessionMode;
  auth: AuthMode;
  /** Host path of /workspace, if wslc reports it. Display only, not trusted for decisions. */
  projectPath?: string;
  startedAt?: Date;
  /** Windows Sandbox mode of the session (label puddibox.wsb), if the launcher set it. */
  wsb?: 'None' | 'Headless' | 'Gui';
  /** Id of the agent (label puddibox.provider). */
  provider: string;
  /** Tag of the agent image (label puddibox.image): "local", "web", ... or "custom". */
  image?: string;
  agentContainer: string;
  apiContainer?: string;
  egressContainer?: string;
  running: boolean;
}

/** One container of a session: also of one that ended, when it was not removed. */
export interface SessionPart {
  /** Id of the project. */
  id: string;
  role: ContainerRole;
  /** Id of the container. */
  container: string;
  running: boolean;
  createdAt?: number;
}

export interface SessionWatcher extends vscode.Disposable {
  readonly sessions: readonly SessionInfo[];
  readonly parts: readonly SessionPart[];
  /** When the agent of a project was last seen to end (ms). */
  readonly ended: ReadonlyMap<string, number>;
  readonly onDidChange: vscode.Event<readonly SessionInfo[]>;
  refresh(): Promise<void>;
}

export interface UsageWindow {
  /** Fraction 0..1. */
  utilization: number;
  /** Unix time in seconds. */
  resetsAt: number;
}

export type UsageSource = 'api-proxy' | 'windows-login';

export interface UsageSnapshot {
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
  status?: string;
  /** Unix time in milliseconds when the extension read the value. */
  observedAt: number;
  source: UsageSource;
}
