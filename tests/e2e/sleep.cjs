// Regression v0.7.2: Nachrücken auch dann, wenn der Hintergrund (Service Worker) vorher eingeschlafen
// war – wie im Alltag (Chrome/Brave beenden ihn nach ~30 s Ruhe). Wird per DevTools-Protokoll gestoppt.
const { launch, server, sleep, checker, run } = require('./lib.cjs');

run(async () => {
  const { check, finish } = checker('Nachrücken nach Einschlafen des Hintergrunds', 90000);
  const srv = server(8096, host => `<title>Video ${(/^v(\d+)/.exec(host) || [])[1] ?? '?'}</title>`);
  const { ctx, sw, id } = await launch({ viewport: { width: 1280, height: 800 } });
  // YouTube: 30 Videos, Limit 5, rollend, eingeschaltet → 5 offen (plus zwei „Neue Tabs“ in der Gruppe)
  await sw.evaluate(async () => {
    await __tabBereiche.mutate(state => {
      const g = state.groups[2];
      Object.assign(g, { openLimit: 5, openOrder: 'newest', rolling: true });
      g.entries = Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, url: `http://v${i}.test:8096/`, title: `Video ${i}`, favIconUrl: '', tabId: null, addedAt: 1000 + i, pin: false, tentative: false }));
    });
    const g = (await __tabBereiche.state()).groups[2];
    await __tabBereiche.request({ type: 'activate', groupId: g.id });
  });
  await sleep(2500);

  const m = await ctx.newPage();
  await m.goto(`chrome-extension://${id}/manager.html`);
  await sleep(500);
  const readState = () => m.evaluate(async () => (await (globalThis.browser ?? chrome).storage.local.get('state')).state.groups[2]);
  let g = await readState();
  const liveBefore = g.entries.filter(e => e.tabId != null);
  check('Vorbereitung: 5 offen', liveBefore.length === 5, liveBefore.map(e => e.title).join(', '));

  // Hintergrund schlafen legen (wie nach 30 s Ruhe)
  const cdp = await ctx.newCDPSession(m);
  await cdp.send('ServiceWorker.enable').catch(() => {});
  await cdp.send('ServiceWorker.stopAllWorkers');
  await sleep(1500);
  // Neu gestarteter Hintergrund = neue Worker-Instanz (Playwright meldet sie als neues Ereignis)
  const restarted = ctx.waitForEvent('serviceworker', { timeout: 8000 }).then(() => true, () => false);

  // Jetzt einen offenen Tab der Gruppe schließen (von der Verwaltungsseite aus, wie ein Klick auf ×-Tab)
  const victim = liveBefore.find(e => e.title === 'Video 27');
  await m.evaluate(id => (globalThis.browser ?? chrome).tabs.remove(id), victim.tabId);
  await restarted;
  await sleep(3000);

  g = await readState();
  const live = g.entries.filter(e => e.tabId != null).map(e => e.title);
  const victimEntry = g.entries.find(e => e.title === 'Video 27');
  check('Geschlossener Tab wurde entfernt (nicht nur gespeichert)', !victimEntry, victimEntry ? 'noch da, tabId=' + victimEntry.tabId : 'entfernt');
  check('Nachgerückt: wieder 5 offen, Video 24 dabei', live.length === 5 && live.includes('Video 24'), live.join(', '));

  srv.close();
  await finish(ctx);
});
