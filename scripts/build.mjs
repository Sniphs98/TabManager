#!/usr/bin/env node
// Baut zwei Pakete aus demselben Code:
//   dist/chrome  + dist/tab-bereiche-chrome-<version>.zip   (Chrome, Edge, Brave, …)
//   dist/firefox + dist/tab-bereiche-firefox-<version>.zip  (Firefox)
//
// 1. esbuild bündelt die TypeScript-Quellen (src/) inkl. Effect:
//      src/background.ts → background.js   (Hintergrund: Chrome-Service-Worker / Firefox-Event-Page)
//      src/common.ts     → common.js       (globales `TB` für die Verwaltungsseite)
// 2. Statische Dateien (Verwaltungsseite, Icons) werden dazukopiert.
// 3. Jeder Browser bekommt nur die Manifest-Einträge, die er versteht.
//
// Aufruf: npm run build      (ZIP-Dateien nur, wenn das Programm `zip` vorhanden ist; --no-zip überspringt sie)

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const bundles = join(dist, '.bundles');
const STATIC = ['manager.html', 'manager.css', 'manager.js', 'icons'];
const withZip = !process.argv.includes('--no-zip');

const base = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const { version } = base;

rmSync(dist, { recursive: true, force: true });

// Klassische Skripte (kein ES-Modul): funktioniert als Chrome-Service-Worker und als Firefox-Event-Page.
await build({
  entryPoints: { background: join(root, 'src/background.ts'), common: join(root, 'src/common.ts') },
  outdir: bundles,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome120', 'firefox121'],
  minify: true,         // klein; Fehlermeldungen bleiben über die Source-Maps lesbar (TypeScript-Zeilen)
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning'
});

const targets = {
  chrome(m) {
    m.background = { service_worker: 'background.js' };
    delete m.browser_specific_settings; // nur Firefox
    return m;
  },
  firefox(m) {
    m.background = { scripts: ['background.js'] }; // gebündelt, braucht kein common.js mehr
    m.permissions = m.permissions.filter(p => p !== 'favicon'); // nur Chrome
    return m;
  }
};

for (const [name, transform] of Object.entries(targets)) {
  const out = join(dist, name);
  mkdirSync(out, { recursive: true });
  for (const f of STATIC) cpSync(join(root, f), join(out, f), { recursive: true });
  for (const f of ['background.js', 'background.js.map', 'common.js', 'common.js.map']) cpSync(join(bundles, f), join(out, f));
  const manifest = transform(structuredClone(base));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  if (withZip) {
    const zip = join(dist, `tab-bereiche-${name}-${version}.zip`);
    // Source-Maps bleiben drin: Fehlermeldungen in den DevTools zeigen dann TypeScript-Dateien und -Zeilen
    execFileSync('zip', ['-qrX', zip, '.'], { cwd: out });
    console.log(`✓ ${zip}`);
  } else {
    console.log(`✓ ${out}`);
  }
}
rmSync(bundles, { recursive: true, force: true });
