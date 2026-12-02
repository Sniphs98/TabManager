// Große Bereiche: nur die neuesten N + Angepinnte öffnen, rollendes Fenster (1000 Tabs),
// inklusive Migration alter Daten ohne Zeitstempel.
const { launch, server, sleep, checker, run } = require('./lib.cjs');

run(async () => {
  const { check, finish } = checker('Limit, Pins, rollendes Fenster (1000 Tabs)', 180000);
  const srv = server(8092, host => {
    const m = /^v(\d+)/.exec(host);
    return `<title>${m ? 'Video ' + m[1] : 'Neu ' + host}</title>`;
  });
  const { ctx, sw, id } = await launch();
  const errors = [];
  const liveTitles = () => m.evaluate(() => state.groups[2].entries.filter(e => e.tabId != null).map(e => e.title));
  const liveUnpinned = () => m.evaluate(() => state.groups[2].entries.filter(e => e.tabId != null && !e.pin).length);

  // 1000 Einträge OHNE addedAt/rolling (wie aus älterer Version) → Migration
  await sw.evaluate(() => __tabBereiche.mutate(state => {
    const g = state.groups[2];
    delete g.rolling;
    g.entries = Array.from({ length: 1000 }, (_, i) => ({ id: 'e' + i, url: `http://v${i}.test:8092/`, title: `Video ${i}`, favIconUrl: '', tabId: null }));
  }));
  await sw.evaluate(() => __tabBereiche.forget()); // „einschlafen“ → beim nächsten Zugriff neu laden + migrieren
  const mig = await sw.evaluate(async () => { const g = (await __tabBereiche.state()).groups[2]; return [g.entries[0].addedAt < g.entries[999].addedAt, g.openLimit, g.openOrder, g.rolling]; });
  check('Migration: Reihenfolge = Alter, Standard alle, rollend an', mig[0] && mig[1] === 0 && mig[2] === 'newest' && mig[3] === true, JSON.stringify(mig));

  const m = await ctx.newPage();
  m.on('pageerror', e => errors.push(e.message));
  await m.goto(`chrome-extension://${id}/manager.html`);
  await sleep(800);
  const yt = m.locator('.card', { has: m.locator('.card-title', { hasText: 'YouTube' }) });

  let asked = '';
  m.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await yt.locator('.toggle').click();
  await sleep(400);
  check('Ohne Limit: Nachfrage bei 1000 Tabs', asked.includes('1000 Tabs') && !(await m.evaluate(() => state.groups[2].active)));

  // Dialog: 10 neueste, Schalter „Rollendes Fenster“ standardmäßig an
  await yt.locator('.ghost-btn[aria-label$="bearbeiten"]').click();
  await m.selectOption('#form-edit select[name=openMode]', 'newest');
  check('Dialog: Rollendes Fenster sichtbar und an', await m.isVisible('#form-edit .rolling-row') && await m.isChecked('#form-edit input[name=rolling]'));
  await m.selectOption('#form-edit select[name=openMode]', 'oldest');
  check('Dialog: bei „älteste“ ausgeblendet', !(await m.isVisible('#form-edit .rolling-row')));
  await m.selectOption('#form-edit select[name=openMode]', 'newest');
  await m.fill('#form-edit input[name=openLimit]', '10');
  await m.click('#form-edit button[value=save]');
  await sleep(500);
  check('Chip „↻ 10 neueste offen“', (await yt.locator('.chip', { hasText: '10 neueste offen' }).count()) === 1);

  for (const t of ['Video 3', 'Video 7']) {
    const item = yt.locator(`.item[data-title="${t}"]`);
    await item.scrollIntoViewIfNeeded(); await item.hover();
    await item.locator('.pin-btn').click(); await sleep(250);
  }

  await yt.locator('.toggle').click();
  await sleep(2500);
  let live = await liveTitles();
  check('Einschalten: 10 neueste + 2 Pins', live.length === 12 && live.includes('Video 999') && live.includes('Video 990') && !live.includes('Video 989'), `${live.length} offen`);
  check('Kein „Weitere öffnen“ beim rollenden Fenster', (await yt.locator('button', { hasText: /Weitere/ }).count()) === 0);

  // Neuer Tab IN der Tabgruppe → kommt dazu, ältester offener (Video 990) wird gespeichert
  await sw.evaluate(async () => {
    const state = await __tabBereiche.state();
    const e = state.groups[2].entries.find(x => x.title === 'Video 999');
    const t = await chrome.tabs.get(e.tabId);
    const n = await chrome.tabs.create({ windowId: t.windowId, url: 'http://neu1.test:8092/', active: false });
    await chrome.tabs.group({ tabIds: [n.id], groupId: t.groupId });
  });
  await sleep(1500);
  live = await liveTitles();
  check('Rollend: neuer Tab rein, ältester raus', (await liveUnpinned()) === 10 && !live.includes('Video 990') && live.some(t => t.includes('neu1')) && live.includes('Video 3') && live.includes('Video 7'), live.length + ' offen');
  check('Rausgerollter Tab bleibt gespeichert', await m.evaluate(() => state.groups[2].entries.some(e => e.title === 'Video 990' && e.tabId == null)));

  // Angezeigter Tab wird nie geschlossen: Video 991 (jetzt ältester) aktiv machen, dann neuer Tab
  await sw.evaluate(async () => {
    const state = await __tabBereiche.state();
    const e = state.groups[2].entries.find(x => x.title === 'Video 991');
    await chrome.tabs.update(e.tabId, { active: true });
    const t = await chrome.tabs.get(e.tabId);
    const n = await chrome.tabs.create({ windowId: t.windowId, url: 'http://neu2.test:8092/', active: false });
    await chrome.tabs.group({ tabIds: [n.id], groupId: t.groupId });
  });
  await sleep(1500);
  live = await liveTitles();
  check('Angezeigter Tab bleibt offen', live.includes('Video 991') && !live.includes('Video 992') && (await liveUnpinned()) === 10, live.length + ' offen');

  // Von Hand ein altes Video öffnen → bleibt offen, dafür rollt der nächstälteste raus
  await m.bringToFront();
  await yt.locator('.item[data-title="Video 500"] .txt').click();
  await sleep(1500);
  live = await liveTitles();
  check('Von Hand geöffnet bleibt offen', live.includes('Video 500') && (await liveUnpinned()) <= 11, live.length + ' offen');

  // Rollendes Fenster aus → „Weitere 10 öffnen“ ist da und funktioniert
  await m.bringToFront();
  await yt.locator('.ghost-btn[aria-label$="bearbeiten"]').click();
  await m.uncheck('#form-edit input[name=rolling]');
  await m.click('#form-edit button[value=save]');
  await sleep(500);
  const beforeMore = await liveUnpinned();
  await yt.locator('button', { hasText: 'Weitere 10 öffnen' }).click();
  await sleep(2500);
  check('Rollend aus: „Weitere 10 öffnen“', (await liveUnpinned()) === beforeMore + 10, `${beforeMore} → ${await liveUnpinned()}`);

  // Ausschalten → alles gespeichert
  await yt.locator('.toggle').click();
  await sleep(1500);
  const stat = await m.evaluate(() => [state.groups[2].entries.length, state.groups[2].entries.filter(e => e.tabId != null).length]);
  check('Ausschalten: alles gespeichert, 0 offen', stat[0] === 1002 && stat[1] === 0, JSON.stringify(stat));

  check('keine JS-Fehler', errors.length === 0, errors.join(' | '));
  srv.close();
  await finish(ctx);
});
