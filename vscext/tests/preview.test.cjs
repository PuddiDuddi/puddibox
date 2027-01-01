// The isolated browser of "Open in browser": its flags and its profile.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const Module = require('node:module'),
  load = Module._load;
Module._load = (id, ...r) => (id === 'vscode' ? {} : load(id, ...r));
const { browserArgs, makeProfile } = require('../out/preview');
Module._load = load;

test('the browser reaches only the forwarded port and shows no warning bar', () => {
  const args = browserArgs(4321, 'C:\\tmp\\p');
  assert(args.includes('--proxy-server=http://127.0.0.1:1'));
  assert(args.includes('--proxy-bypass-list=<-loopback>;127.0.0.1:4321'));
  assert(args.includes('--remote-debugging-pipe'));
  // Chromium warns about the first flag; the other two would only hide a warning.
  assert(!args.some((a) => /^--(host-resolver-rules|test-type|enable-automation)/.test(a)));
});

test('a new profile sends DNS only to a dead address', (t) => {
  const profile = makeProfile();
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const state = JSON.parse(fs.readFileSync(path.join(profile, 'Local State'), 'utf8'));
  assert.deepEqual(state.dns_over_https, { mode: 'secure', templates: 'https://127.0.0.1:1/dns-query' });
});
