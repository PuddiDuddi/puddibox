// Deleting the data of projects: what is ours, what is refused, and what the user is asked. wslc is a stand-in,
// the data folder is real, and the project folders are a list.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const Module = require('node:module'),
  load = Module._load;
Module._load = (id, ...r) => (id === 'vscode' ? { EventEmitter: class {} } : load(id, ...r));
const { maintenance, parseVolumes, classify, isProjectPath, folderState, readContainers, refusal } = require('../out/maintenance');
const { toolsAge } = require('../out/toolDates');
Module._load = load;

const A = 'foo-0123abcd', B = 'my.app-89abcdef', C = 'old-00000000';
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' }), bad = (stderr) => ({ code: 1, stdout: '', stderr });
const box = (Names, State = 'running', x = {}) => ({ Names, State, Networks: '', Labels: '', ...x });

function world(t, x = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-maintenance-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  for (const d of ['state', 'allowlist']) fs.mkdirSync(path.join(dataDir, d));
  const w = {
    dataDir, calls: [], asked: [], answers: [], containers: [], there: ['D:\\', 'D:\\foo'], starting: false,
    volumes: [`claude-config-${A}`, `claude-venv-${A}`, `claude-iso-${A}-aaaaaaaa`, `codex-config-${B}`, `claude-uv-cache-${B}`, `claude-venv-${C}`, 'postgres', `other-config-${A}`],
    put(f, v = {}) { fs.writeFileSync(path.join(dataDir, f), typeof v === 'string' ? v : JSON.stringify(v)); },
    has: (f) => fs.existsSync(path.join(dataDir, f)),
    removed: () => w.calls.filter((c) => c[1] === 'rm').map((c) => c[2]),
    ...x,
  };
  // Windows PowerShell writes a byte order mark.
  w.put(`state/${A}.project.json`, '\uFEFF' + JSON.stringify({ path: 'D:\\foo', lastSession: '2027-01-01T10:00:00Z' }));
  w.put(`state/${A}.webtools.json`);
  w.put(`state/${B}.project.json`, { path: 'D:\\gone\\My.App', lastSession: 'x' });
  w.put(`state/${B}.last-review.json`, { at: '2026-12-01T00:00:00Z' });
  w.put(`state/${B}.review.json`);
  w.put(`allowlist/${B}.txt`, 'pypi.org');
  w.m = maintenance({
    dataDir,
    known: async () => ({ agents: ['claude', 'codex'] }),
    nameOf: (id, folder) => folder,
    starting: () => w.starting,
    stat: async (p) => { if (!w.there.includes(p)) throw Object.assign(Error(p), { code: 'ENOENT' }); },
    ask: async (title, detail, button) => { w.asked.push({ title, detail, button }); const a = w.answers.shift(); return typeof a === 'function' ? a() : a === true; },
    run: async (a) => {
      w.calls.push(a);
      if (a[0] === 'container') return typeof w.containers === 'string' ? (w.containers === 'fail' ? bad('no service') : ok(w.containers)) : ok(w.containers.map((c) => JSON.stringify(c)).join('\n'));
      if (a[1] === 'list') return w.volumes ? ok(w.volumes.map((Name) => JSON.stringify({ Name })).join('\n')) : bad('volumes broken');
      if (a[1] === 'rm') { if (w.rm?.(a[2])) return bad('volume is in use'); w.volumes = w.volumes.filter((v) => v !== a[2]); return ok(); }
      return w.du(a);
    },
  });
  return w;
}
const files = [`state/${B}.review.json`, `state/${B}.project.json`, `allowlist/${B}.txt`];

test('the list: our volumes only, state of the folder, last session, older data without a path', async (t) => {
  const w = world(t);
  const { projects } = await w.m.overview();
  assert.deepEqual(projects.map((p) => [p.id, p.state, p.last, p.volumes.length, p.files.length, p.running]), [
    [A, 'exists', '2027-01-01T10:00:00.000Z', 3, 2, false], [B, 'gone', '2026-12-01T00:00:00.000Z', 2, 4, false], [C, 'unknown', undefined, 1, 0, false]]);
  assert.deepEqual(projects.flatMap((p) => p.volumes.map((v) => v.size)), Array(6).fill(undefined));
  w.containers = 'fail';
  assert.ok((await w.m.overview()).projects.every((p) => p.running === undefined));
  w.volumes = undefined;
  const o = await w.m.overview();
  assert.equal(o.volumeError, 'volumes broken');
  assert.deepEqual(o.projects.map((p) => p.id), [A, B]);
  await assert.rejects(w.m.remove([`claude-venv-${A}`]), /Nothing was deleted: the volumes could not be listed/);
  assert.equal(w.asked.length, 0);
});

test('asks what is lost, asks for chats on their own, and deletes only what was chosen', async (t) => {
  const w = world(t, { answers: [true, true] });
  const r = await w.m.remove([`codex-config-${B}`, `claude-uv-cache-${B}`, `claude-venv-${A}`, ...files]);
  assert.deepEqual(r, { ok: true, text: 'Deleted 6 of 6 items.' });
  const [one, two] = w.asked;
  assert.equal(one.title, 'Delete 3 volumes and 3 files?');
  for (const s of ['My.App (D:\\gone\\My.App)', 'conversations and settings', 'uv cache', 'allowed domains', 'session was killed', 'foo (D:\\foo)\n  - Python environment']) assert.ok(one.detail.includes(s), s);
  assert.match(two.title, /conversations/);
  assert.ok(two.detail.includes('My.App') && !two.detail.includes('foo'));
  assert.deepEqual(w.removed().sort(), [`claude-uv-cache-${B}`, `claude-venv-${A}`, `codex-config-${B}`]);
  assert.ok(files.every((f) => !w.has(f)) && w.has(`state/${B}.last-review.json`) && w.has(`state/${A}.webtools.json`));
  assert.ok(!w.calls.flat().some((x) => /force|^-f$/.test(x)));
});

test('the two files of a check that is still due go together', async (t) => {
  for (const f of ['review.json', 'ignored.bin']) {
    const w = world(t, { answers: [true] });
    w.put(`state/${B}.ignored.bin`, 'x'); w.put(`state/${B}.other.bin`, 'x'); w.put(`state/${A}.ignored.bin`, 'x');
    assert.equal((await w.m.remove([`state/${B}.${f}`])).text, 'Deleted 2 of 2 items.');
    assert.match(w.asked[0].detail, /2 files: check of a session that was killed\n.*that check is lost/);
    assert.ok(!w.has(`state/${B}.review.json`) && !w.has(`state/${B}.ignored.bin`) && w.has(`state/${B}.other.bin`) && w.has(`state/${A}.ignored.bin`));
  }
});

test('"no" to either question deletes nothing', async (t) => {
  for (const answers of [[false], [true, false]]) {
    const w = world(t, { answers: [...answers] });
    assert.equal(await w.m.remove([`codex-config-${B}`, `claude-venv-${A}`, ...files]), undefined);
    assert.equal(w.asked.length, answers.length);
    assert.deepEqual(w.removed(), []);
    assert.ok(files.every(w.has));
  }
  const w = world(t, { answers: [true] });
  await w.m.remove([`claude-venv-${A}`]);
  assert.equal(w.asked.length, 1, 'no question about chats without chats');
});

test('nothing of a running project is deleted: agent, a proxy alone, a helper, by name, label or network', async (t) => {
  for (const c of [
    box(`claude-${B}`), box(`claude-proxy-${B}`), box(`claude-api-${B}`), box(`claude-install-${B}`), box(`/claude-preview-${B}`),
    box('x', 'running', { Labels: `a=b,puddibox.id=${B},puddibox.role=egress` }), box('x', 'running', { Networks: `bridge,claude-int-${B}` }),
    box(`claude-${B}`, 'created'), box(`claude-${B}`, 'paused'), box(`claude-${B}`, 'Something new'),
  ]) {
    const w = world(t, { containers: [c], answers: [true, true] });
    const r = await w.m.remove([`codex-config-${B}`, ...files]);
    assert.match(r.text, /Nothing was deleted. Stop the running session/, JSON.stringify(c));
    assert.deepEqual([w.asked.length, w.removed()], [0, []]);
    assert.ok(files.every(w.has));
  }
  const w = world(t, { containers: [box(`claude-${B}`, 'Exited'), box(`claude-${A}`)], answers: [true] });
  assert.equal((await w.m.remove([`claude-uv-cache-${B}`])).ok, true, 'stopped, and another project runs');
  const s = world(t, { starting: true });
  assert.match((await s.m.remove([`claude-venv-${A}`])).text, /Nothing was deleted/);
});

test('a session that starts while the question is open keeps its project, the others go on', async (t) => {
  const w = world(t);
  w.answers = [() => { w.containers = [box(`claude-proxy-${B}`)]; return true; }];
  const r = await w.m.remove([`claude-uv-cache-${B}`, `claude-venv-${A}`, ...files]);
  assert.equal(r.ok, false);
  assert.match(r.text, /^Deleted 1 of 5 items\.\nMy\.App: not deleted, a container of this project is running/);
  assert.deepEqual(w.removed(), [`claude-venv-${A}`]);
  assert.ok(files.every(w.has));
  // It starts while its volumes are deleted: the files stay.
  const v = world(t, { answers: [true] });
  v.rm = () => { v.containers = [box(`claude-${B}`)]; return true; };
  assert.match((await v.m.remove([`claude-uv-cache-${B}`, ...files])).text, /in use\nMy\.App: not deleted/);
  assert.ok(files.every(v.has));
});

test('without a clear list of the containers nothing is deleted', async (t) => {
  for (const c of ['fail', 'NAMES STATE\nx running', '{"Names":"a","State":"running"}\n{"Nam', '{"Names":"a"}', '[1]', '"x"']) {
    const w = world(t, { containers: c, answers: [true, true] });
    await assert.rejects(w.m.remove([`claude-venv-${A}`, ...files]), /Nothing was deleted: the containers could not be listed/, c);
    const late = world(t);
    late.answers = [() => { late.containers = c; return true; }];
    assert.match((await late.m.remove([`claude-venv-${A}`, ...files])).text, /^Deleted 0 of 4 items/);
    assert.deepEqual([...w.removed(), ...late.removed()], []);
    assert.ok(files.every((f) => w.has(f) && late.has(f)));
  }
  assert.deepEqual(await readContainers(async () => ok('')), []);
  assert.equal((await readContainers(async () => ok(`[{"Names":["/a"],"State":"Running"}]`)))[0].names[0], 'a');
  assert.match(await refusal(async () => bad('x'), A), /could not be listed/);
});

test('foreign names, tricks in names and files that must stay are never touched', async (t) => {
  const w = world(t, { answers: [true, true] });
  w.put('state/settings.json'); w.put('outside.txt', 'x');
  fs.mkdirSync(path.join(w.dataDir, `state/${B}.folder.json`));
  if (process.platform !== 'win32') fs.symlinkSync(path.join(w.dataDir, 'outside.txt'), path.join(w.dataDir, `state/${B}.link.json`));
  for (const x of [['postgres', `other-config-${A}`, 'claude-venv-nothere-11111111', '--all', `state/../outside.txt`, `../${B}.txt`, `state/${B}.folder.json`, `state/${B}.link.json`, 'state/settings.json', 7, null], 'x', undefined, [`state/${A}.webtools.json`, `state/${A}.project.json`]])
    assert.match((await w.m.remove(x)).text, /^Nothing was deleted/);
  assert.deepEqual([w.asked.length, w.removed()], [0, []]);
  assert.ok(w.has('outside.txt') && w.has(`state/${A}.webtools.json`));
  const agents = ['claude'];
  assert.deepEqual(classify(`claude-iso-${A}-12345678`, agents), { id: A, type: 'isolated' });
  for (const n of [`claude-venv-${A}/x`, `claude-venv-../${A}`, `claude-venv-${A}\n`, `claude-venv-${A.toUpperCase()}`, `-claude-venv-${A}`, `claude-iso-${A}`, `codex-config-${A}`, `claude-venv-${'a'.repeat(31)}-00000000`, `claude-nm-${A}`]) assert.equal(classify(n, agents), undefined, n);
});

test('a folder is gone only if its drive answers; files then stay', async (t) => {
  const stat = (there, code = 'ENOENT') => async (p) => { if (!there.includes(p)) throw Object.assign(Error(p), { code }); };
  assert.equal(await folderState('D:\\x\\y', stat(['D:\\'])), 'gone');
  assert.equal(await folderState('D:\\x\\y', stat([])), 'unavailable');
  assert.equal(await folderState('D:\\x\\y', stat(['D:\\'], 'EACCES')), 'unavailable');
  assert.equal(await folderState('\\\\nas\\share\\x', stat(['\\\\nas\\share\\'])), 'gone');
  assert.equal(await folderState('\\\\nas\\share\\x', stat([])), 'unavailable');
  assert.equal(await folderState(undefined, stat([])), 'unknown');
  for (const p of ['D:\\a b\\c', 'd:\\', '\\\\nas\\share', '\\\\nas\\share$\\x']) assert.ok(isProjectPath(p), p);
  for (const p of ['foo', '/etc', 'D:foo', 'D:\\a\\..\\b', '\\\\?\\D:\\x', '\\\\.\\pipe\\x', 'D:\\a\nb', 7, undefined]) assert.ok(!isProjectPath(p), String(p));
  const w = world(t, { there: ['D:\\foo'], answers: [true] });
  assert.match((await w.m.remove(files)).text, /^Nothing was deleted/);
  // The drive goes away while the question is open.
  const late = world(t);
  late.answers = [() => { late.there = []; return true; }];
  assert.match((await late.m.remove(files)).text, /Deleted 0 of 3 items\.\n3 items changed while/);
  assert.ok(files.every((f) => w.has(f) && late.has(f)));
});

test('a failure is reported, and the rest is still deleted', async (t) => {
  const w = world(t, { answers: [true], rm: (n) => n.startsWith('claude-iso') });
  const r = await w.m.remove([`claude-iso-${A}-aaaaaaaa`, `claude-venv-${A}`]);
  assert.deepEqual(r, { ok: false, text: `Deleted 1 of 2 items.\nclaude-iso-${A}-aaaaaaaa: volume is in use` });
});

test('sizes: read only on request and read-only, and a failure is "unknown", never 0', async (t) => {
  const w = world(t, { du: (a) => ok(a.slice(a.indexOf('-sk') + 1).slice(1).map((v, i) => `${i + 4}\t${v}`).join('\n')) });
  await w.m.overview();
  assert.ok(!w.calls.some((c) => c[0] === 'run'));
  const r = await w.m.measure();
  assert.match(r.text, /^1 volume could not be measured/);
  const call = w.calls.find((c) => c[0] === 'run'), mounts = call.filter((x) => /:\/v\/\d+/.test(x));
  assert.ok(call.includes('--rm') && mounts.length === 6 && mounts.every((x) => x.endsWith(':ro')) && !call.join(' ').includes('postgres'));
  const sizes = async () => (await w.m.overview()).projects.flatMap((p) => p.volumes.map((v) => v.size));
  assert.equal((await sizes()).filter((x) => x === undefined).length, 1);
  w.du = () => ({ code: 1, stdout: '4\t/v/0', stderr: 'no image' });
  assert.match((await w.m.measure()).text, /6 volumes could not be measured\.\nno image/);
  assert.ok((await sizes()).every((x) => x === undefined));
});

test('the list of volumes may be JSON lines, an array or a table', () => {
  assert.deepEqual(parseVolumes('[{"name":"a","Size":"1.5GB","CreatedAt":"2027"},{"Name":"b","Size":"N/A"},{"x":1}]'), [{ name: 'a', size: 1.5e9, created: '2027' }, { name: 'b', size: undefined, created: undefined }]);
  assert.deepEqual(parseVolumes('{"Name":"a","Size":2048}\r\n{"Name":"b","Size":-1}\r\n').map((v) => v.size), [2048, undefined]);
  assert.deepEqual(parseVolumes('NAME   DRIVER\na      local\n').map((v) => v.name), ['NAME', 'a']);
  assert.deepEqual(parseVolumes(''), []);
  assert.throws(() => parseVolumes('{"Name":"a"}\n{"Na'), /unknown answer/);
});

test('reminder for Windows tools: 30 days after the last check, else after the oldest installation', () => {
  const now = Date.parse('2027-01-31T12:00:00Z'), old = '2026-12-01T12:00:00Z', fresh = '2027-01-30T12:00:00Z';
  const due = (checkedAt, ...at) => toolsAge({ checkedAt, tools: at.map((installedAt) => ({ installedAt })) }, now);
  assert.deepEqual(due('2027-01-01T12:00:00Z', fresh), { days: 30, due: true });
  assert.deepEqual(due('2027-01-01T12:00:01Z', old), { days: 29, due: false });
  assert.deepEqual(due(null, fresh, old, null), { days: 61, due: true });
  assert.deepEqual(due(undefined, fresh), { days: 1, due: false });
  assert.deepEqual(due('2028-01-01T00:00:00Z', fresh), { days: 1, due: false }, 'a date in the future is no date');
  assert.deepEqual(due('2028-01-01T00:00:00Z', '2028-01-01T00:00:00Z'), { due: true });
  assert.deepEqual(due(null, null), { due: true });
  assert.equal(toolsAge({ checkedAt: old, tools: [] }, now), undefined);
  assert.equal(toolsAge(undefined, now), undefined);
});
