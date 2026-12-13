// node --test tools/test-browser-install.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { installCommand } from '../browser/commands.ts';
import { localEndpoint } from '../src/browser-install.ts';

const file = path => new URL('../' + path, import.meta.url);
const release = JSON.parse(readFileSync(file('public/downloads/release.json')));
const source = 'Brainboard-Browser-source.tar.gz';

test('every published package matches its install command and the Mac formula uses source', () => {
  for (const [os, arm, name, action] of [
    ['mac', false, source, '/bin/bash Brainboard-Browser-source/install-mac.sh'],
    ['linux', false, 'Brainboard-Browser-amd64.deb', 'sudo apt install'],
    ['linux', true, 'Brainboard-Browser-arm64.deb', 'sudo apt install'],
    ['win', false, 'Brainboard-Browser-Setup.exe', 'Start-Process'],
  ]) {
    const hash = createHash('sha256').update(readFileSync(file('public/downloads/' + name))).digest('hex');
    assert.equal(release.sha256[name], hash);
    const command = installCommand(os, arm, release, release.origin);
    assert.ok(command.includes(name) && command.includes(hash) && command.indexOf(action) > command.indexOf(hash));
  }
  const formula = readFileSync(file('Formula/brainboard-browser.rb'), 'utf8');
  assert.ok(formula.includes(source) && formula.includes(release.sha256[source]));
  assert.equal(existsSync(file('public/downloads/Brainboard-Browser.dmg')), release.mac);
});

test('no command without an intact checksum and an HTTP(S) origin', () => {
  for (const hash of ['', 'abc', 'a'.repeat(64) + ' extra']) {
    assert.equal(installCommand('mac', false, { ...release, sha256: { [source]: hash } }, release.origin), '');
  }
  assert.equal(installCommand('linux', false, release, 'file:///tmp'), '');
});

test('new pairing keys avoid the admin port while older keys keep working', () => {
  assert.equal(localEndpoint('v2-' + 'a'.repeat(32)), 'ws://127.0.0.1:45318/');
  assert.equal(localEndpoint('a'.repeat(32)), 'ws://127.0.0.1:5318/');
});
