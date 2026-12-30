// The folder where wslc keeps images, containers and volumes.

/** Reads and replaces storagePath in the settings file of wslc; every other line stays. */
export function storagePathOf(yaml: string): string | undefined {
  const m = /^[ \t]+storagePath:[ \t]*(.+?)[ \t]*(?:#.*)?$/m.exec(yaml.replace(/\r/g, ''));
  const v = m?.[1].replace(/^'(.*)'$/, (_, s: string) => s.replace(/''/g, "'")).replace(/^"(.*)"$/, '$1').replace(/\\\\/g, '\\');
  return v && v !== 'default' ? v : undefined;
}
export function withStoragePath(yaml: string, dir: string): string | undefined {
  const line = `  storagePath: '${dir.replace(/'/g, "''")}'`;
  for (const re of [/^[ \t]+storagePath:[^\r\n]*/m, /^[ \t]*#[ \t]*storagePath:[^\r\n]*/m, /^session:[ \t]*(?=\r?$)/m]) {
    if (re.test(yaml)) return yaml.replace(re, (old) => (old.startsWith('session:') ? `${old}\n${line}` : line));
  }
  return undefined;
}
