const path = require('node:path');
const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseRecipe,
  writeRecipe,
  packageName,
  imageName,
  question,
  validPNG,
  frameList,
} = require('../out/recipes');
const { buildLock } = require('../out/jobs');
const basic = { packages: ['ffmpeg', 'libgtk-3-dev', 'g++'], commands: 'echo test\necho ok' };
test('only managed Dockerfile blocks change', () => {
  const first = writeRecipe(undefined, basic);
  const src = ('# description: own\n' + first.slice(first.indexOf('ARG')) + 'COPY extra /extra\n').replace(
    /\n/g,
    '\r\n',
  );
  assert.deepEqual(parseRecipe(src), basic);
  const edited = writeRecipe(src, { packages: ['curl'], commands: '' });
  assert.match(edited, /^# description: own\nARG/);
  assert.match(edited, /COPY extra \/extra\n$/);
  assert.doesNotMatch(edited, /ffmpeg|commands|\r/);
  assert.deepEqual(parseRecipe(edited), { packages: ['curl'], commands: '' });
});
test('unmarked and malformed blocks stay manual', () => {
  const file = writeRecipe(undefined, basic);
  for (const f of [
    'FROM ubuntu',
    file.replace('RUN apt-get', 'RUN apt'),
    file + file,
    file.replace('RUN echo', 'USER echo'),
  ]) {
    assert.equal(parseRecipe(f), undefined);
    assert.throws(() => writeRecipe(f, basic));
  }
});
test('an empty image stays editable', () => {
  const empty = { packages: [], commands: '' };
  const first = writeRecipe(undefined, empty);
  assert.match(writeRecipe(first, { packages: ['nodejs', 'npm', 'jq'], commands: '' }), /^# description: Node\.js, jq\n/);
  assert.deepEqual(parseRecipe(first), empty);
  assert.deepEqual(parseRecipe(writeRecipe(first, basic)), basic);
  const cleared = writeRecipe(writeRecipe(undefined, basic) + 'COPY extra /extra\n', empty);
  assert.match(cleared, /COPY extra/);
  assert.deepEqual(parseRecipe(cleared), empty);
  assert.equal((writeRecipe(cleared, basic).match(/puddibox:packages/g) || []).length, 1);
  // Saved by an earlier version, without any block.
  const old = '# description: Project tools\nARG BASE_IMAGE=claude-sandbox:base\nFROM ${BASE_IMAGE}\n# comment\n';
  assert.deepEqual(parseRecipe(old), empty);
  assert.deepEqual(parseRecipe(writeRecipe(old, basic)), basic);
  assert.equal(parseRecipe(old + 'RUN true\n'), undefined);
});
test('reject invalid image tags, unsafe package syntax and continued commands', () => {
  for (const bad of ['base', 'local', 'latest', 'a-tools', '../file', 'Name', 'con']) assert(!imageName.test(bad));
  for (const bad of ['-x', 'remove-', 'file;', '--', 'a\nb', 'x'.repeat(101)]) assert(!packageName.test(bad));
  assert.throws(() => writeRecipe(undefined, { ...basic, commands: 'echo hi \\' }));
});
test('validate both prompts and handle expiry', () => {
  const q = {
    id: 'de2c9ec1-f04b-4c9b-b9aa-3ee5e5278b60',
    reason: '<img>',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    command: 'ver',
    packages: ['figlet'],
    state: 'waiting',
  };
  const win = (o) => question(JSON.stringify({ schema: 1, ...q, ...o }), true);
  const install = (o) => question(JSON.stringify({ schema: 1, request: { ...q, ...o } }), false);
  assert.equal(win().command, 'ver');
  assert.equal(install().packages[0], 'figlet');
  assert(!win({ expiresAt: '2000-01-01' }));
  assert(!install({ packages: ['-a'] }));
  assert(!install({ packages: Array(21).fill('a') }));
});
test('bounded frame metadata and PNG header', () => {
  const name = '1767090000000-login-window.png';
  const out = frameList(
    JSON.stringify({
      schema: 1,
      supported: true,
      running: true,
      frames: [
        { name, size: 60 },
        { name: '../' + name, size: 3 },
        { name, size: 4194305 },
      ],
    }),
  );
  assert.deepEqual(out.frames, [{ name, size: 60 }]);
  const b = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  );
  assert(validPNG(b));
  b.writeUInt32BE(1280, 16);
  b.writeUInt32BE(6000, 20); // full-page screenshot
  assert(validPNG(b));
  b.writeUInt32BE(16385, 20);
  assert(!validPNG(b));
  b.writeUInt32BE(16384, 16);
  b.writeUInt32BE(1025, 20);
  assert(!validPNG(b));
  assert(!validPNG(Buffer.alloc(100)));
});
test('only one build can hold the per-user pipe', async () => {
  const server = await buildLock();
  try {
    await assert.rejects(buildLock());
  } finally {
    server.close();
  }
});

test('every kit is a normal recipe and is found again in the Dockerfile', () => {
  const { KITS, kitsOf, kitDomains, recipeSummary } = require('../out/kits');
  for (const k of KITS) {
    const r = { packages: k.packages, commands: k.commands.join('\n') };
    const back = parseRecipe(writeRecipe(undefined, r));
    assert.deepEqual(back, r);
    assert.deepEqual(kitsOf(back).map((x) => x.id), [k.id]);
    assert.deepEqual(kitDomains(back), k.domains);
    assert.ok(k.domains.every((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)));
  }
  assert.equal(recipeSummary({ packages: ['nodejs'], commands: '' }), 'nodejs');
});
test('contents of an image are read strictly', () => {
  const { parseContents } = require('../out/contents');
  assert.equal(parseContents('{"schema":2}'), undefined);
  assert.equal(parseContents('oops'), undefined);
  const c = parseContents('{"schema":1,"languages":[{"name":"Go","version":"1.24"},{"name":5}],"tools":7,"added":{"packages":["jq",3]}}');
  assert.deepEqual(c.languages, [{ name: 'Go', version: '1.24' }]);
  assert.deepEqual([c.tools, c.added, c.display], [[], { packages: ['jq'], programs: [] }, false]);
});

test('the folder of wslc is changed without touching other settings', () => {
  const { storagePathOf, withStoragePath } = require('../out/wslcStorage');
  const file = 'session:\r\n  # storagePath: default\r\n  hostLoopback: none\r\n';
  assert.equal(storagePathOf(file), undefined);
  const next = withStoragePath(file, "D:\\my 'data'");
  assert.equal(next, "session:\r\n  storagePath: 'D:\\my ''data'''\r\n  hostLoopback: none\r\n");
  assert.equal(storagePathOf(next), "D:\\my 'data'");
  assert.equal(storagePathOf(withStoragePath(next, 'E:\\x')), 'E:\\x');
  assert.equal(storagePathOf('session:\n  storagePath: D:\\wslc-data\n'), 'D:\\wslc-data');
  assert.equal(storagePathOf(withStoragePath('session:\n', 'E:\\x')), 'E:\\x');
  assert.equal(withStoragePath('other: 1\n', 'E:\\x'), undefined);
});

test('no allowlist entry can open the API of an agent', () => {
  const Module = require('node:module'), load = Module._load;
  Module._load = (id, ...r) => (id === 'vscode' ? { EventEmitter: class { event() {} } } : load(id, ...r));
  try {
    const { isApiDomain } = require('../out/launcher');
    for (const d of ['api.anthropic.com', '.anthropic.com', '.api.openai.com', '.openai.com', '.com', 'eu.api.openai.com']) assert.equal(isApiDomain(d), true, d);
    for (const d of ['openai.com', 'pypi.org', 'notapi.openai.com', '.github.com']) assert.equal(isApiDomain(d), false, d);
  } finally { Module._load = load; }
});

test('every agent file is complete, and its key formats do not mix', () => {
  const dir = path.join(__dirname, '../../agent/providers');
  const all = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  const key = 'x'.repeat(40);
  const fits = (v) => all.flatMap((p) => p.credentials.filter((c) => new RegExp(c.pattern).test(v)).map((c) => p.id + ' ' + c.kind));
  assert.deepEqual(fits('sk-ant-oat01-' + key), ['claude subscription token']);
  assert.deepEqual(fits('sk-ant-api03-' + key), ['claude API key']);
  assert.deepEqual(fits('sk-proj-' + key), ['codex API key']);
  assert.deepEqual(fits(key), []);
  for (const p of all) {
    assert.ok(fs.existsSync(path.join(dir, p.id + '.sh')), p.id);
    assert.ok(p.paths.every((x) => /^(\/[a-z0-9]+)+$/.test(x)) && /^\.[a-z]+$/.test(p.projectDir) && typeof p.asks === 'boolean', p.id);
    // The placeholder must never look like a key that could be stored.
    for (const c of p.credentials) assert.ok(c.placeholder.includes('placeholder'));
  }
});

test('the web image has the Python kit, so its projects can reach PyPI', () => {
  const { kitDomains } = require('../out/kits');
  const text = fs.readFileSync(path.join(__dirname, '../../agent/images/web/Dockerfile'), 'utf8');
  assert.deepEqual(kitDomains(require('../out/recipes').parseRecipe(text)), ['pypi.org', 'files.pythonhosted.org']);
});

test('an update is due after 7 days, or when its time is not known', () => {
  const Module = require('node:module'), load = Module._load;
  Module._load = (id, ...r) => (id === 'vscode' ? {} : load(id, ...r));
  try {
    const { ageOf, updatedText } = require('../out/updates');
    const now = Date.parse('2026-12-30T12:00:00Z');
    assert.deepEqual(ageOf('2026-12-30T09:00:00Z', now), { days: 0, due: false });
    assert.deepEqual(ageOf('2026-12-23T13:00:00Z', now), { days: 6, due: false });
    assert.deepEqual(ageOf('2026-12-23T12:00:00Z\n', now), { days: 7, due: true });
    for (const t of [undefined, 'x', '2027-06-01T00:00:00Z']) assert.deepEqual(ageOf(t, now), { due: true });
    assert.equal(updatedText(ageOf('2026-12-29T11:00:00Z', now)), 'Updated 1 day ago');
  } finally { Module._load = load; }
});

test('network templates hold valid domains and never an agent API', () => {
  const { NET_TEMPLATES } = require('../out/netTemplates');
  const hosts = require('node:fs').readdirSync(require('node:path').join(__dirname, '../../agent/providers')).filter((f) => f.endsWith('.json'))
    .map((f) => require('../../agent/providers/' + f).apiHost);
  assert.ok(hosts.length >= 2);
  assert.equal(new Set(NET_TEMPLATES.map((t) => t.id)).size, NET_TEMPLATES.length);
  for (const t of NET_TEMPLATES) {
    assert.ok(t.domains.length, t.id);
    for (const d of t.domains) {
      assert.match(d, /^([a-z0-9-]+\.)+[a-z]{2,}$/);
      assert.ok(!hosts.some((h) => d === h || d.endsWith('.' + h)), d);
    }
  }
});
test('the dock shows a template with many domains as one line', () => {
  const { NET_TEMPLATES, domainLines } = require('../out/netTemplates');
  const github = NET_TEMPLATES.find((t) => t.id === 'github').domains;
  assert.deepEqual(domainLines(['a.org', ...github, 'pypi.org']).map((l) => l.name), [`GitHub (${github.length})`, 'a.org', 'pypi.org']);
  assert.deepEqual(domainLines(github.slice(1)).map((l) => l.name), github.slice(1));
});
