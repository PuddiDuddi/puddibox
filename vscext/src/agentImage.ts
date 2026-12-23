import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { launcherPath } from './launcher';

// Agent image per project, kept in the extension's globalState (not in the project, which the
// agent can write). The launcher gets it as -Image, the build script as -Images.
const KEY = 'puddibox.agentImage';

/** Tag of the standard image, claude-sandbox:local. */
export const STANDARD_IMAGE = 'local';

/** Same rule as Build-ClaudeSandbox.ps1. */
const NAME_RE = /^(?!(?:local|latest|base)$)(?!.*-tools$)[a-z0-9][a-z0-9-]{0,30}$/;

export interface AgentImage {
  /** Image tag: "local", or the folder name in agent/images. */
  name: string;
  description: string;
}

export function imageRef(name: string): string {
  return `claude-sandbox:${name}`;
}

/** The standard image, then every agent/images/<name>/Dockerfile next to the launcher. */
export function listAgentImages(): AgentImage[] {
  const out: AgentImage[] = [{ name: STANDARD_IMAGE, description: 'Python, uv, git' }];
  const dir = imagesDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => NAME_RE.test(n)).sort();
  } catch {
    return out; // launcher without extra images
  }
  for (const name of names) {
    try {
      const text = fs.readFileSync(path.join(dir, name, 'Dockerfile'), 'utf8');
      const m = /^#[ \t]*description:[ \t]*(.+)$/im.exec(text);
      out.push({ name, description: m ? m[1].trim().slice(0, 200) : '' });
    } catch { /* no Dockerfile in this folder */ }
  }
  return out;
}

/** The chosen image; the standard one if nothing is chosen or its folder is gone. */
export function getAgentImage(ctx: vscode.ExtensionContext, projectPath: string, images = listAgentImages()): string {
  const v = ctx.globalState.get<Record<string, string>>(KEY, {})[projectPath.toLowerCase()];
  return v && images.some((i) => i.name === v) ? v : STANDARD_IMAGE;
}

function imagesDir(): string {
  return path.join(path.dirname(launcherPath()), 'agent', 'images');
}

function dockerfile(name: string): string {
  return path.join(imagesDir(), name, 'Dockerfile');
}

/** Name of the extra image whose Dockerfile this is, if any. */
export function imageOfFile(file: string): string | undefined {
  const name = path.basename(path.dirname(file));
  return NAME_RE.test(name) && path.resolve(file).toLowerCase() === path.resolve(dockerfile(name)).toLowerCase() ? name : undefined;
}

export async function editAgentImage(name: string): Promise<void> {
  if (!NAME_RE.test(name)) return;
  await vscode.window.showTextDocument(vscode.Uri.file(dockerfile(name)), { preview: false });
}

const TEMPLATE = `# description: describe the image here, the dock shows this line
#
# Tools added to the standard image. Remove the parts you do not need, save, then rebuild.
# No USER or ENTRYPOINT here: Claude Code and the sandbox checks are added after this file.
ARG BASE_IMAGE=claude-sandbox:base
FROM \${BASE_IMAGE}

# Debian packages, one per line.
RUN apt-get update \\
 && apt-get install -y --no-install-recommends \\
      file \\
 && rm -rf /var/lib/apt/lists/*

# Python packages for the default python3 (the project .venv does not see them).
# RUN uv pip install --system --break-system-packages --no-cache --compile-bytecode \\
#       requests \\
#  && chmod -R a+rX /opt/uv-python
`;

/** Asks for a name, creates agent/images/<name>/Dockerfile and opens it. Returns the name. */
export async function newAgentImage(): Promise<string | undefined> {
  const name = await vscode.window.showInputBox({
    title: 'New agent image',
    prompt: 'Name: a-z, 0-9 and "-". The Dockerfile opens next.',
    validateInput: (v) => {
      if (!NAME_RE.test(v)) return 'Use a-z, 0-9 and "-", at most 31 characters. Not local, latest, base or *-tools.';
      return fs.existsSync(path.join(imagesDir(), v)) ? 'This image already exists.' : undefined;
    },
  });
  if (!name) return undefined;
  fs.mkdirSync(path.dirname(dockerfile(name)), { recursive: true });
  fs.writeFileSync(dockerfile(name), TEMPLATE, { flag: 'wx' });
  await editAgentImage(name);
  return name;
}

export async function setAgentImage(ctx: vscode.ExtensionContext, projectPath: string, name: string): Promise<void> {
  const all = { ...ctx.globalState.get<Record<string, string>>(KEY, {}) };
  if (name === STANDARD_IMAGE) delete all[projectPath.toLowerCase()];
  else all[projectPath.toLowerCase()] = name;
  await ctx.globalState.update(KEY, all);
}
