import * as fs from 'fs';
import * as path from 'path';
import { Contents, readContents } from './contents';
import { dataDir } from './home';
import { KITS } from './kits';
import { runWslc } from './wslc';

// Checks package names before a build. The list comes from Debian itself, through the standard
// image, and is kept for a day. Without it (no internet yet) names are "unknown" and the build decides.
export type Verdict =
  | { name: string; status: 'ok' | 'unknown' }
  | { name: string; status: 'included'; text: string }
  | { name: string; status: 'kit'; kit: string; text: string }
  | { name: string; status: 'missing'; similar: string[] };
export interface Hit { name: string; text: string; status: 'ok' | 'included' | 'kit' }

const DAY_MS = 86_400_000;
const file = (): string => path.join(dataDir, 'state', 'images', 'debian-packages.tsv');
// name <tab> description; names that a package only provides follow with "Provided by".
const LIST = `set -e
apt-get update >/dev/null 2>&1
apt-cache dumpavail | awk '
/^Package: /{p=$2}
/^Provides: /{sub(/^Provides: /,""); n=split($0,a,/, */); for(i=1;i<=n;i++){split(a[i],b," "); v[b[1]]=p}}
/^Description(-en)?: /{sub(/^[^ ]+ /,""); if(!(p in s)){s[p]=1; print p "\\t" substr($0,1,120)}}
END{for(x in v) if(!(x in s) && x !~ /^librust-/) print x "\\tProvided by " v[x]}'
echo '#end'`;

let list: Map<string, string> | undefined;
let loading: Promise<void> | undefined;

export function parseList(raw: string): Map<string, string> | undefined {
  const lines = raw.replace(/\r/g, '').trimEnd().split('\n');
  if (lines.pop() !== '#end' || lines.length < 1000) return undefined; // cut off, or not a list
  return new Map(lines.map((l) => { const t = l.indexOf('\t'); return [l.slice(0, t), l.slice(t + 1)] as [string, string]; }));
}

/** Loads the list; an old one is used until the new one is here. */
export function loadPackages(): Promise<void> {
  return (loading ??= (async () => {
    let age = Infinity;
    try {
      age = Date.now() - fs.statSync(file()).mtimeMs;
      list ??= parseList(fs.readFileSync(file(), 'utf8'));
    } catch { /* not there yet */ }
    if (list && age < DAY_MS) return;
    const r = await runWslc(['run', '--rm', '--user', '0', '--entrypoint', 'sh', 'claude-sandbox:local', '-c', LIST], { timeoutMs: 60000, maxBuffer: 64 * 1024 * 1024 });
    const next = r.code === 0 ? parseList(r.stdout) : undefined;
    if (!next) return;
    list = next;
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, r.stdout);
    fs.renameSync(tmp, file());
  })().catch(() => {}).finally(() => { loading = undefined; }));
}

function included(name: string, base: Contents | undefined): string | undefined {
  if (!base) return undefined;
  const item = [...base.languages, ...base.tools].find((i) => i.name.toLowerCase() === name);
  if (!item && !base.base.packages.includes(name) && !base.base.programs.includes(name)) return undefined;
  return `${item ? `${item.name} ${item.version}`.trim() : name} is already in every image`;
}

const kitFor = (name: string) => KITS.find((k) => k.aliases.includes(name));

function similar(name: string, limit = 4): string[] {
  if (!list || name.length < 2) return [];
  const starts: string[] = [], holds: string[] = [];
  for (const p of list.keys()) (p.startsWith(name) ? starts : p.includes(name) ? holds : []).push(p);
  const short = (a: string, b: string): number => a.length - b.length || a.localeCompare(b);
  return [...starts.sort(short), ...holds.sort(short)].slice(0, limit);
}

export function checkPackages(names: string[], base = readContents('local')): Verdict[] {
  return names.map((name): Verdict => {
    const have = included(name, base);
    if (have) return { name, status: 'included', text: have };
    const kit = kitFor(name);
    if (kit) return { name, status: 'kit', kit: kit.id, text: `${name} is the ${kit.name} kit` };
    if (!list) return { name, status: 'unknown' };
    return list.has(name) ? { name, status: 'ok' } : { name, status: 'missing', similar: similar(name) };
  });
}

export function searchPackages(query: string, base = readContents('local')): Hit[] {
  const q = query.toLowerCase().trim();
  if (!q) return [];
  const out: Hit[] = [];
  const have = included(q, base);
  if (have) out.push({ name: q, text: have, status: 'included' });
  const kit = kitFor(q);
  if (kit && !have) out.push({ name: q, text: `${kit.name} kit`, status: 'kit' });
  if (!list) return out;
  const names = q.length < 2 ? [] : similar(q, 7);
  if (names.length < 7 && q.length > 3) {
    for (const [p, d] of list) {
      if (names.length >= 7) break;
      if (d.toLowerCase().includes(q) && !p.startsWith('lib') && !names.includes(p)) names.push(p);
    }
  }
  if (list.has(q) && !names.includes(q)) names.unshift(q);
  for (const p of names) if (p !== q || !out.length) out.push({ name: p, text: list.get(p) ?? '', status: 'ok' });
  return out.slice(0, 7);
}

/** For tests. */
export function setPackages(m: Map<string, string> | undefined): void { list = m; }
