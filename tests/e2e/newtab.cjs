// Neue Tabs kommen nur in einen Bereich, wenn sie in dessen Tabgruppe entstehen
// (echte Link-Klicks: der Browser setzt den öffnenden Tab selbst).
const { launch, server, sleep, request, checker, run } = require('./lib.cjs');

run(async () => {
  const { check, finish } = checker('Neue Tabs folgen der Tabgruppe');
  let n = 0;
  const srv = server(8095, host => `<title>${host}</title><a id="l" href="http://kind${++n}.test:8095/" target="_blank">Link</a>`);
  const { ctx, sw, id } = await launch({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const areaOf = host => sw.evaluate(async host => {
    const state = await __tabBereiche.state();
    for (const g of state.groups) if (g.entries.some(e => e.url.includes(host) && e.tabId != null)) return g.name;
    return null;
  }, host);
  const clickLink = async page => { const [child] = await Promise.all([ctx.waitForEvent('page'), page.click('#l')]); await child.waitForLoadState(); await sleep(900); return child; };

  // Freier Tab + Arbeit-Tab
  const free = await ctx.newPage(); await free.goto('http://frei.test:8095/');
  const work = await ctx.newPage(); await work.goto('http://arbeit.test:8095/');
  await sleep(600);
  const m = await ctx.newPage();
  m.on('pageerror', e => errors.push(e.message));
  await m.goto(`chrome-extension://${id}/manager.html`);
  await sleep(600);
  // Arbeit einschalten und arbeit.test hineinlegen (→ Browser-Tabgruppe „Arbeit“)
  await sw.evaluate(async () => {
    const g = (await __tabBereiche.state()).groups[1];
    await __tabBereiche.request({ type: 'activate', groupId: g.id });
    const [t] = await chrome.tabs.query({ url: 'http://arbeit.test/*' });
    await __tabBereiche.request({ type: 'assign', tabIds: [t.id], groupId: g.id });
  });
  await sleep(900);
  check('Vorbereitung: arbeit.test in Arbeit + Tabgruppe', (await areaOf('arbeit.test')) === 'Arbeit' &&
    (await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://arbeit.test/*' }))[0].groupId)) >= 0);

  // A) Link aus freiem Tab → bleibt unsortiert
  const a = await clickLink(free);
  const aHost = new URL(a.url()).hostname;
  check('Link aus freiem Tab → unsortiert', (await areaOf(aHost)) === null, aHost);

  // B) Link aus Tab der Gruppe → kommt in Arbeit
  const b = await clickLink(work);
  const bHost = new URL(b.url()).hostname;
  check('Link aus Tab in der Gruppe → Arbeit', (await areaOf(bHost)) === 'Arbeit', bHost);

  // C) Neuer leerer Tab (Strg+T) im selben Fenster → unsortiert
  await sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'http://arbeit.test/*' }); await chrome.tabs.create({ windowId: t.windowId, url: 'http://strgt.test:8095/' }); });
  await sleep(900);
  check('Neuer Tab (Strg+T) → unsortiert', (await areaOf('strgt.test')) === null);

  // D) Tab in der Tableiste aus der Gruppe ziehen → unsortiert; Link daraus → unsortiert
  await sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'http://arbeit.test/*' }); await chrome.tabs.ungroup([t.id]); });
  await sleep(900);
  check('Aus Tabgruppe gezogen → unsortiert', (await areaOf('arbeit.test')) === null);
  await work.reload(); await sleep(500);
  const d = await clickLink(work);
  const dHost = new URL(d.url()).hostname;
  check('Link aus herausgezogenem Tab → unsortiert', (await areaOf(dHost)) === null, dHost);

  // E) Zurück in die Gruppe ziehen → wieder Arbeit
  await sw.evaluate(async () => {
    const [t] = await chrome.tabs.query({ url: 'http://arbeit.test/*' });
    const [kid] = (await chrome.tabs.query({})).filter(x => x.groupId >= 0);
    await chrome.tabs.group({ tabIds: [t.id], groupId: kid.groupId });
  });
  await sleep(900);
  check('Wieder in die Tabgruppe gezogen → Arbeit', (await areaOf('arbeit.test')) === 'Arbeit');

  // F) Anheften (Chrome nimmt den Tab dabei aus der Gruppe) → bleibt im Bereich
  await sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'http://arbeit.test/*' }); await chrome.tabs.update(t.id, { pinned: true }); });
  await sleep(900);
  check('Angeheftet → bleibt in Arbeit', (await areaOf('arbeit.test')) === 'Arbeit');

  check('keine JS-Fehler', errors.length === 0, errors.join(' | '));
  srv.close();
  await finish(ctx);
});
