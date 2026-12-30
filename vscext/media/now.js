// The "Now" tab of the puddibox page, and the parts of its header that follow the session: the same
// state as the side bar gets (dock/data.ts). studio.js places them. Parts come from shared.js.
window.pbNow = (function () {
  'use strict';
  const { h, button, picker, limited, head, block, tail, kv, plural, imageName } = pb;
  let post = () => {};
  const page = {
    state: undefined,
    questions: {},
    /** Set by studio.js: 'all' redraws the page, 'diff' only the middle column. */
    changed: () => {},
    go: () => {},
  };
  let selected, diff, chosenStep, bypass = false;

  function act(action, arg) {
    post({ type: 'action', action, arg });
  }
  pb.act = act;

  page.connect = (send) => {
    post = send;
    post({ type: 'ready' });
  };

  const alertsOf = (s) => (s.alerts ? s.alerts.items : []);
  const filesOf = (s) => s.changes?.files || [];

  /** The file that the middle column shows: the chosen one, else the first that needs a look. */
  function pickFile(s) {
    const known = (p) => alertsOf(s).some((a) => a.path === p) || filesOf(s).some((f) => f.path === p);
    if (!selected || !known(selected)) selected = alertsOf(s)[0]?.path ?? filesOf(s)[0]?.path;
    return selected;
  }

  page.refreshDiff = () => askDiff();
  function askDiff() {
    const s = page.state;
    if (s?.project && pickFile(s)) post({ type: 'action', action: 'diff', arg: selected });
  }

  page.select = (path) => {
    if (path) selected = path;
    askDiff();
    page.changed('all');
  };

  page.receive = (m) => {
    if (m.type === 'frames') {
      pb.frames(m);
      page.changed('all');
    } else if (m.type === 'questions') {
      page.questions = m.state;
      page.changed('all');
    } else if (m.type === 'state' && m.state && typeof m.state === 'object') {
      page.state = m.state;
      askDiff();
      page.changed('all');
    } else if (m.type === 'diff' && m.path === selected) {
      const next = { path: m.path, diff: m.diff };
      if (JSON.stringify(next) === JSON.stringify(diff)) return;
      diff = next;
      page.changed('diff');
    }
  };

  // ---- Header ---------------------------------------------------------------------------

  page.header = () => {
    const s = page.state;
    if (!s?.project) return { name: 'puddibox', state: s ? pb.stateOf(s, page.questions) : undefined, actions: [], blocked: 0 };
    const actions = [
      s.session && s.terminalIntegrated ? button('Show terminal', 'showTerminal', null, 'link') : null,
      pb.moreMenu(s),
      s.session
        ? button('■ Stop', 'stop')
        : s.starting
          ? h('button.primary', { type: 'button', disabled: '' }, 'Starting…')
          : pb.firstRun(s)
            ? null
            : startButton(s),
    ];
    return { name: s.project.name, path: s.project.path, state: pb.stateOf(s, page.questions), actions, blocked: s.net?.blocked.length || 0 };
  };

  function startButton(s) {
    const risky = bypass && s.provider?.asks !== false;
    return button('▶ Start session', risky ? 'startBypass' : 'start', null, 'primary', s.provider ? 'Start ' + s.provider.name : '');
  }

  // ---- Banners, on every tab ------------------------------------------------------------

  const banner = (title, text, ...actions) => h('section.req.banner', h('b.danger', title), text ? h('p.grow', text) : null, h('div.row', actions));

  page.banners = () => {
    const s = page.state;
    if (!s) return [];
    const out = [];
    if (s.launcherInProject)
      out.push(
        banner(
          'Launcher inside a project',
          'The launcher is inside ' + s.launcherInProject + '. The agent can change it. Move it out, or check puddibox.launcherPath.',
          button('Settings', 'openSettings'),
        ),
      );
    if (s.project && s.images?.state === 'missing' && !pb.firstRun(s))
      out.push(banner('Images missing', 'A session cannot start without them: ' + s.images.missing.join(', '), button('Build images', 'rebuildImages', null, 'primary')));
    if (s.internetOpen)
      out.push(
        banner(
          'All public sites are open',
          'A malicious page could make the agent send your code out. New sessions start with the allowlist again.',
          button('Back to allowlist', 'setInternet', 'allowlist', '', 'Ends all open connections of the sandbox'),
        ),
      );
    out.push(...pb.requests(page.questions));
    for (const e of out) e.classList.add('banner');
    return out;
  };

  // ---- Columns --------------------------------------------------------------------------

  const column = (id, ...kids) => h('section.col.' + id, { 'data-col': id }, kids);

  function fileList(s, max) {
    return limited('files', filesOf(s), max, (f) => pb.changeRow(f, () => page.select(f.path), f.path === selected));
  }

  function changesColumn(s) {
    const a = s.alerts;
    const c = s.changes;
    const commit = c?.total
      ? h(
          'div.block.after',
          h(
            'div.row',
            button('Review all', 'reviewChanges', null, '', 'All changes since the last commit in one diff'),
            button('Commit…', 'openScm', null, '', 'Open Source Control'),
          ),
          c.total > c.files.length ? h('span.muted', 'The list shows the first ' + c.files.length + '. "Review all" opens every file.') : null,
        )
      : null;
    return column(
      'files',
      pb.commitBlock(s),
      a
        ? [
            head('Check these', String(a.items.length), 'danger'),
            limited('alerts', a.items, 8, (it) =>
              h(
                'button.item.tall' + (it.path === selected ? '.on' : ''),
                { type: 'button', onclick: () => page.select(it.path), 'data-path': it.path },
                h('span.mark.danger', '!'),
                h(
                  'span.grow.stack',
                  tail(it.path, 'mono'),
                  h('small', (it.change === 'added' ? 'New' : 'Changed') + (it.entry === 'missing' ? ', gone' : '') + '. ' + it.reason),
                  it.detail ? h('small.mono', it.detail) : null,
                ),
              ),
            ),
          ]
        : null,
      c ? [head(a ? 'All changes' : 'Changes', c.total ? plural(c.total, 'file') : 'none'), fileList(s, 100), commit] : null,
    );
  }

  function diffLines(d) {
    const rows = d.lines.map((l) =>
      l.t === '@'
        ? h('div.hunk', h('span'), h('span'), h('em'), h('code', '@@ ' + l.s))
        : h(
            'div' + (l.t === '+' ? '.add' : l.t === '-' ? '.del' : ''),
            h('span', l.a === undefined ? '' : String(l.a)),
            h('span', l.b === undefined ? '' : String(l.b)),
            h('em', l.t === ' ' ? '' : l.t),
            h('code', l.s),
          ),
    );
    return h('div.diff', rows, d.more ? h('p.muted.more', '+ ' + d.more + ' more lines. Open it in VS Code.') : null);
  }

  function diffColumn(s) {
    const path = selected;
    if (!path) return column('view', h('p.empty.muted', 'No changes since the last commit.'));
    const alert = alertsOf(s).find((a) => a.path === path);
    const file = filesOf(s).find((f) => f.path === path);
    const d = diff?.path === path ? diff.diff : undefined;
    const bar = h(
      'div.bar',
      tail(path, 'mono'),
      alert ? h('span.danger.why', alert.reason) : file?.runs ? h('span.danger.why', { title: pb.RUNS }, 'runs code: ' + pb.RUNS) : null,
      h('i.grow'),
      alert?.canDelete ? button('Delete file', 'alertDelete', path, 'red') : null,
      alert ? button(alert.entry === 'file' ? 'Open in VS Code' : 'Show in Explorer', 'alertShow', path) : button('Open in VS Code', 'openChange', path),
      alert ? button('Keep', 'alertOk', path, 'link quiet', 'I checked it; hide this alert') : null,
      file ? button('Undo this file', 'undo', path, 'link quiet', 'Back to the last commit, after a question') : null,
    );
    return column(
      'view',
      bar,
      d ? [d.note ? h('p.note.muted', d.note) : null, d.lines.length ? diffLines(d) : null] : h('p.empty.muted', 'Reading…'),
    );
  }

  /** Windows Sandbox of the project: access, window, and what there is to do with it. */
  page.windowsControls = (s, extra) => {
    const w = s.windowsSandbox;
    if (!w) return null;
    if (!w.available)
      return h('p.muted', 'wsb.exe is missing. Enable the Windows Sandbox feature (Windows 11 24H2 or newer).');
    const other = w.running && w.lockHeldBy && s.project && w.lockHeldBy !== s.project.id;
    return [
      h(
        'div.kv',
        h('span.muted', 'Windows Sandbox'),
        h(
          'span.row.value',
          w.policy
            ? picker('Access', w.policy, [['Ask', 'Ask'], ['Always', 'Always'], ['Off', 'Off']], (v) => act('policy', v))
            : null,
          picker(
            'Windows Sandbox',
            w.policy && w.mode === 'None' ? 'Headless' : w.mode,
            [...(w.policy ? [] : [['None', 'Off']]), ['Headless', 'No window'], ['Gui', 'With desktop']],
            (v) => act('setWsbMode', v),
          ),
        ),
      ),
      other ? h('p.muted', 'Used by project ' + w.lockHeldBy + '. Only one Windows Sandbox can run at a time.') : null,
      extra
        ? h(
            'div.row',
            w.running ? null : button('Test', 'testWsb', null, '', 'Start a Windows Sandbox now, run ver, stop it'),
            w.hasLog ? button('Log', 'openWsbLog', null, '', 'Commands the agent ran in Windows Sandbox') : null,
            questions().denied ? button('Allow after all', 'allowAgain') : null,
          )
        : null,
    ];
  };
  const questions = () => page.questions;

  function lastSession(s) {
    const last = s.lastSession;
    if (!last) return null;
    return [
      head('Last session', last.leftover ? 'leftover' : ''),
      block(
        kv(last.leftover ? 'Checked' : 'Ended', last.when),
        h('p.muted', last.flagged ? plural(last.flagged, 'file') + ' to check.' : 'Nothing that Windows would run without you reading it is open.'),
        h(
          'div.row',
          button('Continue', 'continue', null, '', 'Continue the last conversation'),
          button('Choose a conversation…', 'resume', null, 'link'),
        ),
      ),
    ];
  }

  function nextSession(s) {
    const img = s.agentImage;
    const cur = img?.options.find((o) => o.name === img.selected);
    const asks = s.provider?.asks !== false;
    return [
      head('Next session uses'),
      block(
        s.providers
          ? h('div.kv', h('span.muted', 'Agent'), picker('Agent', s.provider?.id, s.providers.map((p) => [p.id, p.name]), (v) => act('setProvider', v)))
          : null,
        img
          ? h(
              'div.kv',
              h('span.muted', 'Image'),
              picker(
                'Image',
                img.selected,
                img.options.map((o) => [o.name, imageName(o.name) + (o.built === false ? ' (not built)' : '')]),
                (v) => act('setAgentImage', v),
              ),
            )
          : null,
        h(
          'div.kv',
          h('span.muted', 'Commands'),
          asks
            ? picker('Commands', bypass ? 'bypass' : 'ask', [['ask', 'Ask me first'], ['bypass', 'Don’t ask (bypass)']], (v) => {
                bypass = v === 'bypass';
                page.changed('all');
              })
            : h('span.value', { title: s.provider.name + ' does not ask before it runs commands here. The container is what keeps them away from Windows.' }, 'does not ask'),
        ),
        page.windowsControls(s, false),
        h('div.kv', h('span.muted', 'Network'), h('span.value', s.domains.length ? plural(s.domains.length, 'domain') : 'no domains', ' ', button('Change', () => page.go('network'), null, 'link'))),
        s.tokenStored ? null : h('div.row', h('span.warn', 'No key stored.'), button('Store key', 'setToken', null, 'link')),
        s.provider && !s.provider.inImage ? h('div.row', h('span.warn', s.provider.name + ' is not in this image.'), button('Rebuild', 'rebuildImages', null, 'link')) : null,
        h('div.row', s.starting ? h('button.primary', { type: 'button', disabled: '' }, 'Starting…') : startButton(s), button('Shell only', 'shell', null, 'link')),
      ),
      img
        ? [
            head('Images'),
            block(
              h(
                'div.kv',
                h('span.muted', s.updateDue || (cur?.built === false ? 'Not built' : s.images?.built ? 'Built ' + s.images.built : 'Build date unknown')),
                h('span.row', button('Rebuild', 'rebuildImages', null, 'link', 'Build the image of this project now (updates the agents)'), s.updateDue ? button('Update all', 'updateImages', null, '', 'New versions of everything in all images. Takes a few minutes.') : null),
              ),
            ),
          ]
        : null,
      s.setup?.some((x) => x.id === 'host' && x.done === false)
        ? [head('Host settings'), block(pb.stepDetail(s.setup.find((x) => x.id === 'host')))]
        : null,
    ];
  }

  function rail(s) {
    const me = pb.mine(s);
    const w = s.windowsSandbox;
    return [
      pb.blockedBlock(s, 8),
      pb.webBlock(s),
      pb.screenBlock(),
      head('This session'),
      block(
        kv('Agent', me?.provider || s.provider?.name || ''),
        s.provider && me && me.provider !== s.provider.name ? h('p.muted', 'The next session uses ' + s.provider.name + '.') : null,
        kv('Image', imageName(s.agentImage?.sessionImage || me?.image)),
        s.agentImage?.sessionImage && s.agentImage.sessionImage !== s.agentImage.selected ? h('p.muted', 'The next session uses ' + imageName(s.agentImage.selected) + '.') : null,
        h('div.kv', h('span.muted', 'Network'), h('span.value', s.internetOpen ? h('span.danger', 'all sites') : plural(s.domains.length, 'domain'))),
        kv('Commands', pb.commandsText(s)),
        w
          ? h(
              'div.kv',
              h('span.muted', 'Windows Sandbox'),
              h('span.value', !w.available ? 'not available' : w.running ? 'running' : w.sessionMode && w.sessionMode !== 'None' ? 'waiting' : 'not in this session'),
            )
          : null,
        h(
          'div.row',
          w?.hasLog ? button('Log', 'openWsbLog', null, 'link') : null,
          page.questions.denied ? button('Allow after all', 'allowAgain') : null,
          s.web?.open.length || s.web?.loopback.length ? null : h('span.muted', 'No web server.'),
        ),
      ),
    ];
  }

  /** Sessions of other projects. They are in the side bar; here only while that is closed. */
  function elsewhere(s) {
    const others = s.sessions.filter((o) => !o.mine);
    if (s.sidebar !== false || !others.length) return null;
    return [
      head('Elsewhere', String(others.length)),
      block(
        limited('elsewhere', others, 5, (o) =>
          h(
            'div.stack',
            h('div.cut', { title: o.path || o.id }, o.name),
            h('small' + (o.mode === 'bypass' || o.internet ? '.danger' : ''), [o.provider, o.mode, o.since].filter(Boolean).join(' · ')),
            h('div.row', o.canOpen ? button('Open folder', 'openOther', o.agent, 'link') : null, button('Stop', 'stopOther', o.agent, 'link quiet')),
          ),
        ),
      ),
    ];
  }

  function firstRun(s) {
    const step = pb.currentStep(s, chosenStep);
    const pick = (id) => {
      chosenStep = id;
      page.changed('all');
    };
    return h(
      'div.cols.first',
      column('files', head('Set up ' + s.project.name, s.setup.filter((x) => x.done).length + ' of ' + s.setup.length), pb.stepList(s, chosenStep, pick)),
      column(
        'view',
        head(pb.STEPS[step.id][0]),
        h('div.block.narrow', pb.stepDetail(step)),
        head('What protects you'),
        h('div.block.narrow', h('p', 'The agent sees only this project. It reaches only the domains you allow. It never gets your key.')),
        elsewhere(s),
      ),
    );
  }

  page.body = () => {
    const s = page.state;
    if (!s) return h('p.empty.muted', 'Loading…');
    if (s.problem)
      return h(
        'div.cols.one',
        column(
          'view',
          head(s.problem.title),
          h('div.block.narrow', h('p.mono', s.problem.detail), h('div.row', button('Retry', 'refresh', null, 'primary'), s.problem.settings ? button('Settings', 'openSettings') : null)),
          elsewhere(s),
        ),
      );
    if (pb.firstRun(s) && !s.alerts) return firstRun(s);
    pickFile(s);
    if (s.session) return h('div.cols.three', changesColumn(s), diffColumn(s), column('rail', rail(s), elsewhere(s)));
    if (s.alerts)
      return h(
        'div.cols.three',
        changesColumn(s),
        diffColumn(s),
        column(
          'rail',
          head('Session ended'),
          block(
            h('p', s.alerts.when),
            h('p.muted', 'Windows could run the marked files without you reading them. Delete what you did not ask for.'),
            s.alerts.kind === 'leftover' ? h('p.muted', 'The session ended without a check, so your own edits since its start are listed too.') : null,
          ),
          nextSession(s),
          elsewhere(s),
        ),
      );
    if (s.changes?.total || s.commit)
      return h('div.cols.three', changesColumn(s), diffColumn(s), column('rail', lastSession(s), nextSession(s), elsewhere(s)));
    return h(
      'div.cols.two',
      column(
        'view',
        lastSession(s) || [head('No session yet'), block(h('p.muted', 'Changed files and their differences show here while the agent works.'))],
        s.changes ? [head('Changes', 'none'), block(h('p.muted', 'Everything is committed.'))] : null,
        elsewhere(s),
      ),
      column('rail', nextSession(s)),
    );
  };

  return page;
})();
