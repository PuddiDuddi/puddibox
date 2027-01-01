import * as fs from 'fs';
import * as path from 'path';
import { runWslc } from './wslc';
import { storagePathOf } from './wslcStorage';

// The disk file in which wslc keeps images, containers and volumes, and the drive that holds it.

export interface Disk {
  /** Bytes: the disk file, and the size and the free space of its drive. */
  used: number;
  size: number;
  free: number;
}

export async function wslcFile(): Promise<string | undefined> {
  const r = await runWslc(['info']);
  const f = /^\s*Settings file:\s*(.+?)\s*$/m.exec(r.stdout)?.[1];
  return f && path.isAbsolute(f) ? f : undefined;
}

export function vhdSize(base: string): number {
  const dir = path.join(base, 'wslc', 'sessions');
  let n = 0;
  try {
    for (const s of fs.readdirSync(dir)) {
      try { n += fs.statSync(path.join(dir, s, 'storage.vhdx')).size; } catch { /* no disk in this one */ }
    }
  } catch { /* nothing there yet */ }
  return n;
}

export async function readDisk(base: string): Promise<Disk | undefined> {
  const used = vhdSize(base);
  if (!used) return undefined;
  try {
    const d = await fs.promises.statfs(base);
    return { used, size: d.blocks * d.bsize, free: d.bavail * d.bsize };
  } catch { return undefined; }
}

const TTL_MS = 60_000;
let cache: { at: number; value: Promise<Disk | undefined> } | undefined;

/** At most a minute old: the page asks every few seconds. */
export function disk(force = false): Promise<Disk | undefined> {
  if (force || !cache || Date.now() - cache.at > TTL_MS) {
    const value = (async () => {
      const file = await wslcFile();
      const base = file && (storagePathOf(await fs.promises.readFile(file, 'utf8')) ?? process.env.LOCALAPPDATA);
      return base ? readDisk(base) : undefined;
    })().catch(() => undefined);
    cache = { at: Date.now(), value };
  }
  return cache.value;
}
