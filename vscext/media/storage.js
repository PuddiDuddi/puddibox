// The Storage page: the disk, and the volumes and files of all projects. Every row has its own Delete button, and
// src/maintenance.ts asks before anything goes. This only shows the list and sends names.
window.pbStorage = (function () {
  'use strict';
  const { h, button, limited, plural, tail } = pb;
  /** `send` is set by studio.js. */
  const part = { send: () => {} };
  let data, busy = false;
  /** Projects that the user opened or closed, by id. The open project starts open. */
  const unfolded = new Map();

  const time = (v) => {
    const d = new Date(typeof v === 'string' ? v : NaN);
    return isNaN(d) ? undefined : d;
  };
  part.day = (v) => time(v)?.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  part.checked = (v) => {
    const at = time(v), days = at && Math.floor((Date.now() - at) / 864e5);
    if (!at || days < -1) return 'Not checked for updates yet';
    return 'Checked for updates ' + (days < 1 ? 'today' : plural(days, 'day') + ' ago');
  };
  const size = (n) => (n === undefined ? '' : n < 1048576 ? Math.ceil(n / 1024) + ' KB' : n < 1073741824 ? Math.round(n / 1048576) + ' MB' : (n / 1073741824).toFixed(1) + ' GB');
  part.size = size;
  /** Undefined when nothing was measured. */
  const sum = (volumes) => volumes.reduce((n, v) => (v.size === undefined ? n : (n || 0) + v.size), undefined);

  const TYPES = {
    config: ['Conversations and settings', 'Of the agent, stored nowhere else'],
    venv: ['Python environment', 'Installed again when needed'],
    uvCache: ['uv cache', 'Downloaded again when needed'],
    isolated: ['Packages and build output', 'Installed again when needed'],
  };

  part.load = () => part.send('maintenance');
  part.receive = (m) => {
    data = m;
    if (!m.done) return;
    busy = false;
    if (m.note) pbStatus.done('storage', 'data', m.note.ok, m.note.text.split('\n')[0].split(/[.:] /)[0].replace(/\.$/, ''), m.note.ok ? undefined : { output: () => m.note.text });
    else pbStatus.clear('storage', 'data');
  };
  function run(kind, text, arg) {
    busy = true;
    pbStatus.run('storage', 'data', text);
    part.send(kind, arg);
    pb.redraw();
  }
  /** Files stay while the project folder is there, or may be there. */
  const filesFree = (p) => p.state === 'gone' || p.state === 'unknown';
  const packages = (p) => p.volumes.filter((v) => v.type !== 'config').map((v) => v.name);
  const everything = (p) => [...p.volumes.map((v) => v.name), ...(filesFree(p) ? p.files.map((f) => f.key) : [])];

  function remove(label, names, of) {
    const b = button(label, () => run('deleteData', 'Deleting', names), null, 'quiet');
    b.disabled = busy;
    b.setAttribute('aria-label', label + ' ' + of);
    b.dataset.keep = 'delete-' + label + names[0];
    return b;
  }
  const meter = (n, most) => {
    const i = h('i');
    i.style.width = n && most ? Math.max(2, (100 * n) / most) + '%' : '0';
    return h('span.meter', n ? i : null);
  };
  const item = (name, about, n, most, end) =>
    h('div.r.store.part', h('div.nm', h('span.cut', { title: name }, name), h('small.cut', { title: about }, about)), meter(n, most), h('small.amount', size(n)), h('span.end', end));

  function project(p, mine, most) {
    const open = unfolded.get(p.id) ?? mine, last = part.day(p.last), name = p.state === 'unknown' ? p.id : p.name;
    const about = p.running ? 'Session running' : p.state === 'unavailable' ? 'Drive not available' : last ? 'Last session ' + last : 'No session recorded';
    const fold = h('button.unfold', {
      type: 'button', title: p.path || p.id, 'aria-expanded': String(open), 'data-keep': 'fold-' + p.id,
      onclick: () => {
        unfolded.set(p.id, !open);
        pb.redraw();
      },
    }, h('i.chev', open ? '▾' : '▸'), h('span.nm', h('span.cut', name), h('small.cut' + (p.running ? '.ok' : ''), about)));
    const all = filesFree(p) ? everything(p) : packages(p), total = sum(p.volumes);
    const end = p.running || !all.length ? null : remove(filesFree(p) ? 'Delete all…' : 'Delete packages…', all, name);
    const files = [...new Set(p.files.map((f) => f.holds))].join(', ');
    return h(
      'section.proj' + (open ? '.open' : ''),
      { 'data-project': p.id },
      h('div.r.store', fold, meter(total, most), h('small.amount', size(total)), h('span.end', end)),
      !open ? null : h('div.parts-of',
        p.path ? h('small.path', tail(p.path, 'mono')) : null,
        limited('store-' + p.id, p.volumes, 8, (v) =>
          item(v.folder || TYPES[v.type][0], v.folder ? TYPES[v.type][0] : TYPES[v.type][1], v.size, most, p.running ? null : remove('Delete…', [v.name], (v.folder || TYPES[v.type][0]) + ', ' + name))),
        p.files.length
          ? item('Files of puddibox', plural(p.files.length, 'file') + ': ' + files, undefined, 0, p.running || !filesFree(p) ? null : remove('Delete…', p.files.map((f) => f.key), 'files, ' + name))
          : null),
    );
  }

  /** The drive with the disk file of wslc: that file, everything else on it, and the free space. */
  function disk(d) {
    if (!d?.size) return null;
    const share = (n, cls) => {
      const i = h('i.' + cls);
      i.style.width = Math.max(0, Math.min(100, (100 * n) / d.size)) + '%';
      return i;
    };
    const other = Math.max(0, d.size - d.free - d.used);
    return h('div.disk', h('div.disk-bar', share(d.used, 'own'), share(other, 'other')),
      h('div.disk-key', h('span.own', h('b', size(d.used)), ' containers, images, volumes'), h('span.other', h('b', size(other)), ' other files'), h('span.free', h('b', size(d.free)), ' free')));
  }

  /** The button in the title of the page. */
  part.actions = () => {
    const b = button('Measure sizes', () => run('measure', 'Measuring sizes'), null, '', 'Reads how large each volume is. Can take a minute.');
    b.disabled = busy || !data?.projects.some((p) => p.volumes.length);
    return b;
  };
  /** `v`: state of the session. `cache`: the row of the build cache. */
  part.draw = (v, cache) => {
    const list = data?.projects || [], id = v?.project?.id;
    const most = Math.max(0, ...list.map((p) => sum(p.volumes) || 0));
    const bySize = (a, b) => (sum(b.volumes) || 0) - (sum(a.volumes) || 0);
    const of = (test) => list.filter((p) => p.id !== id && test(p)).sort(bySize);
    const group = (key, name, about, items, end) =>
      items.length ? [h('h2', name, h('span', String(items.length)), h('i.grow'), end || null), about ? h('p.hint', about) : null, limited('stores-' + key, items, 12, (p) => project(p, false, most))] : null;
    const mine = list.filter((p) => p.id === id), gone = of((p) => p.state === 'gone');
    const left = gone.filter((p) => !p.running).flatMap(everything);
    return [
      disk(v?.disk),
      data?.volumeError ? h('p.danger', 'The volumes could not be listed: ' + data.volumeError) : null,
      mine.length ? [h('h2', 'This project'), mine.map((p) => project(p, true, most))] : null,
      group('gone', 'Folder deleted', 'The project folder is gone, but its data is still here.', gone, gone.length > 1 && left.length ? remove('Delete all ' + gone.length + '…', left, 'projects without a folder') : null),
      group('other', mine.length ? 'Other projects' : 'Projects', '', of((p) => !filesFree(p))),
      group('unknown', 'Unknown projects', 'They had no session since version 0.23, so their folder is not known and may still exist. Start a session there once to see the name.', of((p) => p.state === 'unknown')),
      !data ? h('p.none', 'Loading…') : list.length || data.volumeError ? null : h('p.none', 'No project data yet.'),
      cache ? [h('h2', 'Shared'), cache] : null,
    ];
  };
  return part;
})();
