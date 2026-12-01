#!/usr/bin/env node
// Baut zwei Pakete aus demselben Code:
//   dist/tab-bereiche-chrome-<version>.zip   (Chrome, Edge, Brave, …)
//   dist/tab-bereiche-firefox-<version>.zip  (Firefox)
// Das gemeinsame manifest.json enthält Einträge für beide Browser.
// Hier bekommt jeder Browser nur die Einträge, die er versteht.
//
// Aufruf: node scripts/build.mjs        (benötigt das Programm `zip`)

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const FILES = ['background.js', 'common.js', 'manager.html', 'manager.css', 'manager.js', 'icons'];

const base = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const { version } = base;

const targets = {
  chrome(m) {
    m.background = { service_worker: m.background.service_worker };
    delete m.browser_specific_settings; // nur Firefox
    return m;
  },
  firefox(m) {
    m.background = { scripts: m.background.scripts };
    m.permissions = m.permissions.filter(p => p !== 'favicon'); // nur Chrome
    return m;
  }
};

rmSync(dist, { recursive: true, force: true });
for (const [name, transform] of Object.entries(targets)) {
  const out = join(dist, name);
  mkdirSync(out, { recursive: true });
  for (const f of FILES) cpSync(join(root, f), join(out, f), { recursive: true });
  const manifest = transform(structuredClone(base));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const zip = join(dist, `tab-bereiche-${name}-${version}.zip`);
  execFileSync('zip', ['-qrX', zip, '.'], { cwd: out });
  console.log(`✓ ${zip}`);
}
