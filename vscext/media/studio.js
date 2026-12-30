// The puddibox page: tabs Now, Network, Image and Settings. "Now" and the header come from now.js
// (the same state as the side bar), the other tabs from studio.ts. Text from outside is set with
// textContent only.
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
const { head, block, tail } = pb;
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
  page = 'now',
  prefs,
  net,
  netNote,
  verdicts = {},
  said = '',
  onChecked,
  onFound,
  findTimer,
  domainDraft = '',
  savingDomains = false,
  savingWeb = false,
  maxed = false,
  build,
  dates = {},
  error = '',
  logsOpen = false,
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
  checking = false;

const headerBox = h('header.top'),
  bannerBox = h('div.banners'),
  bodyBox = h('div.body');
root.replaceChildren(headerBox, bannerBox, bodyBox);
pb.root = root;

const TABS = [['now', 'Now'], ['network', 'Network'], ['image', 'Image'], ['settings', 'Settings']];
function renderHead() {
  const v = pbNow.header();
  const menuOpen = !!headerBox.querySelector('.menu[open]');
  const title = h('h1.cut', v.name);
  title.title = v.path || v.name;
  headerBox.replaceChildren(
    title,
    v.state ? h('span.state.cut.' + v.state.cls, v.state.text) : '',
    h(
      'nav',
      TABS.map(([key, text]) =>
        btn([text, key === 'network' && v.blocked ? h('b', String(v.blocked)) : ''], () => go(key), 'tab' + (page === key ? ' on' : '')),
      ),
    ),
    space(),
    h('div.row.actions', v.actions, btn(maxed ? 'Restore ↙' : 'Maximize ↗', () => send('maximize'), 'link quiet')),
  );
  if (menuOpen) headerBox.querySelector('.menu')?.setAttribute('open', '');
  const note = error
    ? h(
        'div.error',
        h('p.grow', error),
        btn('×', () => {
          error = '';
          render();
        }, 'link'),
      )
    : '';
  bannerBox.replaceChildren(...pbNow.banners(), note);
  pb.tick();
}
/** Redraws the tab. Each column keeps its place; the diff starts at the top for another file. */
function renderBody() {
  const places = new Map();
  const key = (e) => e.dataset.col + (e.dataset.col === 'view' ? e.querySelector('.bar .tail')?.title || '' : '');
  for (const e of bodyBox.querySelectorAll('[data-col]')) places.set(key(e), e.scrollTop);
  // A redraw keeps the cursor in the search and the domain field.
  const typing = ['add', 'search'].find((c) => document.activeElement?.classList.contains(c));
  if (page === 'now') bodyBox.replaceChildren(pbNow.body());
  else if (page === 'network') renderNetwork();
  else if (page === 'settings') renderSettings();
  else linux();
  for (const e of bodyBox.querySelectorAll('[data-col]')) e.scrollTop = places.get(key(e)) || 0;
  if (typing) bodyBox.querySelector('input.' + typing)?.focus({ preventScroll: true });
  pb.tick();
}
function render() {
  renderHead();
  renderBody();
}
pb.redraw = render;
function go(p) {
  const windows = p === 'windows';
  page = windows ? 'settings' : p;
  error = '';
  bodyBox.replaceChildren();
  render();
  if (page === 'now') pbNow.select();
  if (page === 'network') send('network');
  if (page === 'settings') {
    setting('load');
    if (s?.available) win('list');
    if (windows) document.querySelector('#wintools')?.scrollIntoView();
  }
}
pbNow.go = go;

/** The part of the session state that a tab draws; only a change of it redraws the tab. */
const slices = {};
function dockChanged(kind) {
  if (kind === 'diff') {
    if (page === 'now') renderBody();
    return;
  }
  const v = pbNow.state;
  if (v) {
    document.body.classList.remove('theme-atrament', 'theme-vscode');
    document.body.classList.add('theme-' + (v.theme === 'vscode' ? 'vscode' : 'atrament'));
  }
  renderHead();
  if (page === 'now') return renderBody();
  if (!v || (page !== 'network' && page !== 'settings')) return;
  const slice = JSON.stringify(page === 'network' ? [v.net, v.domains, v.api] : [v.windowsSandbox, v.volumes, v.project, pbNow.questions.denied]);
  if (slices[page] === slice) return;
  const at = document.activeElement;
  if (at && ['INPUT', 'SELECT'].includes(at.tagName) && page === 'settings') return;
  slices[page] = slice;
  renderBody();
}
pbNow.changed = dockChanged;
// ---- Settings -------------------------------------------------------------------------

/** A setting: what it is on the left, its controls on the right. */
const field = (name, about, ...controls) => h('div.field', h('div.name', h('b', name), about ? h('small', about) : ''), h('div.row', ...controls));
const column = (id, ...kids) => {
  const c = h('section.col.' + id, ...kids);
  c.dataset.col = id;
  return c;
};

function selectOf(name, options, current, change) {
  const list = h('select', ...options.map(([v, text], i) => Object.assign(h('option', text), { value: i, selected: current === v })));
  list.setAttribute('aria-label', name);
  list.onchange = () => {
    list.blur();
    change(options[list.value][0]);
  };
  return list;
}

function allProjects() {
  if (!prefs) return [head('All projects'), block(hint('Loading…'))];
  const size = prefs.storageSize ? ' · ' + (prefs.storageSize / 1073741824).toFixed(1) + ' GB' : '';
  const choice = (name, about, key, options) =>
    field(name, about, selectOf(name, options, prefs.options[key], (value) => setting('option', { name: key, value })));
  const chosen = prefs.providers?.find((p) => p.id === prefs.provider);
  const folder = (name, dir, about, ...buttons) => field(name, [h('code', dir || 'Unknown'), h('br'), about], ...buttons);
  return [
    head('All projects'),
    h(
      'div.fields',
      prefs.note ? h('p.' + (prefs.note.ok ? 'ok' : 'danger'), prefs.note.text) : '',
      prefs.providers
        ? field(
            'Agent',
            'Runs in every new session. The first time, the images are rebuilt with it.' +
              (chosen?.asks === false ? ' It does not ask before it runs commands; the container is what keeps them away from Windows.' : ''),
            selectOf('Program', prefs.providers.map((p) => [p.id, p.name + (p.tokenStored ? '' : ' (no key)')]), prefs.provider, (id) => setting('provider', id)),
          )
        : '',
      field(
        'Key',
        prefs.token ? 'Stored in Windows Credential Manager, used by all projects. The sandbox never gets it.' : 'Not stored. A session cannot start without one.',
        btn(prefs.token ? 'Replace' : 'Store key', () => setting('setToken')),
        prefs.token ? btn('Remove', () => setting('removeToken'), 'link danger') : '',
      ),
      choice('Sessions open in', 'Where the agent runs on your screen.', 'terminal', [['windowsTerminal', 'Windows Terminal'], ['integrated', 'VS Code terminal']]),
      choice('Colours', 'Of the side bar and this page.', 'dock.theme', [['atrament', 'puddibox'], ['vscode', 'Follow VS Code']]),
      (prefs.provider || 'claude') !== 'claude' ? '' : choice('Subscription usage', 'Shown in the status bar.', 'usage.enabled', [[true, 'Show'], [false, 'Hide']]),
    ),
    head('Folders'),
    h(
      'div.fields',
      folder('Images and containers', prefs.storage, 'Built images, logins and chat history. A setting of wslc, shared by all its containers' + size + '.',
        btn('Change…', () => setting('storage')), btn('Open', () => setting('open', 'storage'), 'link')),
      folder('puddibox data', prefs.data, 'Reports, allowlists and Windows tools.',
        btn('Change…', () => setting('data')), btn('Open', () => setting('open', 'data'), 'link')),
      folder('Image recipes', prefs.images, 'One Dockerfile per image, next to the launcher.',
        btn('Launcher path…', () => setting('launcher')), btn('Open', () => setting('open', 'images'), 'link')),
    ),
  ];
}

const VOLUMES = {
  config: ['Conversations and settings', 'The agent settings and conversation history of this project.'],
  venv: ['Python environment', 'The Linux .venv of this project.'],
  uvCache: ['uv cache', 'Downloaded Python packages of this project.'],
};
function thisProject() {
  const v = pbNow.state;
  if (!v?.project) return [];
  return [
    head('This project: ' + v.project.name),
    h(
      'div.fields',
      field('Name', 'Shown for this project and in window titles.', h('span.cut', v.project.name), btn('Rename…', () => act('rename'))),
      v.windowsSandbox ? h('div.wsb', pbNow.windowsControls(v, true), hint('Applies to the next session.')) : '',
      v.volumes.map((x) =>
        field(VOLUMES[x.kind][0], [VOLUMES[x.kind][1], ' ', h('code', x.name)],
          x.removable ? btn('Delete…', () => act('removeVolume', x.kind), 'link danger') : h('span.muted', 'in use')),
      ),
    ),
  ];
}

function renderSettings() {
  const tools = column('windows');
  tools.id = 'wintools';
  renderWindows(tools);
  const cols = h('div.cols.settings', column('all', allProjects()), column('project', thisProject()), tools);
  // In a narrow window the three parts are one page that scrolls.
  cols.dataset.col = 'settings';
  bodyBox.replaceChildren(cols);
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
/** Writes the list at once; the running session gets it too. */
function saveList(domains) {
  savingDomains = true;
  netNote = undefined;
  send('saveDomains', { before: net.domains, domains });
  renderBody();
}
function addDomains(text) {
  const found = toDomains(text);
  if (!found.length) return;
  const bad = found.filter((d) => !domainRe.test(d));
  if (bad.length) {
    netNote = { ok: false, text: 'Not a domain: ' + few(bad) };
    return renderBody();
  }
  const next = [...new Set([...net.domains, ...found])];
  if (next.length === net.domains.length) {
    domainDraft = '';
    netNote = { ok: true, text: 'Already in the list.' };
    return renderBody();
  }
  saveList(next);
}

function domainRows() {
  const v = pbNow.state;
  const live = v?.net && v.project?.id === net.id ? v.net : undefined;
  const requests = (d) =>
    live ? String(live.requests.filter(([name]) => covers([d], name)).reduce((n, [, c]) => n + c, 0)) : '';
  const line = (domain, status, count, from, action) =>
    h('div.domain', tail(domain, 'mono'), status, h('span.requests', count), h('span.from.cut.muted', from), h('span.does', action));
  const blocked = (live?.blocked || []).filter((b) => !covers(net.domains, b.domain));
  const session = live ? (v.domains || []).filter((d) => d.note === 'session').map((d) => d.name) : [];
  const from = (d) => (net.kits?.[d] ? net.kits[d] + ' kit' : 'project');
  return [
    ...pb.limited('blockedRows', blocked, 30, (b) =>
      line(b.domain, h('span.danger', 'Blocked'), String(b.count), 'this session', btn('Allow', () => act('allowDomain', b.domain))),
    ),
    ...session.map((d) =>
      line(d, h('span.ok', 'Allowed'), requests(d), 'this session', btn('Close', () => act('closeDomain', d), 'link quiet')),
    ),
    ...pb.limited('domains', net.domains, 50, (d) =>
      line(d, h('span.ok', 'Allowed'), requests(d), from(d), btn('Remove', () => saveList(net.domains.filter((x) => x !== d)), 'link quiet', savingDomains)),
    ),
    !blocked.length && !net.domains.length && !session.length ? h('p.empty.muted', 'No domain is open. The agent reaches only its own API.') : '',
  ];
}

const short = (n) => (n < 1000 ? String(n) : n < 999500 ? (n / 1000).toFixed(n < 99500 ? 1 : 0) + 'k' : (n / 1e6).toFixed(1) + 'M');
const percent = (part, all) => (all ? Math.round((100 * part) / all) + '%' : '');

/** What the agent sent to its own API in this session. The counts come from the API proxy. */
function apiRequests() {
  const v = pbNow.state;
  const api = v?.project?.id === net.id ? v.api : undefined;
  if (!api) return '';
  const cell = (cls, text) => h('span.' + cls, text ?? '');
  const tokens = (n) => (n === undefined ? '' : short(n));
  const line = (r) => {
    const failed = r.error || !(r.status < 400);
    const what = !r.sent ? 'Refused' : String(r.status ?? 'No answer');
    const row = h(
      'div.call',
      cell('muted', new Date(r.at).toTimeString().slice(0, 8)),
      h('span.cut.mono', r.model || r.path),
      h('span.cut.' + (failed ? 'danger' : 'ok'), what + (r.error ? ' ' + r.error : '')),
      cell('num', tokens(r.in)),
      cell('num.muted', percent(r.cached, r.in)),
      cell('num', tokens(r.out)),
      cell('num.muted', (r.ms / 1000).toFixed(1) + ' s'),
    );
    row.title = [r.path, r.error, r.removed?.length ? 'Taken out by puddibox: ' + r.removed.join(', ') : ''].filter(Boolean).join('\n');
    return row;
  };
  const t = api.sum;
  const sums = t.in || t.out ? ' · ' + short(t.in) + ' in' + (t.cached ? ' (' + percent(t.cached, t.in) + ' cached)' : '') + ' · ' + short(t.out) + ' out' : '';
  return [
    head('API requests', t.n ? t.n + sums : 'none yet', 'wide'),
    api.rows.length
      ? h('div.call.titles', h('span', 'TIME'), h('span', 'MODEL'), h('span', 'STATUS'), cell('num', 'IN'), cell('num', 'CACHED'), cell('num', 'OUT'), cell('num', 'TOOK'))
      : '',
    pb.limited('calls', api.rows, 10, line),
  ];
}

function templateSets() {
  const all = net.templates || [];
  if (!all.length) return [];
  const isOn = (t) => t.domains.every((d) => covers(net.domains, d));
  function toggle(t) {
    if (!isOn(t)) return saveList([...net.domains, ...t.domains.filter((d) => !covers(net.domains, d))]);
    // Domains that another switched-on template needs stay.
    const keep = all.filter((o) => o !== t && isOn(o)).flatMap((o) => o.domains);
    const exact = t.domains.filter((d) => net.domains.includes(d));
    const own = exact.filter((d) => !keep.includes(d));
    if (!own.length) {
      netNote = { ok: true, text: exact.length ? 'Another set that is on uses the same domains.' : 'A wider entry in the list covers these domains.' };
      return renderBody();
    }
    saveList(net.domains.filter((d) => !own.includes(d)));
  }
  return [
    head('Add a set'),
    block(
      [...new Set(all.map((t) => t.group))].map((g) => [
        h('div.cap', g.toUpperCase()),
        h(
          'div.kits',
          all
            .filter((t) => t.group === g)
            .map((t) => {
              const b = btn((isOn(t) ? '✓ ' : '+ ') + t.name, () => toggle(t), 'kit', savingDomains);
              b.title = t.domains.join('\n');
              b.setAttribute('aria-pressed', isOn(t));
              return b;
            }),
        ),
      ]),
      all.filter((t) => t.note && isOn(t)).map((t) => h('p.warn', t.note)),
    ),
  ];
}

function webSearch() {
  if (net.webTools === undefined) return [];
  const list = selectOf('Provider web search and fetch', [[false, 'Blocked'], [true, 'Allowed']], net.webTools, (on) => {
    savingWeb = true;
    list.disabled = true;
    send('webTools', on);
  });
  list.disabled = savingWeb;
  return [
    head('Provider web search'),
    block(
      h('div.kv', h('span.muted', 'Runs outside this list'), list),
      h('p.hint', 'For this project. When allowed, the provider searches and reads web pages for the agent, so text from the project can leave through a search or an address, whatever the list allows.'),
      net.webNote ? h('p.' + (net.webNote.ok ? 'ok' : 'danger'), net.webNote.text) : '',
    ),
  ];
}

function openInternet() {
  if (!net.running) return [head('Open internet'), block(h('p.muted', 'Can be switched on for a running session.'))];
  return [
    head('Open internet'),
    block(
      net.internet
        ? [h('p.danger', 'All public sites are open in this session. The list is not in use.'), row(btn('Back to allowlist', () => send('internet', false), '', savingDomains))]
        : [
            h('p.muted', 'For this session only. A malicious page could make the agent send your code out.'),
            net.internet === false ? row(btn('Allow all sites…', () => send('internet', true), 'red', savingDomains)) : '',
          ],
    ),
  ];
}

function renderNetwork() {
  if (!net || !net.project) {
    bodyBox.replaceChildren(
      h('p.empty.muted', !net ? 'Loading…' : net.failed ? 'The launcher status could not be read. See the "Now" tab.' : 'Open a local project first.'),
    );
    return;
  }
  const input = h('input.add');
  input.placeholder = 'Add a domain';
  input.setAttribute('aria-label', 'Add a domain');
  input.value = domainDraft;
  input.disabled = savingDomains;
  input.oninput = () => (domainDraft = input.value);
  input.onkeydown = (e) => {
    if (['Enter', ' ', ','].includes(e.key)) {
      e.preventDefault();
      addDomains(input.value);
    }
  };
  input.onpaste = (e) => {
    e.preventDefault();
    input.value = domainDraft = (input.value + ' ' + e.clipboardData.getData('text')).trim();
    addDomains(input.value);
  };
  const note = netNote || net.saved;
  bodyBox.replaceChildren(
    h(
      'div.cols.two',
      column(
        'view',
        h(
          'div.bar',
          input,
          btn(savingDomains ? 'Saving…' : 'Add', () => addDomains(input.value), '', savingDomains),
          note ? h('span.note.' + (note.ok ? 'ok' : 'danger'), note.text) : '',
          space(),
          btn('Edit as file', () => send('domainFile'), 'link quiet', savingDomains),
        ),
        h('p.lead.hint', 'The agent can send data to every domain in this list; its own API works without an entry. example.com is that host only, .example.com also covers every subdomain.'),
        h('div.domain.titles', h('span', 'DOMAIN'), h('span', 'STATUS'), h('span.requests', 'REQUESTS'), h('span.from', 'FROM'), h('span')),
        domainRows(),
        apiRequests(),
      ),
      column('rail', templateSets(), webSearch(), openInternet()),
    ),
  );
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
    hint('In every image. You do not need to add these.'),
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
  const list = column('images', head('Images'));
  const names = [...s.names];
  if (s.creating) names.push(s.name);
  const change = (fn) => {
    if (!dirty || confirmDiscard(fn)) fn();
  };
  function confirmDiscard(fn) {
    if (!dirty) return true;
    const d = h(
      'dialog',
      'Discard unsaved changes?',
      row(
        btn('Cancel', () => d.remove()),
        btn(
          'Discard',
          () => {
            d.remove();
            dirty = false;
            fn();
          },
          'danger',
        ),
      ),
    );
    document.body.append(d);
    d.showModal();
    return false;
  }
  const images = h('div.names');
  list.append(images);
  for (const n of names) {
    const about = [
      s.project && n === s.selected ? 'used by ' + s.project : '',
      dates['claude-sandbox:' + n] ? 'built ' + dates['claude-sandbox:' + n] : 'not built',
    ].filter(Boolean).join(' · ');
    const b = btn(
      [h('span.cut', label(n)), h('small.cut', about)],
      () => change(() => send('select', n)),
      'item tall' + (n === s.name ? ' on' : ''),
      build?.running || (s.creating && n === s.name),
    );
    b.title = label(n) + '\n' + about;
    images.append(b);
  }
  list.append(h('div.block.after', row(btn('New image', () => change(() => send('new')), '', build?.running))));
  if (s.updated)
    list.append(
      h(
        'div.block.update',
        row(btn('Update all', () => send('updateAll'), s.updated.due ? 'primary' : '', build?.running)),
        h('small' + (s.updated.due ? '.warn' : ''), s.updated.text),
        h('small', 'New versions of all programs in all images. Takes a few minutes.'),
      ),
    );
  const name = h('b.cut', label(s.name));
  name.title = label(s.name);
  const changed = h('span.warn.unsaved', 'unsaved changes');
  changed.hidden = !dirty && !s.creating;
  const mark = () => {
    dirty = true;
    changed.hidden = false;
  };
  const title = h(
    'div.bar',
    name,
    changed,
    space(),
    !s.project
      ? ''
      : s.selected === s.name
        ? h('span.ok.cut', '✓ Selected for ' + s.project)
        : btn('Use for this project', () => change(() => send('use')), '', s.creating || build?.running),
    s.name === 'local' ? '' : btn('Duplicate', () => change(() => send('duplicate')), 'link', s.creating || build?.running),
    s.name === 'local' ? '' : btn('Delete', () => send('delete'), 'link danger', s.used || build?.running),
  );
  const form = h('div.form');
  if (s.name === 'local')
    form.append(
      hint('Nothing. This is the clean starting point of every other image.'),
      btn('+ New image', () => change(() => send('new')), '', build?.running),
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
    input.placeholder = '+ Type a package name';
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
    form.append(
      head('Languages'),
      kits,
      reach,
      head('Debian packages'),
      field,
      found,
      notes,
      hint('Programs and libraries from Debian. Press Enter or paste a list, including apt install commands.'),
      head('Build commands', 'optional'),
      commands,
      hint('Runs as root with internet access during the build.'),
      row(
        btn(
          'Open Dockerfile',
          () => {
            if (input.value) add(input.value);
            send('file', r);
          },
          'link',
          build?.running,
        ),
      ),
    );
  }
  const output = h('div');
  output.id = 'output';
  const date = s.built || dates['claude-sandbox:' + s.name];
  title.append(
    build?.running
      ? btn('Cancel', () => send('cancelBuild'), 'red')
      : btn(
          'Build',
          () => {
            const r = s.recipe;
            if (r?.draft) {
              for (const n of r.draft.split(/[,\s]+/))
                if (n && !['sudo', 'apt', 'apt-get', 'install', '-y'].includes(n) && !r.packages.includes(n))
                  r.packages.push(n);
              r.draft = '';
            }
            error = '';
            send('build', r);
          },
          'primary',
        ),
  );
  form.append(hint(date ? 'Built ' + date : ''), output);
  bodyBox.replaceChildren(h('div.cols.image', list, column('view', title, form), column('rail', head('Already included'), block(included()), head('Added in this image'), block(added()))));
  if (s.creating && !build?.running) queueMicrotask(() => document.querySelector('.form .chips input')?.focus());
  outputView();
}
function outputView() {
  const out = document.querySelector('#output');
  if (!out || !build) return;
  out.replaceChildren();
  if (build.running)
    out.append(row(h('span.spin'), 'Building · ' + Math.floor((Date.now() - build.started) / 1000) + 's'));
  else if (build.ok)
    out.append(
      h(
        'p.ok',
        'Build complete' +
          (s.project && s.selected !== s.name
            ? ' · ' + s.project + ' still uses ' + label(s.selected) + '. Press "Use for this project" to switch.'
            : build.runningSession ? ' · From the next session' : ''),
      ),
    );
  else out.append(h('p.danger', build.error || 'Build failed'));
  if (build.lines.length)
    out.append(
      btn(
        (logsOpen ? '▾' : '▸') + ' Build output',
        () => {
          logsOpen = !logsOpen;
          outputView();
        },
        'link',
      ),
      logsOpen || build.running ? h('pre', logsOpen ? build.lines.join('\n') : build.lines.at(-1)) : '',
    );
}
function renderWindows(form) {
  form.append(head('Windows tools'));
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
  if (progress)
    form.append(
      row(
        h('span.spin'),
        progress,
        space(),
        btn('Cancel', () => win('cancel')),
      ),
    );
  if (enabled) {
    form.append(
      row(
        h('div.cap', 'FROM WINGET　' + tools.length),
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
        h('div.name', h('b', t.name), h('code', t.id)),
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
    error = String(e);
    render();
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
  pbNow.receive(m);
}
let lastState = '';
function deliver() {
  clearTimeout(heldTimer);
  heldTimer = undefined;
  const m = held;
  held = undefined;
  if (!m) return;
  const key = JSON.stringify(m.state);
  // The same state again only asks for the diff anew: the file may have changed.
  if (key === lastState) return pbNow.refreshDiff();
  lastState = key;
  pbNow.receive(m);
}
root.addEventListener('focusout', () => {
  if (held) setTimeout(deliver, 250);
});
document.addEventListener('click', (e) => {
  for (const m of root.querySelectorAll('.menu[open]')) if (!m.contains(e.target)) m.removeAttribute('open');
});
window.onmessage = ({ data: m }) => {
  if (m.dock) return receiveDock(m.dock);
  switch (m.type) {
    case 'state':
      if (m.soft && (dirty || s?.creating)) {
        // After an update of everything: new versions, but the edits stay.
        for (const k of ['standard', 'contents', 'built', 'updated']) s[k] = m[k];
        break;
      }
      if (s?.name !== m.name) said = '';
      s = m;
      enabled = s.enabled;
      dirty = false;
      error = '';
      if (!build?.running) build = null;
      break;
    case 'show':
      go(m.page);
      if (m.select) pbNow.select(m.select);
      return;
    case 'settings':
      prefs = m;
      if (page === 'settings') renderBody();
      return;
    case 'network':
      if (m.saved) savingDomains = false;
      savingWeb = false;
      netNote = undefined;
      // What the user is typing stays, unless it was just saved.
      if (m.saved?.ok) domainDraft = '';
      net = m;
      if (page === 'network') renderBody();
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
      error = 'This page has unsaved changes. Press Build to save and build them.';
      break;
    case 'dates':
      dates = m.items;
      if (page === 'image' && !dirty && !s.creating && !build) renderBody();
      return;
    case 'build': {
      const fresh = !build?.running;
      build = { ...m, running: true };
      if (!fresh) return outputView();
      break;
    }
    case 'built':
      build = {
        ...m,
        runningSession: m.running,
        running: false,
        bad: /Debian has no package ([a-z0-9+.-]*[a-z0-9+])/.exec(m.error || '')?.[1],
      };
      logsOpen = false;
      if (page === 'image') renderBody();
      return;
    case 'error':
      if (m.action === 'win' && ['chunk', 'dropStart', 'dropDir', 'dropEnd'].includes(m.kind)) ack?.fail(m.text);
      error = missing && m.kind === 'updates' ? '' : m.text;
      checking = false;
      waiting = '';
      if (m.action === 'build' || m.action === 'updateAll') build = null;
      savingDomains = savingWeb = false;
      break;
    case 'ack':
      ack?.ok();
      return;
    case 'tools':
      files = m.files;
      tools = m.tools;
      enabled = m.enabled;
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
      error = '';
      if (page !== 'settings') return;
      break;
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
pbNow.connect((dock) => api.postMessage({ dock }));
send('ready');
