// Parts that the side bar (dock.js) and the page (queue.js, studio.js) both draw. Every value is
// set with textContent: container names, paths, domains and file names come from the agent and are
// never parsed as HTML.
window.pb = (function () {
  'use strict';
  /** Set by the script that uses the parts. */
  const pb = { act: () => {}, redraw: () => {}, root: document.body, /** Start without questions before commands. */ bypass: false };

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
    for (const c of kids.flat(Infinity)) {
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

  /**
   * The title row of a section with buttons. One order everywhere: text on the left, buttons on the right,
   * the main one last. In a footer and in a request the button that refuses is alone on the left.
   */
  const title = (name, note, ...actions) => h('div.title-row', h('b.cut', { title: name }, name), note ? h('span.muted.cut', { title: note }, note) : null, h('i.grow'), actions);
  const ends = (refuse, ...actions) => h('div.row.ends', refuse && h('span.refuse', refuse), actions);

  const imageName = (n) => (n === 'local' ? 'Standard' : n || 'unknown');
  const mine = (s) => s.sessions.find((x) => x.mine);

  function statusLine(s, q) {
    const st = logic.status(s, q);
    return h('div.row.status', h('span.' + st.cls, '●'), h('span.cut.' + st.cls, { title: st.text }, st.text), st.needs ? h('span.count', { title: 'Action required' }, String(st.needs)) : null);
  }
  /** A running session of another project, with what can be done with it. */
  function otherRow(o) {
    const risk = o.mode === 'bypass' || o.internet;
    const text = [o.mode === 'normal' ? o.provider : o.mode, o.internet ? 'all sites open' : '', o.since].filter(Boolean).join(' · ');
    return h(
      'div.sess',
      h('span.dot.' + (risk ? 'danger' : 'ok'), '●'),
      h(
        'div.stack.grow',
        h('div.cut', { title: o.path || o.id }, o.name),
        h('small' + (risk ? '.danger' : ''), { title: text }, text),
        h('div.row', button('Stop', 'stopOther', o.agent, 'link quiet'), button('Rename', 'rename', o.agent, 'link quiet'), o.canOpen ? button('Open folder', 'openOther', o.agent, 'link') : null),
      ),
    );
  }
  /** The check after a session did not see everything. */
  const incomplete = (s) => s.incomplete ? h('section.req', h('b.danger', 'Check not complete'), h('p.reason', s.incomplete), h('small.muted', 'Files that the agent changed may not be listed. Check the project before you run anything from it on Windows.'), ends(null, button('Dismiss', 'alertOk', '?incomplete'))) : null;
  /** A row of the queue. */
  const todoRow = (t, on, click) =>
    h(
      'button.item.tall' + (on ? '.on' : ''),
      { type: 'button', onclick: click, 'data-item': t.id },
      h('span.dot.' + (t.level < 3 ? 'danger' : t.level === 3 ? 'warn' : 'muted'), '●'),
      h('span.grow.stack', h('span', t.title), h('small.cut', { title: t.about }, t.about)),
      t.expires ? h('small.clock', { 'data-end': t.expires }) : null,
    );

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

  /** `id`: only this one. */
  function requests(q, id) {
    const { win, install, site, busy, failure } = q;
    const out = [];
    if (win && (!id || id === 'win'))
      out.push(
        h(
          'section.req',
          h('b.danger', 'Windows command'),
          win.reason ? h('p', win.reason) : null,
          h('pre', win.command),
          h('small.muted', 'No network · ', h('span.clock', { 'data-end': win.expires })),
          ends(button('Deny', 'denyWin', win.id), button('Allow for this session', 'allowWin', win.id, 'primary')),
        ),
      );
    if (site && (!id || id === 'site'))
      out.push(
        h(
          'section.req',
          h('b.danger', 'Domain access'),
          h('div.what.mono', site.domains.map((d) => h('div', d))),
          site.reason ? h('p', site.reason) : null,
          h('small.muted', 'The agent can also send data there · ', h('span.clock', { 'data-end': site.expires })),
          ends(
            button('Deny', 'siteNo', site.token),
            button('This project', 'siteAlways', site.token, '', 'Also for the next sessions'),
            button('This session', 'siteSession', site.token, 'primary'),
          ),
        ),
      );
    if (id && id !== 'install') return out;
    if (busy || install?.started) out.push(h('section.req', h('div.row', h('span.spin'), 'Installing packages…')));
    else if (install)
      out.push(
        h(
          'section.req',
          h('b.danger', 'Package installation'),
          h('div.what.mono', install.packages.join(', ')),
          install.reason ? h('p', install.reason) : null,
          h('small.muted', 'Only for this session · ', h('span.clock', { 'data-end': install.expires })),
          ends(button('Deny', 'refusePkg', install.token), button('Root shell (internet)', 'pkgShell', install.token), button('Install', 'installPkg', install.token, 'primary')),
        ),
      );
    if (failure) out.push(h('section.req', h('b.danger', 'Installation failed'), h('pre', failure), ends(button('Dismiss', 'dismissFailure'), button('Root shell (internet)', 'retryShell'))));
    return out;
  }
  /** Requests in a space of their own, while the queue is not on screen. */
  const requestSpace = (q) => {
    const all = requests(q);
    return all.length ? [head('Agent requests', String(all.length), 'danger'), all] : null;
  };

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

  const shotName = (n) => n.slice(14, -4);
  function screenBlock() {
    const open = live ? h('div.row', button('Live view ↗', 'live', null, 'link')) : null;
    if (!shots.length) return live ? [head('Test screen'), block(open)] : [];
    const label = shotName;
    const shot = (f) =>
      h('button.shot', { type: 'button', title: label(f.name), onclick: () => pb.act('frame', f.name) }, h('img', { src: f.src, alt: label(f.name) }));
    const [first, ...rest] = shots;
    return [
      head('Test screen'),
      block(
        shot(first),
        h('div.kv', h('span.cut.mono', { title: label(first.name) }, label(first.name)), h('span.age.muted', { 'data-ts': first.name.slice(0, 13) })),
        rest.length ? h('div.strip', rest.slice(0, 4).map(shot)) : null,
        open,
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

  // ---- Web server -----------------------------------------------------------------------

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
                w.previewPort === p ? close() : null,
                gui ? button('Live view ↗', 'openServer', String(p), 'link', 'The browser inside the sandbox, in the Screen page') : null,
                reachable
                  ? button('Open in browser', 'openBrowser', String(p), 'primary', 'A separate Edge, Chrome or Brave window that can reach only this server')
                  : null,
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

  function menu(items, label) {
    return h('details.menu' + (label ? '.labelled' : ''), h('summary', { title: label ? null : 'More actions', 'aria-label': label ? null : 'More actions' }, label ? label + ' ▾' : '⋯'),
      // A choice closes the menu.
      h('div', { onclick: (e) => e.target.closest('button') && e.currentTarget.parentNode.removeAttribute('open') }, items));
  }
  /** Rarer actions of the current state. */
  function moreMenu(s, ...extra) {
    const can = (f) => s.features?.includes(f);
    const items = s.session
      ? [
          // A Windows Terminal window cannot be brought to the front from here.
          s.terminalIntegrated ? button('Show terminal', 'showTerminal') : null,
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
    return menu([...items, button('Rename…', 'rename'), button('Refresh', 'refresh'), ...extra]);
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

  /** The one main button for the state of the session. */
  function mainButton(s, quiet) {
    if (s.starting) return h('button.primary', { type: 'button', disabled: '' }, 'Starting…');
    if (s.session) return button('■ Stop', 'stop');
    if (!s.project || logic.setupLeft(s).length) return null;
    return button('▶ Start session', pb.bypass && s.provider?.asks !== false ? 'startBypass' : 'start', null, quiet ? '' : 'primary', s.provider ? 'Start ' + s.provider.name : '');
  }

  /** Widths of the columns that the user can drag, by name. The defaults and upper limits are in studio.css. */
  const MIN = { queue: 240 };
  pb.saveWidth = () => {};
  /** 0 is the default width. */
  function setWidth(name, px, save) {
    if (!(name in MIN)) return;
    const w = px > 0 ? Math.round(Math.max(MIN[name], Math.min(px, 2000))) : 0;
    const css = document.documentElement.style;
    if (w) css.setProperty('--w-' + name, w + 'px');
    else css.removeProperty('--w-' + name);
    if (save) pb.saveWidth(name, w);
  }
  /** The left border of the column that it is in: drag it, or use the arrow keys. A double click resets it. */
  function grip(name, label) {
    const column = () => g.parentElement.getBoundingClientRect();
    let grabbed = 0, moved = false;
    const g = h('div.grip', {
      role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': label, title: 'Drag to resize, double-click to reset',
      ondblclick: () => setWidth(name, 0, true),
      onkeydown: (e) => {
        const d = { ArrowLeft: 20, ArrowRight: -20 }[e.key];
        if (!d) return;
        e.preventDefault();
        setWidth(name, column().width + d, true);
      },
      onpointerdown: (e) => {
        if (e.button) return;
        e.preventDefault();
        g.focus();
        g.setPointerCapture(e.pointerId);
        g.classList.add('on');
        grabbed = e.clientX - column().left;
        moved = false;
      },
      onpointermove: (e) => {
        if (!g.hasPointerCapture(e.pointerId)) return;
        moved = true;
        setWidth(name, Math.max(1, column().right - e.clientX + grabbed));
      },
      onlostpointercapture: () => {
        g.classList.remove('on');
        // What is stored is the width on screen, not one beyond the limit.
        if (moved) setWidth(name, column().width, true);
      },
    });
    return g;
  }
  /** A redraw would take the border out of the hand. */
  const dragging = () => !!document.querySelector('.grip.on');

  return Object.assign(pb, {
    setWidth, grip, dragging,
    h, button, picker, limited, head, block, tail, kv, plural, imageName, mine, title, ends, incomplete, statusLine, todoRow, otherRow, mainButton,
    commandsText, summary, requests, requestSpace, frames, screens: () => ({ live, shots }), shotName, screenBlock, tick, webBlock,
    menu, moreMenu, STEPS, currentStep, stepList, stepDetail, stepAction,
  });
})();
