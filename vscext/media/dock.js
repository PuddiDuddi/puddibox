// puddibox dock. Renders the state the extension posts. Every value is set with textContent:
// container names, paths and file names come from the agent and are never parsed as HTML.
(function () {
  'use strict';
  // The full tab shows the same dock on its Overview page (studio.js sets dockHost).
  const host = window.dockHost;
  const wide = !!host;
  const vscode = host ? host.api : acquireVsCodeApi();
  const root = host ? host.root : document.getElementById('root');
  const saved = vscode.getState() || {};
  const open = new Set(Array.isArray(saved.open) ? saved.open : ['image']);

  function act(action, arg) {
    vscode.postMessage({ type: 'action', action: action, arg: arg });
  }

  /** h('div.cls', {title: 'x', onclick: fn}, child, 'text', ...) */
  function h(spec, props) {
    const parts = spec.split('.');
    const el = document.createElement(parts[0] || 'div');
    if (parts.length > 1) el.className = parts.slice(1).join(' ');
    let kids = Array.prototype.slice.call(arguments, 2);
    if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
      kids = [props].concat(kids);
      props = null;
    }
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v === undefined || v === null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'text') el.textContent = String(v);
        else el.setAttribute(k, String(v));
      }
    }
    for (const c of kids.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function button(label, action, arg, cls, title) {
    return h(
      'button.' + (cls || 'secondary'),
      {
        type: 'button',
        title: title,
        onclick: function () {
          act(action, arg);
        },
      },
      label,
    );
  }

  /** A dropdown that sends its value; options: [value, label]. */
  function picker(name, action, value, options) {
    return h(
      'select',
      {
        'aria-label': name,
        onchange: function (e) {
          e.target.blur();
          act(action, e.target.value);
        },
      },
      options.map(function (o) {
        return h('option', { value: o[0], selected: o[0] === value ? '' : null }, o[1]);
      }),
    );
  }

  function section(id, label, meta, body) {
    const d = h(
      'details.section',
      { 'data-id': id },
      h('summary', h('span', label), h('span.meta', meta)),
      h('div.body', body),
    );
    if (open.has(id)) d.setAttribute('open', '');
    d.addEventListener('toggle', function () {
      if (!d.isConnected) return;
      if (d.open) open.add(id);
      else open.delete(id);
      vscode.setState({ tab, open: Array.from(open) });
    });
    return d;
  }

  /** Long lists show the first items and a link for the rest, so one list never fills the panel. */
  const expanded = new Set();
  function limited(id, items, max, draw) {
    // One item more is as short as the link.
    if (items.length <= max + 1) return items.map(draw);
    const all = expanded.has(id);
    return (all ? items : items.slice(0, max)).map(draw).concat(
      h(
        'button.link.rest',
        {
          type: 'button',
          onclick: function () {
            if (all) expanded.delete(id);
            else expanded.add(id);
            render(state);
          },
        },
        all ? 'Show less' : '+ ' + (items.length - max) + ' more',
      ),
    );
  }

  const MODE = { normal: 'Running', bypass: 'Bypass', shell: 'Shell' };

  let tab = saved.tab || 'Session',
    state,
    questions = {},
    live = false,
    urls = new Map();
  const gallery = h('section.block'),
    requests = h('div');
  function switchTab(t) {
    tab = t;
    vscode.setState({ ...vscode.getState(), tab });
    render(state);
  }
  function header(s) {
    return h(
      'header.top',
      h('span.brand', '⬡　puddibox'),
      button('Setup ↗', 'setup', null, 'link', 'Images, Windows tools and network in a full tab'),
    );
  }
  function sessionBlock(s) {
    const ss = s.session;
    return h(
      'div.session',
      h('b.project', { title: s.project.path }, s.project.name),
      wide ? button('Rename', 'rename', null, 'link', 'Give this session a name of your own') : null,
      ss
        ? h('span.ok', { title: ss.since || '' }, '● ' + MODE[ss.mode] + (wide && ss.since ? ' since ' + ss.since : ''))
        : null,
      s.internetOpen ? h('strong.badge', 'Internet open') : null,
      h('i'),
      ss && s.features?.includes('install')
        ? button('Terminal', 'rootShell', null, 'link', 'Root terminal in this sandbox')
        : null,
      ss ? button('■  Stop', 'stop') : button('▶  Start', 'start', null, 'primary', s.provider ? 'Start ' + s.provider.name : ''),
      h(
        'details.menu',
        h('summary', '⋯'),
        h(
          'div',
          ss
            ? button('Show terminal', 'showTerminal')
            : [s.provider?.asks === false ? null : button('Bypass', 'startBypass', null, 'warn'), button('Shell', 'shell')],
          button('Rename…', 'rename'),
          button('Refresh', 'refresh'),
        ),
      ),
    );
  }
  function tabs() {
    return h(
      'div.tabs',
      ['Session', 'Setup'].map((t) =>
        h('button' + (tab === t ? '.selected' : ''), { onclick: () => switchTab(t) }, t),
      ),
    );
  }
  function showQuestions() {
    const { win, install, busy, failure } = questions,
      blocks = [];
    if (win)
      blocks.push(
        h(
          'section.block.alert',
          h('b', 'The agent wants to use Windows'),
          h('p', win.reason),
          h('pre', win.command),
          h('small.clock', { 'data-end': win.expires }),
          h(
            'div.row',
            button('Allow for this session', 'allowWin', win.id, 'primary'),
            button('No', 'denyWin', win.id),
          ),
        ),
      );
    if (busy || install?.started)
      blocks.push(h('section.block', h('div.row', h('span.spin'), 'Installing packages…')));
    else if (install)
      blocks.push(
        h(
          'section.block.alert',
          h('b', 'The agent needs'),
          h('code', install.packages.join(', ')),
          h('p', install.reason),
          h('small', 'Only for this session'),
          h(
            'div.row',
            button('Install', 'installPkg', install.token, 'primary'),
            button('Open terminal', 'pkgShell', install.token),
            button('No', 'refusePkg', install.token),
          ),
        ),
      );
    if (failure) blocks.push(h('section.block.alert', h('pre', failure), button('Open terminal', 'retryShell')));
    requests.replaceChildren(...blocks);
    tick();
  }
  function tick() {
    root.querySelectorAll('.clock').forEach((e) => {
      const n = Math.max(0, Math.ceil((+e.dataset.end - Date.now()) / 1000));
      e.textContent = Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0') + ' left';
    });
    root.querySelectorAll('.age').forEach((e) => {
      const n = Math.max(0, Math.round((Date.now() - Number(e.dataset.ts)) / 1000));
      e.textContent = (n < 60 ? n + 's' : Math.floor(n / 60) + 'm') + ' ago';
    });
  }
  setInterval(tick, 1000);
  function frames(m) {
    live = m.live;
    const old = urls;
    urls = new Map();
    const nodes = m.frames.map((f) => {
      const name = f.name,
        src = old.get(name) || URL.createObjectURL(new Blob([f.bytes], { type: 'image/png' }));
      urls.set(name, src);
      return h(
        'button.shot',
        { title: name.slice(14, -4), onclick: () => act('frame', name) },
        h('img', { src, alt: name.slice(14, -4) }),
      );
    });
    for (const [name, url] of old) if (!urls.has(name)) URL.revokeObjectURL(url);
    gallery.hidden = !nodes.length;
    if (nodes.length) {
      const name = m.frames[0].name;
      gallery.replaceChildren(
        h('div.label', 'Test view', live ? button('Live', 'live', null, 'link') : ''),
        nodes.shift(),
        h('div.line.mono', name.slice(14, -4), h('span.age.muted', { 'data-ts': name.slice(0, 13) })),
        h('div.strip', nodes),
      );
    }
    tick();
  }
  gallery.hidden = true;
  function webBlock(s) {
    const w = s.web;
    if (!w) return;
    const ports = [...new Set([...w.open, ...w.loopback])];
    if (!ports.length && !w.previewPort) return;
    const gui = s.features?.includes('gui');
    return h(
      'section.block',
      h(
        'div.label',
        'Web server',
        h(
          'details.menu',
          h('summary', '⋯'),
          h('div', button(w.previewPort ? 'Close preview' : 'Open preview', 'preview')),
        ),
      ),
      limited('ports', ports, 4, (p) =>
        h(
          'div.line',
          h('code', 'localhost:' + p),
          gui
            ? button('Open ↗', 'openServer', String(p), 'link')
            : button('Open preview', 'preview', null, 'link'),
        ),
      ),
    );
  }
  function othersBlock(s) {
    const others = s.sessions.filter((o) => !o.mine);
    if (!others.length) return null;
    return h(
      'section.block.tight',
      limited('others', others, 3, (o) =>
        h(
          'div.line',
          h('span', { title: o.path }, h('span.muted', 'Other: '), o.name, h('span.muted', ' · ' + MODE[o.mode] + (o.since ? ' · ' + o.since : ''))),
          button('Stop', 'stopOther', o.agent, 'link.danger'),
        ),
      ),
    );
  }

  /** Every running session on this computer, for the full tab. */
  function sessionsBlock(s) {
    const n = s.sessions.length;
    return h(
      'section.sessions',
      h('div.label', h('span', 'Sessions'), h('span.meta', n ? n + ' running' : 'none running')),
      limited('sessions', s.sessions, 8, (o) =>
        h(
          'div.sess' + (o.mine ? '.mine' : ''),
          h('span.dot' + (o.mode === 'bypass' || o.internet ? '.warn' : '.ok'), '●'),
          h('div.who', h('b', o.name), h('span.mono.muted', { title: o.path }, o.path || o.id)),
          h('span', o.provider, h('small', o.image === 'local' ? 'Standard' : o.image || '')),
          h(
            'span' + (o.mode === 'bypass' || o.internet ? '.warn' : ''),
            MODE[o.mode] + (o.internet ? ', internet open' : ''),
            h('small', o.since ? 'since ' + o.since : ''),
          ),
          h(
            'div.does',
            o.mine ? h('span.muted', 'this window') : o.canOpen ? button('Open folder', 'openOther', o.agent, 'link') : null,
            button('Rename', 'rename', o.agent, 'link'),
            button('Stop', 'stopOther', o.agent, 'link.danger'),
          ),
        ),
      ),
    );
  }

  function changesBlock(s) {
    const c = s.changes;
    if (!c || !s.project) return null;
    const kids = [
      h(
        'div.label',
        h('span', 'Changes'),
        h('span.meta', c.total ? c.total + (c.total === 1 ? ' file' : ' files') + ' not committed' : 'none'),
      ),
    ];
    if (c.total) {
      const LETTER = { added: 'A', changed: 'M', deleted: 'D' };
      kids.push(
        h(
          'div.changes',
          c.files.map(function (f) {
            return h(
              'button.file.mono',
              {
                type: 'button',
                title: f.path,
                onclick: function () {
                  act('openChange', f.path);
                },
              },
              h('span.letter.' + f.kind, LETTER[f.kind]),
              h('span.name', f.path),
              f.runs
                ? h(
                    'span.warn.small',
                    { title: 'Tests, a build, an install or CI run code from this file. Read it first.' },
                    'runs code',
                  )
                : null,
            );
          }),
        ),
      );
      kids.push(
        h(
          'div.row',
          button(
            'Review all',
            'reviewChanges',
            null,
            'secondary',
            'All changes since the last commit in one diff',
          ),
          button('Commit\u2026', 'openScm', null, 'secondary', 'Open Source Control'),
          c.total > c.files.length
            ? h('span.muted.small.more', '+ ' + (c.total - c.files.length) + ' more')
            : null,
        ),
      );
    }
    return h('section.block', kids);
  }

  /** Files Windows runs on its own and a normal diff does not show. Empty in almost every session. */
  function alertBlock(s) {
    const a = s.alerts;
    if (!a) return null;
    const items = limited('alerts', a.items, 4, function (it) {
      const actions = [
        h(
          'button.secondary',
          {
            type: 'button',
            onclick: function () {
              act('alertShow', it.path);
            },
          },
          it.entry === 'file' ? (it.change === 'changed' ? 'Diff' : 'Open') : 'Show',
        ),
      ];
      if (it.canDelete)
        actions.push(
          h(
            'button.danger',
            {
              type: 'button',
              onclick: function () {
                act('alertDelete', it.path);
              },
            },
            'Delete',
          ),
        );
      actions.push(
        h(
          'button.secondary',
          {
            type: 'button',
            title: 'I checked it; hide this alert',
            onclick: function () {
              act('alertOk', it.path);
            },
          },
          'OK',
        ),
      );
      return h(
        'div.alert-item',
        h(
          'div.line',
          h(
            'span.mono',
            { title: it.path },
            (it.change === 'added' ? 'new ' : 'changed ') + it.path + (it.entry === 'missing' ? ' (gone)' : ''),
          ),
          null,
        ),
        h('p.reason', it.reason),
        it.detail ? h('p.mono.small.muted', it.detail) : null,
        h('div.row', actions),
      );
    });
    return h(
      'section.block.alert.danger-edge',
      h(
        'div.label',
        h('span.danger', a.items.length === 1 ? '1 ALERT' : a.items.length + ' ALERTS'),
        h('span.meta', a.when + (a.kind === 'leftover' ? ' \u00b7 leftover' : '')),
      ),
      h(
        'p.muted.small',
        'The agent created or changed files that Windows would run without you reading them. Delete what you did not ask for.',
      ),
      items,
    );
  }

  function wsbBlock(s) {
    const w = s.windowsSandbox;
    if (!w) return null;
    let state,
      stateCls = '',
      hint;
    if (!w.available) {
      state = 'not available';
      hint = 'wsb.exe is missing. Enable the Windows Sandbox feature (Windows 11 24H2 or newer).';
    } else if (w.running) {
      state = 'running';
      stateCls = '.ok';
      hint =
        w.lockHeldBy && s.project && w.lockHeldBy !== s.project.id
          ? 'Used by project ' + w.lockHeldBy + '. Only one Windows Sandbox can run at a time.'
          : 'Commands from winrun run in it now.';
    } else if (w.sessionMode && w.sessionMode !== 'None') {
      state = 'waiting';
      hint = 'This session has winrun. The sandbox starts at the first Windows command (about 4 s).';
    } else if (s.session && w.mode !== 'None') {
      state = 'next session';
      hint = 'The running session started without Windows Sandbox. Stop it and start again to get winrun.';
    } else if (w.mode !== 'None') {
      state = '';
      hint = 'The next session can run Windows commands (winrun), without network.';
    } else {
      state = '';
      hint = '';
    }
    const kids = [h('div.label', h('span', 'WINDOWS SANDBOX'), h('span.meta' + stateCls, state))];
    if (w.available && s.project) {
      kids.push(
        h(
          'div.row.pick',
          w.policy
            ? picker('Access', 'policy', w.policy, [
                ['Ask', 'Ask'],
                ['Always', 'Always'],
                ['Off', 'Off'],
              ])
            : null,
          picker('Windows Sandbox', 'setWsbMode', w.policy && w.mode === 'None' ? 'Headless' : w.mode, [
            ...(w.policy ? [] : [['None', 'Off']]),
            ['Headless', 'No window'],
            ['Gui', 'With desktop'],
          ]),
          w.running || (!w.policy && w.mode === 'None')
            ? null
            : button('Test', 'testWsb', null, 'secondary', 'Start a Windows Sandbox now, run ver, stop it'),
          w.hasLog
            ? button('Log', 'openWsbLog', null, 'secondary', 'Commands the agent ran in Windows Sandbox')
            : null,
        ),
      );
    }
    if (w.policy && w.available) hint = w.running ? 'Running' : 'Applies to the next session.';
    if (hint) kids.push(h('p.muted.small', hint));
    return h('section.block', kids);
  }

  function imagesLine(img, cls) {
    if (!img || img.state === 'missing') return null;
    return h(
      'div.line' + cls,
      h('span.muted', img.state === 'ok' ? 'Built ' + img.built : 'Build date unknown'),
      h(
        'button.link',
        {
          type: 'button',
          title: 'Rebuild the sandbox images (updates the agents)',
          onclick: function () {
            act('rebuildImages');
          },
        },
        'Rebuild',
      ),
    );
  }

  function imageBlock(s) {
    const a = s.agentImage;
    if (!a || !s.project) return null;
    const label = function (n) {
      return n === 'local' ? 'Standard' : n;
    };
    const cur =
      a.options.find(function (o) {
        return o.name === a.selected;
      }) || a.options[0];
    const pending = !!s.session && !!a.sessionImage && a.sessionImage !== a.selected;
    const meta = cur.built === false ? 'not built' : pending ? 'next session' : '';
    const kids = [
      h('div.label', h('span', 'IMAGE'), h('span.meta' + (cur.built === false ? '.warn' : ''), meta)),
      h(
        'div.row.pick',
        picker(
          'Agent image',
          'setAgentImage',
          a.selected,
          a.options.map(function (o) {
            return [o.name, label(o.name) + (o.built === false ? ' (not built)' : '')];
          }),
        ),
        a.selected === 'local'
          ? null
          : button('Edit', 'images', null, 'secondary', 'Open the Dockerfile: packages and tools of this image'),
        button('New…', 'createImage', null, 'secondary', 'Create an image with your own packages'),
      ),
    ];
    if (cur.description) kids.push(h('p.muted.small.clamp', { title: cur.description }, cur.description));
    if (pending)
      kids.push(
        h(
          'p.muted.small',
          'The running session uses ' + label(a.sessionImage) + '. Stop it and start again to change the image.',
        ),
      );
    kids.push(imagesLine(s.images, '.small'));
    if (s.updateDue)
      kids.push(h('div.line.small', h('span.warn', s.updateDue), button('Update everything', 'updateImages', null, 'link', 'New versions of everything in all images. Takes a few minutes.')));
    return h('section.block', kids);
  }

  function sections(s) {
    if (!s.project) return [];
    const vols = s.volumes.map(function (v) {
      return h(
        'div.line',
        h('span', v.label + ' ', h('span.mono.muted', { title: v.name }, v.name)),
        v.removable
          ? h(
              'button.link.danger',
              {
                type: 'button',
                onclick: function () {
                  act('removeVolume', v.kind);
                },
              },
              'Remove',
            )
          : h('span.meta', 'in use'),
      );
    });
    const token = [
      s.providers
        ? h('div.row.pick', picker('Agent', 'setProvider', s.provider?.id, s.providers.map((p) => [p.id, p.name])))
        : null,
      s.session && s.sessions[0]?.mine && s.provider && s.sessions[0].provider !== s.provider.name
        ? h('p.muted.small', 'The running session uses ' + s.sessions[0].provider + '.')
        : null,
      s.provider?.asks === false
        ? h('p.muted.small', s.provider.name + ' does not ask before it runs commands here. The container is what keeps them away from Windows.')
        : null,
      s.provider && !s.provider.inImage
        ? h('div.line', h('span.warn', s.provider.name + ' is not in this image yet.'), button('Rebuild', 'rebuildImages', null, 'link'))
        : null,
      h(
        'p',
        s.tokenStored
          ? 'The key is in Windows Credential Manager. The sandbox never gets it.'
          : 'No token or API key is stored. A session cannot start without one.',
      ),
      h(
        'div.row',
        button(s.tokenStored ? 'Replace key' : 'Store key', 'setToken'),
        s.tokenStored ? button('Remove', 'removeToken', null, 'danger') : null,
      ),
    ];
    const doms = limited('domains', s.domainLines || s.domains, 5, function (d) {
      return h('div.line', h('span' + (d.title ? '' : '.mono'), { title: d.title || d.name }, d.name));
    });
    if (!doms.length) doms.push(h('p.muted.small', 'No domain is open. The agent reaches only its own API.'));
    // Known only with a session; each new session starts with the allowlist again.
    const inet = s.session ? s.internetOpen : undefined;
    if (inet)
      doms.unshift(
        h(
          'p.danger.small',
          'All public sites are allowed. New sessions start with the allowlist again. A malicious page could make the agent send your code out.',
        ),
      );
    doms.push(
      h(
        'div.row',
        button(
          'Edit project domains ↗',
          'editAllowlist',
          null,
          'secondary',
          'Add or remove domains of this project',
        ),
        inet === false
          ? button(
              'Allow all sites',
              'setInternet',
              'open',
              'warn',
              'You can switch back at any time. Your local network stays blocked.',
            )
          : null,
        inet
          ? button(
              'Back to allowlist',
              'setInternet',
              'allowlist',
              'secondary',
              'Ends all open connections of the sandbox',
            )
          : null,
      ),
    );
    return [
      section(
        'project',
        'Volumes',
        s.project.id,
        [h('div.line', h('span.muted', 'id'), h('span.mono', s.project.id))].concat(vols),
      ),
      section('token', 'Agent', h('span' + (s.tokenStored ? '' : '.warn'), (s.provider?.name || 'Claude Code') + (s.tokenStored ? '' : ', no key')), token),
      section(
        'allow',
        'Network',
        inet
          ? h('span.danger', 'all sites')
          : h(
              'span' + (s.session && inet === undefined ? '' : '.ok'),
              s.domains.length || 'closed',
            ),
        doms,
      ),
    ];
  }

  function render(s) {
    if (wide) root.className = 'theme-atrament wide';
    else document.body.className = 'theme-' + (s.theme === 'vscode' ? 'vscode' : 'atrament');
    state = s;
    const kids = wide ? [] : [header(s)];
    if (s.problem) {
      kids.push(
        h(
          'section.block.alert',
          h('div.label.danger', s.problem.title.toUpperCase()),
          h('p.mono.small', s.problem.detail),
          h(
            'div.row',
            button('Retry', 'refresh', null, 'primary'),
            s.problem.settings ? button('Settings', 'openSettings') : null,
          ),
        ),
      );
    }
    if (s.launcherInProject) {
      kids.push(
        h(
          'section.block.alert',
          h('div.label.danger', 'LAUNCHER INSIDE A PROJECT'),
          h(
            'p',
            'The launcher is inside ' +
              s.launcherInProject +
              '. The agent can change it. Move it out, or check puddibox.launcherPath.',
          ),
          h('div.row', button('Settings', 'openSettings')),
        ),
      );
    }
    if (s.project && s.images && s.images.state === 'missing') {
      kids.push(
        h(
          'section.block.alert',
          h('div.label.danger', 'IMAGES MISSING'),
          h('p', 'A session cannot start without them: ' + s.images.missing.join(', ')),
          h('div.row', button('Build images', 'rebuildImages', null, 'primary')),
        ),
      );
    }
    if (s.project) {
      const work = [requests, alertBlock(s), gallery, webBlock(s), changesBlock(s), wide ? null : othersBlock(s)];
      const setup = [];
      if (wide) kids.push(sessionsBlock(s));
      kids.push(sessionBlock(s));
      if (!wide) kids.push(tabs(), requests, alertBlock(s));
      if (!wide && tab === 'Session') kids.push(...work.slice(2));
      if (wide || tab !== 'Session') {
        const w = s.windowsSandbox,
          [volumes, token, network] = sections(s);
        if (w)
          setup.push(
            section('windows', 'Windows Sandbox', w.available ? w.policy || w.mode : 'Unavailable', [
              wsbBlock(s),
              questions.denied ? button('Allow after all', 'allowAgain') : null,
              w.available ? button('Windows tools ↗', 'winTools', null, 'link') : null,
            ]),
          );
        const img = s.agentImage;
        if (img)
          setup.push(
            section('image', 'Agent image', img.selected === 'local' ? 'Standard' : img.selected, [
              imageBlock(s),
              button('Manage images ↗', 'images', null, 'link'),
            ]),
          );
        setup.unshift(token);
        setup.push(network, volumes);
      }
      if (wide) kids.push(h('div.main', work), h('div.side', setup));
      else kids.push(...setup);
    } else kids.push(wide ? sessionsBlock(s) : othersBlock(s));
    if (s.version && !wide) kids.push(h('footer.version', 'puddibox ' + s.version));
    root.replaceChildren.apply(root, kids.filter(Boolean));
  }

  // A redraw closes an open dropdown, so skip equal states and wait (at most 10 s) while the
  // dropdown has the focus.
  let shown = '';
  let next = null;
  let timer = 0;

  function draw() {
    clearTimeout(timer);
    timer = 0;
    const s = next;
    next = null;
    if (!s) return;
    const key = JSON.stringify(s);
    if (key === shown) return;
    shown = key;
    try {
      render(s);
    } catch (err) {
      root.textContent = 'Dock render failed: ' + err;
    }
  }

  function receive(m) {
    if (m?.type === 'frames') {
      frames(m);
      return;
    }
    if (m?.type === 'questions') {
      const update = questions.denied !== m.state.denied;
      questions = m.state;
      showQuestions();
      if (state && update) render(state);
      return;
    }
    if (m && m.type === 'state' && m.state && typeof m.state === 'object') {
      next = m.state;
      const el = root.getRootNode().activeElement;
      if (!el || el.tagName !== 'SELECT') draw();
      else if (!timer) timer = setTimeout(draw, 10000);
    }
  }
  if (host) host.receive = receive;
  else window.addEventListener('message', (e) => receive(e.data));
  // Later than the click that took the focus, so the redraw does not swallow that click.
  root.addEventListener('focusout', function () {
    if (next) {
      clearTimeout(timer);
      timer = setTimeout(draw, 250);
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
