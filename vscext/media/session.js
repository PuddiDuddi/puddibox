// The Session page: a dashboard of the last hour and of the limits, and the six settings of a session.
// Numbers come from src/dock/data.ts. Nothing here sets HTML or inline styles: the policy of the page forbids both.
window.pbSession = (function () {
  'use strict';
  const { h, plural, imageName } = pb;
  const MINUTES = 60;
  const page = { go: () => {}, send: () => {}, diffs: () => ({}), screens: () => ({ live: false, shots: [] }) };

  // ---- Pictures ---------------------------------------------------------------------------------

  const NS = 'http://www.w3.org/2000/svg';
  function draw(tag, attrs, ...kids) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    e.append(...kids.flat().filter(Boolean));
    return e;
  }
  const ICON = {
    agent: 'M5 8h14v10H5zM12 8V4M9 12v2M15 12v2M2 12v3M22 12v3',
    image: 'M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
    ask: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5',
    never: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM12 8v5M12 16v.5',
    win: 'M3 5l8-1v7H3zM13 4l8-1v8h-8zM3 13h8v7l-8-1zM13 13h8v8l-8-1z',
    look: 'M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.5 15.5L21 21',
    net: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    file: 'M6 3h8l5 5v13H6zM14 3v5h5M9 14h7M12.5 10.5v7',
    shot: 'M3 5h18v12H3zM8 21h8M12 17v4',
  };
  const icon = (name) => h('span.ic', draw('svg', { viewBox: '0 0 24 24' }, draw('path', { d: ICON[name] })));

  /** Counts of [minute, n] as 60 values, the last one is this minute. */
  function series(...lists) {
    const out = Array(MINUTES).fill(0), first = Math.floor(Date.now() / 60000) - MINUTES + 1;
    for (const list of lists) for (const [m, n] of list || []) if (m >= first && m < first + MINUTES) out[m - first] += n;
    return out;
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);
  const minute = (i) => clock(Date.now() - (MINUTES - 1 - i) * 60000);
  const short = (n) => (n < 1000 ? String(n) : n < 999500 ? (n / 1000).toFixed(n < 99500 ? 1 : 0) + 'k' : (n / 1e6).toFixed(1) + 'M');

  /** A smooth line with its area; `top` is the value at the upper edge. */
  function area(values, cls, top = Math.max(4, ...values) * 1.08) {
    const y = (v) => (100 - (v / top) * 100).toFixed(1);
    let d = 'M0 ' + y(values[0]);
    for (let i = 1; i < values.length; i++) d += ` C${i - 0.5} ${y(values[i - 1])} ${i - 0.5} ${y(values[i])} ${i} ${y(values[i])}`;
    return h('span.area' + (cls ? '.' + cls : ''), draw('svg', { viewBox: `0 0 ${MINUTES - 1} 100`, preserveAspectRatio: 'none' }, draw('path', { class: 'fill', d: d + ' V100 H0Z' }), draw('path', { class: 'line', d })));
  }
  /** One bar per minute; `part` of the height is for the highest one. */
  function bars(values, cls, part = 100) {
    const top = Math.max(4, ...values);
    return h('span.area.bars' + (cls ? '.' + cls : ''), draw('svg', { viewBox: `0 0 ${MINUTES} 100`, preserveAspectRatio: 'none' },
      values.map((v, i) => (v ? draw('rect', { x: i, y: 100 - (v / top) * part, width: 0.8, height: (v / top) * part }) : null))));
  }
  const axis = () => h('span.axis', [0, 15, 30, 45].map((i) => h('span', minute(i))), h('span', 'now'));

  function ring(percent, name, about) {
    const c = 2 * Math.PI * 42, level = percent >= 90 ? 'high' : percent >= 70 ? 'mid' : 'low';
    const text = draw('text', { x: 50, y: 57 });
    text.textContent = percent + '%';
    return h('span.cir',
      draw('svg', { viewBox: '0 0 100 100' }, draw('circle', { cx: 50, cy: 50, r: 42 }),
        percent > 0 ? draw('circle', { class: 'v ' + level, cx: 50, cy: 50, r: 42, 'stroke-dasharray': `${(Math.min(percent, 100) / 100) * c} ${c}`, transform: 'rotate(-90 50 50)' }) : null, text),
      h('span', h('b', name), h('small', about)));
  }

  // ---- Tiles ------------------------------------------------------------------------------------

  const tile = (cls, to, name, side, ...body) =>
    h('button.tl' + (cls ? '.' + cls : ''), { type: 'button', onclick: typeof to === 'function' ? to : () => page.go(to), 'data-tile': name }, h('span.tlh', h('b', name), side ? h('small', { title: side }, side) : null), body);
  const value = (v, unit, cls) => h('span.val' + (cls ? '.' + cls : ''), h('b', v), h('small', unit));
  const empty = (name) => h('span.blank', icon(name));

  const hostsOf = (s) => {
    const denied = new Set((s.net?.blocked || []).map((b) => b.domain)), flow = s.net?.flow || [];
    return { open: flow.filter(([d]) => !denied.has(d)).map(([, m]) => m), blocked: flow.filter(([d]) => denied.has(d)).map(([, m]) => m) };
  };
  function activity(s) {
    const { open, blocked } = hostsOf(s), net = series(...open), no = series(...blocked), tokens = series(s.api?.tokens);
    return tile('b41', 'network', 'Activity', 'Last hour',
      h('span.vals', value(short(sum(tokens)), 'tokens', 'a'), value(short(sum(net)), 'connections', 'g'), value(short(sum(no)), 'blocked', sum(no) ? 'w' : '')),
      h('span.stack3', area(tokens), area(net, 'g2'), bars(no, 'no', 25)), axis());
  }

  const count = (d, k) => (d ? (k === '+' ? d.plus : d.minus) ?? 0 : 0);
  /** The largest files first, as long as there is room for their lines. */
  function changes(s) {
    const r = s.review, files = r ? logic.inCommit(r) : [];
    if (!files.length) return tile('b21', 'changes', 'Changes', 'None', empty('file'));
    const diffs = page.diffs(files);
    const known = files.every((f) => diffs.get(f.path));
    const rows = files.slice(0, 3).map((f) => ({ f, d: diffs.get(f.path) })), top = Math.max(1, ...rows.map(({ d }) => count(d, '+') + count(d, '-')));
    const size = (d) => [count(d, '+') ? '+' + count(d, '+') : '', count(d, '-') ? '−' + count(d, '-') : ''].filter(Boolean).join(' ');
    return tile('b21', 'changes', 'Changes', plural(r.chosen, 'file'),
      known
        ? h('span.vals', value('+' + short(sum(files.map((f) => count(diffs.get(f.path), '+')))), 'added', 'g'), value('−' + short(sum(files.map((f) => count(diffs.get(f.path), '-')))), 'removed', 'd'))
        : h('span.vals', value(String(files.filter((f) => f.kind === 'added').length), 'new', 'g'), value(String(files.filter((f) => f.kind === 'changed').length), 'changed', 'w'), value(String(files.filter((f) => f.kind === 'deleted').length), 'deleted', 'd')),
      h('span.rows', rows.map(({ f, d }) =>
        h('span.fr', h('span.cut.mono', { title: f.path }, f.path.split('/').pop()),
          draw('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none' },
            draw('rect', { class: 'plus', x: 0, y: 0, width: (count(d, '+') / top) * 100, height: 10 }),
            draw('rect', { class: 'minus', x: (count(d, '+') / top) * 100, y: 0, width: (count(d, '-') / top) * 100, height: 10 })),
          h('small', size(d))))));
  }

  const picture = (x) => h('span.shot3', h('img', { src: x.src, alt: '' }));
  function web(s) {
    const { shots } = page.screens(), open = s.web?.open || [], inside = (s.web?.loopback || []).filter((p) => !open.includes(p)), ports = [...open, ...inside];
    if (ports.length)
      return tile('b21.web', () => page.go('screen', 'port:' + ports[0]), 'Web server', plural(ports.length, 'server'),
        h('span.ports', ports.slice(0, 3).map((p) => h('span', h('i.dot' + (open.includes(p) ? '.ok' : '')), h('b', 'localhost:' + p), h('small', open.includes(p) ? '' : 'sandbox only')))));
    return tile('b21', 'screen', 'Screen', shots[0] ? pb.shotName(shots[0].name) : 'No screenshots', shots[0] ? picture(shots[0]) : empty('shot'));
  }
  const PARTS = [['agent', 'Agent', 'runs the agent and its commands'], ['api', 'API proxy', 'holds the key and forwards requests to the API of the agent'], ['egress', 'Internet proxy', 'lets the agent reach only the open domains']];
  const ROWS = 4;
  /** One line for each project, this one first. A proxy that does not fit its agent stands out. */
  function containers(s) {
    const all = s.containers || [], shown = all.length > ROWS ? all.slice(0, ROWS - 1) : all;
    const cell = (c, [key, name, about]) => {
      const on = c[key], left = on && c.proxies === 'left', unused = key === 'api' && c.noKey;
      const text = left ? 'Still running' : on ? 'Running' : unused ? 'Not used' : 'Stopped';
      return h('span', { title: c.name + ', ' + name + ': ' + text + '. It ' + about + '.', role: 'img', 'aria-label': name + ': ' + text },
        h('i.dot' + (left ? '.wait' : on ? '.ok' : c.agent && !unused ? '.need' : '')));
    };
    const note = (c) => ({ starting: 'Starting', stopping: 'Stopping', left: 'Still running' })[c.proxies] || (c.agent ? '' : 'Stopped');
    const n = sum(all.map((c) => PARTS.filter(([key]) => c[key]).length));
    return tile('b21', 'network', 'Containers', n ? n + ' running' : 'None', h('span.boxes',
      h('span.box', h('span'), PARTS.map(([, name]) => h('small', { title: name }, name.replace(' proxy', '')))),
      shown.map((c) => h('span.box', h('span.who', h('b.cut', { title: c.name }, c.name), note(c) ? h('small', note(c)) : null), PARTS.map((p) => cell(c, p)))),
      all.length > shown.length ? h('small', '+ ' + (all.length - shown.length) + ' more') : null));
  }

  function left(ms) {
    const min = Math.max(0, Math.floor((ms - Date.now()) / 60000)), hours = Math.floor(min / 60);
    return hours >= 24 ? Math.floor(hours / 24) + ' d left' : hours + ':' + String(min % 60).padStart(2, '0') + ' left';
  }
  function usage(s) {
    const u = s.usage, one = (w, name) => (w ? ring(w.percent, name, left(w.resets)) : ring(0, name, u ? 'new window' : 'no data'));
    return tile('', 'network', 'Usage', null, u ? h('span.rings', one(u.fiveHour, '5 hours'), one(u.sevenDay, '7 days')) : empty('net'));
  }
  const gb = (n) => Math.round(n / 1073741824) + ' GB';
  /** How full the drive is that holds the images. */
  const disk = (s) => tile('', 'image', 'Disk', null, s.disk ? h('span.rings', ring(Math.round(100 * (1 - s.disk.free / s.disk.size)), gb(s.disk.used) + ' images', gb(s.disk.free) + ' free')) : empty('image'));

  // ---- The six settings ---------------------------------------------------------------------------

  const setting = (name, ic, control, risk, title) => h('label.pick' + (risk ? '.risk' : ''), { title: title || name }, icon(ic), h('small', name), control);
  const choice = (name, ic, now, options, change, risk) => setting(name, ic, pb.picker(name, now, options, change), risk);
  const fixed = (name, ic, text, title) => setting(name, ic, h('span.v', text), false, title);
  const flip = (name, ic, on, change, more = {}) =>
    h('button.pick.flip' + (more.risk && on ? '.risk' : ''), { type: 'button', role: 'switch', 'aria-checked': String(!!on), 'aria-label': name, 'data-keep': 'set-' + name, disabled: more.off ? '' : null, title: more.title, onclick: () => change(!on) },
      icon(ic), h('small', name), h('span.v', on ? 'On' : 'Off'), h('span.sw' + (on ? '.on' : '') + (more.risk ? '.risk' : ''), h('i')));

  function settings(s) {
    const act = (action) => (v) => pb.act(action, v), img = s.agentImage, asks = s.provider?.asks !== false, w = s.windowsSandbox;
    const wait = (key) => pbStatus.running('network', key);
    return h('div.picks',
      s.providers ? choice('Agent', 'agent', s.provider?.id, s.providers.map((p) => [p.id, p.name]), act('setProvider')) : fixed('Agent', 'agent', s.provider?.name || 'Claude Code'),
      img ? choice('Image', 'image', img.selected, img.options.map((o) => [o.name, imageName(o.name) + (o.built === false ? ' (not built)' : '')]), act('setAgentImage')) : fixed('Image', 'image', 'Unknown'),
      asks
        ? choice('Commands', pb.bypass ? 'never' : 'ask', pb.bypass ? 'bypass' : 'ask', [['ask', 'Asks first'], ['bypass', 'Never asks']], (v) => { pb.bypass = v === 'bypass'; pb.redraw(); }, pb.bypass)
        : fixed('Commands', 'never', 'Does not ask', s.provider.name + ' does not ask before it runs commands. The container is the limit.'),
      !w?.available
        ? fixed('Windows Sandbox', 'win', 'Not available', 'Needs the Windows Sandbox feature of Windows 11 24H2 or newer')
        : w.policy
          ? choice('Windows Sandbox', 'win', w.policy, [['Off', 'Off'], ['Ask', 'On request'], ['Always', 'Always']], act('policy'))
          : choice('Windows Sandbox', 'win', w.mode, [['None', 'Off'], ['Headless', 'No window'], ['Gui', 'With desktop']], act('setWsbMode')),
      flip('Web search', 'look', s.webTools, page.webTools, { off: s.webTools === undefined || wait('web'), title: 'The provider searches and reads pages, outside the domain list. From the next session.' }),
      flip('All public sites', 'net', s.internetOpen, page.internet, { risk: true, off: s.internetOpen === undefined || wait('all'), title: s.session ? 'Until the session ends. A malicious page could make the agent send project files out.' : 'Only during a session' }));
  }
  /** The choices above are for the next start; true when the running session has others. */
  const differs = (s) => {
    const me = pb.mine(s);
    return !!s.session && !!me && ((!!s.provider && me.provider !== s.provider.name) || (!!s.agentImage?.sessionImage && s.agentImage.sessionImage !== s.agentImage.selected) || (s.session.mode !== 'shell' && (s.session.mode === 'bypass') !== !!pb.bypass && s.provider?.asks !== false));
  };

  page.dashboard = (s) => [h('div.mz', activity(s), changes(s), web(s), containers(s), usage(s), disk(s)), settings(s)];
  return Object.assign(page, { MINUTES, icon, series, sum, minute, short, area, bars, axis, hostsOf, differs });
})();
