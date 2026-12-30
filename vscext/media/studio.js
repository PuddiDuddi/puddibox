const api = acquireVsCodeApi(),
  root = document.querySelector('#studio');
const send = (action, arg) => api.postMessage({ action, arg });
const win = (kind, arg) => api.postMessage({ action: 'win', kind, arg });
function h(tag, ...parts) {
  const [type, ...classes] = tag.split('.'),
    el = document.createElement(type);
  el.className = classes.join(' ');
  for (const x of parts.flat())
    if (x != null && x !== false) el.append(x instanceof Node ? x : document.createTextNode(String(x)));
  return el;
}
const btn = (label, fn, cls = '', disabled = false) => {
  const b = h('button.' + cls, label);
  b.disabled = disabled;
  b.onclick = fn;
  return b;
};
const space = () => h('i'),
  row = (...a) => h('div.row', ...a),
  hint = (t) => h('p.hint', t);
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
  page = 'overview',
  prefs,
  net,
  domains,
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
function render() {
  if (!s) return;
  const header = h(
    'header',
    h('strong', '⬡　puddibox'),
    btn('Overview', () => go('overview'), page === 'overview' ? 'on' : ''),
    btn('Images', () => go('images'), page === 'images' ? 'on' : ''),
    btn('Windows tools', showWindows, page === 'windows' ? 'on' : ''),
    btn('Network', () => go('network'), page === 'network' ? 'on' : ''),
    btn('Settings', () => go('settings'), page === 'settings' ? 'on' : ''),
    space(),
    btn(maxed ? 'Restore ↙' : 'Maximize ↗', () => send('maximize'), 'link'),
  );
  root.replaceChildren(header);
  if (error)
    root.append(
      h(
        'div.error',
        error,
        btn('×', () => {
          error = '';
          render();
        }),
      ),
    );
  if (page === 'overview') root.append(h('section', overview));
  else if (page === 'settings') renderSettings();
  else if (page === 'windows') renderWindows();
  else if (page === 'network') renderNetwork();
  else linux();
}
function go(p) {
  page = p;
  error = '';
  render();
  if (p === 'windows' && s?.available) win('list');
  if (p === 'network') send('network');
  if (p === 'settings') setting('load');
}
// Overview is the dock itself, drawn by dock.js in its own style scope.
const overview = document.createElement('div');
{
  const shadow = overview.attachShadow({ mode: 'open' }),
    css = document.createElement('link'),
    main = document.createElement('main');
  css.rel = 'stylesheet';
  css.href = document.body.dataset.dockCss || '';
  main.id = 'root';
  shadow.append(css, main);
  window.dockHost = {
    root: main,
    api: {
      postMessage: (dock) => api.postMessage({ dock }),
      getState: () => ({ open: ['windows', 'image', 'allow', 'token'] }),
      setState() {},
    },
  };
}
const setting = (kind, arg) => api.postMessage({ action: 'settings', kind, arg });
function renderSettings() {
  const form = h('div.form', h('h2', 'Settings'));
  root.append(h('section', form));
  if (!prefs) {
    form.append(hint('Loading…'));
    return;
  }
  if (prefs.note) form.append(h('p.' + (prefs.note.ok ? 'ok' : 'danger'), prefs.note.text));
  const size = prefs.storageSize ? ' · ' + (prefs.storageSize / 1073741824).toFixed(1) + ' GB' : '';
  const folder = (name, dir, about, ...buttons) =>
    h('div.entry', h('div.name', h('b', name), h('code', dir || 'Unknown'), h('small', about)), ...buttons);
  const choice = (name, about, key, options) => {
    const list = h('select', ...options.map(([v, text], i) => Object.assign(h('option', text), { value: i, selected: prefs.options[key] === v })));
    list.setAttribute('aria-label', name);
    list.onchange = () => setting('option', { name: key, value: options[list.value][0] });
    return h('div.entry', h('div.name', h('b', name), h('small', about)), list);
  };
  function agentChoice() {
    const list = h('select', ...prefs.providers.map((p) => Object.assign(h('option', p.name + (p.tokenStored ? '' : ' (no key)')), { value: p.id, selected: p.id === prefs.provider })));
    list.setAttribute('aria-label', 'Program');
    list.onchange = () => setting('provider', list.value);
    return h('div.entry', h('div.name', h('b', 'Program'), h('small', 'Runs in every new session. The first time, the images are rebuilt with it.' + (prefs.providers.find((p) => p.id === prefs.provider)?.asks === false ? ' It does not ask before it runs commands; the container is what keeps them away from Windows.' : ''))), list);
  }
  form.append(
    h('h3', 'Agent'),
    prefs.providers ? agentChoice() : '',
    h(
      'div.entry',
      h(
        'div.name',
        h('b', 'Token or API key'),
        h('small', prefs.token ? 'Stored in Windows Credential Manager, used by all projects. The sandbox never gets it.' : 'Not stored. A session cannot start without one.'),
      ),
      prefs.token && btn('Remove', () => setting('removeToken'), 'danger'),
      btn(prefs.token ? 'Replace' : 'Store key', () => setting('setToken')),
    ),
    h('h3', 'Folders'),
    folder(
      'Images and containers',
      prefs.storage,
      'Built images, logins and chat history. A setting of wslc, shared by all its containers' + size + '.',
      btn('Open', () => setting('open', 'storage'), 'link'),
      btn('Change…', () => setting('storage')),
    ),
    folder(
      'puddibox data',
      prefs.data,
      'Reports, allowlists and Windows tools.',
      btn('Open', () => setting('open', 'data'), 'link'),
      btn('Change…', () => setting('data')),
    ),
    folder(
      'Image recipes',
      prefs.images,
      'One Dockerfile per image, next to the launcher.',
      btn('Open', () => setting('open', 'images'), 'link'),
      btn('Launcher path…', () => setting('launcher')),
    ),
    h('h3', 'Look and behaviour'),
    choice('Sessions open in', 'Where the agent runs on your screen.', 'terminal', [
      ['windowsTerminal', 'Windows Terminal'],
      ['integrated', 'VS Code terminal'],
    ]),
    choice('Dock colours', 'The side bar panel only.', 'dock.theme', [
      ['atrament', 'puddibox'],
      ['vscode', 'VS Code theme'],
    ]),
    (prefs.provider || 'claude') !== 'claude' ? '' : choice('Subscription usage', 'Shown in the status bar.', 'usage.enabled', [
      [true, 'Show'],
      [false, 'Hide'],
    ]),
  );
}
function showWindows() {
  go('windows');
}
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
function renderNetwork() {
  const form = h('div.form');
  root.append(h('section', form));
  if (!net) {
    form.append(hint('Loading…'));
    return;
  }
  if (!net.project) {
    form.append(hint(net.failed ? 'The launcher status could not be read. See the dock.' : 'Open a local project first.'));
    return;
  }
  domains ??= [...net.domains];
  const same = () => !domainDraft.trim() && JSON.stringify(domains) === JSON.stringify(net.domains);
  form.append(row(h('h2', 'Network'), space(), h('span.hint', net.project)));
  if (net.running)
    form.append(
      net.internet
        ? row(
            h('span.danger', 'All public sites are open in this session. The list below is not in use.'),
            space(),
            btn('Back to allowlist', () => send('internet', false), '', savingDomains),
          )
        : row(
            hint('The session reaches only the domains below.'),
            space(),
            net.internet === false && btn('Allow all sites', () => send('internet', true), 'orange', savingDomains),
          ),
    );
  const field = h('div.chips'),
    count = h('span'),
    input = h('input');
  input.placeholder = '+ Type or paste a domain';
  input.value = domainDraft;
  input.disabled = savingDomains;
  const save = btn(savingDomains ? 'Saving…' : 'Save', submit, 'primary');
  const result = h('span.' + (net.saved?.ok ? 'ok' : 'danger'), net.saved?.text || '');
  const sets = h('div.sets'),
    notes = h('div.notes');
  /** A .example.com entry covers the hosts below it. */
  const covered = (d) => domains.some((x) => x === d || (x.startsWith('.') && ('.' + d).endsWith(x)));
  const isOn = (t) => t.domains.every(covered);
  function toggleSet(t) {
    if (isOn(t)) {
      // Domains that another switched-on template needs stay.
      const keep = net.templates.filter((o) => o !== t && isOn(o)).flatMap((o) => o.domains);
      const exact = t.domains.filter((d) => domains.includes(d));
      const own = exact.filter((d) => !keep.includes(d));
      if (!own.length) {
        result.className = 'hint';
        result.textContent = exact.length ? 'Another template that is on uses the same domains.' : 'A wider entry in the list covers these domains.';
        return;
      }
      domains = domains.filter((d) => !own.includes(d));
    } else domains.push(...t.domains.filter((d) => !covered(d)));
    result.textContent = '';
    sync();
  }
  function showSets() {
    const all = net.templates || [];
    sets.replaceChildren(
      ...[...new Set(all.map((t) => t.group))].flatMap((g) => [
        h('div.cap', g.toUpperCase()),
        h(
          'div.kits',
          ...all
            .filter((t) => t.group === g)
            .map((t) => {
              const b = btn((isOn(t) ? '✓ ' : '+ ') + t.name, () => toggleSet(t), 'kit', savingDomains);
              b.title = t.domains.join('\n');
              b.setAttribute('aria-pressed', isOn(t));
              return b;
            }),
        ),
      ]),
    );
    notes.replaceChildren(...all.filter((t) => t.note && isOn(t)).map((t) => h('p.orange', t.note)));
  }
  function sync() {
    showSets();
    count.textContent = domains.length ? '　' + domains.length : '';
    redraw(field, input,
      domains.map((d, i) =>
        h(
          'span.chip' + (domainRe.test(d) ? '' : '.bad'),
          d,
          btn(
            '×',
            () => {
              domains.splice(i, 1);
              result.textContent = '';
              sync();
              input.focus({ preventScroll: true });
            },
            '',
            savingDomains,
          ),
        ),
      ),
    );
    save.disabled = savingDomains || same();
  }
  function add(text) {
    for (const d of toDomains(text)) if (!domains.includes(d)) domains.push(d);
    input.value = domainDraft = '';
    result.textContent = '';
    sync();
    input.focus();
  }
  function submit() {
    if (domainDraft.trim()) add(domainDraft);
    const bad = domains.filter((d) => !domainRe.test(d));
    if (bad.length) {
      result.className = 'danger';
      result.textContent = 'Not a domain: ' + few(bad);
      field.querySelector('.bad')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    savingDomains = true;
    send('saveDomains', { before: net.domains, domains });
    render();
  }
  input.oninput = () => {
    domainDraft = input.value;
    save.disabled = same();
  };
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
  sync();
  form.append(
    h('div.cap', 'PROJECT DOMAINS', count),
    field,
    hint('example.com is that host only. .example.com also covers every subdomain. Full addresses can be pasted.'),
    hint('The agent can send data to every domain in this list. Its own API works without an entry here.'),
    notes,
    row(save, result, space(), btn('Edit as file', () => send('domainFile'), 'link', savingDomains)),
    ...(net.templates?.length
      ? [h('hr'), h('h3', 'Templates'), hint('Click one to put its domains in the list above, then Save. Click again to take them out.'), sets]
      : []),
  );
}
/** Shown like the fields of the editor below: a caption, then one chip per item. */
const chips = (title, items) =>
  items.length ? [h('div.cap', title), h('div.chips.fixed', ...items.map((i) => h('span.chip', i)))] : [];
const versions = (list) => list.map((i) => (i.version ? i.name + ' ' + i.version : i.name));
/** The same first part on every image. Read from the finished Standard image, never written by hand. */
function included() {
  const c = s.standard;
  return [
    h('h3', 'Already included'),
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
function linux() {
  const list = h('nav', h('div.cap', 'IMAGES'));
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
    root.append(d);
    d.showModal();
    return false;
  }
  const images = h('div.names');
  list.append(images);
  for (const n of names)
    images.append(
      btn(
        [h('span', '⬡'), label(n), space(), s.project && n === s.selected ? '✓' : ''],
        () => change(() => send('select', n)),
        n === s.name ? 'chosen' : '',
        build?.running || (s.creating && n === s.name),
      ),
    );
  list.append(btn('+ New image', () => change(() => send('new')), 'link', build?.running));
  if (s.updated)
    list.append(
      h(
        'div.update',
        btn('Update everything', () => send('updateAll'), s.updated.due ? 'primary' : '', build?.running),
        h('small' + (s.updated.due ? '.orange' : ''), s.updated.text),
        h('small', 'New versions of all programs in all images. Takes a few minutes.'),
      ),
    );
  const title = row(
    h('h2', label(s.name)),
    space(),
    !s.project
      ? ''
      : s.selected === s.name
      ? h('span.ok', '✓ Selected for ' + s.project)
      : btn('Use for this project', () => change(() => send('use')), '', s.creating || build?.running),
  );
  const form = h('div.form', title);
  if (s.name !== 'local') {
    const more = h(
      'details.menu',
      h('summary', '⋯'),
      h(
        'div',
        btn('Duplicate', () => change(() => send('duplicate')), '', s.creating || build?.running),
        btn('Delete', () => send('delete'), 'danger', s.used || build?.running),
      ),
    );
    title.append(more);
  }
  form.append(...included(), h('h3', 'Added in this image'));
  if (s.name === 'local')
    form.append(
      hint('Nothing. This is the clean starting point of every other image.'),
      btn('+ New image', () => change(() => send('new')), '', build?.running),
    );
  else if (!s.recipe)
    form.append(
      hint(s.description || ''),
      ...installed(),
      hint('This image is edited in its Dockerfile.'),
      row(
        btn('Duplicate', () => change(() => send('duplicate')), '', build?.running),
        btn('Open Dockerfile', () => send('file'), 'link'),
      ),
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
      dirty = true;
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
                dirty = true;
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
      dirty = true;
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
      dirty = true;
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
      dirty = true;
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
        dirty = true;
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
                dirty = true;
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
      h('div.cap', 'LANGUAGES'),
      kits,
      reach,
      h('div.cap', 'PACKAGES'),
      field,
      found,
      notes,
      hint('Programs and libraries from Debian. Press Enter or paste a list, including apt install commands.'),
      ...installed(r),
      h('div.cap', 'COMMANDS　', h('small', 'Optional')),
      commands,
      hint('Runs as root with internet access during the build.'),
      btn(
        '▸ Dockerfile',
        () => {
          if (input.value) add(input.value);
          send('file', r);
        },
        'link',
        build?.running,
      ),
    );
    if (s.creating && !build?.running) queueMicrotask(() => input.focus());
  }
  const output = h('div');
  output.id = 'output';
  const date = s.built || dates['claude-sandbox:' + s.name];
  form.append(
    h('hr'),
    row(
      build?.running
        ? btn('Cancel', () => send('cancelBuild'), 'danger')
        : btn(
            '▶　Build',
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
      space(),
      hint(date ? 'Built ' + date : ''),
    ),
    output,
  );
  root.append(h('div.layout', list, h('section', form)));
  outputView();
}
function outputView() {
  const out = document.querySelector('#output');
  if (!out || !build) return;
  out.replaceChildren();
  if (build.running)
    out.append(row(h('span.spin'), 'Building · ' + Math.floor((Date.now() - build.started) / 1000) + 's'));
  else if (build.ok)
    out.append(h('p.ok', 'Build complete' + (build.runningSession ? ' · From the next session' : '')));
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
function renderWindows() {
  const form = h('div.form');
  root.append(h('section', form));
  if (!s.available) {
    form.append(hint('Windows Sandbox is unavailable on this computer.'));
    return;
  }
  form.append(
    row(
      h('h2', 'Windows tools'),
      space(),
      btn('Open folder', () => win('folder')),
    ),
    hint('C:\\tools　·　Shared across all projects'),
  );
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
      btn('Test', () => win('test')),
      space(),
      s.running && hint('Changes apply at the next Sandbox start, or next session for a new tools folder.'),
    ),
  );
}
let searchTimer;
function kind(t) {
  return t.kind === 'portable' ? h('span.ok', 'Ready to use') : h('span.orange', 'Installer');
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
window.onmessage = ({ data: m }) => {
  if (m.dock) return window.dockHost.receive?.(m.dock);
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
      return go(m.page);
    case 'settings':
      prefs = m;
      if (page === 'settings') render();
      return;
    case 'network': {
      // Keep what the user is typing, unless this is the answer to Save.
      const old = net?.domains;
      if (m.saved) savingDomains = false;
      if (m.saved?.ok || !old || !domains || !m.domains) domains = undefined;
      else
        domains = [
          ...m.domains.filter((d) => domains.includes(d) || !old.includes(d)),
          ...domains.filter((d) => !old.includes(d) && !m.domains.includes(d)),
        ];
      net = m;
      if (page !== 'network') return;
      const typing = document.activeElement?.closest?.('.chips');
      render();
      if (typing) document.querySelector('.chips input')?.focus();
      return;
    }
    case 'max':
      maxed = m.value;
      break;
    case 'checked':
      return onChecked?.(m.items);
    case 'found':
      return onFound?.(m);
    case 'packagesReady':
      verdicts = {};
      if (page === 'images' && s?.recipe?.packages.length) send('checkPackages', s.recipe.packages);
      return;
    case 'dates':
      dates = m.items;
      if (page === 'images' && !dirty && !s.creating && !build) render();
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
      if (page === 'images') render();
      return;
    case 'error':
      if (m.action === 'win' && ['chunk', 'dropStart', 'dropDir', 'dropEnd'].includes(m.kind)) ack?.fail(m.text);
      error = missing && m.kind === 'updates' ? '' : m.text;
      checking = false;
      waiting = '';
      if (m.action === 'build') build = null;
      savingDomains = false;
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
      if (page !== 'windows') return;
      break;
    case 'missingWinget':
      missing = true;
      break;
    case 'progress':
      progress = m.text;
      error = '';
      if (page !== 'windows') return;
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
      if (page !== 'windows') return;
      {
        const focused = document.activeElement?.classList.contains('search');
        render();
        if (focused) document.querySelector('.search')?.focus();
      }
      return;
    case 'toolDone':
      query = waiting = '';
      results = [];
      info = null;
      if (page !== 'windows') return;
      break;
    default:
      return;
  }
  render();
};
send('ready');
