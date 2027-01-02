// What the user has to decide, in order of urgency. Pure functions over the state of src/dock/data.ts (`s`)
// and the open requests of the agent (`q`). The side bar and the puddibox page both use them.
(function (root) {
  'use strict';
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  /** Steps without which no session can start; the host settings are checked by the launcher itself. */
  const setupLeft = (s) => (s.session ? [] : (s.setup || []).filter((x) => x.done === false && x.id !== 'host'));
  const leftovers = (s) => s.alerts?.items || [];

  /**
   * Level 1: the agent waits. 2: a risk. 3: a decision is open. 4: low priority, never counted and never red.
   * `tab`: the item is handled on that tab instead of beside the queue.
   */
  function todo(s, q = {}) {
    const out = [];
    const add = (level, id, title, about, more) => out.push({ level, id, title, about, ...more });
    if (q.win) add(1, 'win', 'Windows command', q.win.reason || q.win.command, { expires: q.win.expires });
    if (q.site) add(1, 'site', 'Domain access', q.site.domains.join(', '), { expires: q.site.expires });
    const busy = q.busy || q.install?.started;
    if (q.install && !busy) add(1, 'install', 'Package installation', q.install.packages.join(', '), { expires: q.install.expires });
    out.sort((a, b) => (a.expires || Infinity) - (b.expires || Infinity));

    if (s.launcherInProject) add(2, 'launcher', 'Launcher inside a project', s.launcherInProject);
    if (s.internetOpen) add(2, 'internet', 'All public sites are open', 'The allowlist is not in use.');
    if (s.incomplete) add(2, 'incomplete', 'Check not complete', s.incomplete);
    if (q.failure) add(3, 'install', 'Installation failed', 'Package installation');
    const steps = setupLeft(s);
    if (steps.length) add(3, 'setup', 'Setup', plural(steps.length, 'step') + ' left');
    else if (s.project && s.images?.state === 'missing') add(3, 'images', 'Images missing', s.images.missing.join(', '));

    // One item for one review. The findings that no commit can hold are at its end.
    const r = s.review;
    const left = leftovers(s);
    if (r && (r.id || !s.session)) {
      // Changes that no session made are the own work of the user.
      const level = r.id || (s.lastSession && !r.later) ? 3 : 4;
      add(level, 'review', r.id ? 'Commit proposal' : 'Uncommitted changes',
        r.id ? r.title : [plural(r.total, 'file'), left.length ? left.length + ' outside Git' : ''].filter(Boolean).join(', '));
      if (left.length && level === 4) add(2, 'left', 'Changes outside Git', plural(left.length, 'item'));
    } else if (left.length) add(2, 'left', 'Changes outside Git', plural(left.length, 'item'));

    const blocked = s.net?.blocked || [];
    if (blocked.length) add(4, 'blocked', plural(blocked.length, 'blocked domain'), blocked.map((b) => b.domain).join(', '), { tab: 'network' });
    if (busy) add(4, 'install', 'Package installation', 'Installing…');
    if (s.updateDue) add(4, 'update', 'Image updates', s.updateDue, { tab: 'image' });
    if (s.toolsDue) add(4, 'tools', 'Windows tools', s.toolsDue, { tab: 'windows' });
    return out.sort((a, b) => a.level - b.level);
  }
  const urgent = (items) => items.filter((t) => t.level < 4);

  /** What the session does, and how much waits for the user. */
  function status(s, q) {
    const proxies = s.containers?.find((c) => c.mine)?.proxies;
    const needs = urgent(todo(s, q)).length;
    if (s.problem) return { text: s.problem.title, cls: 'danger', needs };
    if (s.session) {
      const mode = { bypass: 'Bypass', shell: 'Shell' }[s.session.mode] || 'Running';
      const text = mode + (s.session.since ? ' since ' + s.session.since : '');
      if (s.internetOpen) return { text: text + ' · all sites open', cls: 'danger', needs };
      return { text, cls: s.session.mode === 'bypass' ? 'warn' : 'ok', needs };
    }
    if (s.starting) return { text: 'Starting…', cls: 'muted', needs };
    if (proxies === 'stopping') return { text: 'Stopping…', cls: 'muted', needs };
    if (proxies === 'left') return { text: 'Proxies still running', cls: 'warn', needs };
    return { text: setupLeft(s).length ? 'Setup required' : 'Not running', cls: 'muted', needs };
  }

  // ---- The review -------------------------------------------------------------------------------

  /** Tests, docs and lock files come last and start folded. */
  const isSide = (f) => /(^|\/)(tests?|docs?|__snapshots__)\/|\.(md|lock|snap)$|-lock\.|\.test\./i.test(f.path);
  const sorted = (files) => [...files].sort((a, b) => Number(isSide(a)) - Number(isSide(b)));
  const inCommit = (r) => sorted(r.files.filter((f) => f.in));
  const outside = (r) => sorted(r.files.filter((f) => !f.in));

  const api = { plural, setupLeft, leftovers, todo, urgent, status, isSide, inCommit, outside };
  if (typeof module !== 'undefined') module.exports = api;
  else root.logic = api;
})(globalThis);
