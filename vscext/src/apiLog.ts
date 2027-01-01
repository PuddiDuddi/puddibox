// The request log of the API proxy: one line "api-proxy: request {json}" per request, never any text
// of the conversation. The agent chooses the model name and causes the errors, so each value is checked.

import { Minutes, addMinute, lastHour } from './proxyLog';

const LINE = /^api-proxy: request (\{.*\})$/;
const PATH = /^(\/[a-z0-9_-]+){1,6}$/;
const MODEL = /^[0-9A-Za-z][0-9A-Za-z._:/@[\]-]{0,79}$/;
const TOOL = /^[\w.-]{1,40}$/;
const MAX_ROWS = 100;

export interface ApiRequest {
  /** Start, in ms since 1970. */
  at: number;
  /** Duration in ms. */
  ms: number;
  path: string;
  model?: string;
  status?: number;
  /** False: the proxy refused it, and the provider never saw it. */
  sent: boolean;
  error?: string;
  /** All input tokens; `cached` is the part of them that came from the cache. */
  in?: number;
  cached?: number;
  out?: number;
  /** Provider tools that the proxy took out of the request. */
  removed?: string[];
}

export interface ApiLog {
  /** Of the whole session, also when old lines are gone. */
  sum: { n: number; in: number; cached: number; out: number };
  /** Newest first. */
  rows: ApiRequest[];
  /** Input and output tokens per minute of the last hour. */
  tokens: Minutes;
}

const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const match = (v: unknown, re: RegExp): string | undefined => (typeof v === 'string' && re.test(v) ? v : undefined);

function parseLine(text: string): { row: ApiRequest; sum: ApiLog['sum'] } | undefined {
  let o: Record<string, unknown>;
  try { o = JSON.parse(text) as Record<string, unknown>; } catch { return undefined; }
  const s = o.sum as Record<string, unknown> | undefined;
  const t = count(o.t), ms = count(o.ms), n = count(s?.n);
  if (t === undefined || t > 2 ** 33 || ms === undefined || n === undefined) return undefined;
  const row: ApiRequest = { at: t * 1000, ms, path: match(o.path, PATH) ?? 'other', sent: o.sent === true };
  const status = count(o.status);
  if (status !== undefined && status >= 100 && status <= 599) row.status = status;
  row.model = match(o.model, MODEL);
  // Only visible ASCII: no control characters and none that change the direction of the text.
  if (typeof o.error === 'string') row.error = o.error.replace(/[^\x20-\x7e]+/g, ' ').slice(0, 200);
  for (const k of ['in', 'cached', 'out'] as const) row[k] = count(o[k]);
  if (Array.isArray(o.removed)) row.removed = o.removed.filter((x): x is string => match(x, TOOL) !== undefined).slice(0, 8);
  return { row, sum: { n, in: count(s?.in) ?? 0, cached: count(s?.cached) ?? 0, out: count(s?.out) ?? 0 } };
}

export function parseApiLog(text: string, now = Date.now()): ApiLog {
  const log: ApiLog = { sum: { n: 0, in: 0, cached: 0, out: 0 }, rows: [], tokens: [] };
  const tokens = new Map<number, number>();
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = LINE.exec(lines[i]);
    const p = m && parseLine(m[1]);
    if (!p) continue;
    if (!log.rows.length) log.sum = p.sum;
    if (log.rows.length < MAX_ROWS) log.rows.push(p.row);
    const n = (p.row.in ?? 0) + (p.row.out ?? 0);
    if (n) addMinute(tokens, Math.floor(p.row.at / 60000), n);
  }
  log.tokens = lastHour(tokens, now);
  return log;
}
