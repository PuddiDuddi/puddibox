import { recipeSummary } from './kits';

export const packageName = /^[a-z0-9]([a-z0-9+.-]{0,98}[a-z0-9+.])?$/;
export const imageName =
  /^(?!(?:local|latest|base|con|prn|aux|nul|com\d|lpt\d)$)(?!.*-tools$)[a-z0-9][a-z0-9-]{0,30}$/;
export const baseRecipe =
  'ARG BASE_IMAGE=claude-sandbox:base\nFROM $' +
  '{BASE_IMAGE}\n# Add Debian tools with apt-get, for example curl or jq.\n';
export type Recipe = { packages: string[]; commands: string };
const end = '# puddibox:end',
  marker = (k: string) => '# puddibox:' + k + ' (edited in VS Code)';
function blocks(r: Recipe) {
  if (
    !Array.isArray(r.packages) ||
    r.packages.length > 500 ||
    r.packages.some((p) => typeof p !== 'string' || !packageName.test(p))
  )
    throw Error('Invalid Debian package name.');
  if (typeof r.commands !== 'string' || r.commands.length > 65536 || /[\0\r]/.test(r.commands))
    throw Error('Invalid commands.');
  const cmds = r.commands.split('\n').filter((l) => l.trim());
  if (cmds.some((l) => /\\\s*$/.test(l) || /<<[-\w'"]/.test(l)))
    throw Error('Use one command per line without continuations or heredocs.');
  // Without any block the file would count as written by hand, so an empty image keeps an empty one.
  const none = !r.packages.length && !cmds.length ? marker('packages') + '\n' + end : '';
  return {
    packages: r.packages.length
      ? [
          marker('packages'),
          'RUN apt-get update \\',
          ' && apt-get install -y --no-install-recommends \\',
          ...r.packages.map((p) => '      ' + p + ' \\'),
          ' && rm -rf /var/lib/apt/lists/*',
          end,
        ].join('\n')
      : none,
    commands: cmds.length ? [marker('commands'), ...cmds.map((l) => 'RUN ' + l), end].join('\n') : '',
  };
}
function inspect(text: string) {
  const parts = text.replace(/\r\n/g, '\n').split('\n');
  const r: Recipe = { packages: [], commands: '' };
  const ranges = new Map<keyof Recipe, [number, number]>();
  for (let i = 0; i < parts.length; i++) {
    if (!/^\s*#\s*puddibox:/.test(parts[i])) continue;
    const key = parts[i] === marker('packages') ? 'packages' : parts[i] === marker('commands') ? 'commands' : null;
    const j = parts.indexOf(end, i + 1);
    if (!key || ranges.has(key) || j < 0 || /\\\s*$/.test(parts[i - 1] || '')) return;
    if (key === 'packages' && j === i + 1) {
      ranges.set(key, [i, j]);
      i = j;
      continue;
    }
    if (key === 'packages') r.packages = parts.slice(i + 3, j - 1).map((l) => l.slice(6, -2));
    else
      r.commands = parts
        .slice(i + 1, j)
        .map((l) => l.slice(4))
        .join('\n');
    if (blocks(r)[key] !== parts.slice(i, j + 1).join('\n')) return;
    ranges.set(key, [i, j]);
    i = j;
  }
  // An earlier version saved an empty image without blocks.
  const plain = parts.filter((l) => l.trim() && !l.startsWith('#')).join('\n');
  if (ranges.size || plain === baseRecipe.split('\n').slice(0, 2).join('\n')) return { parts, r, ranges };
}
export function parseRecipe(text: string) {
  try {
    return inspect(text)?.r;
  } catch {
    return;
  }
}
export function writeRecipe(original: string | undefined, r: Recipe) {
  const b = blocks(r),
    old = original === undefined ? undefined : inspect(original);
  if (original !== undefined && !old) throw Error('Open the Dockerfile to edit this image.');
  const description = recipeSummary(r);
  const parts = old?.parts ?? ['# description: ' + description, baseRecipe.trimEnd()];
  if (old) {
    for (const [key, [i, j]] of [...old.ranges].reverse()) parts.splice(i, j - i + 1, ...(b[key] ? [b[key]] : []));
    // A description that we wrote follows the packages; one that the user wrote stays.
    const at = parts.findIndex((l) => /^#\s*description:/i.test(l));
    const ours = [recipeSummary(old.r), old.r.packages.slice(0, 5).join(', ') || 'Project tools'];
    if (at < 0) parts.unshift('# description: ' + description);
    else if (ours.includes(parts[at].replace(/^#\s*description:/i, '').trim())) parts[at] = '# description: ' + description;
  }
  for (const k of ['packages', 'commands'] as const) if (b[k] && !old?.ranges.has(k)) parts.push('', b[k]);
  return parts.join('\n').replace(/\n?$/, '\n');
}
export function frameList(raw: string) {
  const data = JSON.parse(raw);
  if (
    data?.schema !== 1 ||
    data.supported !== true ||
    typeof data.running !== 'boolean' ||
    !Array.isArray(data.frames)
  )
    return;
  const frames: { name: string; size: number }[] = [];
  for (const f of data.frames.slice(0, 20))
    if (
      typeof f?.name === 'string' &&
      /^\d{13}-[a-z0-9-]{1,40}\.png$/.test(f.name) &&
      Number.isInteger(f.size) &&
      f.size > 0 &&
      f.size <= 4194304
    )
      frames.push({ name: f.name, size: f.size });
  return { running: !!data.running, frames };
}
/** Same limits as add_frame in agent/gui-ctl. A full-page screenshot is often taller than 4096. */
export function validPNG(b: Buffer) {
  if (
    b.length < 33 ||
    b.length > 4194304 ||
    b.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452'
  )
    return false;
  const w = b.readUInt32BE(16),
    h = b.readUInt32BE(20);
  return w > 0 && h > 0 && w <= 16384 && h <= 16384 && w * h <= 16777216;
}
export function question(raw: string, windows: boolean) {
  const data = JSON.parse(raw.replace(/^\uFEFF/, '')),
    q = windows ? data : data?.request;
  if (
    data?.schema !== 1 ||
    !q ||
    typeof q.id !== 'string' ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(q.id) ||
    typeof q.reason !== 'string' ||
    q.reason.length > 200 ||
    typeof q.expiresAt !== 'string' ||
    !(Date.parse(q.expiresAt) > Date.now())
  )
    return;
  const common = { id: String(q.id), reason: String(q.reason), expires: Date.parse(q.expiresAt) };
  if (windows)
    return typeof q.command === 'string' && q.command.length <= 8192
      ? { ...common, command: String(q.command) }
      : undefined;
  if (
    !['waiting', 'started'].includes(q.state) ||
    !Array.isArray(q.packages) ||
    !q.packages.length ||
    q.packages.length > 20 ||
    q.packages.some((p: unknown) => typeof p !== 'string' || !packageName.test(p))
  )
    return;
  return { ...common, packages: q.packages as string[], started: q.state === 'started' };
}
