// puddibox side bar: the most urgent item with its buttons, then the rest of the queue. While the puddibox
// page is on screen it is the list of sessions, so nothing is shown twice. Parts come from shared.js.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');
  const { h, button, limited, head, block, plural, title, ends } = pb;
  const act = (action, arg) => vscode.postMessage({ type: 'action', action: action, arg: arg });
  pb.act = act;
  pb.root = root;

  let state;
  let questions = {};
  let chosenStep;
  /** The settings are open in the side bar; prefs: what src/settings.ts sent. */
  let inSettings = false;
  let prefs;

  function showSettings(on) {
    inSettings = on;
    prefs = undefined;
    pbSettings.send(on ? 'load' : 'close');
    render();
    root.querySelector('.sb').scrollTop = 0;
    root.querySelector('.brand button:last-child').focus();
  }
  pbSettings.send = (kind, arg) => vscode.postMessage({ type: 'settings', kind: kind, arg: arg });

  function brand() {
    const page = state.wide ? null : button('Maximize ↗', 'setup', null, 'link quiet', 'Open the puddibox page');
    return inSettings
      ? h('header.brand', h('span.cut', 'Settings'), h('i.grow'), button('Close', () => showSettings(false), null, 'link'))
      : h('header.brand', h('span.cut', '⬡ puddibox'), h('i.grow'), page, button('⚙', () => showSettings(true), null, 'link', 'Settings'));
  }

  const settings = () =>
    h(
      'div.sb',
      // A request of the agent runs out, so it stays in view.
      pb.requestSpace(questions),
      pbSettings.thisProject(state, questions.denied),
      state.windowsSandbox?.available ? title('Windows tools', '', button('Open ↗', 'winTools', null, 'link', 'Opens the puddibox page')) : null,
      pbSettings.allProjects(prefs),
    );

  const others = () => state.sessions.filter((o) => !o.mine);
  const elsewhere = (max) => (others().length ? [title('Other projects', plural(others().length, 'session')), limited('others', others(), max, pb.otherRow)] : null);

  function sessionList() {
    return h(
      'div.sb',
      state.project
        ? [title('This project', '', button('Rename', 'rename', null, 'link quiet')), h('div.block', h('b.cut', { title: state.project.path }, state.project.name), h('div.own', pb.statusLine(state, questions), state.session ? pb.mainButton(state) : null))]
        : null,
      elsewhere(6),
    );
  }

  const open = (id) => () => act('openItem', id);
  const ACTIONS = {
    launcher: () => button('VS Code settings', 'openSettings', null, 'primary'),
    internet: () => button('Back to allowlist', 'setInternet', 'allowlist', 'primary', 'Ends all open connections of the sandbox'),
    images: () => button('Build images', 'rebuildImages', null, 'primary'),
    review: () => button('Review ↗', open('review'), null, 'primary'),
    left: () => button('Review ↗', open('left'), null, 'primary'),
  };
  /** The first item, with all that is needed to decide it. */
  function card(t) {
    if (['win', 'site', 'install'].includes(t.id)) return pb.requests(questions, t.id);
    if (t.id === 'setup') return setup();
    if (t.id === 'incomplete') return pb.incomplete(state);
    return h('section.req' + (t.level === 3 ? '.calm' : ''), h('b' + (t.level === 2 ? '.danger' : ''), t.title), h('p', t.about), ends(null, ACTIONS[t.id]?.()));
  }

  function setup() {
    const step = pb.currentStep(state, chosenStep);
    return [
      title('Setup', state.setup.filter((x) => x.done).length + ' of ' + state.setup.length),
      pb.stepList(state, chosenStep, (id) => {
        chosenStep = id;
        render();
      }),
      h('div.block.after', ends(button('Details ↗', open('setup'), null, 'link'), pb.stepAction(step))),
    ];
  }

  function idle() {
    const s = state;
    const img = s.agentImage?.options.find((o) => o.name === s.agentImage.selected);
    const last = s.lastSession;
    return [
      h(
        'div.block.after',
        h('div.muted', pb.summary(s)),
        s.provider && !s.provider.inImage ? h('div.kv', h('span.warn', s.provider.name + ' is not in this image.'), button('Rebuild', 'rebuildImages', null, 'link')) : null,
        img?.built === false && s.images?.state !== 'missing' ? h('div.kv', h('span.warn', 'This image is not built.'), button('Build', 'rebuildImages', null, 'link')) : null,
      ),
      last && !s.starting ? [title('Last session', last.when), block(ends(null, button('Choose a conversation…', 'resume', null, 'link quiet'), button('Continue', 'continue', null, '', 'Continue the last conversation')))] : null,
    ];
  }

  function running() {
    const w = state.windowsSandbox;
    return [
      pb.screenBlock(),
      pb.webBlock(state),
      w && w.sessionMode && w.sessionMode !== 'None' ? title('Windows Sandbox', w.running ? 'running' : 'waiting', w.hasLog ? button('Log', 'openWsbLog', null, 'link') : null) : null,
      questions.denied ? title('Windows commands', 'denied', button('Allow', 'allowAgain')) : null,
    ];
  }

  function problem() {
    const p = state.problem;
    return h('section.req', h('b.danger', p.title), h('p.mono', p.detail), ends(p.settings ? button('VS Code settings', 'openSettings') : null, button('Retry', 'refresh', null, 'primary')));
  }

  function queue() {
    const s = state;
    if (s.problem || !s.project) return h('div.sb', s.problem ? problem() : null, elsewhere(6));
    const all = logic.todo(s, questions), needs = logic.urgent(all), rest = all.filter((t) => t.level === 4);
    const row = (t) => pb.todoRow(t, false, open(t.id));
    return h(
      'div.sb',
      needs.length ? card(needs[0]) : null,
      needs.length > 1 ? [title('Next', String(needs.length - 1)), needs.slice(1).map(row)] : null,
      rest.length ? [title('Low priority', String(rest.length)), rest.map(row)] : null,
      s.session ? running() : logic.setupLeft(s).length ? null : idle(),
      elsewhere(2),
    );
  }

  function render() {
    const s = state;
    if (!s) return;
    document.body.classList.remove('theme-atrament', 'theme-vscode');
    document.body.classList.add('theme-' + (s.theme === 'vscode' ? 'vscode' : 'atrament'));
    const scroll = root.querySelector('.sb')?.scrollTop || 0;
    const menuOpen = !!root.querySelector('.menu[open]');
    const kids = [brand()];
    if (inSettings) kids.push(settings());
    else if (s.wide) kids.push(sessionList());
    else {
      if (s.project) {
        const needs = logic.urgent(logic.todo(s, questions)).length;
        kids.push(h('div.state', h('h1.cut', { title: s.project.path }, s.project.name), h('div.row.line', pb.statusLine(s, questions), h('i.grow'), pb.moreMenu(s), pb.mainButton(s, needs > 0))));
      }
      kids.push(queue());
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
    } else if (m?.type === 'settings') {
      prefs = m;
      if (inSettings) render();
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
