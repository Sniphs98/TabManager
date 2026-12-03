// Grundabläufe über die Verwaltungsseite: automatisch sortieren, ein-/ausschalten,
// ziehen in einen ausgeschalteten Bereich, Browser-Tabgruppen mit Name und Farbe.
const { launch, server, sleep, state, request, checker, run } = require('./lib.cjs');

run(async () => {
  const { check, finish } = checker('Grundabläufe');
  const srv = server(8101);
  const { ctx, sw, managerUrl } = await launch();
  const errors = [];

  const yt = (await state(sw)).groups.find(g => g.name === 'YouTube');
  await request(sw, { type: 'updateGroup', groupId: yt.id, patch: { rules: ['videos.test'] } });
  for (const u of ['http://www.videos.test:8101/?v=1', 'http://www.videos.test:8101/?v=2', 'http://code.test:8101/', 'http://news.test:8101/']) {
    const p = await ctx.newPage(); await p.goto(u);
  }
  const m = await ctx.newPage();
  m.on('pageerror', e => errors.push(e.message));
  await m.goto(managerUrl);
  await sleep(800);
  const area = name => state(sw).then(s => s.groups.find(g => g.name === name));
  const card = name => m.locator('.card', { has: m.locator('.card-title', { hasText: new RegExp(`^${name}$`) }) });

  // Automatisch sortieren: YouTube ist aus → Tabs werden gespeichert und geschlossen
  m.once('dialog', d => d.accept());
  await m.click('#btn-autosort'); await sleep(1200);
  let g = await area('YouTube');
  check('Automatisch sortieren: 2 Videos gespeichert', g.entries.length === 2 && g.entries.every(e => e.tabId == null));
  check('… und im Browser geschlossen', !ctx.pages().some(p => p.url().includes('videos.test')));

  // YouTube einschalten → Tabs gehen wieder auf, als Tabgruppe „YouTube“ (rot)
  await card('YouTube').locator('.toggle').click(); await sleep(1500);
  g = await area('YouTube');
  check('Einschalten öffnet die Videos', g.entries.every(e => e.tabId != null));
  const groups = await sw.evaluate(() => chrome.tabGroups.query({}));
  check('Browser-Tabgruppe mit Name und Farbe', groups.some(x => x.title === 'YouTube' && x.color === 'red'), JSON.stringify(groups.map(x => [x.title, x.color])));

  // code.test in den ausgeschalteten Bereich „Arbeit“ ziehen → gespeichert und geschlossen
  await m.bringToFront();
  await m.locator('#unsorted .item', { hasText: 'code.test' }).first().dragTo(card('Arbeit').locator('.list'));
  await sleep(1000);
  g = await area('Arbeit');
  check('Ziehen in ausgeschalteten Bereich speichert', g.entries.length === 1 && g.entries[0].tabId == null && g.entries[0].url.includes('code.test'));
  check('… und schließt den Tab', !ctx.pages().some(p => p.url().includes('code.test')));

  // YouTube ausschalten → alles gespeichert
  await card('YouTube').locator('.toggle').click(); await sleep(1200);
  g = await area('YouTube');
  check('Ausschalten speichert alles', g.entries.length === 2 && g.entries.every(e => e.tabId == null));
  check('keine Fehler auf der Verwaltungsseite', errors.length === 0, errors.join(' | '));

  srv.close();
  await finish(ctx);
});
