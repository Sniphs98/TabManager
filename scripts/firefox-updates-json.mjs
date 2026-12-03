#!/usr/bin/env node
// Erzeugt dist/updates.json für die automatischen Updates der selbst verteilten Firefox-Erweiterung.
//
// Firefox fragt regelmäßig die `update_url` aus dem Manifest ab
//   https://github.com/<repo>/releases/latest/download/updates.json
// (= updates.json am neuesten vollständigen Release) und installiert eine neuere Version von dort.
//
// Aufruf: node scripts/firefox-updates-json.mjs <owner/repo>
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = process.argv[2] || process.env.GITHUB_REPOSITORY;
if (!repo) throw new Error('Repository fehlt (owner/repo)');

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const { version } = manifest;
const id = manifest.browser_specific_settings.gecko.id;

const updates = {
  addons: {
    [id]: {
      updates: [{
        version,
        update_link: `https://github.com/${repo}/releases/download/v${version}/tab-bereiche-firefox-${version}.xpi`
      }]
    }
  }
};
writeFileSync(join(root, 'dist', 'updates.json'), JSON.stringify(updates, null, 2) + '\n');
console.log(`✓ dist/updates.json → ${id} ${version}`);
