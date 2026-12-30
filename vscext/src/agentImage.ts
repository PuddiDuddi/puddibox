import { imageName } from './recipes';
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
const NAME_RE = imageName;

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
  const out: AgentImage[] = [{ name: STANDARD_IMAGE, description: 'git, a virtual display and common tools, no programming language. Create an image to add one.' }];
  const dir = imagesDir();
  let names: string[];
  try {
    if (!externalImages()) return out;
    names = fs.readdirSync(dir).filter((n) => NAME_RE.test(n)).sort();
  } catch {
    return out; // launcher without extra images
  }
  for (const name of names) {
    try {
      const file=dockerfile(name)
      const st=fs.lstatSync(file)
      if(!st.isFile()||st.size>1048576||fs.lstatSync(path.dirname(file)).isSymbolicLink()) continue
      const text=fs.readFileSync(file,'utf8')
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

export function imagesDir(): string {
  return path.join(path.dirname(launcherPath()), 'agent', 'images');
}

export function externalImages():boolean{
 const dir=imagesDir()
 if(!path.isAbsolute(dir))return false
 for(const part of [path.dirname(launcherPath()),path.dirname(dir),dir]){
 if(fs.existsSync(part)&&fs.lstatSync(part).isSymbolicLink())return false
 }
 return !(vscode.workspace.workspaceFolders??[]).some(f=>{
 if(f.uri.scheme!=='file')return false
 const rel=path.relative(f.uri.fsPath,dir)
 return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)
 })
}

export function dockerfile(name: string): string {
  return path.join(imagesDir(), name, 'Dockerfile');
}

/** Name of the extra image whose Dockerfile this is, if any. */
export function imageOfFile(file: string): string | undefined {
  const name = path.basename(path.dirname(file));
  return NAME_RE.test(name) && path.resolve(file).toLowerCase() === path.resolve(dockerfile(name)).toLowerCase() ? name : undefined;
}

export async function editAgentImage(name: string): Promise<void> {
  if (!listAgentImages().some(i=>i.name===name)||!NAME_RE.test(name)) return;
  await vscode.window.showTextDocument(vscode.Uri.file(dockerfile(name)), { preview: false });
}

export async function setAgentImage(ctx: vscode.ExtensionContext, projectPath: string, name: string): Promise<void> {
  const all = { ...ctx.globalState.get<Record<string, string>>(KEY, {}) };
  if (name === STANDARD_IMAGE) delete all[projectPath.toLowerCase()];
  else all[projectPath.toLowerCase()] = name;
  await ctx.globalState.update(KEY, all);
}
