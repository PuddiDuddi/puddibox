// The diff and "Undo this file" of the page, the proxy log, and the host setting of the setup list.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { execFileSync } = require('node:child_process');
const Module = require('node:module'),
  load = Module._load;
Module._load = (id, ...r) => (id === 'vscode' ? {} : load(id, ...r));
const { fileDiff, restoreFile, readInside, diffLines, MAX_DIFF_BYTES } = require('../out/fileDiff');
const { parseProxyLog, lastHour } = require('../out/proxyLog');
const { readDisk } = require('../out/disk');
const { parseApiLog } = require('../out/apiLog');
const { covers } = require('../out/domains');
const { loopbackClosed } = require('../out/hostChecks');
Module._load = load;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-redesign-'));
const repo = path.join(root, 'repo'),
  outside = path.join(root, 'outside');
fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
fs.mkdirSync(outside);
fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret\n');
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
const put = (rel, data) => fs.writeFileSync(path.join(repo, rel), data);
git('init', '-q');
git('config', 'core.autocrlf', 'false'); // Git for Windows sets it to true for the user
put('src/a.txt', 'one\ntwo\nthree\n');
put('bin', Buffer.from([1, 0, 2]));
git('add', '.');
git('commit', '-qm', 'first');
// Programs that a repository configures. None may run for a diff or an undo.
const marker = path.join(root, 'ran');
for (const [k, v] of [['diff.x.textconv', 'touch ' + marker], ['diff.x.command', 'touch ' + marker], ['filter.x.smudge', 'touch ' + marker], ['filter.x.clean', 'touch ' + marker], ['diff.external', 'touch ' + marker], ['core.fsmonitor', 'touch ' + marker]])
  git('config', k, v);
put('.gitattributes', '* diff=x filter=x\n');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const text = (d) => d.lines.filter((l) => l.t !== '@').map((l) => l.t + l.s);

test('a changed file is compared with the last commit, and nothing of the repository runs', async () => {
  put('src/a.txt', 'one\r\n2\r\nthree\r\n');
  const d = await fileDiff('git', repo, 'src/a.txt', 'src/a.txt', false);
  assert.deepEqual(text(d), [' one', '-two', '+2', ' three']);
  assert.deepEqual(text(await fileDiff('git', repo, 'src/a.txt', 'src/a.txt', true)), ['-one', '-two', '-three']);
  assert.deepEqual(text(await fileDiff('git', repo, 'src/a.txt', undefined, false)), ['+one', '+2', '+three']);
  assert(!fs.existsSync(marker));
});

test('binary, large, missing and outside paths are never shown', async () => {
  put('bin', Buffer.from([1, 0, 3]));
  assert.equal((await fileDiff('git', repo, 'bin', 'bin', false)).status, 'binary');
  put('big', 'x'.repeat(MAX_DIFF_BYTES + 1));
  assert.equal((await fileDiff('git', repo, 'big', undefined, false)).status, 'large');
  for (const rel of ['../outside/secret.txt', '/etc/passwd', 'src/../../outside/secret.txt', 'none', 'src\\a.txt'])
    assert.equal((await fileDiff('git', repo, rel, undefined, false)).status, 'missing', rel);
  assert.equal((await fileDiff('git', repo, 'src', undefined, false)).status, 'folder');
  assert.equal((await fileDiff(undefined, repo, 'src/a.txt', 'src/a.txt', false)).status, 'unavailable');
});

test('a link is never followed, for reading or for undo', async (t) => {
  try {
    fs.symlinkSync(outside, path.join(repo, 'door'), 'junction');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'key'));
  } catch {
    return t.skip('no links here');
  }
  assert.equal(readInside(repo, 'key').status, 'link');
  assert.equal(readInside(repo, 'door/secret.txt').status, 'link');
  assert.equal((await fileDiff('git', repo, 'key', undefined, false)).status, 'link');
  // The folder of a committed file is now a link to outside: nothing may be written there.
  fs.renameSync(path.join(repo, 'src'), path.join(root, 'moved'));
  fs.symlinkSync(outside, path.join(repo, 'src'), 'junction');
  await assert.rejects(restoreFile('git', repo, 'src/a.txt', 'src/a.txt'), /link/);
  assert(!fs.existsSync(path.join(outside, 'a.txt')));
  fs.unlinkSync(path.join(repo, 'src'));
});

test('undo writes the committed file back, keeps CRLF, and follows a rename', async () => {
  fs.rmSync(path.join(repo, 'src'), { recursive: true, force: true }); // still there if the link test was skipped
  await restoreFile('git', repo, 'src/a.txt', 'src/a.txt'); // the folder is gone: created again
  assert.equal(fs.readFileSync(path.join(repo, 'src/a.txt'), 'utf8'), 'one\ntwo\nthree\n');
  put('src/a.txt', 'changed\r\n');
  await restoreFile('git', repo, 'src/a.txt', 'src/a.txt');
  assert.equal(fs.readFileSync(path.join(repo, 'src/a.txt'), 'utf8'), 'one\r\ntwo\r\nthree\r\n');
  fs.renameSync(path.join(repo, 'src/a.txt'), path.join(repo, 'src/b.txt'));
  await restoreFile('git', repo, 'src/b.txt', 'src/a.txt');
  assert(fs.existsSync(path.join(repo, 'src/a.txt')) && !fs.existsSync(path.join(repo, 'src/b.txt')));
  await assert.rejects(restoreFile('git', repo, 'never', 'never'));
  assert.deepEqual(fs.readdirSync(path.join(repo, 'src')), ['a.txt']);
  assert(!fs.existsSync(marker));
});

test('long diffs are cut, and invisible characters are written out', () => {
  const big = diffLines(Buffer.from(''), Buffer.from('x\n'.repeat(5000)));
  assert.deepEqual([big.lines.length, big.more], [1500, 3501]);
  const mixed = diffLines(Buffer.from('a\n'.repeat(3000)), Buffer.from('b\n'.repeat(3000)));
  assert(mixed.lines.length <= 1500 && mixed.more > 0);
  assert.equal(diffLines(Buffer.from(''), Buffer.from('if (a\u202e) {\n')).lines[1].s, 'if (a⟨U+202E⟩) {');
  // Every line of both sides is there once, whatever the order of the changes.
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 200; i++) {
    const make = () => Array.from({ length: rand(8) }, () => 'abc'[rand(3)]);
    const a = make(), b = make();
    const d = diffLines(Buffer.from(a.join('\n')), Buffer.from(b.join('\n'))).lines.filter((l) => l.t !== '@');
    if (a.join() === b.join()) continue;
    for (const [side, list, key] of [['+', a, 'a'], ['-', b, 'b']])
      for (const l of d.filter((l) => l.t !== side)) assert.equal(list[l[key] - 1], l.s);
  }
});

test('only denied HTTPS hosts of the proxy log count, and only real names', () => {
  const line = (code, method, target) => `1767090000.123    12 10.0.0.2 ${code} 3900 ${method} ${target} - HIER_NONE/- text/html`;
  const log = parseProxyLog(
    [
      line('TCP_DENIED/403', 'CONNECT', 'Fonts.gstatic.com:443'),
      line('TCP_DENIED/403', 'CONNECT', 'fonts.gstatic.com:443'),
      line('TCP_TUNNEL/200', 'CONNECT', 'pypi.org:443'),
      line('TCP_DENIED/403', 'CONNECT', '.example.com:443'),
      line('TCP_DENIED/403', 'CONNECT', '10.1.2.3:443'),
      line('TCP_DENIED/403', 'CONNECT', 'a<b>.com:443'),
      line('TCP_DENIED/403', 'CONNECT', 'other.org:8443'),
      line('TCP_DENIED/403', 'GET', 'http://plain.org/'),
      'proxy: allow TCP_DENIED/403 CONNECT fake.org:443',
      '',
    ].join('\n'),
  );
  assert.deepEqual([...log.denied], [['fonts.gstatic.com', 2]]);
  assert.deepEqual([...log.allowed], [['pypi.org', 1]]);
  assert(covers(['.gstatic.com'], 'fonts.gstatic.com') && covers(['.gstatic.com'], 'gstatic.com'));
  assert(!covers(['gstatic.com'], 'fonts.gstatic.com'));
});

test('the bytes sent to each host, with the log format of the proxy image', () => {
  const conf = fs.readFileSync(path.join(__dirname, '../../proxy/squid.conf'), 'utf8');
  const format = /^logformat puddibox (.+?)\r?$/m.exec(conf)[1];
  assert(/^access_log stdio:\/dev\/stdout puddibox\r?$/m.test(conf));
  const line = (method, url, sent, status = 'TCP_TUNNEL') => {
    const v = { '%ts': '1767090000', '%03tu': '123', '%6tr': '    12', '%>a': '10.0.0.2', '%Ss': status, '%03>Hs': '200', '%<st': '3900', '%rm': method, '%ru': url, '%un': '-', '%Sh': 'HIER_DIRECT', '%<a': '1.2.3.4', '%mt': '-', '%>st': String(sent) };
    return format.replace(/%(?:03tu|03>Hs|6tr|>st|<st|>a|<a|[A-Za-z]{2})/g, (k) => { assert(k in v, k); return v[k]; });
  };
  const log = parseProxyLog([
    line('CONNECT', 'github.com:443', 1000), line('CONNECT', 'github.com:443', 5000067),
    line('POST', 'http://plain.org/upload', 700, 'TCP_MISS'), line('POST', 'http://user@odd.org/', 9, 'TCP_MISS'),
    line('CONNECT', 'evil.org:443', 55, 'TCP_DENIED'), line('GET', 'http://closed.org/', 55, 'TCP_DENIED'),
    line('CONNECT', 'pypi.org:443', '').trimEnd(),
  ].join('\n'));
  const minute = 1767090000 / 60;
  assert.deepEqual([...log.sent].map(([d, m]) => [d, ...m]), [['github.com', [minute, 5001067]], ['plain.org', [minute, 700]]]);
  assert.deepEqual([...log.allowed], [['github.com', 2], ['plain.org', 1], ['pypi.org', 1]]);
  assert.deepEqual([...log.denied], [['evil.org', 1]]);
});

test('the request log of the API proxy: newest first, sums of the session, and no odd values', () => {
  const sum = { n: 7, in: 1000, cached: 900, out: 50 };
  const line = (o) => 'api-proxy: request ' + JSON.stringify({ t: 1767090000, ms: 1200, path: '/v1/messages', sent: true, status: 200, sum, ...o });
  const log = parseApiLog(
    [
      line({ model: 'claude-opus-5-6', in: 10, cached: 5, out: 3, sum: { ...sum, n: 6 } }),
      line({ model: '<img src=x>', status: 9999, in: -1, out: 'x', path: '/../x', error: 'a\u202eb\nc' + 'x'.repeat(500), removed: ['web_search', '<b>', 5] }),
      'api-proxy: DENY POST /x api-proxy: request ' + JSON.stringify({ t: 1, ms: 1, sum }),
      'api-proxy: request {broken}',
      'api-proxy: request {"t":1,"ms":1}',
      '',
    ].join('\r\n'),
  );
  assert.deepEqual(log.sum, sum);
  assert.equal(log.rows.length, 2);
  const [odd, good] = log.rows;
  assert.deepEqual([good.model, good.in, good.cached, good.out, good.at], ['claude-opus-5-6', 10, 5, 3, 1767090000000]);
  assert.deepEqual([odd.model, odd.status, odd.in, odd.out, odd.path, odd.removed], [undefined, undefined, undefined, undefined, 'other', ['web_search']]);
  assert(odd.error.startsWith('a b cx') && odd.error.length === 200);
  assert.equal(parseApiLog(Array(500).fill(line({})).join('\n')).rows.length, 100);
  assert.deepEqual(parseApiLog('').rows, []);
});

test('the graphs: connections per host and tokens, per minute of the last hour', () => {
  const now = 1767090000000, minute = now / 60000;
  const at = (ago, code, host) => `${now / 1000 - ago * 60}.123    12 10.0.0.2 ${code} 3900 CONNECT ${host}:443 - HIER_NONE/- -`;
  const log = parseProxyLog([at(90, 'TCP_TUNNEL/200', 'pypi.org'), at(5, 'TCP_TUNNEL/200', 'pypi.org'), at(5, 'TCP_TUNNEL/200', 'pypi.org'), at(0, 'TCP_TUNNEL/200', 'pypi.org'), at(3, 'TCP_DENIED/403', 'evil.org')].join('\n'));
  assert.deepEqual(lastHour(log.flow.get('pypi.org'), now), [[minute - 5, 2], [minute, 1]]);
  assert.deepEqual(lastHour(log.flow.get('evil.org'), now), [[minute - 3, 1]]);
  assert.equal(log.allowed.get('pypi.org'), 4);
  const call = (ago, x) => 'api-proxy: request ' + JSON.stringify({ t: now / 1000 - ago * 60, ms: 1, path: '/v1/messages', sent: true, status: 200, sum: { n: 1 }, ...x });
  const api = parseApiLog([call(70, { in: 9, out: 9 }), ...Array(150).fill(call(2, { in: 10, out: 1 })), call(1, {})].join('\n'), now);
  // Every line counts, also beyond the rows that are listed.
  assert.deepEqual(api.tokens, [[minute - 2, 1650]]);
  assert.equal(api.rows.length, 100);
});

test('the disk file of wslc and its drive', async () => {
  const base = path.join(root, 'disk');
  assert.equal(await readDisk(base), undefined);
  for (const [n, size] of [['a', 1000], ['b', 24]]) {
    fs.mkdirSync(path.join(base, 'wslc/sessions', n), { recursive: true });
    fs.writeFileSync(path.join(base, 'wslc/sessions', n, 'storage.vhdx'), Buffer.alloc(size));
  }
  fs.mkdirSync(path.join(base, 'wslc/sessions/empty'));
  const d = await readDisk(base);
  assert.equal(d.used, 1024);
  assert(d.size > 0 && d.free >= 0 && d.free <= d.size);
});

test('hostLoopback counts only under session', () => {
  assert(loopbackClosed('session:\n  cpuCount: 4\n  hostLoopback: none\n'));
  assert(!loopbackClosed('session:\n  # hostLoopback: none\n'));
  assert(!loopbackClosed('other:\n  hostLoopback: none\n'));
  assert(!loopbackClosed('session:\n  hostLoopback: nat\n'));
});

test('the start shortcuts do not use AltGr letters of Polish keyboards', () => {
  const { contributes } = require('../package.json');
  for (const k of contributes.keybindings) assert.doesNotMatch(k.key, /ctrl\+alt\+(shift\+)?[acelnosuxz]$/);
});

test('every file of the webviews is there and packaged', () => {
  const ignore = fs.readFileSync(path.join(__dirname, '../.vscodeignore'), 'utf8');
  assert.doesNotMatch(ignore, /^media/m);
  for (const f of ['base.css', 'dock.css', 'studio.css', 'shared.js', 'logic.js', 'settings.js', 'dock.js', 'queue.js', 'status.js', 'session.js', 'studio.js'])
    assert(fs.existsSync(path.join(__dirname, '../media', f)), f);
});
