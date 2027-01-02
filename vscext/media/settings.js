// The settings that the side bar and the Settings page both show. Loaded after shared.js.
window.pbSettings = (function () {
  'use strict';
  const { h, head, block, button, picker, plural } = pb;
  /** `send` is set by the script that uses the parts; it goes to src/settings.ts. */
  const parts = { send: () => {} };
  const setting = (kind, arg) => parts.send(kind, arg);
  const btn = (label, fn, cls) => button(label, fn, null, cls);

  /** A setting: what it is on the left, its controls on the right. */
  const field = (name, about, ...controls) => h('div.field', h('div.name', h('b', name), about ? h('small', about) : ''), h('div.row', ...controls));
  function selectOf(name, options, current, change) {
    const list = h('select', ...options.map(([v, text], i) => Object.assign(h('option', text), { value: i, selected: current === v })));
    list.setAttribute('aria-label', name);
    list.onchange = () => {
      list.blur();
      change(options[list.value][0]);
    };
    return list;
  }

  function allProjects(prefs) {
    if (!prefs) return [head('All projects'), block(h('p.hint', 'Loading…'))];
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
          prefs.token ? btn('Remove', () => setting('removeToken'), 'link danger') : '',
          btn(prefs.token ? 'Replace' : 'Store key', () => setting('setToken')),
        ),
        choice('Sessions open in', 'Where the agent runs on your screen.', 'terminal', [['windowsTerminal', 'Windows Terminal'], ['integrated', 'VS Code terminal']]),
        choice('Colours', 'Of the side bar and the puddibox page.', 'dock.theme', [['atrament', 'puddibox'], ['vscode', 'Follow VS Code']]),
        (prefs.provider || 'claude') !== 'claude' ? '' : choice('Subscription usage', 'Shown in the status bar.', 'usage.enabled', [[true, 'Show'], [false, 'Hide']]),
      ),
      head('Folders'),
      h(
        'div.fields',
        folder('Images and containers', prefs.storage, 'Built images, logins and chat history. A setting of wslc, shared by all its containers' + size + '.',
          btn('Open', () => setting('open', 'storage'), 'link'), btn('Change…', () => setting('storage'))),
        folder('puddibox data', prefs.data, 'Reports, allowlists and Windows tools.',
          btn('Open', () => setting('open', 'data'), 'link'), btn('Change…', () => setting('data'))),
        folder('Image recipes', prefs.images, 'One Dockerfile per image, next to the launcher.',
          btn('Open', () => setting('open', 'images'), 'link'), btn('Launcher path…', () => setting('launcher'))),
      ),
    ];
  }

  const VOLUMES = {
    config: ['Conversations and settings', 'The agent settings and conversation history of this project.'],
    venv: ['Python environment', 'The Linux .venv of this project.'],
    uvCache: ['uv cache', 'Downloaded Python packages of this project.'],
  };
  /** The folders that the sandbox keeps apart from Windows, and what deletes them. */
  function dependencies(d) {
    if (!d) return '';
    return field(
      'Dependencies',
      [
        'Packages and build output of the sandbox stay between sessions, also a bad package. ',
        d.folders ? plural(d.folders, 'folder') + ' besides .venv.' : '',
        d.extra.length ? [h('br'), 'Added for this project: ', h('code', d.extra.join(', '))] : '',
      ],
      d.state === 'idle' ? btn('Reset dependencies…', () => pb.act('resetDependencies'), 'link danger') : h('span.muted', d.state === 'busy' ? 'in use' : 'Resetting…'),
    );
  }
  /** `page`: on the puddibox page, where Storage has the volumes. */
  function thisProject(v, denied, page) {
    if (!v?.project) return [];
    return [
      head('This project: ' + v.project.name),
      h(
        'div.fields',
        field('Name', 'Shown for this project and in window titles.', h('span.cut', v.project.name), btn('Rename…', () => pb.act('rename'))),
        v.envFiles
          ? field('.env files', 'Hidden from the next session on, so that the agent does not read them by accident. Keep real secrets outside the project.',
              v.envFiles === 'saving' ? h('span.muted', 'Saving…') : picker('.env files', v.envFiles === 'shown' ? 'show' : 'hide', [['hide', 'Hidden'], ['show', 'Visible']], (x) => pb.act('envFiles', x)))
          : '',
        v.windowsSandbox ? h('div.wsb', windows(v, true, denied), h('p.hint', 'Applies to the next session.')) : '',
        page ? '' : v.volumes.map((x) =>
          field(VOLUMES[x.kind][0], [VOLUMES[x.kind][1], ' ', h('code', x.name)],
            x.removable ? btn('Delete…', () => pb.act('removeVolume', x.kind), 'link danger') : h('span.muted', 'in use')),
        ),
        page ? '' : dependencies(v.dependencies),
      ),
    ];
  }

  /** Windows Sandbox of the project: access, window, and what there is to do with it. */
  const windows = (s, extra, denied) => {
    const w = s.windowsSandbox;
    if (!w) return null;
    if (!w.available)
      return h('p.muted', 'wsb.exe is missing. Enable the Windows Sandbox feature (Windows 11 24H2 or newer).');
    const other = w.running && w.lockHeldBy && s.project && w.lockHeldBy !== s.project.id;
    return [
      h(
        'div.kv',
        extra ? h('b', 'Windows Sandbox') : h('span.muted', 'Windows Sandbox'),
        h(
          'span.row.value',
          w.policy
            ? picker('Access', w.policy, [['Ask', 'Ask'], ['Always', 'Always'], ['Off', 'Off']], (v) => pb.act('policy', v))
            : null,
          picker(
            'Windows Sandbox',
            w.policy && w.mode === 'None' ? 'Headless' : w.mode,
            [...(w.policy ? [] : [['None', 'Off']]), ['Headless', 'No window'], ['Gui', 'With desktop']],
            (v) => pb.act('setWsbMode', v),
          ),
        ),
      ),
      other ? h('p.muted', 'Used by project ' + w.lockHeldBy + '. Only one Windows Sandbox can run at a time.') : null,
      extra
        ? h(
            'div.row',
            w.hasLog ? button('Log', 'openWsbLog', null, 'link', 'Commands the agent ran in Windows Sandbox') : null,
            w.running ? null : button('Test', 'testWsb', null, '', 'Start a Windows Sandbox now, run ver, stop it'),
            denied ? button('Allow after all', 'allowAgain') : null,
          )
        : null,
    ];
  };

  return Object.assign(parts, { field, selectOf, allProjects, thisProject, windows });
})();
