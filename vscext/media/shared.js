// Parts that the side bar (dock.js) and the "Now" tab of the page (now.js) both draw. Every value is
// set with textContent: container names, paths, domains and file names come from the agent and are
// never parsed as HTML.
window.pb = (function () {
  'use strict';
  /** Set by the script that uses the parts. */
  const pb = { act: () => {}, redraw: () => {}, root: document.body };

  /** h('div.cls', {title: 'x', onclick: fn}, child, 'text', ...) */
  function h(spec, props) {
    const parts = spec.split('.');
    const el = document.createElement(parts[0] || 'div');
    if (parts.length > 1) el.className = parts.slice(1).filter(Boolean).join(' ');
    let kids = Array.prototype.slice.call(arguments, 2);
    if (props !== undefined && (props === null || typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
      kids = [props].concat(kids);
      props = null;
    }
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v === undefined || v === null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, String(v));
      }
    }
    for (const c of kids.flat(3)) {
      if (c === null || c === undefined || c === false || c === '') continue;
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function button(label, action, arg, cls, title) {
    return h(
      'button' + (cls ? '.' + cls.split(' ').join('.') : ''),
      { type: 'button', title: title, onclick: typeof action === 'function' ? action : () => pb.act(action, arg) },
      label,
    );
  }

  /** A dropdown that sends its value; options: [value, label]. */
  function picker(name, value, options, change) {
    return h(
      'select',
      {
        'aria-label': name,
        onchange: (e) => {
          e.target.blur();
          change(e.target.value);
        },
      },
      options.map((o) => h('option', { value: o[0], selected: o[0] === value ? '' : null }, o[1])),
    );
  }

  const expanded = new Set();
  function limited(id, items, max, draw) {
    // One item more is as short as the link.
    if (items.length <= max + 1) return items.map(draw);
    const all = expanded.has(id);
    return (all ? items : items.slice(0, max)).map(draw).concat(
      button(
        all ? 'Show less' : '+ ' + (items.length - max) + ' more',
        () => {
          if (all) expanded.delete(id);
          else expanded.add(id);
          pb.redraw();
        },
        null,
        'link rest',
      ),
    );
  }

  const head = (title, note, cls) => h('div.head' + (cls ? '.' + cls : ''), h('span', title), h('i'), note ? h('span.note', note) : null);
  const block = (...kids) => h('div.block', kids);
  /** A name that may be longer than its box: cut at the start, the whole of it in the tooltip. */
  const tail = (text, cls) => h('span.cut.tail' + (cls ? '.' + cls : ''), { title: text }, h('bdi', text));
  const kv = (label, value) => h('div.kv', h('span.muted', label), h('span.value', value));
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  const imageName = (n) => (n === 'local' ? 'Standard' : n || 'unknown');
  const mine = (s) => s.sessions.find((x) => x.mine);
  /** Steps without which no session can start; the host settings are checked by the launcher itself. */
  const firstRun = (s) => !!s.setup && !s.session && s.setup.some((x) => x.done === false && x.id !== 'host');

  /** One word for the state of the project, with its colour. */
  function stateOf(s, q) {
    if (s.problem) return { cls: 'danger', text: s.problem.title };
    if (s.session) {
      if (q.win || q.site || (q.install && !q.install.started)) return { cls: 'danger', text: 'Waiting for you' };
      if (s.commit) return { cls: 'warn', text: 'Commit to review' };
      const since = s.session.since ? ' since ' + s.session.since : '';
      if (s.session.mode === 'bypass') return { cls: 'warn', text: 'Bypass' + since };
      if (s.session.mode === 'shell') return { cls: 'ok', text: 'Shell' + since };
      return { cls: 'ok', text: 'Running' + since };
    }
    if (s.starting) return { cls: 'muted', text: 'Starting…' };
    if (s.alerts) return { cls: 'danger', text: plural(s.alerts.items.length, 'file') + ' to check' };
    if (firstRun(s)) return { cls: 'muted', text: 'Setup ' + s.setup.filter((x) => x.done).length + ' of ' + s.setup.length };
    return { cls: 'muted', text: 'Ready' };
  }

  function commandsText(s) {
    if (s.session?.mode === 'bypass') return 'never asks';
    const p = s.session ? s.providers && mine(s) && s.providers.find((x) => x.name === mine(s).provider) : s.provider;
    if ((p && p.asks === false) || (s.session && s.provider?.asks === false && mine(s)?.provider === s.provider.name)) return 'does not ask';
    return 'asks first';
  }

  /** "Claude Code · web-tools · 3 domains · asks first" */
  function summary(s) {
    return [
      s.provider?.name || 'Claude Code',
      s.agentImage ? imageName(s.agentImage.selected) : null,
      s.domains.length ? plural(s.domains.length, 'domain') : 'no domains',
      commandsText(s),
    ]
      .filter(Boolean)
      .join(' · ');
  }

  // ---- Requests of the agent ------------------------------------------------------------

  function requests(q) {
    const { win, install, site, busy, failure } = q;
    const out = [];
    if (win)
      out.push(
        h(
          'section.req',
          h('b.danger', 'Run this in Windows?'),
          win.reason ? h('p', win.reason) : null,
          h('pre', win.command),
          h('small.muted', 'No network · ', h('span.clock', { 'data-end': win.expires })),
          h('div.row', button('Allow for this session', 'allowWin', win.id, 'primary'), button('No', 'denyWin', win.id)),
        ),
      );
    if (site)
      out.push(
        h(
          'section.req',
          h('b.danger', 'Open ' + (site.domains.length > 1 ? 'these domains?' : 'this domain?')),
          h('div.what.mono', site.domains.map((d) => h('div', d))),
          site.reason ? h('p', site.reason) : null,
          h('small.muted', 'The agent can also send data there · ', h('span.clock', { 'data-end': site.expires })),
          h(
            'div.row',
            button('This session', 'siteSession', site.token, 'primary'),
            button('Always for this project', 'siteAlways', site.token),
            button('No', 'siteNo', site.token),
          ),
        ),
      );
    if (busy || install?.started) out.push(h('section.req', h('div.row', h('span.spin'), 'Installing packages…')));
    else if (install)
      out.push(
        h(
          'section.req',
          h('b.danger', 'The agent needs a package'),
          h('div.what.mono', install.packages.join(', ')),
          install.reason ? h('p', install.reason) : null,
          h('small.muted', 'Only for this session'),
          h(
            'div.row',
            button('Install', 'installPkg', install.token, 'primary'),
            button('Root shell (internet)', 'pkgShell', install.token),
            button('No', 'refusePkg', install.token),
          ),
        ),
      );
    if (failure) out.push(h('section.req', h('b.danger', 'Installation failed'), h('pre', failure), h('div.row', button('Root shell (internet)', 'retryShell'))));
    return out;
  }

  // ---- Test screen ----------------------------------------------------------------------

  let urls = new Map();
  let shots = [];
  let live = false;
  function frames(m) {
    live = m.live;
    const old = urls;
    urls = new Map();
    shots = m.frames.map((f) => {
      const src = old.get(f.name) || URL.createObjectURL(new Blob([f.bytes], { type: 'image/png' }));
      urls.set(f.name, src);
      return { name: f.name, src };
    });
    for (const [name, url] of old) if (!urls.has(name)) URL.revokeObjectURL(url);
  }

  function screenBlock() {
    if (!shots.length) return [];
    const label = (n) => n.slice(14, -4);
    const shot = (f) =>
      h('button.shot', { type: 'button', title: label(f.name), onclick: () => pb.act('frame', f.name) }, h('img', { src: f.src, alt: label(f.name) }));
    const [first, ...rest] = shots;
    return [
      head('Test screen'),
      block(
        shot(first),
        h('div.kv', h('span.cut.mono', { title: label(first.name) }, label(first.name)), h('span.age.muted', { 'data-ts': first.name.slice(0, 13) })),
        rest.length ? h('div.strip', rest.map(shot)) : null,
        live ? h('div.row', button('Live view', 'live', null, 'link')) : null,
      ),
    ];
  }

  function tick() {
    pb.root.querySelectorAll('.clock').forEach((e) => {
      const n = Math.max(0, Math.ceil((+e.dataset.end - Date.now()) / 1000));
      e.textContent = Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0') + ' left';
    });
    pb.root.querySelectorAll('.age').forEach((e) => {
      const n = Math.max(0, Math.round((Date.now() - Number(e.dataset.ts)) / 1000));
      e.textContent = (n < 60 ? n + 's' : n < 3600 ? Math.floor(n / 60) + ' min' : Math.floor(n / 3600) + ' h') + ' ago';
    });
  }
  setInterval(tick, 1000);

  // ---- Changes, web server, blocked domains ---------------------------------------------

  const LETTER = { added: 'A', changed: 'M', deleted: 'D' };
  const COLOR = { added: 'ok', changed: 'warn', deleted: 'danger' };
  const RUNS = 'Tests, a build, an install or CI run code from this file. Read it first.';
  function changeRow(f, click, on) {
    return h(
      'button.item.mono' + (on ? '.on' : ''),
      { type: 'button', title: f.path, onclick: click, 'data-path': f.path },
      h('span.mark.' + COLOR[f.kind], LETTER[f.kind]),
      tail(f.path, 'grow'),
      f.runs ? h('span.tag.danger', { title: RUNS }, 'runs code') : null,
    );
  }

  function webBlock(s) {
    const w = s.web;
    if (!w) return [];
    const ports = [...new Set([...w.open, ...w.loopback])];
    if (!ports.length && !w.previewPort) return [];
    const gui = s.features?.includes('gui');
    const close = () => button('Close', 'preview', null, 'link', 'Close the browser window');
    return [
      head('Web server'),
      block(
        limited('ports', ports, 4, (p) => {
          const reachable = w.open.includes(p);
          return h(
            'div.port',
            h(
              'div.kv',
              h('span.mono', 'localhost:' + p),
              h(
                'span.row',
                reachable
                  ? button('Open in browser', 'openBrowser', String(p), 'primary', 'A separate Edge, Chrome or Brave window that can reach only this server')
                  : null,
                gui ? button('VS Code tab', 'openServer', String(p), 'link', 'The browser inside the sandbox, shown in VS Code') : null,
                w.previewPort === p ? close() : null,
              ),
            ),
            reachable ? null : h('p.muted', 'Only on localhost in the sandbox. For your browser, ask the agent to use 0.0.0.0.'),
          );
        }),
        // The server stopped while the browser was open.
        w.previewPort && !ports.includes(w.previewPort) ? h('div.row', close()) : null,
      ),
    ];
  }

  function blockedBlock(s, max) {
    const list = s.net?.blocked || [];
    if (!list.length) return [];
    return [
      head('Blocked', plural(list.length, 'domain')),
      block(
        limited('blocked', list, max, (b) =>
          h('div.kv', tail(b.domain, 'mono'), button('Allow', 'allowDomain', b.domain, '', 'Let this project reach ' + b.domain)),
        ),
      ),
    ];
  }

  /** The commit that the agent proposes. The review itself is a diff in VS Code. */
  function commitBlock(s) {
    const c = s.commit;
    if (!c) return [];
    const go = (label, action, cls, title) => button(label, action, c.id, cls, title);
    const review = go(c.opened ? 'Open review' : 'Review', 'reviewOpen', c.opened ? '' : 'primary', 'All files in one diff. The + next to a line adds a note for the agent.');
    return [
      head('Commit', plural(c.files, 'file')),
      h(
        'div.block.commit',
        h('b.title', c.title),
        c.body ? h('p.body.muted', c.body) : null,
        c.left ? h('small.muted', plural(c.left, 'other change') + ' not in this commit') : null,
        c.files
          ? h('div.row', review, go('Commit', 'reviewCommit', c.opened && !c.notes ? 'primary' : ''))
          : h('p.muted', 'These files have no changes any more.'),
        h(
          'div.row',
          go(c.notes ? 'Send ' + plural(c.notes, 'note') : 'Ask for changes…', 'reviewNotes', c.notes ? 'primary' : 'link'),
          go('Files…', 'reviewFiles', 'link quiet', 'Choose the files of this commit'),
          go('Title…', 'reviewTitle', 'link quiet'),
          go('Dismiss', 'reviewDismiss', 'link quiet'),
        ),
      ),
    ];
  }

  function menu(items) {
    return h('details.menu', h('summary', { title: 'More actions', 'aria-label': 'More actions' }, '⋯'), h('div', items));
  }
  /** Rarer actions of the current state. */
  function moreMenu(s) {
    const can = (f) => s.features?.includes(f);
    const items = s.session
      ? [
          can('attachShell') ? button('Shell', 'shell', null, '', 'A second terminal in this sandbox') : null,
          can('install') ? button('Root shell (internet)', 'rootShell', null, 'warn', 'A terminal as root with open internet, for you. The agent does not get it.') : null,
          s.internetOpen === false ? button('Allow all sites…', 'setInternet', 'open', '', 'Until you switch back or the session ends') : null,
        ]
      : s.starting
        ? []
        : [
            s.provider?.asks === false ? null : button('Bypass', 'startBypass', null, 'warn', 'Start without questions before commands'),
            button('Shell only', 'shell', null, '', 'A terminal in the sandbox, without the agent'),
            button('Choose a conversation…', 'resume'),
            button(s.tokenStored ? 'Replace key' : 'Store key', 'setToken'),
          ];
    return menu([...items, button('Rename…', 'rename'), button('Refresh', 'refresh')]);
  }

  // ---- Setup list -----------------------------------------------------------------------

  const STEPS = {
    wslc: ['WSL containers', 'puddibox cannot reach wslc. Run "wsl --update" in a terminal, then check again.'],
    host: ['Safe host settings', 'Make these once, in a normal PowerShell window.'],
    git: ['Git repository', 'The project needs its own .git folder. Run "git init" in it, or open the main repository.'],
    images: ['Build the images', 'The sandbox runs from images on your PC. Building them downloads the agents and tools. It takes a few minutes, once.'],
    key: ['Store your key', 'The key is kept in Windows Credential Manager. You type it into a terminal, and the sandbox never gets it.'],
  };
  const HOST = {
    safeBare: 'git config --global safe.bareRepository explicit',
    noCwdExe: 'setx NoDefaultCurrentDirectoryInExePath 1',
    loopback: 'wslc settings   (under "session:" set hostLoopback: none, then: wslc system session terminate)',
  };
  /** The step to show: the chosen one, else the first that is not done. */
  const currentStep = (s, chosen) => s.setup.find((x) => x.id === chosen) || s.setup.find((x) => x.done === false) || s.setup[0];

  function stepList(s, chosen, pick) {
    const now = currentStep(s, chosen);
    return s.setup.map((x, i) =>
      h(
        'button.item.step' + (x.done ? '.done' : '') + (x === now ? '.on' : ''),
        { type: 'button', onclick: () => pick(x.id) },
        h('span.mark', x.done ? '✓' : String(i + 1)),
        h('span.grow.cut', STEPS[x.id][0]),
        x.done === undefined ? h('span.tag.muted', 'not checked') : null,
      ),
    );
  }

  function stepAction(step) {
    const id = step.id;
    if (step.done) return null;
    if (id === 'images') return button('Build now', 'rebuildImages', null, 'primary');
    if (id === 'key') return button('Store key', 'setToken', null, 'primary');
    return button('Check again', 'refresh', null, 'primary');
  }

  function stepDetail(step) {
    return [
      h('p', step.done ? 'Done.' : STEPS[step.id][1]),
      step.id === 'host' && !step.done ? (step.missing?.length ? step.missing : Object.keys(HOST)).map((m) => h('pre.command', HOST[m])) : null,
      h('div.row', stepAction(step)),
    ];
  }

  return Object.assign(pb, {
    h, button, picker, limited, head, block, tail, kv, plural, imageName, mine, firstRun, stateOf,
    commandsText, summary, requests, frames, screenBlock, tick, changeRow, webBlock, blockedBlock, commitBlock,
    menu, moreMenu, STEPS, currentStep, stepList, stepDetail, stepAction, RUNS,
  });
})();
