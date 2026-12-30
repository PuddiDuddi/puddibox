/** Same rule as the egress proxy: a host name or ".suffix", no IP, no port, no scheme. */
export const DOMAIN_RE = /^\.?(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Whether an allowlist entry opens this host: the same name, or a ".suffix" above it. */
export const covers = (list: readonly string[], host: string): boolean =>
  list.some((x) => x === host || (x.startsWith('.') && `.${host}`.endsWith(x)));
