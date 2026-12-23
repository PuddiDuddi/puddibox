// puddibox dock. Renders the state the extension posts. Every value is set with textContent:
// container names, paths and file names come from the agent and are never parsed as HTML.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');
  const saved = vscode.getState() || {};
  const open = new Set(Array.isArray(saved.open) ? saved.open : []);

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
    return h('button.' + (cls || 'secondary'), { type: 'button', title: title, onclick: function () { act(action, arg); } }, label);
  }

  /** A dropdown that sends its value; options: [value, label]. */
  function picker(name, action, value, options) {
    return h('select', {
      'aria-label': name,
      onchange: function (e) { e.target.blur(); act(action, e.target.value); },
    }, options.map(function (o) { return h('option', { value: o[0], selected: o[0] === value ? '' : null }, o[1]); }));
  }

  function section(id, label, meta, body) {
    const d = h('details.section', { 'data-id': id }, h('summary', h('span', label), h('span.meta', meta)), h('div.body', body));
    if (open.has(id)) d.setAttribute('open', '');
    d.addEventListener('toggle', function () {
      if (d.open) open.add(id); else open.delete(id);
      vscode.setState({ open: Array.from(open) });
    });
    return d;
  }

  const MODE = { claude: 'Claude', bypass: 'Bypass', shell: 'Shell' };

  function header(s) {
    return h('header.top',
      h('span.brand', 'PUDDIBOX', s.project ? h('span.muted', ' / ' + s.project.name) : null));
  }

  function sessionBlock(s) {
    const box = h('section.block');
    if (s.session) {
      const ss = s.session;
      box.appendChild(h('div.state',
        h('span.big', h('span.dot' + (ss.mode === 'bypass' ? '.warn' : '.ok'), '\u25cf'), ' ' + MODE[ss.mode]),
        h('span.meta.mono', [ss.since ? 'since ' + ss.since : '', ss.auth].filter(Boolean).join(' \u00b7 '))));
      const row = h('div.row');
      if (s.terminalIntegrated) row.appendChild(button('Show terminal', 'showTerminal', null, 'primary'));
      row.appendChild(button('Stop', 'stop', null, 'danger', 'Stop or kill this session'));
      box.appendChild(row);
      box.appendChild(h('div.containers.mono', ss.containers.map(function (c) {
        return h('span', { title: c.name }, c.role + ' \u25cf');
      })));
    } else {
      box.appendChild(h('div.state', h('span.big', h('span.dot.off', '\u25cb'), ' No session')));
      box.appendChild(h('div.row',
        button('Start Claude', 'start', null, 'primary', 'Ctrl+Alt+C'),
        button('Bypass', 'startBypass', null, 'warn', 'Claude runs every command without asking (Ctrl+Alt+Shift+C)'),
        button('Shell', 'shell', null, 'secondary', 'bash in the same sandbox')));
    }
    return box;
  }

  function othersBlock(s) {
    if (!s.others.length) return null;
    return h('section.block.tight', s.others.map(function (o) {
      return h('div.line',
        h('span', h('span.muted', 'Other: '), h('span.mono', o.id), h('span.muted', ' \u00b7 ' + MODE[o.mode] + (o.since ? ' \u00b7 ' + o.since : ''))),
        h('button.link.danger', { type: 'button', onclick: function () { act('stopOther', o.agent); } }, 'Stop'));
    }));
  }

  function changesBlock(s) {
    const c = s.changes;
    if (!c || !s.project) return null;
    const kids = [h('div.label', h('span', 'CHANGES'), h('span.meta', c.total ? c.total + (c.total === 1 ? ' file' : ' files') + ' not committed' : 'none'))];
    if (c.total) {
      const LETTER = { added: 'A', changed: 'M', deleted: 'D' };
      kids.push(h('div.changes', c.files.map(function (f) {
        return h('button.file.mono', { type: 'button', title: f.path, onclick: function () { act('openChange', f.path); } },
          h('span.letter.' + f.kind, LETTER[f.kind]),
          h('span.name', f.path),
          f.runs ? h('span.warn.small', { title: 'Tests, a build, an install or CI run code from this file. Read it first.' }, 'runs code') : null);
      })));
      kids.push(h('div.row',
        button('Review all', 'reviewChanges', null, 'secondary', 'All changes since the last commit in one diff'),
        button('Commit\u2026', 'openScm', null, 'secondary', 'Open Source Control'),
        c.total > c.files.length ? h('span.muted.small.more', '+ ' + (c.total - c.files.length) + ' more') : null));
    }
    return h('section.block', kids);
  }

  /** Files Windows runs on its own and a normal diff does not show. Empty in almost every session. */
  function alertBlock(s) {
    const a = s.alerts;
    if (!a) return null;
    const items = a.items.map(function (it) {
      const actions = [h('button.secondary', { type: 'button', onclick: function () { act('alertShow', it.path); } },
        it.entry === 'file' ? (it.change === 'changed' ? 'Diff' : 'Open') : 'Show')];
      if (it.canDelete) actions.push(h('button.danger', { type: 'button', onclick: function () { act('alertDelete', it.path); } }, 'Delete'));
      actions.push(h('button.secondary', { type: 'button', title: 'I checked it; hide this alert', onclick: function () { act('alertOk', it.path); } }, 'OK'));
      return h('div.alert-item',
        h('div.line', h('span.mono', { title: it.path }, (it.change === 'added' ? 'new ' : 'changed ') + it.path + (it.entry === 'missing' ? ' (gone)' : '')), null),
        h('p.reason', it.reason),
        it.detail ? h('p.mono.small.muted', it.detail) : null,
        h('div.row', actions));
    });
    return h('section.block.alert.danger-edge',
      h('div.label', h('span.danger', a.items.length === 1 ? '1 ALERT' : a.items.length + ' ALERTS'), h('span.meta', a.when + (a.kind === 'leftover' ? ' \u00b7 leftover' : ''))),
      h('p.muted.small', 'The agent created or changed files that Windows would run without you reading them. Delete what you did not ask for.'),
      items);
  }

  function wsbBlock(s) {
    const w = s.windowsSandbox;
    if (!w) return null;
    let state, stateCls = '', hint;
    if (!w.available) { state = 'not available'; hint = 'wsb.exe is missing. Enable the Windows Sandbox feature (Windows 11 24H2 or newer).'; }
    else if (w.running) { state = 'running'; stateCls = '.ok'; hint = w.lockHeldBy && s.project && w.lockHeldBy !== s.project.id ? 'Used by project ' + w.lockHeldBy + '. Only one Windows Sandbox can run at a time.' : 'Commands from winrun run in it now.'; }
    else if (w.sessionMode && w.sessionMode !== 'None') { state = 'waiting'; hint = 'This session has winrun. The sandbox starts at the first Windows command (about 4 s).'; }
    else if (s.session && w.mode !== 'None') { state = 'next session'; hint = 'The running session started without Windows Sandbox. Stop it and start again to get winrun.'; }
    else if (w.mode !== 'None') { state = ''; hint = 'The next session can run Windows commands (winrun), without network.'; }
    else { state = ''; hint = ''; }
    const kids = [h('div.label', h('span', 'WINDOWS SANDBOX'), h('span.meta' + stateCls, state))];
    if (w.available && s.project) {
      kids.push(h('div.row.pick',
        picker('Windows Sandbox', 'setWsbMode', w.mode, [['None', 'Off'], ['Headless', 'No window'], ['Gui', 'With desktop']]),
        w.running || w.mode === 'None' ? null : button('Test', 'testWsb', null, 'secondary', 'Start a Windows Sandbox now, run ver, stop it'),
        w.hasLog ? button('Log', 'openWsbLog', null, 'secondary', 'Commands the agent ran in Windows Sandbox') : null));
    }
    if (hint) kids.push(h('p.muted.small', hint));
    return h('section.block', kids);
  }

  function imagesLine(img, cls) {
    if (img.state === 'missing') return null;
    return h('div.line' + cls,
      h('span.muted', img.state === 'ok' ? 'Built ' + img.built : 'Build date unknown'),
      h('button.link', { type: 'button', title: 'Rebuild the sandbox images (updates Claude Code)', onclick: function () { act('rebuildImages'); } }, 'Rebuild'));
  }

  function imageBlock(s) {
    const a = s.agentImage;
    if (!a || !s.project) return null;
    const label = function (n) { return n === 'local' ? 'Standard' : n; };
    const cur = a.options.find(function (o) { return o.name === a.selected; }) || a.options[0];
    const pending = !!s.session && !!a.sessionImage && a.sessionImage !== a.selected;
    const meta = cur.built === false ? 'not built' : pending ? 'next session' : '';
    const kids = [h('div.label', h('span', 'IMAGE'), h('span.meta' + (cur.built === false ? '.warn' : ''), meta)),
      h('div.row.pick',
        picker('Agent image', 'setAgentImage', a.selected, a.options.map(function (o) {
          return [o.name, label(o.name) + (o.built === false ? ' (not built)' : '')];
        })),
        a.selected === 'local' ? null : button('Edit', 'editImage', null, 'secondary', 'Open the Dockerfile: packages and tools of this image'),
        button('New\u2026', 'newImage', null, 'secondary', 'Create an image with your own packages'))];
    if (cur.description) kids.push(h('p.muted.small', cur.description));
    if (pending) kids.push(h('p.muted.small', 'The running session uses ' + label(a.sessionImage) + '. Stop it and start again to change the image.'));
    kids.push(imagesLine(s.images, '.small'));
    return h('section.block', kids);
  }

  function sections(s) {
    if (!s.project) return [];
    const vols = s.volumes.map(function (v) {
      return h('div.line', h('span', v.label + ' ', h('span.mono.muted', { title: v.name }, v.name)),
        v.removable ? h('button.link.danger', { type: 'button', onclick: function () { act('removeVolume', v.kind); } }, 'Remove')
          : h('span.meta', 'in use'));
    });
    const token = [
      h('p', s.tokenStored ? 'Stored in Windows Credential Manager, used by all projects.'
        : 'No token stored. Each project logs in with /login.'),
      h('div.row', button(s.tokenStored ? 'Replace' : 'Store token', 'setToken'),
        s.tokenStored ? button('Remove', 'removeToken', null, 'danger') : null),
    ];
    const extra = s.domains.filter(function (d) { return d.note === 'project'; }).length;
    const doms = s.domains.map(function (d) {
      return h('div.line', h('span.mono', d.name), h('span.meta', d.note));
    });
    doms.push(h('div.row', button('Edit project domains', 'editAllowlist', null, 'secondary', 'Open the list as a file, one domain per line')));
    return [
      section('project', 'Project', s.project.id, [h('div.line', h('span.muted', 'id'), h('span.mono', s.project.id))].concat(vols)),
      section('token', 'Token', s.tokenStored ? 'stored' : '/login', token),
      section('allow', 'Allowlist', (s.domains.length - extra) + (extra ? ' + ' + extra : ''), doms),
    ];
  }

  function render(s) {
    document.body.className = 'theme-' + (s.theme === 'vscode' ? 'vscode' : 'atrament');
    const kids = [header(s)];
    if (s.problem) {
      kids.push(h('section.block.alert', h('div.label.danger', s.problem.title.toUpperCase()), h('p.mono.small', s.problem.detail),
        h('div.row', button('Retry', 'refresh', null, 'primary'), s.problem.settings ? button('Settings', 'openSettings') : null)));
    }
    if (s.launcherInProject) {
      kids.push(h('section.block.alert', h('div.label.danger', 'LAUNCHER INSIDE A PROJECT'),
        h('p', 'The launcher is inside ' + s.launcherInProject + '. The agent can change it. Move it out, or check puddibox.launcherPath.'),
        h('div.row', button('Settings', 'openSettings'))));
    }
    if (s.project && s.images && s.images.state === 'missing') {
      kids.push(h('section.block.alert', h('div.label.danger', 'IMAGES MISSING'),
        h('p', 'A session cannot start without them: ' + s.images.missing.join(', ')),
        h('div.row', button('Build images', 'rebuildImages', null, 'primary'))));
    }
    if (s.project) {
      kids.push(sessionBlock(s));
      kids.push(imageBlock(s));
    }
    kids.push(othersBlock(s));
    kids.push(alertBlock(s));
    kids.push(changesBlock(s));
    kids.push(wsbBlock(s));
    kids.push.apply(kids, sections(s));
    if (s.version) kids.push(h('footer.version', 'puddibox ' + s.version));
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
    try { render(s); } catch (err) { root.textContent = 'Dock render failed: ' + err; }
  }

  window.addEventListener('message', function (e) {
    const m = e.data;
    if (m && m.type === 'state' && m.state && typeof m.state === 'object') {
      next = m.state;
      const el = document.activeElement;
      if (!el || el.tagName !== 'SELECT') draw();
      else if (!timer) timer = setTimeout(draw, 10000);
    }
  });
  // Later than the click that took the focus, so the redraw does not swallow that click.
  root.addEventListener('focusout', function () { if (next) { clearTimeout(timer); timer = setTimeout(draw, 250); } });
  vscode.postMessage({ type: 'ready' });
})();
