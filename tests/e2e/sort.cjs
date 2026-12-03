// Reihenfolge in Karten: neueste oben (Standard) / älteste oben umschaltbar, inkl. Migration.
const { launch, server, sleep, checker, run } = require('./lib.cjs');

run(async () => {
  const { check, finish } = checker('Sortierung in Karten');
  const srv = server(8093, host => `<title>Neu ${host}:8093</title>`);
  const { ctx, sw, id } = await launch();
  const errors = [];

  // Bereich ohne sortDir (ältere Version), Einträge A (alt) … E (neu) in Listenreihenfolge
  await sw.evaluate(() => __tabBereiche.mutate(state => {
    const g = state.groups[3];
    delete g.sortDir;
    g.entries = ['A', 'B', 'C', 'D', 'E'].map((t, i) => ({ id: 'x' + t, url: `https://${t.toLowerCase()}.example/`, title: t, favIconUrl: '', tabId: null, addedAt: 1000 + i, pin: false, tentative: false }));
  }));
  await sw.evaluate(() => __tabBereiche.forget());
  check('Migration: Standard „neueste oben“', await sw.evaluate(async () => (await __tabBereiche.state()).groups[3].sortDir) === 'newest');

  const m = await ctx.newPage();
  m.on('pageerror', e => errors.push(e.message));
  await m.goto(`chrome-extension://${id}/manager.html`);
  await sleep(700);
  const card = m.locator('.card', { has: m.locator('.card-title', { hasText: 'Später lesen' }) });
  const order = () => card.locator('.item').evaluateAll(els => els.map(e => e.dataset.title).join(''));

  check('Standard: neueste oben', await order() === 'EDCBA', await order());
  check('Knopf zeigt „Neueste oben“', (await card.locator('.sort-btn').getAttribute('title')).startsWith('Neueste oben'));

  await card.locator('.sort-btn').click();
  await sleep(400);
  check('Umschalten: älteste oben', await order() === 'ABCDE', await order());
  check('Einstellung gespeichert', await m.evaluate(() => state.groups[3].sortDir) === 'oldest');

  await m.reload(); await sleep(600);
  check('Bleibt nach Neuladen', await order() === 'ABCDE', await order());

  // Zurück auf neueste oben, dann neuen Tab in die Karte ziehen → landet oben
  await card.locator('.sort-btn').click();
  await sleep(400);
  const p = await ctx.newPage(); await p.goto('http://f.test:8093/');
  await m.bringToFront(); await sleep(600);
  const item = m.locator('#unsorted .item', { hasText: 'f.test' });
  await item.dragTo(card.locator('.list'));
  await sleep(900);
  check('Neu hineingezogen → steht oben', (await order()).startsWith('Neu f.test'), await order());
  check('Keine Einfügelinie mehr im DOM', await m.locator('.drop-line').count() === 0);

  // Karte mit nur einem Eintrag: kein Sortierknopf
  const arbeit = m.locator('.card', { has: m.locator('.card-title', { hasText: 'Arbeit' }) });
  check('Kein Sortierknopf bei < 2 Tabs', await arbeit.locator('.sort-btn').count() === 0);

  check('keine JS-Fehler', errors.length === 0, errors.join(' | '));
  srv.close();
  await finish(ctx);
});
