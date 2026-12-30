import * as fs from 'fs';
import * as path from 'path';
import { dataDir } from './home';
import { imageName } from './recipes';

// What is inside an image. Build-ClaudeSandbox.ps1 asks the finished image (agent/image-info) and
// saves the answer, so this is never a list that somebody has to keep up to date.
export interface Item { name: string; version: string }
export interface Contents {
  os: string;
  agents: Item[];
  display: boolean;
  languages: Item[];
  tools: Item[];
  added: { packages: string[]; programs: string[] };
  /** What every image has. */
  base: { packages: string[]; programs: string[] };
}

export function parseContents(raw: string): Contents | undefined {
  try {
    const o = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (o?.schema !== 1) return undefined;
    const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 100) : '');
    const items = (v: unknown): Item[] =>
      (Array.isArray(v) ? v : []).slice(0, 50).map((i) => ({ name: text(i?.name), version: text(i?.version) })).filter((i) => i.name);
    const names = (v: unknown): string[] => (Array.isArray(v) ? v : []).slice(0, 500).map(text).filter(Boolean);
    return {
      os: text(o.os),
      // Images built before 0.11 report only Claude Code.
      agents: Array.isArray(o.agents) ? items(o.agents.map((a: any) => ({ name: a?.id, version: a?.version }))) : o.claude ? [{ name: 'claude', version: text(o.claude) }] : [],
      display: o.display === true,
      languages: items(o.languages),
      tools: items(o.tools),
      added: { packages: names(o.added?.packages), programs: names(o.added?.programs) },
      base: { packages: names(o.base?.packages), programs: names(o.base?.programs) },
    };
  } catch {
    return undefined;
  }
}

export function readContents(name: string): Contents | undefined {
  if (name !== 'local' && !imageName.test(name)) return undefined;
  const file = path.join(dataDir, 'state', 'images', `${name}.json`);
  try {
    return fs.statSync(file).size > 262144 ? undefined : parseContents(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
