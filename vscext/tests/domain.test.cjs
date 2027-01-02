// Domains that the agent asks for: the question, the answer, and access for one session only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  cp = require('node:child_process');
const Module = require('node:module'),
  load = Module._load;
const { setTimeout: wait } = require('node:timers/promises');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'puddibox-domain-'));
const store = new Map(), errors = [], calls = [], project = path.resolve('tests');
let status = {}, applied, applyFails = false;
const session = { id: 'x', running: true, agentContainer: 'claude-x', egressContainer: 'egress-x', startedAt: new Date(1000) };
const vscode = {
  EventEmitter: class {},
  workspace: { getConfiguration: () => ({ get: () => 'fake-wslc' }), textDocuments: [] },
  window: { showInformationMessage: async () => undefined, showErrorMessage: async (m) => void errors.push(m) },
  commands: {
    // Like commands.ts: the list of the project goes to the running proxy.
    executeCommand: async (c) => {
      if (c !== 'puddibox.applyAllowlist') return;
      const e = applyFails ? 'proxy' : await applyLive(session, getExtraDomains(ctx, project, 'x'));
      return { ok: !e, text: e ?? '' };
    },
  },
};
const launcher = {
  currentProjectPath: () => project, launcherPath: () => 'x.ps1', isApiDomain: (d) => /(^|\.)api\.openai\.com$/.test(d),
  getProjectStatus: async () => ({ features: ['install'], containers: { agent: 'claude-x' } }),
};
const execFile = (file, args, opts, cb) => {
  calls.push(args);
  if (args.includes('egress-x')) applied = args.slice(args.lastIndexOf('sh') + 1);
  cb(null, args.at(-1) === 'status' ? JSON.stringify({ schema: 1, request: null, ...status }) : '', '');
};
Module._load = (id, ...r) =>
  id === 'vscode' ? vscode : /(^|\/)launcher$/.test(id) ? launcher : id === '../preview' ? { webServers: () => undefined }
    : id === '../review' ? { sessionProposal() {} } : /(^|\/)home$/.test(id) ? { dataDir: home } : id === 'child_process' ? { ...cp, execFile } : load(id, ...r);
const { runtime } = require('../out/dock/runtime');
const { applyLive } = require('../out/liveAllowlist');
const { getExtraDomains } = require('../out/allowlist');
const { initSessionDomains, sessionDomains } = require('../out/sessionDomains');
const { domainQuestion } = require('../out/domainAsk');
Module._load = load;
const ctx = { subscriptions: [], globalState: { get: (k, d) => store.get(k) ?? d, update: async (k, v) => void store.set(k, v) } };
initSessionDomains(ctx);
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

let n = 0;
const ask = (domains, x) => {
  const id = `${String(++n).padStart(8, '0')}-0000-0000-0000-000000000000`;
  status = { domain: { id, domains, reason: 'why', expiresAt: new Date(Date.now() + 1e5).toISOString(), state: 'waiting', ...x } };
  return id;
};
const answers = () => calls.filter((a) => a.includes('state')).map((a) => a.slice(-2));

async function open(t) {
  const posts = [], own = { ...ctx, subscriptions: [] };
  const rt = runtime(own, { sessions: [session], onDidChange: () => ({ dispose() {} }) }, { visible: () => false, post: (m) => posts.push(m) });
  t.after(() => own.subscriptions.forEach((d) => d.dispose()));
  await wait(40);
  return { rt, site: () => posts.findLast((m) => m.type === 'questions')?.state.site };
}

test('this session: opened at once, not saved, gone for the next container', async (t) => {
  const id = ask(['pypi.org']);
  const { rt, site } = await open(t);
  assert.deepEqual(site().domains, ['pypi.org']);
  await rt.handle('siteSession', 'wrong token');
  assert.equal(applied, undefined);
  await rt.handle('siteSession', site().token);
  assert.deepEqual(applied, ['pypi.org']);
  assert.deepEqual(answers().at(-1), [id, 'allowed']);
  assert.deepEqual(getExtraDomains(ctx, project, 'x'), []);
  assert.deepEqual(sessionDomains(session), ['pypi.org']);
  assert.deepEqual(sessionDomains({ ...session, startedAt: new Date(2000) }), []);
  assert.equal(site(), undefined);
});

test('a domain that is open already needs no question', async (t) => {
  const id = ask(['pypi.org']);
  const { site } = await open(t);
  assert.equal(site(), undefined);
  assert.deepEqual(answers().at(-1), [id, 'allowed']);
});

test('always: saved for the project, and the session keeps its own', async (t) => {
  ask(['crates.io', 'pypi.org']);
  const { rt, site } = await open(t);
  await rt.handle('siteAlways', site().token);
  assert.deepEqual(errors, []);
  assert.deepEqual(getExtraDomains(ctx, project, 'x'), ['crates.io', 'pypi.org']);
  assert.deepEqual([...applied].sort(), ['crates.io', 'pypi.org']);
});

test('no, and a proxy that refuses', async (t) => {
  let id = ask(['a.org']);
  const first = await open(t);
  await first.rt.handle('siteNo', first.site().token);
  assert.deepEqual(answers().at(-1), [id, 'refused']);
  id = ask(['b.org']);
  applyFails = true;
  const second = await open(t);
  await second.rt.handle('siteSession', second.site().token);
  assert.deepEqual(answers().at(-1), [id, 'failed']);
  assert.deepEqual(sessionDomains(session), ['pypi.org']);
  assert.equal(errors.length, 1);
});

test('only exact host names, never the API of an agent', () => {
  const read = (domains, x) => { ask(domains, x); return domainQuestion(JSON.stringify(status)); };
  assert.ok(read(['a.org']));
  for (const d of [['.a.org'], ['1.2.3.4'], ['eu.api.openai.com'], ['a.org', 'https://b.org'], [], [1], Array(11).fill('a.org')]) assert.equal(read(d), undefined);
  for (const x of [{ state: 'allowed' }, { id: 'x' }, { expiresAt: '2020-01-01T00:00:00Z' }, { reason: 1 }]) assert.equal(read(['a.org'], x), undefined);
  assert.equal(domainQuestion('{"schema":1}'), undefined);
});

test('the API of an agent is refused for a running session too', async () => {
  const before = calls.length;
  assert.match(await applyLive(session, ['a.org', 'eu.api.openai.com']), /would open the API of an agent/);
  assert.equal(calls.length, before);
});

test('a new list is tested before the proxy reads it, and a bad one changes nothing', { skip: process.platform === 'win32' }, async () => {
  calls.length = 0;
  await applyLive(session, ['new.org']);
  const script = calls.at(-1)[calls.at(-1).indexOf('-c') + 1];
  const box = fs.mkdtempSync(path.join(home, 'proxy-')), bin = path.join(box, 'bin'), log = path.join(box, 'log'), list = path.join(box, 'allowed_domains.txt');
  fs.mkdirSync(bin);
  const program = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  program('squid', `echo "parse $(cat '${list}')" >> '${log}'; exit \${BAD:-0}`);
  program('pidof', 'echo 4242');
  program('sleep', ':');
  fs.writeFileSync(path.join(box, 'squid.conf'), `acl x dstdomain "${list}"\n`);
  // kill is a part of the shell, so a function stands in for it.
  const text = `kill() { echo "kill $*" >> '${log}'; }\n` + script.replaceAll('/run/squid', box).replaceAll('/etc/squid', box);
  const run = (bad) => {
    fs.writeFileSync(list, 'old.org\n');
    fs.rmSync(log, { force: true });
    const r = cp.spawnSync('sh', ['-c', text, 'sh', 'new.org'], { env: { PATH: `${bin}:${process.env.PATH}`, BAD: bad } });
    return [r.status === 0, fs.readFileSync(list, 'utf8'), fs.readFileSync(log, 'utf8')];
  };
  assert.deepEqual(run('1'), [false, 'old.org\n', 'parse old.org\n']);
  assert.deepEqual(run('0'), [true, 'new.org\n', 'parse old.org\nkill -HUP 4242\n']);
});

test('with all sites open, private and translated addresses stay closed, as in squid.conf', () => {
  const ranges = (text, name) => [...text.matchAll(new RegExp(`^acl ${name} dst (.*)$`, 'gm'))].flatMap((m) => m[1].trim().split(/\s+/)).sort();
  const own = ranges(fs.readFileSync(path.join(__dirname, '../src/internet.ts'), 'utf8'), 'private_dst');
  for (const r of ['192.0.0.0/24', '198.18.0.0/15', '64:ff9b:1::/48', '2001::/32', '2002::/16', '169.254.0.0/16', 'fc00::/7']) assert.ok(own.includes(r), r);
  assert.deepEqual(own, ranges(fs.readFileSync(path.join(__dirname, '../../proxy/squid.conf'), 'utf8'), 'to_private'));
});
