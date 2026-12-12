import { strToU8, zipSync } from 'fflate';
import helper from '../tools/local-browser.ts?raw';
import address from './browser-address.ts?raw';
import { httpUrl } from './browser-address';

declare const __BROWSER_DEPS__: Record<'playwright-core' | 'ws', { version: string }>;

// User-specific values stay in a data file. Both OS launchers run the same fixed program.
const launcher = `import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18) || (major === 23 && minor < 6)) {
  throw new Error('Install Node.js 22.18 or a current LTS version to run Brainboard Browser.');
}
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const readJSON = file => JSON.parse(readFileSync(file, 'utf8'));
const { origin, code } = readJSON('pair.json');
const url = new URL(origin);
if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin || !/^[a-f0-9]{32}$/i.test(code)) {
  throw new Error('Invalid pairing settings. Download a fresh copy from your board.');
}
const { dependencies } = readJSON('package.json');
const installed = Object.entries(dependencies).every(([name, version]) => {
  try { return readJSON('node_modules/' + name + '/package.json').version === version; }
  catch { return false; }
});
if (!installed) {
  console.log('Installing Brainboard Browser dependencies...');
  const install = spawnSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    stdio: 'inherit', shell: process.platform === 'win32',
  });
  if (install.error) throw install.error;
  if (install.status !== 0) process.exit(install.status ?? 1);
}
process.env.BRAINBOARD_PAIR_CODE = code;
process.argv = [process.execPath, 'tools/local-browser.ts', '--origin=' + origin];
await import('./tools/local-browser.ts');
`;

const unix = `#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec node ./launch.mjs
`;

const windows = `@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node launch.mjs
if errorlevel 1 pause
`.replaceAll('\n', '\r\n');

const readme = `Brainboard Browser

Install Google Chrome and Node.js 22.18 or a current LTS version with npm.
Extract the entire ZIP into its own folder.

macOS or Linux: run Start Browser.command.
Windows: run Start Browser.cmd.
You can also open a terminal in the extracted folder and run node launch.mjs.

The first launch installs two dependencies in this folder. Leave the terminal
open while you use the browser. Return to Brainboard to connect. Press Ctrl+C
in the terminal to stop the helper.

Keep this ZIP and folder private. They contain a pairing code for this device.
`;

export function downloadBrowserHelper(origin: string, code: string): void {
  if (httpUrl(origin)?.origin !== origin || !/^[a-f0-9]{32}$/i.test(code)) {
    throw new Error('Invalid browser pairing settings.');
  }
  const chrome = __BROWSER_DEPS__['playwright-core'];
  const socket = __BROWSER_DEPS__.ws;
  const manifest = {
    name: 'brainboard-local-browser', private: true, type: 'module',
    engines: { node: '>=22.18.0' },
    dependencies: { 'playwright-core': chrome.version, ws: socket.version },
  };
  const lock = {
    name: manifest.name, lockfileVersion: 3, requires: true,
    packages: { '': manifest, 'node_modules/playwright-core': chrome, 'node_modules/ws': socket },
  };
  const json = (value: object) => strToU8(JSON.stringify(value, null, 2) + '\n');
  const archive = zipSync({
    'Brainboard Browser': {
      'Start Browser.command': [strToU8(unix), { os: 3, attrs: 0o100755 << 16 }],
      'Start Browser.cmd': strToU8(windows),
      'README.txt': strToU8(readme),
      'pair.json': [json({ origin, code }), { os: 3, attrs: 0o100600 << 16 }],
      'launch.mjs': strToU8(launcher),
      'package.json': json(manifest),
      'package-lock.json': json(lock),
      'tools/local-browser.ts': strToU8(helper),
      'src/browser-address.ts': strToU8(address),
    },
  });
  const blob = new Blob([new Uint8Array(archive)], { type: 'application/zip' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'Brainboard Browser.zip';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
