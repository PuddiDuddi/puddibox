// The one place for the state of an action. Each page of the puddibox page has one line in the menu on the
// left; what runs, what was done and what failed is written there and nowhere else, so nothing on a page moves.
window.pbStatus = (function () {
  'use strict';
  /** How long a result stays before the normal line comes back. A failure stays until the user has seen it. */
  const KEEP = 9000;
  const status = { changed: () => {} };
  let entries = [], order = 0, timer;

  const now = () => Date.now();
  const find = (area, key) => entries.find((e) => e.area === area && e.key === key);
  function put(area, key, x) {
    entries = entries.filter((e) => !(e.area === area && e.key === key));
    entries.unshift({ area, key, at: now(), n: ++order, ...x });
    status.changed();
  }

  /** `since`: start of a long action in ms; its time is counted. `cancel`: a button for it. */
  status.run = (area, key, text, more) => {
    const old = find(area, key);
    if (old?.s === 'run' && old.text === text) return;
    put(area, key, { s: 'run', text, ...more });
  };
  /** `more.output`: the full text behind "Details"; `more.undo`: a button that takes it back. */
  status.done = (area, key, ok, text, more) => {
    put(area, key, { s: ok ? 'ok' : 'fail', text, ...more });
    if (ok) setTimeout(() => status.changed(), KEEP + 50);
  };
  status.clear = (area, key) => {
    const n = entries.length;
    entries = entries.filter((e) => !(e.area === area && (key === undefined || e.key === key)));
    if (n !== entries.length) status.changed();
  };
  status.running = (area, key) => entries.some((e) => e.area === area && (key === undefined || e.key === key) && e.s === 'run');
  status.seen = (e) => {
    entries = entries.filter((x) => x !== e);
    status.changed();
  };
  /** The entry to show: what just ended, then what runs, then a failure. Nothing: the normal line. */
  status.entry = (area) => {
    const mine = entries.filter((e) => e.area === area);
    const fresh = mine.find((e) => e.s !== 'run' && now() - e.at < KEEP), run = mine.find((e) => e.s === 'run');
    if (fresh && run) return fresh.n > run.n ? fresh : run;
    return run || fresh || mine.find((e) => e.s === 'fail');
  };
  status.text = (e) => {
    if (e.s !== 'run' || !e.since) return e.text;
    const n = Math.max(0, Math.floor((now() - e.since) / 1000));
    return e.text + ' · ' + Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
  };
  /** Counts the time without a redraw. */
  status.tick = (root) => {
    clearInterval(timer);
    timer = setInterval(() => {
      for (const el of root.querySelectorAll('[data-job]')) {
        const e = entries.find((x) => x.n === +el.dataset.job);
        if (e?.since) el.textContent = status.text(e);
      }
    }, 1000);
  };
  return status;
})();
