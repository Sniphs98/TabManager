/**
 * Gemeinsame Hilfen für die E2E-Tests (Playwright + echtes Chromium mit geladener Erweiterung).
 *
 * Die Erweiterung wird aus dist/chrome geladen (vorher `npm run build`), anderer Pfad über TB_EXT.
 * Zugriff auf den Hintergrund über die Test-Schnittstelle `__tabBereiche` (siehe src/background.ts):
 *   state(sw), request(sw, { type: … }), mutate(sw, fn, arg), forget(sw)
 */
const { chromium } = require('playwright');
const http = require('http');
const path = require('path');

const EXT = process.env.TB_EXT || path.join(__dirname, '../../dist/chrome');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Testserver: beantwortet jede Adresse (alle Hosts zeigen per --host-resolver-rules auf 127.0.0.1). */
function server(port, render = host => `<title>${host}</title><h1>${host}</h1>`) {
  return http.createServer((req, res) => {
    const host = (req.headers.host || '').split(':')[0];
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(render(host, req));
  }).listen(port);
}

/** Chromium mit Erweiterung starten. Gibt Kontext, Service Worker und Erweiterungs-ID zurück. */
async function launch({ headless = true, viewport = { width: 1440, height: 900 }, extraArgs = [], colorScheme } = {}) {
  const ctx = await chromium.launchPersistentContext('', {
    headless, channel: 'chromium', viewport, colorScheme,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--host-resolver-rules=MAP * 127.0.0.1', '--no-proxy-server', ...extraArgs]
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  // warten, bis der Hintergrund seine Test-Schnittstelle bereitgestellt hat
  for (let i = 0; i < 50 && !(await sw.evaluate(() => typeof globalThis.__tabBereiche).catch(() => '')).includes('object'); i++) await sleep(100);
  const id = sw.url().split('/')[2];
  return { ctx, sw, id, managerUrl: `chrome-extension://${id}/manager.html` };
}

const state = sw => sw.evaluate(() => __tabBereiche.state());
const request = (sw, msg) => sw.evaluate(m => __tabBereiche.request(m), msg);
const forget = sw => sw.evaluate(() => __tabBereiche.forget());

/** Ergebnis-Sammler: check(name, ok, detail); finish() gibt aus und beendet mit passendem Exit-Code. */
function checker(title, timeoutMs = 120000) {
  const results = [];
  const timer = setTimeout(() => { print(); console.log(`ABBRUCH: Zeitlimit (${timeoutMs / 1000} s)`); process.exit(2); }, timeoutMs);
  const print = () => { console.log(`\n▶ ${title}`); console.log(results.join('\n')); };
  return {
    check: (name, ok, detail = '') => results.push(`${ok ? '  OK  ' : '  FAIL'} ${name}${detail ? ' – ' + detail : ''}`),
    async finish(...closers) {
      clearTimeout(timer);
      for (const c of closers) await c?.close?.().catch?.(() => {});
      print();
      process.exit(results.some(r => r.includes('FAIL')) ? 1 : 0);
    }
  };
}

/** Einstiegspunkt mit sauberem Fehler-Exit */
function run(fn) {
  fn().catch(e => { console.error(e); process.exit(1); });
}

module.exports = { EXT, sleep, server, launch, state, request, forget, checker, run };
