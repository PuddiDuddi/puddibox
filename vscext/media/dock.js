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
      h('span.brand', 'PUDDIBOX', s.project ? h('span.muted', ' / ' + s.project.name) : null),
      h('button.icon', { type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: function () { act('refresh'); } }, '\u21bb'));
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

  function reviewBlock(s) {
    const out = [];
    if (s.reviewPending) {
      out.push(h('section.block.alert', h('div.label.warn', 'REVIEW PENDING'),
        h('p', 'A previous session ended without a review. The launcher checks the project at the next start.')));
    }
    const a = s.alerts;
    if (!a) return out;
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
    out.push(h('section.block.alert.danger-edge',
      h('div.label', h('span.danger', a.items.length === 1 ? '1 ALERT' : a.items.length + ' ALERTS'), h('span.meta', a.when + (a.kind === 'leftover' ? ' \u00b7 leftover' : ''))),
      h('p.muted.small', 'The agent created or changed files that Windows would run without you reading them. Delete what you did not ask for.'),
      items,
      h('button.link', { type: 'button', onclick: function () { act('showReview'); } }, 'Full report')));
    return out;
  }

  function wsbBlock(s) {
    const w = s.windowsSandbox;
    if (!w) return null;
    let state, stateCls = '', hint;
    if (!w.available) { state = 'not available'; hint = 'wsb.exe is missing. Enable the Windows Sandbox feature (Windows 11 24H2 or newer).'; }
    else if (w.running) { state = 'running'; stateCls = '.ok'; hint = w.lockHeldBy && s.project && w.lockHeldBy !== s.project.id ? 'Used by project ' + w.lockHeldBy + '. Only one Windows Sandbox can run at a time.' : 'Commands from winrun run in it now.'; }
    else if (w.sessionMode && w.sessionMode !== 'None') { state = 'waiting'; hint = 'This session has winrun. The sandbox starts at the first Windows command (about 4 s).'; }
    else if (s.session && w.mode !== 'None') { state = 'next session'; hint = 'The running session started without Windows Sandbox. Stop it and start again to get winrun.'; }
    else if (w.mode !== 'None') { state = 'ready'; hint = 'The next session gets winrun. The sandbox starts at the first Windows command.'; }
    else { state = 'off'; hint = 'Choose a mode to give the next session a Windows machine without network.'; }
    const kids = [h('div.label', h('span', 'WINDOWS SANDBOX'), h('span.meta' + stateCls, state))];
    if (w.available && s.project) {
      const MODES = [['None', 'Off'], ['Headless', 'No window'], ['Gui', 'With desktop']];
      kids.push(h('div.segmented', MODES.map(function (m) {
        return h('button' + (w.mode === m[0] ? '.on' : ''), {
          type: 'button', 'aria-pressed': w.mode === m[0] ? 'true' : 'false',
          onclick: function () { act('setWsbMode', m[0]); },
        }, m[1]);
      })));
    }
    kids.push(h('p.muted.small', hint));
    const row = h('div.row');
    if (w.available && !w.running) row.appendChild(button('Test', 'testWsb', null, 'secondary', 'Start a Windows Sandbox now, run ver, stop it'));
    if (w.hasLog) row.appendChild(button('Command log', 'openWsbLog'));
    if (row.childNodes.length) kids.push(row);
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
      h('p', s.tokenStored ? 'A setup-token is stored in Windows Credential Manager. Sessions use token mode.'
        : 'No token stored. Each project logs in with /login.'),
      h('div.row', button(s.tokenStored ? 'Replace' : 'Store token', 'setToken'),
        s.tokenStored ? button('Remove', 'removeToken', null, 'danger') : null),
    ];
    const extra = s.domains.filter(function (d) { return d.note === 'project'; }).length;
    const doms = s.domains.map(function (d) {
      return h('div.line', h('span.mono', d.name), h('span.meta', d.note));
    });
    doms.push(h('div.row', button('Edit project domains', 'editAllowlist')));
    const img = s.images;
    const imgLine = h('div.line.images',
      h('span', 'Images ', h('span.muted', img.state === 'ok' ? 'built ' + img.built : img.state === 'missing' ? '' : 'unknown')),
      h('button.link', { type: 'button', title: 'Rebuild the sandbox images (updates Claude Code)', onclick: function () { act('rebuildImages'); } }, 'Rebuild'));
    return [
      section('project', 'Project', s.project.id, [h('div.line', h('span.muted', 'id'), h('span.mono', s.project.id))].concat(vols)),
      section('token', 'Token', s.tokenStored ? 'stored' : '/login', token),
      section('allow', 'Allowlist', (s.domains.length - extra) + (extra ? ' + ' + extra : ''), doms),
      img.state === 'missing' ? null : imgLine,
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
    }
    kids.push(othersBlock(s));
    kids.push.apply(kids, reviewBlock(s));
    kids.push(wsbBlock(s));
    kids.push.apply(kids, sections(s));
    root.replaceChildren.apply(root, kids.filter(Boolean));
  }

  window.addEventListener('message', function (e) {
    const m = e.data;
    if (m && m.type === 'state' && m.state && typeof m.state === 'object') {
      try { render(m.state); } catch (err) { root.textContent = 'Dock render failed: ' + err; }
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
