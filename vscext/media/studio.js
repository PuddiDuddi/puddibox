// The puddibox page. Left: one entry per page with its state, see status.js. Middle: the page. Right: the queue,
// which can be folded. Session is in session.js, Changes and the queue are in queue.js, the rest is here and
// comes from studio.ts. Text from outside is set with textContent only.
const api = acquireVsCodeApi(),
  root = document.querySelector('#studio');
const send = (action, arg) => api.postMessage({ action, arg });
const win = (kind, arg) => api.postMessage({ action: 'win', kind, arg });
const setting = (kind, arg) => api.postMessage({ action: 'settings', kind, arg });
/** An action of the side bar, such as 'start' or 'setWsbMode'. */
const act = (action, arg) => api.postMessage({ dock: { type: 'action', action, arg } });
function h(tag, ...parts) {
  const [type, ...classes] = tag.split('.'),
    el = document.createElement(type || 'div');
  el.className = classes.filter(Boolean).join(' ');
  for (const x of parts.flat(3))
    if (x != null && x !== false && x !== '') el.append(x instanceof Node ? x : document.createTextNode(String(x)));
  return el;
}
const btn = (label, fn, cls = '', disabled = false) => {
  const b = h('button' + (cls ? '.' + cls.split(' ').join('.') : ''), label);
  b.type = 'button';
  b.disabled = disabled;
  b.onclick = fn;
  return b;
};
const space = () => h('i.grow'),
  row = (...a) => h('div.row', ...a),
  hint = (t) => h('p.hint', t);
const { block, tail, title: titleRow, ends, plural } = pb;
const { selectOf } = pbSettings;
pbSettings.send = setting;
pbStorage.send = setting;
const few = (list) => (list.length > 6 ? list.slice(0, 5).join(', ') + ' and ' + (list.length - 5) + ' more' : list.join(', '));
/** Redraws the chips of a long field without a jump: at the end after adding, else where the user was. */
function redraw(field, input, items) {
  const top = field.scrollTop,
    grew = field.children.length && items.length + 1 > field.children.length;
  field.replaceChildren(...items, input);
  field.scrollTop = grew ? field.scrollHeight : top;
}
const label = (n) => (n === 'local' ? 'Standard' : n);
let s,
  page = 'session',
  /** The queue is folded. */
  shut = false,
  /** What the network page shows: the domains or the API requests; the minute chosen in its graph. */
  netView = 'domains',
  chosenMinute,
  prefs,
  net,
  verdicts = {},
  said = '',
  onChecked,
  onFound,
  findTimer,
  domainDraft = '',
  savingDomains = false,
  maxed = false,
  build,
  dates = {},
  dirty = false;
let tools = [],
  files = [],
  updates = [],
  enabled = false,
  missing = false,
  query = '',
  results = [],
  info,
  waiting = '',
  progress = '',
  received = false,
  checkedAt,
  checking = false;

const railBox = h('nav.rail'),
  bodyBox = h('main.page'),
  queueBox = h('aside.queue');
root.replaceChildren(railBox, bodyBox, queueBox);
pb.root = root;

const PAGES = { session: 'Session', changes: 'Changes', screen: 'Screen', network: 'Network', image: 'Image', storage: 'Storage', settings: 'Settings' };
/** The normal line of a page: a colour and a few words. */
const LINES = {
  session: (v) => {
    const st = logic.status(v, {});
    return [{ ok: 'ok', warn: 'wait', danger: 'need' }[v.internetOpen ? 'ok' : st.cls] || 'off', st.text.replace(' · all sites open', '')];
  },
  changes: (v) => {
    const r = v.review, left = logic.leftovers(v).length;
    if (v.incomplete) return ['need', 'Check not complete'];
    if (left) return ['need', left + ' outside Git'];
    return r?.id ? ['wait', plural(r.chosen, 'file') + ' to review'] : r ? ['off', plural(r.total, 'file')] : ['off', 'None'];
  },
  screen: (v) => {
    const { live, shots } = pb.screens(), port = v.web?.open[0];
    return port ? ['ok', 'localhost:' + port] : live ? ['ok', 'Live view ready'] : ['off', shots.length ? plural(shots.length, 'screenshot') : 'No screenshots'];
  },
  network: (v) => (v.internetOpen ? ['need', 'All sites open'] : ['off', v.domains.length + ' open' + (v.net?.blocked.length ? ', ' + v.net.blocked.length + ' blocked' : '')]),
  image: (v) => (v.images?.state === 'missing' ? ['need', 'Not built'] : v.updateDue ? ['wait', 'Updates available'] : ['off', v.agentImage ? label(v.agentImage.selected) : 'Unknown']),
  storage: (v) => (!v.disk ? ['off', 'Volumes and files'] : v.disk.free < 10 * 1073741824 ? ['wait', pbStorage.size(v.disk.free) + ' free'] : ['off', pbStorage.size(v.disk.used) + ' used']),
  settings: (v) => (v.tokenStored ? ['off', 'Key stored'] : ['need', 'No key']),
};
/** The full text of a result: a long error, or the output of a build. */
let output;
function showOutput(name, text) {
  output?.box.remove();
  const pre = h('pre', text()), d = h('dialog.output', h('div.block', h('b', name), pre, ends(btn('Close', () => d.remove(), 'primary'))));
  output = { box: d, fresh: () => pre.replaceChildren(text()) };
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  pre.scrollTop = pre.scrollHeight;
}
function railEntry(key, v) {
  const e = pbStatus.entry(key), [cls, text] = e ? [e.s, pbStatus.text(e)] : v && !v.problem && v.project ? LINES[key](v) : ['off', key === 'session' && v?.problem ? v.problem.title : ''];
  const line = h('span', text);
  if (e) line.dataset.job = e.n;
  const does = e?.undo ? btn('Undo', e.undo, 'link') : e?.cancel ? btn('Cancel', e.cancel, 'quiet') : e?.output ? btn('Details', () => { if (e.s === 'fail') pbStatus.seen(e); showOutput(e.text, e.output); }, 'link') : e?.s === 'fail' ? btn('×', () => pbStatus.seen(e), 'quiet') : key === 'session' ? sessionButton(v) : '';
  if (e?.s === 'fail' && !e.output) does.setAttribute('aria-label', 'Close');
  const open = btn('', () => go(key), 'to');
  open.setAttribute('aria-label', PAGES[key] + ', ' + text);
  if (page === key) open.setAttribute('aria-current', 'page');
  const state = h('span.s.' + cls, h('i'), line);
  state.title = text;
  const box = h('div.ar' + (page === key ? '.on' : ''), open, h('div.tx', h('b.cut', PAGES[key]), state), does ? h('span.x', does) : '');
  box.dataset.page = key;
  return box;
}
function sessionButton(v) {
  if (!v?.project || v.starting) return '';
  const on = !!v.session;
  if (!on && logic.setupLeft(v).length) return '';
  const b = btn(on ? '■' : '▶', () => (on ? act('stop') : startSession()), on ? 'quiet' : '');
  b.title = on ? 'Stop session' : 'Start session';
  b.setAttribute('aria-label', b.title);
  return b;
}
const startSession = () => act(pb.bypass && pbQueue.state?.provider?.asks !== false ? 'startBypass' : 'start');
function renderRail() {
  const v = pbQueue.state, active = document.activeElement, at = railBox.contains(active) ? active.closest('.ar')?.dataset.page : undefined, was = active?.className;
  railBox.replaceChildren(...Object.keys(PAGES).map((k) => railEntry(k, v)), h('i.grow'), btn([h('span', 'Search'), h('span', 'Ctrl+K')], openSearch, 'quiet find'));
  if (at) [...railBox.querySelectorAll('[data-page="' + at + '"] button')].find((b) => b.className === was)?.focus({ preventScroll: true });
}
pbStatus.changed = () => {
  renderRail();
  output?.fresh();
  // Switches that wait for an answer are drawn again with it.
  if (page === 'session' || page === 'network') softBody();
};
pbStatus.tick(root);
function renderQueue() {
  const n = pbQueue.needs(), badge = h('span.badge' + (n ? '' : '.zero'), String(n)), place = queueBox.querySelector('[data-col]')?.scrollTop || 0;
  const active = document.activeElement, keep = queueBox.contains(active) ? [...queueBox.querySelectorAll('button')].indexOf(active) : -1, label_ = active?.textContent;
  queueBox.classList.toggle('shut', shut);
  const fold = btn(shut ? [badge, h('em', 'Queue')] : '»', () => foldQueue(!shut), shut ? 'fold-all' : 'quiet');
  fold.title = shut ? 'Show the queue' : 'Hide the queue';
  fold.setAttribute('aria-label', fold.title);
  const list = h('div.ql', shut ? '' : pbQueue.panel());
  list.dataset.col = 'queue';
  queueBox.replaceChildren(...(shut ? [fold] : [pb.grip('queue', 'Width of the queue'), h('div.qh', h('b', 'Queue'), badge, space(), fold), list]));
  list.scrollTop = place;
  const again = keep >= 0 && queueBox.querySelectorAll('button')[keep];
  if (again && again.textContent === label_) again.focus({ preventScroll: true });
}
function foldQueue(on) {
  shut = on;
  send('layout', { name: 'shut', px: on ? 1 : 0 });
  renderQueue();
}
pbQueue.open = () => {
  if (shut) foldQueue(false);
  queueBox.querySelector('button')?.focus();
};
pbQueue.shown = () => page;

/** The top of a page: its name, and what can be done with all of it. */
const header = (name, about, ...actions) => {
  const t = h('h1.cut', name);
  t.title = name;
  return h('header.hd', t, about ? h('span.muted.cut', about) : '', space(), actions);
};
const area = (...kids) => {
  const a = h('div.in', ...kids);
  a.dataset.col = 'page';
  return a;
};
/** One line of a list: what it is on the left, its controls on the right. */
function line(name, about, ...controls) {
  const t = h('span.cut', name), r = h('div.r', h('div.nm', t, about ? h('small', about) : ''), controls);
  t.title = typeof name === 'string' ? name : '';
  return r;
}
const toggle = (on, name, change, cls = '', disabled = false) => {
  const b = btn([h('i')], change, 'sw' + (on ? ' on' : '') + (cls ? ' ' + cls : ''), disabled);
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(!!on));
  b.setAttribute('aria-label', name);
  return b;
};
const seg = (now, options, pick) => h('div.seg', options.map(([k, t]) => { const b = btn(t, () => pick(k), now === k ? 'on' : ''); b.setAttribute('aria-pressed', String(now === k)); return b; }));

function renderSession() {
  const v = pbQueue.state;
  if (!v) return bodyBox.replaceChildren(h('p.empty.muted', 'Loading…'));
  if (v.problem || !v.project) {
    const p = v.problem;
    return bodyBox.replaceChildren(header(p?.title || 'puddibox'), area(h('p.mono', p?.detail), ends(p?.settings ? pb.button('VS Code settings', 'openSettings') : '', pb.button('Retry', 'refresh', null, 'primary'))));
  }
  const menu = pb.moreMenu(v,
    v.session || v.starting ? '' : v.lastSession ? pb.button('Continue last', 'continue', null, '', 'Continue the last conversation') : '',
    pb.button(maxed ? 'Leave full screen' : 'Full screen', () => send('maximize'), null, '', 'Hides the puddibox side bar and other editor groups'),
    pb.button('Minimize', () => minimize(), null, '', 'Back to the side bar'));
  const next = h('span.next', 'Next session');
  next.hidden = !pbSession.differs(v);
  next.title = 'The settings below are for the next session. The running one keeps its own.';
  const setup = logic.setupLeft(v).length;
  const main = v.starting ? btn('Starting…', () => {}, 'primary', true) : v.session ? (v.terminalIntegrated ? pb.button('Open terminal', 'showTerminal') : '') : setup ? '' : btn('▶ Start session', startSession, 'primary');
  const clean = v.containers?.some((c) => c.proxies === 'left') ? pb.button('Remove proxies', 'removeProxies', null, '', 'They still run without the agent. A new session removes them too.') : '';
  const top = header(v.project.name, '', next, menu, clean, main);
  top.firstChild.title = v.project.path;
  if (setup) return bodyBox.replaceChildren(top, pbQueue.setup(v));
  const dash = area(pbSession.dashboard(v));
  dash.classList.add('dash');
  dash.classList.toggle('idle', !v.session);
  bodyBox.replaceChildren(top, dash);
}
Object.assign(pbSession, {
  diffs: pbQueue.diffs,
  screens: pb.screens,
  go: (p, what) => {
    if (what) shot = what;
    go(p);
  },
  webTools: (on) => {
    pbStatus.run('network', 'web', 'Saving');
    send('webTools', on);
  },
  // The extension asks before it opens all sites.
  internet: (on) => act('setInternet', on ? 'open' : 'allowlist'),
});
/** 'minimize' goes back to the side bar, 'close' only closes the page. */
function minimize(action = 'minimize') {
  const fn = () => send(action);
  if (confirmDiscard(fn)) fn();
}
/** True when nothing is unsaved; else it asks, and runs fn after "Discard". */
function confirmDiscard(fn) {
  if (!dirty) return true;
  const d = h(
    'dialog',
    h(
      'div.block',
      h('b', 'Discard unsaved changes?'),
      hint('The image ' + label(s.name) + ' was edited and not built.'),
      ends(
        btn('Cancel', () => d.remove()),
        btn(
          'Discard',
          () => {
            d.remove();
            dirty = false;
            fn();
          },
          'red',
        ),
      ),
    ),
  );
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  return false;
}
/** Redraws the page. Each column keeps its place, and a text field its cursor. */
let later;
function renderBody() {
  clearTimeout(later);
  const active = document.activeElement, inside = bodyBox.contains(active);
  // Not under the hand: a slider that is moved, a menu that is open.
  if (pb.dragging() || (inside && active.matches('input[type=range]:active'))) {
    later = setTimeout(renderBody, 300);
    return;
  }
  const places = new Map();
  for (const e of bodyBox.querySelectorAll('[data-col]')) places.set(e.dataset.col, [e.scrollTop, e.scrollLeft]);
  const keep = inside ? active.dataset.keep : undefined,
    range = keep && active.selectionStart != null ? [active.selectionStart, active.selectionEnd] : undefined,
    menuOpen = !!bodyBox.querySelector('.hd .menu[open]');
  const typing = inside && active.classList.contains('search');
  slices[page] = sliceOf();
  PAGE[page]();
  for (const e of bodyBox.querySelectorAll('[data-col]')) [e.scrollTop, e.scrollLeft] = places.get(e.dataset.col) || [0, 0];
  if (menuOpen) bodyBox.querySelector('.hd .menu')?.setAttribute('open', '');
  if (typing) bodyBox.querySelector('input.search')?.focus({ preventScroll: true });
  if (keep) {
    const again = bodyBox.querySelector('[data-keep="' + CSS.escape(keep) + '"]');
    again?.focus({ preventScroll: true });
    if (again && range) again.setSelectionRange(...range);
  }
  pb.tick();
}
const PAGE = {
  session: renderSession,
  changes: () => bodyBox.replaceChildren(pbQueue.state?.project ? pbQueue.changes(pbQueue.state) : h('p.empty.muted', 'Loading…')),
  screen: () => renderScreen(),
  network: () => renderNetwork(),
  image: () => linux(),
  storage: () => renderStorage(),
  settings: () => renderSettings(),
};
/** Draws the page unless the user is typing or choosing in it. */
function softBody() {
  const at = document.activeElement;
  if (at && bodyBox.contains(at) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(at.tagName) && !at.dataset.keep) return;
  renderBody();
}
function render() {
  renderRail();
  renderQueue();
  renderBody();
}
pb.redraw = render;
function go(p) {
  const windows = p === 'windows';
  page = windows ? 'settings' : p in PAGES ? p : 'session';
  chosenMinute = undefined;
  if (page !== 'screen') closeLive();
  bodyBox.replaceChildren();
  render();
  if (page === 'network') send('network');
  if (page === 'storage') pbStorage.load();
  if (page === 'settings') {
    setting('load');
    if (s?.available) win('list');
    if (windows) document.querySelector('#wintools')?.scrollIntoView();
  }
}
// The graphs move on, also while nothing else changes.
setInterval(() => {
  if (['session', 'network'].includes(page) && pbQueue.state?.session && document.visibilityState === 'visible') softBody();
}, 60000);
pbQueue.go = go;
pb.saveWidth = (name, px) => send('layout', { name, px });

/** The part of the session state that a page draws; only a change of it redraws the page. */
const slices = {};
/** A session ran at the last state. */
let ran = false;
function sliceOf() {
  const v = pbQueue.state;
  if (page === 'changes') return pbQueue.slice();
  if (page === 'session') return JSON.stringify([v, pb.bypass, pb.screens().shots.map((x) => x.name)]);
  if (page === 'screen') return JSON.stringify([pb.screens().live, pb.screens().shots.map((x) => x.name), !!v?.session, v?.web]);
  if (!v) return '';
  if (page === 'image') return '';
  if (page === 'storage') return JSON.stringify([v.disk, v.project?.id, v.dependencies?.extra]);
  return JSON.stringify(page === 'network' ? [v.net, v.domains, v.api, v.session?.mode, v.internetOpen] : [v.windowsSandbox, v.envFiles, v.project, pbQueue.questions.denied]);
}
function dockChanged(always) {
  const v = pbQueue.state;
  if (v) {
    document.body.classList.remove('theme-atrament', 'theme-vscode');
    document.body.classList.add('theme-' + (v.theme === 'vscode' ? 'vscode' : 'atrament'));
  }
  renderRail();
  renderQueue();
  pb.tick();
  // What may be deleted depends on the session.
  if (page === 'storage' && ran !== !!v?.session) pbStorage.load();
  ran = !!v?.session;
  if (!always && slices[page] === sliceOf()) return;
  if (page === 'changes') return renderBody();
  // Typed text in the image editor is not in the state.
  if (page === 'image' && (dirty || s?.creating)) return;
  softBody();
}
pbQueue.changed = dockChanged;
// ---- Screen ---------------------------------------------------------------------------

/** What the user chose: the name of a screenshot, 'live', or 'port:3000'. Nothing: the newest screenshot. */
let shot, liveView, liveState = 'closed', fullSize = false, comparing = false, cutAt = 50;
/** The live view draws into this element, which stays the same over redraws. */
const liveBox = h('div.live');
function closeLive() {
  liveView?.close();
  liveView = undefined;
  liveState = 'closed';
  liveBox.replaceChildren();
}
function openLive() {
  closeLive();
  liveView = pbLive(liveBox, (m) => api.postMessage({ live: m }), (state) => {
    liveState = state;
    if (page === 'screen') drawLiveBar();
  });
}
const liveBar = h('header.hd');
function drawLiveBar() {
  const closed = liveState === 'closed';
  liveBar.replaceChildren(
    h('h1', 'Live view'),
    h('span.muted.cut', closed ? 'Disconnected' : liveState === 'control' ? 'Your mouse and keyboard work in the sandbox' : 'View only'),
    space(),
    closed ? btn('Connect', openLive, 'primary', !pb.screens().live) : btn(liveState === 'control' ? 'Release' : 'Take control', () => liveView.toggle(), 'take'),
  );
}
/** Two screenshots on top of each other; the slider moves the border between them. */
function comparison(now, old) {
  const top = h('img'), below = h('img'), edge = h('i.edge'), range = h('input');
  top.src = now.src;
  below.src = old.src;
  top.alt = pb.shotName(now.name);
  below.alt = pb.shotName(old.name);
  range.type = 'range';
  range.min = 0;
  range.max = 100;
  range.value = cutAt;
  range.dataset.keep = 'compare';
  range.setAttribute('aria-label', 'Compare');
  const set = () => {
    top.style.clipPath = 'inset(0 0 0 ' + cutAt + '%)';
    edge.style.left = cutAt + '%';
  };
  range.oninput = () => {
    cutAt = +range.value;
    set();
  };
  set();
  return h('div.pic', below, top, edge, h('span.tag.before.cut', pb.shotName(old.name)), h('span.tag.cut', pb.shotName(now.name)), range);
}
function renderScreen() {
  const { live, shots } = pb.screens(), v = pbQueue.state, w = v?.web;
  const ports = w ? [...new Set([...w.open, ...w.loopback])] : [];
  const any = live || liveView || shots.length || ports.length;
  if (!any) return bodyBox.replaceChildren(header('Screen'), area(h('p.none', 'No screenshots. They appear here when the agent tests a program with a window.')));
  const port = shot?.startsWith('port:') ? Number(shot.slice(5)) : undefined;
  // The newest one is shown until the user picks another; what is gone is not kept.
  const first = shots[0]?.name ?? (live || liveView ? 'live' : 'port:' + ports[0]);
  const at = (shot === 'live' ? live || liveView : port ? ports.includes(port) : shots.some((x) => x.name === shot)) ? shot : first;
  const pick = (name) => {
    shot = name === shots[0]?.name ? undefined : name;
    renderBody();
  };
  const entry = (name, title, ...body) => {
    const b = btn(body, () => pick(name), at === name ? 'on' : '');
    b.title = title;
    b.dataset.keep = 'film-' + name;
    return b;
  };
  const film = h('div.film',
    live || liveView ? entry('live', 'Live view', h('span.ph', pbSession.icon('shot')), h('span.cut', 'Live view')) : '',
    ports.map((p) => entry('port:' + p, 'localhost:' + p, h('span.ph', pbSession.icon('net')), h('span.cut', 'localhost:' + p))),
    shots.map((x) => {
      const img = h('img');
      img.src = x.src;
      img.alt = '';
      const time = h('small.age');
      time.dataset.ts = x.name.slice(0, 13);
      return entry(x.name, pb.shotName(x.name), img, h('span.cut', pb.shotName(x.name)), time);
    }));
  film.dataset.col = 'film';
  const old = bodyBox.querySelector('.live');
  if (at === 'live') {
    if (!liveView) openLive();
    drawLiveBar();
    // The picture must not leave the page: it would lose the keyboard.
    if (old) return bodyBox.querySelector('.film').replaceWith(film);
    return bodyBox.replaceChildren(liveBar, liveBox, film);
  }
  closeLive();
  if (at.startsWith('port:')) return bodyBox.replaceChildren(header('Screen', 'Web server'), area(pb.webBlock(v)), film);
  const i = shots.findIndex((x) => x.name === at), now = shots[i], before = shots[i + 1];
  const two = comparing && before;
  const img = h('img');
  img.src = now.src;
  img.alt = pb.shotName(at);
  const stage = h('div.stage' + (fullSize && !two ? '.full' : ''), two ? comparison(now, before) : img);
  stage.dataset.col = 'picture';
  const time = h('span.muted.age');
  time.dataset.ts = at.slice(0, 13);
  const name = h('span.cut', pb.shotName(at));
  name.title = pb.shotName(at);
  const compare = btn('Compare', () => { comparing = !comparing; renderBody(); }, two ? 'primary' : '', !before);
  compare.title = 'With the one before it';
  compare.setAttribute('aria-pressed', String(!!two));
  bodyBox.replaceChildren(header('Screen', '', name, time, btn(fullSize ? 'Fit' : 'Full size', () => { fullSize = !fullSize; renderBody(); }, 'quiet', !!two), compare), stage, film);
}
document.addEventListener('keydown', (e) => {
  if (page !== 'screen' || liveView || !['ArrowLeft', 'ArrowRight'].includes(e.key) || e.target.matches?.('input, select, textarea, .grip')) return;
  const { shots } = pb.screens(), i = Math.max(0, shots.findIndex((x) => x.name === shot)), to = shots[i + (e.key === 'ArrowRight' ? 1 : -1)];
  if (!to) return;
  shot = to === shots[0] ? undefined : to.name;
  renderBody();
});
// ---- Settings -------------------------------------------------------------------------

function renderSettings() {
  const tools = h('section');
  tools.id = 'wintools';
  renderWindows(tools);
  bodyBox.replaceChildren(header('Settings'), area(h('div.narrow', pbSettings.allProjects(prefs), pbSettings.thisProject(pbQueue.state, pbQueue.questions.denied, true), tools)));
}
// ---- Storage --------------------------------------------------------------------------

function renderStorage() {
  const v = pbQueue.state, extra = v?.dependencies?.extra || [];
  const cache = s?.canClean
    ? line('Build cache', 'Layers of earlier image builds, at most 10 GB. If no session runs, Clear also shrinks the disk file of wslc; Windows may ask for administrator rights.', btn('Clear', () => send('cleanCache'), '', !!build?.running || pbStatus.running('image')))
    : '';
  bodyBox.replaceChildren(header('Storage', '', pbStorage.actions()), area(pbStorage.draw(v, cache),
    extra.length ? [h('h2', 'Extra separate folders'), h('p.hint', 'Added for this project with -SetIsolated: ' + few(extra))] : ''));
}
// ---- Network --------------------------------------------------------------------------

const domainRe = /^\.?(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Accepts pasted addresses: https://user@Example.com:443/path -> example.com, *.example.com -> .example.com */
function toDomains(text) {
  return text
    .replace(/(^|\s)#.*$/gm, ' ')
    .split(/[,;\s]+/)
    .map((t) =>
      t
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
        .replace(/[/?#].*$/, '')
        .replace(/^.*@/, '')
        .replace(/:\d*$/, '')
        .replace(/^\*\./, '.')
        .replace(/\.$/, ''),
    )
    .filter(Boolean);
}
/** A .example.com entry covers the hosts below it. */
const covers = (list, d) => list.some((x) => x === d || (x.startsWith('.') && ('.' + d).endsWith(x)));
/** Writes the list at once; the running session gets it too. `text`: what the status line says then. */
let savingText = '', undoList;
function saveList(domains, text = 'List saved', back = true) {
  if (savingDomains) return;
  savingDomains = true;
  savingText = text;
  undoList = back ? net.domains : undefined;
  pbStatus.run('network', 'list', 'Saving');
  send('saveDomains', { before: net.domains, domains });
  renderBody();
}
const say = (ok, text) => pbStatus.done('network', 'list', ok, text);
function addDomains(text) {
  const found = toDomains(text);
  if (!found.length) return;
  const bad = found.filter((d) => !domainRe.test(d));
  if (bad.length) return say(false, 'Not a domain: ' + few(bad));
  const next = [...new Set([...net.domains, ...found])];
  if (next.length === net.domains.length) {
    domainDraft = '';
    say(true, 'Already open');
    return renderBody();
  }
  saveList(next, found.length === 1 ? found[0] + ' open' : plural(found.length, 'domain') + ' open');
}

/** The requests of the last hour, and in one minute of it when the user picked one. */
function domainRows() {
  const v = pbQueue.state;
  const live = v?.net && v.project?.id === net.id ? v.net : undefined;
  const q = domainDraft.trim().toLowerCase(), flow = live?.flow || [];
  const seriesOf = (d) => pbSession.series(...flow.filter(([name]) => covers([d], name)).map(([, m]) => m));
  const wanted = (d, values) => (!q || d.includes(q)) && (chosenMinute === undefined || values[chosenMinute] > 0);
  /** What the agent sent there. A large amount stands out: a download sends only a few kB. */
  const sentTo = (d) => {
    const all = (live?.sent || []).filter(([name]) => covers([d], name));
    const n = chosenMinute === undefined ? all.reduce((a, [, total]) => a + total, 0) : pbSession.series(...all.map(([, , m]) => m))[chosenMinute];
    const el = h('small.sent' + (n >= 1e6 ? '.much' : ''), n ? '↑ ' + bytes(n) : '');
    el.title = n ? bytes(n) + ' sent by the agent. Counted when a connection ends.' : '';
    return el;
  };
  const row = (d, from, on, total, change, extra) => {
    const values = live ? seriesOf(d) : undefined;
    if (!wanted(d, values || [])) return '';
    return h('div.r.domain', h('div.nm', tail(d, 'mono'), h('small', from)), values && values.some(Boolean) ? h('span.spark', pbSession.bars(values, on ? '' : 'no')) : '', h('small.num', String((live && (chosenMinute === undefined ? total : values[chosenMinute])) || '')), sentTo(d), h('span.more', extra || ''), change ? toggle(on, d, change, '', savingDomains) : h('span.nosw'));
  };
  const requests = (d) => (live ? live.requests.filter(([name]) => covers([d], name)).reduce((n, [, c]) => n + c, 0) : 0);
  const blocked = (live?.blocked || []).filter((b) => !covers(net.domains, b.domain));
  const session = live ? (v.domains || []).filter((d) => d.note === 'session').map((d) => d.name) : [];
  const keepButton = (d) => { const b = btn('Keep', () => saveList([...net.domains, d], d + ' kept'), 'link', savingDomains); b.title = 'Also for the next sessions'; return b; };
  const no = blocked.map((b) => row(b.domain, 'This session', false, b.count, () => act('allowSession', b.domain), allowProject(b.domain))).filter(Boolean);
  const yes = [
    ...session.map((d) => row(d, 'This session', true, requests(d), () => act('closeDomain', d), keepButton(d))),
    ...net.domains.map((d) => row(d, net.kits?.[d] ? net.kits[d] : 'Project', true, requests(d), () => saveList(net.domains.filter((x) => x !== d), d + ' closed'))),
  ].filter(Boolean);
  // Reached while all public sites were open, or before the domain was closed.
  const others = (live?.requests || []).filter(([d]) => !covers([...net.domains, ...session], d)).map(([d, n]) => row(d, 'Not on the list', true, n, undefined, allowProject(d))).filter(Boolean);
  /** A heading with small captions over the columns of its rows. */
  const heading = (title, rows, counts, end) => h('h2', title, h('span', String(rows.length)), space(),
    live && rows.length ? h('div.caps', h('small.hour', 'Last hour'), h('small.num', counts), h('small.sent', counts === 'Connections' ? 'Sent' : '')) : '', h('span.ends', end || ''));
  return [
    others.length ? [heading('Other sites', others, 'Connections'), pb.limited('otherRows', others, 30, (x) => x)] : '',
    no.length ? [heading('Blocked', no, 'Attempts'), pb.limited('blockedRows', no, 30, (x) => x)] : '',
    heading('Open', yes, 'Connections', btn('Edit as file', () => send('domainFile'), 'quiet')),
    yes.length ? pb.limited('domains', yes, 50, (x) => x) : h('p.none', q || chosenMinute !== undefined ? 'None.' : 'No domain is open. The agent reaches only its own API.'),
  ];
}
const allowProject = (d) => pb.button('Project', 'allowDomain', d, 'link', 'Allow for this project, also in the next sessions');

/** A graph of the last hour. A click on a minute shows only what was there then. */
function hourGraph(up, down, name) {
  const at = chosenMinute, pickMinute = (i) => { chosenMinute = at === i ? undefined : i; renderBody(); };
  const minutes = up.map((n, i) => {
    const b = btn('', () => pickMinute(i), at === i ? 'on' : '');
    b.tabIndex = n || down?.[i] ? 0 : -1;
    b.title = pbSession.minute(i) + ' · ' + pbSession.short(n) + ' ' + name.toLowerCase() + (down?.[i] ? ', ' + down[i] + ' blocked' : '');
    b.setAttribute('aria-label', b.title);
    b.dataset.keep = 'minute-' + i;
    return b;
  });
  return h('div.graph',
    h('div.top', at === undefined ? h('span', 'Last hour') : h('b', minutes[at].title), space(), at === undefined ? '' : btn('Show all', () => pickMinute(at), 'link'), h('span.key', name), down ? h('span.key.no', 'Blocked') : ''),
    h('div.mins', pbSession.area(up), down ? pbSession.bars(down, 'no', 25) : '', minutes),
    pbSession.axis());
}

const bytes = (n) => (n < 1000 ? n + ' B' : n < 999500 ? (n / 1000).toFixed(n < 9950 ? 1 : 0) + ' kB' : n < 999.5e6 ? (n / 1e6).toFixed(n < 9.95e6 ? 1 : 0) + ' MB' : (n / 1e9).toFixed(1) + ' GB');
const short = (n) => (n < 1000 ? String(n) : n < 999500 ? (n / 1000).toFixed(n < 99500 ? 1 : 0) + 'k' : (n / 1e6).toFixed(1) + 'M');
const percent = (part, all) => (all ? Math.round((100 * part) / all) + '%' : '');

/** What the agent sent to its own API in this session. The counts come from the API proxy. */
function apiRequests() {
  const v = pbQueue.state, api = v?.project?.id === net.id ? v.api : undefined;
  if (!api) return h('p.none', 'The requests are listed while a session runs.');
  const now = Math.floor(Date.now() / 60000) - pbSession.MINUTES + 1;
  const rows = chosenMinute === undefined ? api.rows : api.rows.filter((c) => Math.floor(c.at / 60000) === now + chosenMinute);
  const one = (c) => {
    const failed = c.error || !(c.status < 400), what = !c.sent ? 'Refused' : String(c.status ?? 'No answer');
    const tokens = [c.in !== undefined ? short(c.in) + ' in' : '', c.out !== undefined ? short(c.out) + ' out' : ''].filter(Boolean).join(' · ');
    const row = h('div.r.call',
      h('div.nm', h('span.cut.mono', (c.model || c.path).replace(/^claude-/, '')), h('small', new Date(c.at).toTimeString().slice(0, 8) + ' · ' + (c.ms / 1000).toFixed(1) + ' s')),
      h('small', tokens), h('span.s.' + (failed ? 'fail' : 'ok'), h('i'), h('span', what)));
    row.title = [c.model, c.path, c.error, c.cached ? percent(c.cached, c.in) + ' of the input was cached' : '', c.removed?.length ? 'Taken out by puddibox: ' + c.removed.join(', ') : ''].filter(Boolean).join('\n');
    return row;
  };
  const t = api.sum;
  return [
    hourGraph(pbSession.series(api.tokens), undefined, 'Tokens'),
    h('h2', 'This session', h('span', plural(t.n, 'request') + (t.in || t.out ? ' · ' + short(t.in) + ' in · ' + short(t.out) + ' out' : ''))),
    rows.length ? pb.limited('calls', rows, 20, one) : h('p.none', 'None.'),
  ];
}

function templateSets() {
  const all = net.templates || [];
  if (!all.length) return [];
  const isOn = (t) => t.domains.every((d) => covers(net.domains, d));
  function toggle(t) {
    if (!isOn(t)) return saveList([...net.domains, ...t.domains.filter((d) => !covers(net.domains, d))], t.name + ' open');
    // Domains that another switched-on template needs stay.
    const keep = all.filter((o) => o !== t && isOn(o)).flatMap((o) => o.domains);
    const exact = t.domains.filter((d) => net.domains.includes(d));
    const own = exact.filter((d) => !keep.includes(d));
    if (!own.length) return say(true, exact.length ? 'Another set uses them' : 'A wider entry covers them');
    saveList(net.domains.filter((d) => !own.includes(d)), t.name + ' closed');
  }
  return [
    h('h2', 'Sets of domains'),
    [...new Set(all.map((t) => t.group))].map((g) =>
      h('div.set', h('small', g), h('div.kits', all.filter((t) => t.group === g).map((t) => {
        const b = btn((isOn(t) ? '✓ ' : '+ ') + t.name, () => toggle(t), 'kit', savingDomains);
        b.title = t.domains.join('\n');
        b.dataset.keep = 'set-' + t.id;
        b.setAttribute('aria-pressed', isOn(t));
        return b;
      })))),
    all.filter((t) => t.note && isOn(t)).map((t) => h('p.warn', t.note)),
  ];
}

/** What leaves past the list of domains: the same two switches as on the Session page. */
function widerAccess() {
  const v = pbQueue.state;
  return [
    h('h2', 'Wider access'),
    net.webTools === undefined ? '' : line('Web search', 'For this project, from the next session. The provider searches and reads pages itself, outside the domain list, and text from the project can go with it.', toggle(net.webTools, 'Web search', () => pbSession.webTools(!net.webTools), '', pbStatus.running('network', 'web'))),
    line('All public sites', 'Until the session ends. A malicious page could make the agent send project files out.',
      v?.internetOpen === undefined ? h('small', v?.session ? 'Not known yet' : 'Only during a session') : toggle(v.internetOpen, 'All public sites', () => pbSession.internet(!v.internetOpen), 'risk')),
  ];
}

function renderNetwork() {
  const top = header('Network', '', seg(netView, [['domains', 'Domains'], ['api', 'API requests']], (k) => { netView = k; chosenMinute = undefined; renderBody(); }));
  if (!net || !net.project)
    return bodyBox.replaceChildren(top, area(h('p.none', !net ? 'Loading…' : net.failed ? 'The launcher status could not be read.' : 'Open a local project first.')));
  if (netView === 'api') return bodyBox.replaceChildren(top, area(apiRequests()));
  const v = pbQueue.state, hosts = pbSession.hostsOf(v || {});
  const input = h('input.field');
  input.placeholder = 'Find or add a domain';
  input.dataset.keep = 'domain';
  input.setAttribute('aria-label', 'Find or add a domain');
  input.value = domainDraft;
  input.disabled = savingDomains;
  input.oninput = () => {
    domainDraft = input.value;
    renderBody();
  };
  input.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addDomains(input.value);
  };
  const typed = toDomains(domainDraft), fresh = typed.filter((d) => domainRe.test(d) && !net.domains.includes(d));
  const q = domainDraft.trim().toLowerCase();
  const add = fresh.length && fresh.length === typed.length ? btn([h('span.cut', 'Open ' + few(fresh)), h('small', 'Enter')], () => addDomains(domainDraft)) : '';
  bodyBox.replaceChildren(top, area(
    v?.session ? hourGraph(pbSession.series(...hosts.open), pbSession.series(...hosts.blocked), 'Connections') : '',
    input,
    add ? h('div.hits', add, h('small', 'The agent can send data to every open domain. A name with a dot in front also covers its subdomains.')) : '',
    domainRows(),
    q || chosenMinute !== undefined ? '' : [templateSets(), widerAccess()]));
}
// ---- Image ----------------------------------------------------------------------------

/** Shown like the fields of the editor below: a caption, then one chip per item. */
const chips = (title, items) =>
  items.length ? [h('div.cap', title), h('div.chips.fixed', ...items.map((i) => h('span.chip', i)))] : [];
const versions = (list) => list.map((i) => (i.version ? i.name + ' ' + i.version : i.name));
/** The same first part on every image. Read from the finished Standard image, never written by hand. */
function included() {
  const c = s.standard;
  return [
    ...(c
      ? [
          chips('AGENTS', versions(c.agents)),
          // Perl comes along with git; nobody picks an image for it.
          chips('LANGUAGES', versions(c.languages.filter((i) => i.name !== 'Perl'))),
          chips('TOOLS', [...versions(c.tools), ...(c.display ? ['Virtual display and screenshots'] : []), c.os]),
        ].flat()
      : [hint('Listed after the next build.')]),
  ];
}
const plain = (n) => n.toLowerCase().replace(/ /g, '');
/** Version of a kit in the finished image. */
const kitVersion = (k) => s.contents?.languages.find((i) => plain(i.name).startsWith(plain(k.name)))?.version;
/** What the last build has on top of Standard. With an editor below, only what its fields do not show. */
function installed(recipe) {
  const c = s.contents;
  if (!c) return [];
  const known = [...(s.standard?.languages || []), ...(s.standard?.tools || [])].map((i) => i.name);
  const isNew = (i) => !known.includes(i.name);
  const listed = recipe ? recipe.packages : [];
  // Libraries and fonts come in dozens and say little: the count, with the names in the tooltip.
  const minor = (p) => /^(lib|fonts-|xfonts-)/.test(p);
  const own = c.added.packages.filter((p) => !listed.includes(p));
  const few = own.filter(minor);
  const packages = [...own.filter((p) => !minor(p)), ...(few.length > 3 ? [few.length + ' libraries and fonts'] : few)];
  if (recipe && !s.byHand) return [];
  const out = [
    recipe ? [] : chips('LANGUAGES', versions(c.languages.filter(isNew))),
    chips(recipe ? 'ALSO FROM ITS DOCKERFILE' : 'TOOLS', [...versions(c.tools.filter(isNew)), ...(recipe ? packages : [])]),
    recipe ? [] : chips('PACKAGES', packages),
  ].flat();
  for (const e of out) for (const chip of e.children || []) if (/ libraries and fonts$/.test(chip.textContent)) chip.title = few.join(', ');
  return out;
}
/** What the last build added, as far as the fields of the editor do not show it. */
function added() {
  if (s.name === 'local') return [hint('Nothing. This is the clean starting point of every other image.')];
  const out = installed(s.recipe);
  return out.length ? out : [hint(s.recipe ? 'What the editor shows.' : 'Listed after the next build.')];
}
function linux() {
  if (!s) {
    bodyBox.replaceChildren(h('p.empty.muted', 'Loading…'));
    return;
  }
  const busy = !!build?.running || pbStatus.running('image');
  const change = (fn) => {
    if (confirmDiscard(fn)) fn();
  };
  const names = [...s.names];
  if (s.creating) names.push(s.name);
  const date = s.built || dates['claude-sandbox:' + s.name];
  const pick = selectOf('Image', names.map((n) => [n, label(n) + (n === s.selected && s.project ? ' · in use' : dates['claude-sandbox:' + n] || n === s.name ? '' : ' · not built')]), s.name, (n) => {
    change(() => send('select', n));
    renderBody();
  });
  pick.disabled = busy || s.creating;
  const changed = h('span.warn.unsaved', 'not built yet');
  changed.hidden = !dirty && !s.creating;
  const mark = () => {
    dirty = true;
    changed.hidden = false;
  };
  const item = (text, fn, cls = '', off = false) => btn(text, fn, cls, off || busy);
  const menu = pb.menu([
    item('New…', () => change(() => send('new'))),
    s.name === 'local' ? '' : item('Duplicate…', () => change(() => send('duplicate')), '', s.creating),
    s.name === 'local' ? '' : item('Delete…', () => send('delete'), 'danger', s.used),
    build?.lines?.length ? btn('Build output', () => showOutput('Build output', () => build.lines.join('\n'))) : '',
  ]);
  const use = !s.project || s.selected === s.name || s.creating ? '' : btn('Use for this project', () => change(() => send('use')), '', busy);
  const title = h('header.hd', h('h1', 'Image'), pick, h('span.muted.cut', date ? 'Built ' + date : 'Not built'), changed, space(), menu, use);
  const form = h('div.form');
  if (s.name === 'local')
    form.append(
      hint('The agents, git and common tools. Languages are added in an image of your own, see "New…".'),
    );
  else if (!s.recipe)
    form.append(
      hint(s.description || ''),
      hint('This image is edited in its Dockerfile.'),
      row(btn('Open Dockerfile', () => send('file'), 'link')),
    );
  else {
    const r = s.recipe,
      field = h('div.chips'),
      input = h('input');
    input.placeholder = '+ Package name';
    input.disabled = !!build?.running;
    input.value = r.draft || '';
    input.oninput = () => {
      r.draft = input.value;
      mark();
      clearTimeout(findTimer);
      const q = input.value.trim();
      if (!q) return onFound({ query: '', items: [] });
      findTimer = setTimeout(() => send('findPackage', q), 120);
    };
    function sync() {
      redraw(field, input,
        r.packages.map((n, j) =>
          h(
            'span.chip' + (n === build?.bad || verdicts[n]?.status === 'missing' || !/^[a-z0-9]([a-z0-9+.-]{0,98}[a-z0-9+.])?$/.test(n) ? '.bad' : ''),
            n,
            btn(
              '×',
              () => {
                r.packages.splice(j, 1);
                mark();
                said = '';
                sync();
                showNotes();
                input.focus({ preventScroll: true });
              },
              '',
              build?.running,
            ),
          ),
        ),
      );
      onSync?.();
      const fresh = r.packages.filter((n) => !verdicts[n]);
      if (fresh.length) send('checkPackages', fresh);
    }
    let onSync;
    sync();
    function add(text) {
      for (const n of text.split(/[,\s]+/))
        if (n && !['sudo', 'apt', 'apt-get', 'install', '-y'].includes(n) && !r.packages.includes(n))
          r.packages.push(n);
      input.value = r.draft = '';
      mark();
      said = '';
      onFound({ query: '', items: [] });
      sync();
      showNotes();
      input.focus();
    }
    input.onkeydown = (e) => {
      if (['Enter', ' ', ','].includes(e.key)) {
        e.preventDefault();
        add(input.value);
      }
    };
    input.onpaste = (e) => {
      e.preventDefault();
      add(input.value + ' ' + e.clipboardData.getData('text'));
    };
    const commands = h('textarea');
    commands.value = r.commands;
    commands.placeholder = 'One command per line';
    commands.disabled = !!build?.running;
    commands.oninput = () => {
      r.commands = commands.value;
      mark();
      onSync();
    };
    const kits = h('div.kits'),
      reach = hint('');
    const lines = () => commands.value.split('\n').map((l) => l.trim());
    const has = (k) => k.packages.every((p) => r.packages.includes(p)) && k.commands.every((c) => lines().includes(c));
    /** A kit only edits the two fields below, so both ways of editing give the same Dockerfile. */
    function toggle(k) {
      if (has(k)) {
        const keep = s.kits.filter((o) => o !== k && has(o));
        const drop = (key) => k[key].filter((x) => !keep.some((o) => o[key].includes(x)));
        const packages = drop('packages'),
          cmds = drop('commands');
        r.packages = r.packages.filter((p) => !packages.includes(p));
        commands.value = commands.value
          .split('\n')
          .filter((l) => !cmds.includes(l.trim()))
          .join('\n');
      } else {
        for (const p of k.packages) if (!r.packages.includes(p)) r.packages.push(p);
        const missing = k.commands.filter((c) => !lines().includes(c));
        commands.value = [commands.value.trimEnd(), ...missing].filter(Boolean).join('\n');
      }
      r.commands = commands.value;
      mark();
      sync();
    }
    function showKits() {
      kits.replaceChildren(
        ...(s.kits || []).map((k) => {
          const b = btn((has(k) ? '✓ ' : '+ ') + k.name + (has(k) && kitVersion(k) ? ' ' + kitVersion(k) : ''), () => toggle(k), 'kit', !!build?.running);
          b.setAttribute('aria-pressed', has(k));
          return b;
        }),
      );
      const domains = (s.kits || []).filter(has).flatMap((k) => k.domains);
      reach.textContent = domains.length && s.project ? 'Build also lets ' + s.project + ' reach ' + domains.join(', ') + '.' : '';
    }
    onSync = showKits;
    showKits();
    const notes = h('div.notes'),
      found = h('div.found');
    /** The answer for names just added: what is there already goes away, a kit is switched on. */
    onChecked = (items) => {
      for (const v of items) {
        if (!r.packages.includes(v.name)) continue;
        if (v.status === 'unknown') continue;
        verdicts[v.name] = v;
        if (v.status === 'ok' || v.status === 'missing') continue;
        r.packages.splice(r.packages.indexOf(v.name), 1);
        delete verdicts[v.name];
        mark();
        const kit = v.status === 'kit' && s.kits.find((k) => k.id === v.kit);
        if (kit && !has(kit)) toggle(kit);
        said = v.text + (kit ? '. Switched it on.' : ', so it was not added.');
      }
      sync();
      showNotes();
    };
    function showNotes() {
      const missing = r.packages.map((n) => verdicts[n]).filter((v) => v?.status === 'missing');
      notes.replaceChildren(
        ...(said ? [h('p.ok', '✓ ' + said)] : []),
        ...missing.map((v) =>
          row(
            h('span.danger', 'Debian has no package ' + v.name + '.' + (v.similar.length ? ' Similar:' : '')),
            ...v.similar.map((n) =>
              btn(n, () => {
                r.packages[r.packages.indexOf(v.name)] = n;
                r.packages = [...new Set(r.packages)];
                mark();
                sync();
                showNotes();
              }),
            ),
          ),
        ),
      );
    }
    onFound = (m) => {
      if (m.query !== input.value.trim()) return;
      found.replaceChildren(
        ...m.items.map((i) => {
          const b = btn([h('code', i.name), h('span', i.text)], () => add(i.name), i.status === 'ok' ? '' : 'known');
          return b;
        }),
      );
    };
    showNotes();
    if (s.name === 'web') form.append(hint('Comes with puddibox, and an update may overwrite it. Duplicate it to make your own version.'));
    const dockerfile = btn(
      'Open Dockerfile',
      () => {
        if (input.value) add(input.value);
        send('file', r);
      },
      'link',
      busy,
    );
    form.append(
      h(
        'div.recipe',
        h('div', h('h2', 'Languages'), kits, reach),
        h('div', h('h2', 'Debian packages'), field, found, notes, hint('Press Enter, or paste a list, including apt install commands.')),
        h('div.wide', h('h2', 'Build commands', space(), dockerfile), commands, hint('Runs as root with internet access during the build.')),
      ),
    );
  }
  title.append(
    btn(
          'Build',
          () => {
            const r = s.recipe;
            if (r?.draft) {
              for (const n of r.draft.split(/[,\s]+/))
                if (n && !['sudo', 'apt', 'apt-get', 'install', '-y'].includes(n) && !r.packages.includes(n))
                  r.packages.push(n);
              r.draft = '';
            }
            send('build', r);
          },
          dirty || s.creating || !date ? 'primary' : '',
          busy,
        ),
  );
  const all = [
    h('h2', 'All images'),
    s.updated ? line('Updates', s.updated.text + '. New versions of all programs; takes a few minutes.', btn('Update all', () => send('updateAll'), s.updated.due ? 'primary' : '', busy)) : '',
  ];
  bodyBox.replaceChildren(title, area(form, h('div.parts', h('div', h('h2', 'Added in this image'), added()), h('div', h('h2', 'In every image'), included())), all));
  if (s.creating && !busy) queueMicrotask(() => document.querySelector('.form .chips input')?.focus());
}
function renderWindows(form) {
  form.append(h('h2', 'Windows tools'));
  if (!s?.available) {
    form.append(block(hint(s ? 'Windows Sandbox is unavailable on this computer.' : 'Loading…')));
    return;
  }
  const box = h('div.block');
  form.append(box);
  form = box;
  form.append(row(h('span.hint', 'C:\\tools · shared across all projects'), space(), btn('Open folder', () => win('folder'))));
  if (enabled && !missing) {
    const search = h('input.search');
    search.type = 'search';
    search.placeholder = 'Search WinGet for tools, e.g. Ninja or Node.js';
    search.value = query;
    search.oninput = () => {
      query = search.value;
      info = undefined;
      results = [];
      waiting = '';
      clearTimeout(searchTimer);
      matches();
      if (query.trim().startsWith('-')) {
        waiting = 'Enter a package name.';
        matches();
        return;
      }
      if (query.trim())
        searchTimer = setTimeout(() => {
          waiting = 'Searching WinGet…';
          matches();
          win('search', query.trim());
        }, 450);
    };
    search.maxLength = 100;
    const area = h('div.long');
    area.id = 'results';
    form.append(search, area);
    matches();
  }
  if (enabled) {
    form.append(
      row(
        h('div.cap', 'FROM WINGET　' + tools.length),
        tools.length ? hint(pbStorage.checked(checkedAt)) : '',
        space(),
        !missing &&
          btn(
            checking ? 'Checking…' : 'Check updates',
            () => {
              checking = true;
              win('updates');
              render();
            },
            'link',
            checking || !tools.length,
          ),
      ),
    );
    const have = h('div.long');
    form.append(have);
    for (const t of tools) {
      const newer = updates.find((u) => u.id === t.id && u.version === t.version);
      const item = h(
        'div.entry',
        h('div.name', h('b', t.name), h('code', t.id), pbStorage.day(t.installedAt) ? h('small', 'Installed ' + pbStorage.day(t.installedAt)) : ''),
        h('code', t.version, newer ? ' → ' + newer.newVersion : ''),
        kind(t),
        newer && btn('Update', () => win('update', t.id), 'link', !!progress),
        btn('Remove', () => win('remove', t.id), 'remove', !!progress),
      );
      have.append(item);
      if (Array.isArray(t.needs) && t.needs.length)
        have.append(hint('Declared dependencies: ' + few(t.needs)));
    }
  }
  form.append(h('div.cap', 'LOCAL FILES　' + files.length));
  const local = h('div.long');
  form.append(local);
  for (const f of files)
    local.append(
      h(
        'div.entry',
        h('code', f.name),
        space(),
        hint(f.folder ? 'Folder' : Math.ceil(f.size / 1024) + ' KB'),
        /\.zip$/i.test(f.name) && btn('Unpack', () => win('unpack', f.name), 'link'),
        btn('×', () => win('trash', f.name)),
      ),
    );
  const drop = h(
    'div.drop',
    'Drop files or folders here, or',
    btn('Add…', () => win('local')),
  );
  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add('over');
  };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    void transfer([...e.dataTransfer.items].map((x) => x.webkitGetAsEntry()).filter(Boolean));
  };
  form.append(
    drop,
    hint(
      'Portable tools work by name in winrun. On the desktop use C:\\tools. Installers must run again at each start.',
    ),
    row(
      space(),
      s.running && hint('Changes apply at the next Sandbox start, or next session for a new tools folder.'),
    ),
  );
}
let searchTimer;
function kind(t) {
  return t.kind === 'portable' ? h('span.ok', 'Ready to use') : h('span.warn', 'Installer');
}
function matches() {
  const el = document.querySelector('#results');
  if (!el) return;
  el.replaceChildren();
  if (waiting) el.append(hint(waiting));
  for (const t of results) {
    const selected = info?.id === t.id;
    const block = h(
      'div.match',
      row(
        h('div.name', h('b', t.name), h('code', t.id)),
        space(),
        h('code', t.version),
        selected
          ? kind(info)
          : btn(
              'Select',
              () => {
                waiting = 'Reading package details…';
                matches();
                win('info', t.id);
              },
              '',
              !!progress,
            ),
      ),
    );
    if (selected)
      block.append(
        hint(info.publisher || t.id),
        hint(
          info.kind === 'portable'
            ? 'Unpacked into C:\\tools. Available by name in winrun.'
            : 'Only the installer is saved in C:\\tools\\_installers. The agent runs it offline when needed in each new Windows Sandbox.',
        ),
        row(
          'By clicking Add, you accept the',
          info.licenseUrl
            ? btn((info.license || 'license') + ' ↗', () => win('license', t.id), 'link')
            : info.license || 'package license',
          space(),
          btn('Cancel', () => {
            info = null;
            matches();
          }),
          btn('Add', () => win('add', t.id), 'primary', !!progress || tools.some((x) => x.id === t.id)),
        ),
      );
    el.append(block);
  }
}
let ack,
  uploading = false;
function part(kind, arg) {
  return new Promise((ok, fail) => {
    ack = { ok, fail };
    win(kind, arg);
  });
}
async function transfer(items) {
  if (uploading) return;
  uploading = true;
  async function walk(entry, path) {
    if (entry.isDirectory) {
      await part('dropDir', path);
      const reader = entry.createReader();
      while (true) {
        const group = await new Promise((ok, fail) => reader.readEntries(ok, fail));
        if (!group.length) return;
        for (const x of group) await walk(x, [...path, x.name]);
      }
    }
    const file = await new Promise((ok, fail) => entry.file(ok, fail));
    for (let i = 0; i < Math.max(1, file.size); i += 524288)
      await part('chunk', { path, first: i === 0, data: await file.slice(i, i + 524288).arrayBuffer() });
  }
  try {
    for (const x of items) {
      await part('dropStart', x.name);
      await walk(x, []);
      await part('dropEnd');
    }
  } catch (e) {
    win('dropAbort');
    pbStatus.done('settings', 'tools', false, 'Files not added', { output: () => String(e) });
  } finally {
    uploading = false;
    ack = null;
  }
}
// A redraw closes an open dropdown, so a new state waits (at most 10 s) while one has the focus.
let held, heldTimer;
function receiveDock(m) {
  if (m.type === 'state') {
    held = m;
    if (document.activeElement?.tagName !== 'SELECT') return deliver();
    heldTimer ??= setTimeout(deliver, 10000);
    return;
  }
  pbQueue.receive(m);
}
let lastState = '';
function deliver() {
  clearTimeout(heldTimer);
  heldTimer = undefined;
  const m = held;
  held = undefined;
  if (!m) return;
  const key = JSON.stringify(m.state);
  if (key === lastState) return;
  lastState = key;
  pbQueue.receive(m);
}
root.addEventListener('focusout', () => {
  if (held) setTimeout(deliver, 250);
});
document.addEventListener('click', (e) => {
  for (const m of root.querySelectorAll('.menu[open]')) if (!m.contains(e.target)) m.removeAttribute('open');
});
window.onmessage = ({ data: m }) => {
  if (m.dock) return receiveDock(m.dock);
  if (m.live) {
    if (m.live.again && page === 'screen' && shot === 'live' && liveState === 'closed' && pb.screens().live) openLive();
    return liveView?.receive(m.live);
  }
  switch (m.type) {
    case 'state':
      if (m.soft && (dirty || s?.creating)) {
        // After an update of everything: new versions, but the edits stay.
        for (const k of ['standard', 'contents', 'built', 'updated']) s[k] = m[k];
        return;
      }
      if (s?.name !== m.name) said = '';
      s = m;
      enabled = s.enabled;
      dirty = false;
      if (['image', 'storage', 'settings'].includes(page)) renderBody();
      return;
    case 'close':
      if (!document.querySelector('dialog[open]')) minimize('close');
      return;
    case 'show':
      go(m.page);
      if (m.item) pbQueue.select(m.item, m.reload);
      if (m.shot) {
        shot = m.shot;
        renderBody();
      }
      return;
    case 'settings':
      prefs = m;
      if (m.note) pbStatus.done('settings', 'save', m.note.ok, m.note.text.split(/[.:] /)[0].replace(/\.$/, ''), m.note.text.length > 30 ? { output: () => m.note.text } : undefined);
      else pbStatus.clear('settings', 'save');
      if (page === 'settings') renderBody();
      return;
    case 'maintenance':
      pbStorage.receive(m);
      if (page === 'storage') renderBody();
      return;
    case 'network':
      if (m.saved) {
        const back = undoList, now = m.domains;
        savingDomains = false;
        undoList = undefined;
        // What the user is typing stays, unless it was just saved.
        if (m.saved.ok) domainDraft = '';
        pbStatus.done('network', 'list', m.saved.ok, m.saved.ok ? savingText || 'Saved' : 'Not saved', m.saved.ok
          ? { undo: back && (() => { net = { ...net, domains: now }; saveList(back, 'Undone', false); }) }
          : { output: () => m.saved.text });
      }
      if (m.webNote) pbStatus.done('network', 'web', m.webNote.ok, m.webNote.ok ? 'Web search ' + (m.webTools ? 'on' : 'off') : 'Not changed', m.webNote.ok ? undefined : { output: () => m.webNote.text });
      net = m;
      if (page === 'network') renderBody();
      return;
    case 'layout':
      for (const [name, px] of Object.entries(m.widths || {})) pb.setWidth(name, px);
      shut = m.widths?.shut === 1;
      renderQueue();
      return;
    case 'max':
      maxed = m.value;
      break;
    case 'checked':
      return onChecked?.(m.items);
    case 'found':
      return onFound?.(m);
    case 'packagesReady':
      verdicts = {};
      if (page === 'image' && s?.recipe?.packages.length) send('checkPackages', s.recipe.packages);
      return;
    case 'buildRequest':
      // A Build or Rebuild button elsewhere. Unsaved edits are not dropped or saved unasked.
      if (!dirty && !s?.creating) return send('buildSelected');
      pbStatus.done('image', 'build', false, 'Unsaved changes', { output: () => 'The image was edited and not built. Press Build on this page to save and build it.' });
      return;
    case 'dates':
      dates = m.items;
      if (page === 'image' && !dirty && !s.creating && !build) renderBody();
      return;
    case 'build': {
      const fresh = !build?.running;
      build = { ...m, running: true };
      if (fresh) pbStatus.run(m.clean ? 'storage' : 'image', 'build', m.clean ? 'Clearing' : m.title ? 'Building ' + m.title : 'Building', { since: m.started, cancel: () => send('cancelBuild') });
      output?.fresh();
      if (fresh && ['image', 'storage'].includes(page)) renderBody();
      return;
    }
    case 'built': {
      const lines = m.lines || [];
      build = { ...m, running: false, bad: /Debian has no package ([a-z0-9+.-]*[a-z0-9+])/.exec(m.error || '')?.[1] };
      const text = m.clean ? (m.ok ? /[\d.]+ ?[KMGT]?B/.exec(lines.at(-1) || '')?.[0] : '') : '';
      pbStatus.done(m.clean ? 'storage' : 'image', 'build', m.ok, m.clean ? (m.ok ? (text ? text + ' freed' : 'Cache cleared') : 'Cache not cleared') : m.ok ? 'Built' : 'Build failed',
        m.ok && !m.clean ? undefined : { output: () => [m.ok ? '' : m.error, ...lines].filter(Boolean).join('\n') || 'No output.' });
      if (['image', 'storage'].includes(page)) renderBody();
      return;
    }
    case 'error': {
      if (m.action === 'win' && ['chunk', 'dropStart', 'dropDir', 'dropEnd'].includes(m.kind)) ack?.fail(m.text);
      checking = false;
      waiting = '';
      if (missing && m.kind === 'updates') return;
      const where = { build: 'image', updateAll: 'image', cleanCache: 'storage', select: 'image', use: 'image', new: 'image', duplicate: 'image', delete: 'image', file: 'image', findPackage: 'image', checkPackages: 'image', win: 'settings', settings: 'settings', saveDomains: 'network', webTools: 'network', domainFile: 'network' }[m.action] || page;
      if (['build', 'updateAll', 'cleanCache'].includes(m.action)) build = null;
      if (where === 'network') savingDomains = false;
      const key = { image: 'build', storage: 'build', settings: m.action === 'win' ? 'tools' : 'save', network: m.action === 'webTools' ? 'web' : 'list' }[where] || 'error';
      const text = m.text.replace(/^(Error: )+/, '');
      pbStatus.done(where, key, false, text.split(/\. |\n/)[0].replace(/\.$/, ''), { output: () => text });
      renderBody();
      return;
    }
    case 'ack':
      ack?.ok();
      return;
    case 'tools':
      files = m.files;
      tools = m.tools;
      enabled = m.enabled;
      checkedAt = m.checkedAt;
      if (enabled && !received && !missing && !checking && tools.length) {
        checking = true;
        win('updates');
      }
      received = true;
      if (page !== 'settings') return;
      break;
    case 'missingWinget':
      missing = true;
      break;
    case 'progress':
      progress = m.text;
      if (progress) pbStatus.run('settings', 'tools', progress, { cancel: () => win('cancel') });
      else pbStatus.clear('settings', 'tools');
      if (page === 'settings') softBody();
      return;
    case 'results':
      if (query.trim() !== m.query) return;
      results = m.items;
      waiting = results.length ? '' : 'No results';
      return matches();
    case 'info':
      info = m.item;
      waiting = '';
      return matches();
    case 'updates':
      checking = false;
      updates = Array.isArray(m.items) ? m.items : [];
      if (m.checkedAt) checkedAt = m.checkedAt;
      if (page !== 'settings') return;
      renderBody();
      return;
    case 'toolDone':
      query = waiting = '';
      results = [];
      info = null;
      if (page !== 'settings') return;
      break;
    default:
      return;
  }
  render();
};
// ---- Search -----------------------------------------------------------------------------

/** Every action in one list: type a part of its name. */
function openSearch() {
  if (document.querySelector('dialog')) return;
  const v = pbQueue.state, img = (n) => 'Image ' + label(n);
  const actions = [
    ...(v?.net?.blocked || []).slice(0, 50).map((b) => ['Allow ' + b.domain, 'Network', () => act('allowSession', b.domain)]),
    ...(net?.domains || []).map((d) => ['Close ' + d, 'Network', () => { go('network'); saveList(net.domains.filter((x) => x !== d), d + ' closed'); }]),
    ...Object.entries(PAGES).map(([k, t]) => [t, 'Page', () => go(k)]),
    ...(v?.project && !v.starting ? [v.session ? ['Stop session', 'Session', () => act('stop')] : logic.setupLeft(v).length ? null : ['Start session', 'Session', startSession]] : []),
    ['Update all images', 'Image', () => { go('image'); send('updateAll'); }],
    s?.canClean ? ['Clear the build cache', 'Storage', () => { go('storage'); send('cleanCache'); }] : null,
    ...(s?.names || []).filter(() => !dirty && !s.creating).map((n) => [img(n), 'Image', () => { send('select', n); go('image'); }]),
    ['Replace key', 'Settings', () => setting('setToken')],
    ['Windows tools', 'Settings', () => go('windows')],
  ].filter(Boolean);
  let at = 0, found = [];
  const input = h('input'), list = h('div.hl'), d = h('dialog.find-box', input, list);
  input.placeholder = 'Action, domain or page';
  input.setAttribute('aria-label', 'Search');
  const run = (x) => {
    d.remove();
    x[2]();
  };
  const show = () => {
    const words = input.value.trim().toLowerCase().split(/\s+/);
    found = actions.filter(([t, where]) => words.every((w) => (t + ' ' + where).toLowerCase().includes(w))).slice(0, 12);
    at = Math.max(0, Math.min(at, found.length - 1));
    list.replaceChildren(...(found.length ? found.map((x, i) => btn([h('span.cut', x[0]), h('small', x[1])], () => run(x), i === at ? 'on' : '')) : [h('p.none', 'Nothing found.')]));
  };
  input.oninput = () => {
    at = 0;
    show();
  };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      at += e.key === 'ArrowDown' ? 1 : -1;
      show();
    }
    if (e.key === 'Enter' && found[at]) {
      e.preventDefault();
      run(found[at]);
    }
  };
  d.onclick = (e) => e.target === d && d.remove();
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  show();
  input.focus();
}
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || liveState === 'control') return;
  e.preventDefault();
  openSearch();
});

pbQueue.connect((dock) => api.postMessage({ dock }));
render();
send('ready');
