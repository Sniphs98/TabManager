#!/usr/bin/env node
// Führt alle E2E-Tests nacheinander aus (echtes Chromium mit der gebauten Erweiterung aus dist/chrome).
//   npm run build && npm run test:e2e
//   npm run test:e2e -- --ui      zusätzlich der Oberflächen-Test (braucht xvfb-run und xdotool)
//   TB_EXT=/pfad/zur/erweiterung  andere Erweiterung testen (z. B. ein Release zur Gegenprobe)
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const withUi = process.argv.includes('--ui');
const files = readdirSync(here).filter(f => f.endsWith('.cjs') && f !== 'lib.cjs' && (withUi || f !== 'ui-xvfb.cjs')).sort();

const failed = [];
for (const f of files) {
  const cmd = f === 'ui-xvfb.cjs'
    ? ['xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', process.execPath, join(here, f)]]
    : [process.execPath, [join(here, f)]];
  const r = spawnSync(cmd[0], cmd[1], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) failed.push(f);
}
console.log(`\n${files.length - failed.length}/${files.length} E2E-Suiten bestanden${failed.length ? ' – fehlgeschlagen: ' + failed.join(', ') : ''}`);
process.exit(failed.length ? 1 : 0);
