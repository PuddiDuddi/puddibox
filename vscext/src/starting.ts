// Sessions between the click and the container: one start per project at a time. Two starts in the
// same second can fail in wslc.

/** Longest wait for the container; a start that failed in its own window must not block for long. */
export const START_TIMEOUT_MS = 30_000;

const starting = new Map<string, { agent?: string; timer?: NodeJS.Timeout; done?: () => void }>();

export const isStarting = (project: string): boolean => starting.has(project.toLowerCase());

/** False when a start of this project is already on its way. */
export function beginStart(project: string): boolean {
  if (isStarting(project)) return false;
  starting.set(project.toLowerCase(), {});
  return true;
}

export function endStart(project: string): void {
  const s = starting.get(project.toLowerCase());
  if (!s) return;
  clearTimeout(s.timer);
  starting.delete(project.toLowerCase());
  s.done?.();
}

/** The launcher runs now: ends when the agent container shows up, at the latest after the timeout. */
export function awaitSession(project: string, agent: string | undefined, done: () => void): void {
  const s = starting.get(project.toLowerCase());
  if (!s) return;
  s.agent = agent;
  s.done = done;
  s.timer = setTimeout(() => endStart(project), START_TIMEOUT_MS);
}

/** Agent containers that run now. */
export function sessionsRunning(agents: string[]): void {
  for (const [project, s] of [...starting]) if (s.agent && agents.includes(s.agent)) endStart(project);
}
