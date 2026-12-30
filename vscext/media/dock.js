// puddibox side bar: what you act on now. While the puddibox page is on screen it is only the list
// of sessions, so nothing is shown twice. Parts come from shared.js.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');
  const { h, button, limited, head, block, tail, plural } = pb;
  const act = (action, arg) => vscode.postMessage({ type: 'action', action: action, arg: arg });
  pb.act = act;
  pb.root = root;

  let state;
  let questions = {};
  let chosenStep;

  const look = (path) => act('look', path);
  const toPage = (label, action) => block(h('div.row', button(label + ' ↗', action, null, 'link')));

  function brand() {
    return h('header.brand', h('span.cut', '⬡ puddibox'), button('⚙', 'settings', null, 'link', 'Settings'));
  }

  const others = () => state.sessions.filter((o) => !o.mine);
  const otherText = (o) => [o.mode === 'normal' ? o.provider : o.mode, o.internet ? 'internet open' : '', o.since].filter(Boolean).join(' · ');

  /** A running session of another project, with what can be done with it. */
  function otherRow(o) {
    const risk = o.mode === 'bypass' || o.internet;
    return h(
      'div.sess',
      h('span.dot.' + (risk ? 'danger' : 'ok'), '●'),
      h(
        'div.stack.grow',
        h('div.cut', { title: o.path || o.id }, o.name),
        h('small' + (risk ? '.danger' : ''), { title: otherText(o) }, otherText(o)),
        h(
          'div.row',
          o.canOpen ? button('Open folder', 'openOther', o.agent, 'link') : null,
          button('Rename', 'rename', o.agent, 'link quiet'),
          button('Stop', 'stopOther', o.agent, 'link quiet'),
        ),
      ),
    );
  }

  function sessionList() {
    const st = pb.stateOf(state, questions);
    const rest = others();
    return h(
      'div.sb',
      state.project ? h('div.cap', 'THIS PROJECT') : null,
      state.project
        ? h(
            'div.sess.on',
            h('span.dot.' + st.cls, '●'),
            h(
              'div.stack.grow',
              h('div.cut', { title: state.project.path }, state.project.name),
              h('small.' + st.cls, st.text),
              h('div.row', button('Rename', 'rename', null, 'link quiet')),
            ),
          )
        : null,
      rest.length ? h('div.cap', 'ELSEWHERE') : null,
      limited('others', rest, 6, otherRow),
    );
  }

  function alerts() {
    const a = state.alerts;
    if (!a) return [];
    return [
      head('Check these', String(a.items.length), 'danger'),
      h('p.lead.muted', 'Windows could run these files without you reading them. ' + a.when + (a.kind === 'leftover' ? ' · leftover' : '')),
      limited('alerts', a.items, 4, (it) =>
        h(
          'div.block.alert-item',
          tail((it.change === 'added' ? 'new ' : 'changed ') + it.path + (it.entry === 'missing' ? ' (gone)' : ''), 'mono'),
          h('span.muted.reason', it.reason),
          h(
            'div.row',
            button('Look ↗', () => look(it.path)),
            it.canDelete ? button('Delete', 'alertDelete', it.path, 'red') : null,
            button('Keep', 'alertOk', it.path, 'link quiet', 'I checked it; hide this alert'),
          ),
        ),
      ),
    ];
  }

  function changes() {
    const c = state.changes;
    if (!c || !c.total) return [];
    return [
      head('Changes', plural(c.total, 'file')),
      c.files.slice(0, 5).map((f) => pb.changeRow(f, () => look(f.path))),
      h(
        'div.block.after',
        h(
          'div.row',
          button('Review ' + plural(c.total, 'change') + ' ↗', () => look(), null, state.commit ? '' : 'primary'),
          button('Commit…', 'openScm', null, 'link', 'Open Source Control'),
        ),
      ),
    ];
  }

  function setup() {
    const step = pb.currentStep(state, chosenStep);
    return [
      head('Setup', state.setup.filter((x) => x.done).length + ' of ' + state.setup.length),
      pb.stepList(state, chosenStep, (id) => {
        chosenStep = id;
        render();
      }),
      h('div.block.after', h('div.row', pb.stepAction(step), button('What is this? ↗', 'setup', null, 'link'))),
    ];
  }

  function idle() {
    const s = state;
    const img = s.agentImage?.options.find((o) => o.name === s.agentImage.selected);
    const last = s.lastSession;
    return [
      h(
        'div.block.start',
        s.starting
          ? h('button.primary', { type: 'button', disabled: '' }, 'Starting…')
          : button('▶ Start session', 'start', null, 'primary', s.provider ? 'Start ' + s.provider.name : ''),
        h('div.muted', pb.summary(s)),
        !s.tokenStored ? h('div.row', h('span.warn', 'No key stored.'), button('Store key', 'setToken', null, 'link')) : null,
        s.provider && !s.provider.inImage ? h('div.row', h('span.warn', s.provider.name + ' is not in this image.'), button('Rebuild', 'rebuildImages', null, 'link')) : null,
        img?.built === false ? h('div.row', h('span.warn', 'This image is not built.'), button('Build', 'rebuildImages', null, 'link')) : null,
      ),
      last && !s.starting
        ? [
            head('Last session'),
            block(
              h(
                'div.kv',
                h('span.muted', last.when + (last.leftover ? ' · leftover' : '')),
                button('Continue', 'continue', null, 'link', 'Continue the last conversation'),
              ),
              h('div.row', button('Choose a conversation…', 'resume', null, 'link quiet')),
            ),
          ]
        : null,
      s.updateDue ? [head('Images'), block(h('div.kv', h('span.muted', s.updateDue), button('Update all', 'updateImages', null, '', 'New versions of everything in all images. Takes a few minutes.')))] : null,
    ];
  }

  function running() {
    const s = state;
    const w = s.windowsSandbox;
    return [
      pb.blockedBlock(s, 3),
      pb.webBlock(s),
      pb.screenBlock(),
      head('Network', s.internetOpen ? 'all sites' : plural(s.domains.length, 'domain')),
      toPage('Network settings', 'network'),
      w && w.sessionMode && w.sessionMode !== 'None'
        ? [head('Windows Sandbox', w.running ? 'running' : 'waiting'), w.hasLog ? block(h('div.row', button('Log', 'openWsbLog', null, 'link'))) : null]
        : null,
    ];
  }

  function banners() {
    const s = state;
    const out = [];
    if (s.problem)
      out.push(
        h(
          'section.req',
          h('b.danger', s.problem.title),
          h('p.mono', s.problem.detail),
          h('div.row', button('Retry', 'refresh', null, 'primary'), s.problem.settings ? button('Settings', 'openSettings') : null),
        ),
      );
    if (s.launcherInProject)
      out.push(
        h(
          'section.req',
          h('b.danger', 'Launcher inside a project'),
          h('p', 'The launcher is inside ' + s.launcherInProject + '. The agent can change it. Move it out, or check puddibox.launcherPath.'),
          h('div.row', button('Settings', 'openSettings')),
        ),
      );
    if (s.project && s.images?.state === 'missing' && !pb.firstRun(s))
      out.push(h('section.req', h('b.danger', 'Images missing'), h('p', 'A session cannot start without them.'), h('div.row', button('Build images', 'rebuildImages', null, 'primary'))));
    if (s.internetOpen)
      out.push(
        h(
          'section.req',
          h('b.danger', 'All public sites are open'),
          h('p', 'A malicious page could make the agent send your code out. New sessions start with the allowlist again.'),
          h('div.row', button('Back to allowlist', 'setInternet', 'allowlist', '', 'Ends all open connections of the sandbox')),
        ),
      );
    out.push(...pb.requests(questions));
    return out;
  }

  function render() {
    const s = state;
    if (!s) return;
    document.body.classList.remove('theme-atrament', 'theme-vscode');
    document.body.classList.add('theme-' + (s.theme === 'vscode' ? 'vscode' : 'atrament'));
    const scroll = root.querySelector('.sb')?.scrollTop || 0;
    const menuOpen = !!root.querySelector('.menu[open]');
    const kids = [brand()];
    if (s.wide) kids.push(sessionList());
    else {
      const st = pb.stateOf(s, questions);
      if (s.project)
        kids.push(h('div.state', h('h1.cut', { title: s.project.path }, s.project.name), h('span.' + st.cls, st.text)));
      if (s.project)
        kids.push(
          h(
            'div.bar',
            // A Windows Terminal window cannot be brought to the front from here.
            s.session && s.terminalIntegrated ? button('Show terminal', 'showTerminal', null, 'link') : null,
            h('i.grow'),
            pb.moreMenu(s),
            s.session ? button('■ Stop', 'stop') : null,
          ),
        );
      const first = pb.firstRun(s);
      kids.push(
        h(
          'div.sb',
          banners(),
          s.project
            ? [
                alerts(),
                first ? setup() : !s.session ? idle() : null,
                pb.commitBlock(s),
                changes(),
                s.session ? running() : null,
                questions.denied ? block(h('div.row', button('Allow Windows commands after all', 'allowAgain'))) : null,
                !first && !s.session ? toPage('All sessions and options', 'setup') : null,
                first && s.alerts ? idle() : null,
              ]
            : null,
        ),
      );
      const rest = others();
      if (rest.length) kids[kids.length - 1].append(h('div.else', h('div.cap', 'ALSO RUNNING'), limited('others', rest, 2, otherRow)));
    }
    if (s.version) kids.push(h('footer.version', 'puddibox ' + s.version));
    root.replaceChildren(...kids);
    if (menuOpen) root.querySelector('.menu')?.setAttribute('open', '');
    const sb = root.querySelector('.sb');
    if (sb) sb.scrollTop = scroll;
    pb.tick();
  }
  pb.redraw = render;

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
      state = s;
      render();
    } catch (err) {
      root.textContent = 'Dock render failed: ' + err;
    }
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m?.type === 'frames') {
      pb.frames(m);
      render();
    } else if (m?.type === 'questions') {
      questions = m.state;
      render();
    } else if (m?.type === 'state' && m.state && typeof m.state === 'object') {
      next = m.state;
      const el = document.activeElement;
      if (!el || el.tagName !== 'SELECT') draw();
      else if (!timer) timer = setTimeout(draw, 10000);
    }
  });
  // Later than the click that took the focus, so the redraw does not swallow that click.
  root.addEventListener('focusout', () => {
    if (next) {
      clearTimeout(timer);
      timer = setTimeout(draw, 250);
    }
  });
  // The menu of rarer actions closes on a click elsewhere.
  document.addEventListener('click', (e) => {
    for (const m of root.querySelectorAll('.menu[open]')) if (!m.contains(e.target)) m.removeAttribute('open');
  });
  vscode.postMessage({ type: 'ready' });
})();
