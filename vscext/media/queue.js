// The queue on the right of the puddibox page: what needs a decision. And the page "Changes", the review, which
// talks to src/review.ts. Both get the same state as the side bar (src/dock/data.ts); studio.js places them. Names, diffs and comments are text only, see shared.js.
window.pbQueue = (function () {
  'use strict';
  const { h, button, limited, tail, plural, title, ends } = pb;
  let post = () => {};
  const page = {
    state: undefined,
    questions: {},
    /** Set by studio.js: draws the frame and, if something in it changed, the page. */
    changed: () => {},
    go: () => {},
    /** The page on screen. */
    shown: () => '',
  };
  let chosenStep;
  const act = (action, arg) => post({ type: 'action', action, arg });
  pb.act = act;
  const review = (kind, arg) => post({ type: 'review', kind, arg });

  page.connect = (send) => {
    post = send;
    post({ type: 'ready' });
  };
  const items = () => (page.state?.project ? logic.todo(page.state, page.questions) : []);

  /** Shows an item: on its page, or in the queue when that holds all of it. */
  page.select = (id, reload) => {
    const t = items().find((x) => x.id === id);
    if (t?.tab) return page.go(t.tab);
    if (id === 'review' || id === 'left' || id === 'incomplete') {
      if (reload || stale().length) startOver();
      return page.go('changes');
    }
    if (['setup', 'images', 'session'].includes(id)) return page.go('session');
    page.open();
  };
  /** Set by studio.js: unfolds the queue. */
  page.open = () => {};

  page.receive = (m) => {
    if (m.type === 'frames') pb.frames(m);
    else if (m.type === 'questions') page.questions = m.state;
    else if (m.type === 'state' && m.state && typeof m.state === 'object') {
      page.state = m.state;
      newState();
    } else if (m.type === 'diff') {
      const r = page.state?.review;
      if (!r || r.id !== m.id) return;
      diffs.set(m.path, m.diff);
      loaded.set(m.path, m.stamp);
      waiting.delete(m.path);
      return ['changes', 'session'].includes(page.shown()) ? page.changed(true) : undefined;
    } else if (m.type === 'loaded') {
      // Files that are gone meanwhile have no diff.
      for (const p of m.asked || []) waiting.delete(p);
      return loadNext();
    } else return;
    page.changed(m.type === 'frames' && page.shown() === 'session');
  };

  /** What the review draws. The same value again is not drawn, so a selection or a scroll position stays. */
  page.slice = () => JSON.stringify([page.state?.review, page.state?.alerts, page.state?.incomplete, page.state?.session?.mode, page.state?.lastSession]);

  // ---- The review -------------------------------------------------------------------------------

  /** Differences by path, and the stamp that each file had when the list was loaded. */
  let diffs = new Map(), loaded = new Map();
  /** Files whose differences are on the way, and those that are asked for next. */
  let waiting = new Set(), next = [];
  /** Files whose differences were on screen. */
  let opened = new Set(), openedAll = false;
  let folds = new Map(), sections = new Map();
  let key, draft, comment, outOpen = false, committing = false, needTitle = false;
  /** More files than this start folded. */
  const OPEN = 30;
  const BATCH = 10;

  function newState() {
    const r = page.state.review;
    const now = r ? r.id + '|' + r.head : undefined;
    if (now === key) return;
    const other = !r || !key || key.split('|')[0] !== r.id;
    if (other || committing) {
      draft = comment = undefined;
      folds = new Map();
      outOpen = false;
    }
    committing = needTitle = false;
    key = now;
    startOver();
  }
  function startOver() {
    diffs = new Map();
    loaded = new Map();
    waiting = new Set();
    opened = new Set();
    openedAll = false;
    next = [];
    sections = new Map();
  }
  const isOpen = (f, i) => folds.get(f.path) ?? (f.in && i < OPEN && !logic.isSide(f));
  /** Files of the commit that changed, or came, after the list was shown. They are not replaced silently. */
  const stale = () => (loaded.size ? (page.state?.review?.files || []).filter((f) => f.in && loaded.get(f.path) !== f.stamp) : []);

  /** The first time: the names of all files, and the differences of the open ones, a few at a time. */
  function load() {
    const r = page.state.review;
    if (loaded.size || waiting.size || !r.files.length) return;
    for (const f of r.files) loaded.set(f.path, f.stamp);
    next = logic.inCommit(r).filter(isOpen).map((f) => f.path);
    loadNext(r.files.map((f) => f.path));
  }
  function loadNext(rest) {
    const r = page.state?.review;
    if (!r || (!next.length && !rest)) return;
    const show = next.splice(0, BATCH);
    for (const p of show) waiting.add(p);
    review('load', { id: r.id, show, rest: rest ? rest.filter((p) => !show.includes(p)) : [] });
  }
  function toggle(f, open) {
    folds.set(f.path, open);
    if (open && !diffs.has(f.path) && !waiting.has(f.path) && !next.includes(f.path)) {
      next.push(f.path);
      if (!waiting.size) loadNext();
    }
    pb.redraw();
  }

  function diffLines(d) {
    return h(
      'div.diff',
      d.lines.map((l) =>
        l.t === '@'
          ? h('div.hunk', h('span'), h('span'), h('em'), h('code', l.s))
          : h(
              'div' + (l.t === '+' ? '.add' : l.t === '-' ? '.del' : ''),
              h('span', l.a === undefined ? '' : String(l.a)),
              h('span', l.b === undefined ? '' : String(l.b)),
              h('em', l.t === ' ' ? '' : l.t),
              h('code', l.s),
            ),
      ),
      d.more ? h('p.muted.more', '+ ' + d.more + ' more lines. Open the file in VS Code.') : null,
    );
  }
  function size(d) {
    if (!d) return null;
    const { plus, minus } = d;
    return h('span.size', plus ? h('span.ok', '+' + plus) : null, minus ? h('span.danger', '−' + minus) : null);
  }

  function commentBox(r, f) {
    if (comment?.path !== f.path)
      return f.comment
        ? h(
            'div.block.note-box',
            h('div.kv', h('span.warn.grow.text', '✎ ' + f.comment), h('span.row', button('Remove', () => review('uncomment', { id: r.id, path: f.path }), null, 'link quiet'), button('Edit', () => edit(f), null, 'link'))),
          )
        : null;
    const box = h('textarea', { 'data-keep': 'comment', placeholder: 'Comment', maxlength: '4000', 'aria-label': 'Comment for the agent', oninput: () => (comment.text = box.value) });
    box.value = comment.text;
    const close = () => {
      comment = undefined;
      pb.redraw();
    };
    const save = () => {
      if (!comment.text.trim()) return;
      review('comment', { id: r.id, path: f.path, text: comment.text });
      close();
    };
    return h('div.block.note-box', box, ends(button('Cancel', close), button('Add comment', save, null, 'primary')));
  }
  function edit(f) {
    comment = { path: f.path, text: f.comment || '' };
    pb.redraw();
    document.querySelector('[data-keep="comment"]')?.focus();
  }

  const KIND = { added: ['ok', 'New'], changed: ['warn', 'Changed'], deleted: ['danger', 'Deleted'] };
  /** One file. It is in the commit unless the user does something about it. */
  function fileBlock(r, f, i) {
    const open = isOpen(f, i), d = diffs.get(f.path), old = f.in && loaded.size && loaded.get(f.path) !== f.stamp;
    if (open && d) opened.add(f.path);
    const same = JSON.stringify([f.kind, f.in, f.comment, open, !!old]);
    const kept = sections.get(f.path);
    if (kept && kept.same === same && kept.diff === d && !kept.editing && comment?.path !== f.path) return kept.el;
    const set = (kind) => () => review(kind, { id: r.id, path: f.path });
    const el = h(
      'section.file' + (f.in ? '' : '.out'),
      { 'data-file': f.path },
      h(
        'div.bar',
        h('button.fold', { type: 'button', 'aria-expanded': String(open), 'aria-label': 'Show the changes of ' + f.path, onclick: () => toggle(f, !open) }, open ? '▾' : '▸'),
        h('input', { type: 'checkbox', 'aria-label': 'In the commit: ' + f.path, title: 'In this commit', checked: f.in ? '' : null, onchange: set(f.in ? 'leaveOut' : 'putIn') }),
        f.kind === 'changed' ? null : h('small.' + KIND[f.kind][0], KIND[f.kind][1]),
        tail(f.path, 'mono'),
        old ? h('span.warn', 'changed since') : size(d),
        h('i.grow'),
        h(
          'span.row.does',
          button('Open', 'openChange', f.path, 'link quiet', 'Open in VS Code'),
          button('Discard', 'undo', f.path, 'link quiet', f.kind === 'added' ? 'The new file goes to the Recycle Bin' : 'The file goes back to the last commit'),
          f.in ? button('Comment', () => edit(f), null, 'link') : null,
        ),
      ),
      commentBox(r, f),
      open ? (d ? [d.note ? h('p.note.muted', d.note) : null, d.lines.length ? diffLines(d) : null] : h('p.note.muted', 'Reading…')) : null,
    );
    sections.set(f.path, { same, diff: d, el, editing: comment?.path === f.path });
    return el;
  }

  function leftPart(s) {
    const list = logic.leftovers(s);
    if (!list.length) return null;
    return [
      title('Outside Git', plural(list.length, 'item'), button('Keep all', () => review('keep', list.map((x) => x.path)))),
      h('p.lead.muted', (s.alerts.kind === 'leftover' ? 'Changed since the start of a session that ended without a check, also by you. ' : 'Changed during a session. ') + 'Not part of any commit.'),
      limited('left', list, 6, (x) =>
        h(
          'div.dom',
          h('span.stack', x.path === '.' ? h('span', 'Project folder') : tail(x.path, 'mono'), h('small', (x.change === 'added' ? 'New. ' : 'Changed. ') + x.reason), x.detail ? h('small.mono', x.detail) : null),
          h(
            'div.row',
            button(x.entry === 'file' ? 'Open' : 'Show in Explorer', 'alertShow', x.path, 'link quiet'),
            x.canDelete ? button('Delete…', 'alertDelete', x.path, 'link danger') : null,
            button('Keep', () => review('keep', [x.path])),
          ),
        ),
      ),
    ];
  }
  const skipped = (s) => (s.lastSession?.committed && !s.session ? h('p.lead.muted', plural(s.lastSession.committed, 'committed file') + ' not listed.') : null);

  function reviewPlace(s) {
    const r = s.review;
    if (!r)
      return column(
        'review',
        pb.incomplete(s),
        leftPart(s) || h('div.block.done', h('h1', s.incomplete ? 'No other changes found' : 'No open changes'), h('p.muted', s.session ? 'The next commit proposal of the agent is listed here.' : s.incomplete ? 'The check did not see everything.' : 'All files are committed.')),
        skipped(s),
      );
    load();
    const files = logic.inCommit(r), out = logic.outside(r), old = stale();
    // When only these need an answer, they come first.
    const leftFirst = items().some((t) => t.id === 'left');
    const name = h('input.title', {
      'data-keep': 'title', placeholder: 'Commit title', maxlength: '200', 'aria-label': 'Title of the commit',
      oninput: () => {
        draft = name.value;
        if (needTitle && draft.trim()) {
          needTitle = false;
          pb.redraw();
        }
      },
    });
    name.value = draft ?? r.title;
    const text = () => name.value.trim();
    const go = (kind) => () => {
      if (kind === 'reviewCommit') {
        if (!text()) {
          needTitle = true;
          pb.redraw();
          return document.querySelector('[data-keep="title"]')?.focus();
        }
        committing = true;
      }
      if (kind === 'reviewOpen') openedAll = true;
      review(kind, { id: r.id, title: draft ?? r.title });
    };
    const notes = r.files.filter((f) => f.comment).length + r.lineNotes;
    const blocks = files.map((f, i) => fileBlock(r, f, i));
    const unseen = openedAll ? 0 : files.filter((f) => !opened.has(f.path) && !waiting.has(f.path) && !next.includes(f.path)).length + Math.max(0, r.chosen - files.length);
    const hint = needTitle ? h('span.danger.cut', 'The commit needs a title.') : notes && !r.id ? h('span.muted.cut', 'Comments go to the clipboard.') : null;
    const names = unseen && !needTitle ? h('span.muted.cut', { title: 'Of these files you saw only the name.' }, plural(unseen, 'file') + ' not opened') : null;
    return h(
      'div.review',
      h('div.block.commit.commit-top', h('div.top-row', name, button('Open in editor', go('reviewOpen'), null, 'link quiet', 'All files in one diff of VS Code. Notes can be added to single lines there.')), r.body ? h('p.body.muted', r.body) : null),
      column(
        'review',
        pb.incomplete(s),
        old.length ? title(plural(old.length, 'file') + ' changed', 'meanwhile', button('Reload', () => page.select('review', true), null, 'primary')) : null,
        leftFirst ? [leftPart(s), title('Uncommitted changes', plural(r.total, 'file'))] : null,
        blocks,
        r.total > r.files.length ? h('p.lead.muted', plural(r.total - r.files.length, 'more file') + ' not listed. ' + r.chosen + ' files are in this commit.') : null,
        out.length
          ? [
              h(
                'button.item.go',
                { type: 'button', 'aria-expanded': String(outOpen), onclick: () => { outOpen = !outOpen; pb.redraw(); } },
                h('span.muted', outOpen ? '▾' : '▸'), h('b.name', 'Not in this commit'), h('span.value.cut', plural(out.length, 'file')),
              ),
              outOpen ? out.map((f) => fileBlock(r, f, Infinity)) : null,
            ]
          : null,
        leftFirst ? null : leftPart(s),
        skipped(s),
      ),
      h(
        'div.foot',
        r.id
          ? dismiss(go('reviewDismiss'))
          : s.session || r.later || !s.lastSession ? null : later(),
        h('i.grow'),
        names,
        hint,
        notes ? button((r.id ? 'Send ' : 'Copy ') + plural(notes, 'comment'), go('reviewNotes'), null, 'primary') : null,
        h('button' + (notes ? '' : '.primary'), { type: 'button', disabled: r.chosen ? null : '', onclick: go('reviewCommit') }, 'Commit ' + plural(r.chosen, 'file')),
      ),
    );
  }

  const column = (id, ...kids) => h('div.scroll.' + id, { 'data-col': id }, kids);

  /** What a start still needs. */
  page.setup = (s) =>
    column(
      'setup',
      h(
        'div.narrow',
        title('Setup', s.setup.filter((x) => x.done).length + ' of ' + s.setup.length),
        pb.stepList(s, chosenStep, (id) => {
          chosenStep = id;
          pb.redraw();
        }),
        h('div.block.after', pb.stepDetail(pb.currentStep(s, chosenStep))),
      ),
    );
  page.changes = reviewPlace;
  /** Differences of these files for the dashboard. They are read once, a few at a time. */
  page.diffs = (files) => {
    if (files.length > OPEN || !page.state?.review) return diffs;
    if (stale().length) startOver();
    load();
    const ask = files.map((f) => f.path).filter((p) => !diffs.has(p) && !waiting.has(p) && !next.includes(p));
    next.push(...ask);
    if (ask.length && !waiting.size) loadNext();
    return diffs;
  };

  // ---- The queue --------------------------------------------------------------------------------

  const ACTIONS = {
    launcher: () => button('VS Code settings', 'openSettings', null, 'primary'),
    internet: () => button('Back to allowlist', 'setInternet', 'allowlist', 'primary', 'Ends all open connections of the sandbox'),
    setup: () => button('Open', () => page.select('setup'), null, 'primary'),
    images: () => button('Build images', 'rebuildImages', null, 'primary'),
    review: () => button('Review', () => page.select('review'), null, 'primary'),
    left: () => button('Review', () => page.select('left'), null, 'primary'),
  };
  const dismiss = (fn) => button('Dismiss', fn, null, '', 'No commit. The files are not changed.');
  const later = () => button('Later', () => review('later'), null, '', 'Moves to "Low priority"');
  /** On the left of a card. */
  const REFUSE = {
    review: (s) => (s.review.id ? dismiss(() => review('reviewDismiss', { id: s.review.id })) : later()),
  };
  const ABOUT = {
    internet: 'A malicious page could make the agent send project files out. New sessions start with the allowlist again.',
    launcher: 'The agent can change it there. Move it out, or check puddibox.launcherPath.',
  };
  function card(s, t) {
    if (['win', 'site', 'install'].includes(t.id)) return pb.requests(page.questions, t.id);
    if (t.id === 'incomplete') return pb.incomplete(s);
    return h('section.req' + (t.level === 3 ? '.calm' : ''), { 'data-item': t.id }, h('b' + (t.level === 2 ? '.danger' : '.warn'), t.title), h('p.big', t.about), ABOUT[t.id] ? h('small.muted', ABOUT[t.id]) : null, ends(REFUSE[t.id]?.(s), ACTIONS[t.id]?.()));
  }
  page.needs = () => logic.urgent(items()).length;
  page.panel = () => {
    const s = page.state;
    if (!s) return null;
    const all = items(), needs = logic.urgent(all), rest = all.filter((t) => t.level === 4);
    const others = s.sidebar === false ? s.sessions.filter((o) => !o.mine) : [];
    return [
      needs.length ? needs.map((t) => card(s, t)) : h('p.none', 'No open items.'),
      rest.length ? [h('h2', 'Low priority'), rest.map((t) => h('button.low', { type: 'button', 'data-item': t.id, title: t.about, onclick: () => page.select(t.id) }, h('span.cut', t.title), h('small.cut', t.about)))] : null,
      // Sessions of other projects are in the side bar; here only while that is closed.
      others.length ? [h('h2', 'Other projects'), limited('elsewhere', others, 5, pb.otherRow)] : null,
    ];
  };
  return page;
})();
