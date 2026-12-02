// Verhalten der Verwaltungsseite: Auswahl (Klick/⇧-Klick/Doppelklick), Suche, Mauerwerk,
// neue Tabs nur über die Tabgruppe, Verwaltungsseite nie in einem Bereich, Scrollleisten.
const { launch, server, sleep, checker, run } = require('./lib.cjs');

run(async () => {
  const { check, finish } = checker('Verwaltungsseite & neue Tabs');
  const srv = server(8090, host => `<!doctype html><title>Seite ${host}</title><h1>${host}</h1>`);
  const { ctx, sw, id } = await launch();
  const errors = [];

  for (const h of ['a.test', 'b.test', 'c.test', 'd.test', 'e.test', 'i.test', 'j.test']) { const p = await ctx.newPage(); await p.goto(`http://${h}:8090/`); }
  await sleep(500);
  let m = ctx.pages().find(p => p.url().includes('manager.html'));
  if (!m) { m = await ctx.newPage(); await m.goto(`chrome-extension://${id}/manager.html`); }
  m.on('pageerror', e => errors.push(e.message));
  await m.bringToFront(); await sleep(700);

  const settings = await m.evaluate(() => state.settings);
  check('Standard: neue Tabs nicht automatisch', !settings.autoAssignNew && !settings.rulesForNew, JSON.stringify(settings));

  // ── Klick / Shift-Klick in „Unsortiert“ ──
  const items = m.locator('#unsorted .item');
  const keys = await items.evaluateAll(els => els.map(e => e.dataset.key));
  const idx = k => keys.indexOf(k);
  const b = keys.find((k, i) => i > 0 && i < keys.length - 1);
  await m.locator(`#unsorted .item[data-key="${keys[1]}"] .txt`).click();
  await m.locator(`#unsorted .item[data-key="${keys[4]}"] .txt`).click({ modifiers: ['Shift'] });
  await sleep(200);
  let sel = await m.evaluate(() => [...selection]);
  check('Shift-Klick wählt Bereich', sel.length === 4 && keys.slice(1, 5).every(k => sel.includes(k)), sel.join(','));
  await m.locator(`#unsorted .item[data-key="${keys[2]}"] .txt`).click();
  sel = await m.evaluate(() => [...selection]);
  check('Klick wählt nur diesen', sel.length === 1 && sel[0] === keys[2]);

  // ── Doppelklick zeigt den Tab ──
  await m.locator(`#unsorted .item[data-key="${keys[3]}"] .txt`).dblclick();
  await sleep(400);
  const active = await sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
  check('Doppelklick zeigt Tab', 't:' + active === keys[3]);
  await m.bringToFront();

  // ── Suche in der Karte ──
  await m.locator('#unsorted .card-search').fill('c.test');
  await sleep(150);
  const visible = await m.locator('#unsorted .item:not(.hidden)').count();
  check('Suche in Unsortiert filtert', visible === 1, `${visible} sichtbar`);
  await m.locator('#unsorted .card-search').press('Escape');

  // ── Arbeit einschalten + Tabs hinein (über Auswahl) ──
  await m.locator('.card', { has: m.locator('.card-title', { hasText: 'Arbeit' }) }).locator('.toggle').click(); await sleep(800);
  await m.locator(`#unsorted .item[data-key="${keys[1]}"] .txt`).click();
  await m.locator(`#unsorted .item[data-key="${keys[2]}"] .txt`).click({ modifiers: ['Shift'] });
  await m.locator('#selbar button', { hasText: 'Arbeit' }).click(); await sleep(1000);
  const arbeit = await m.evaluate(() => state.groups[1].entries.length);
  check('Auswahl nach Arbeit verschoben', arbeit === 2, `${arbeit} Einträge`);

  // ── Suche in einer Bereichskarte ──
  const arbeitCard = m.locator('.card', { has: m.locator('.card-title', { hasText: 'Arbeit' }) });
  check('Kleine Karte ohne Suchfeld', await arbeitCard.locator('.card-search').count() === 0);
  // „Später lesen“ mit 8 gespeicherten Einträgen füllen → Suchfeld erscheint
  await sw.evaluate(() => __tabBereiche.mutate(state => {
    state.groups[3].entries = Array.from({ length: 8 }, (_, i) => ({ id: crypto.randomUUID(), url: `https://x${i}.example/`, title: `Artikel ${i}`, favIconUrl: '', tabId: null, addedAt: Date.now() - i, pin: false, tentative: false }));
  }));
  await sleep(500);
  const later = m.locator('.card', { has: m.locator('.card-title', { hasText: 'Später lesen' }) });
  await later.locator('.card-search').fill('zzz');
  await sleep(150);
  check('Suche in Bereich: „Keine Treffer“', await later.locator('.no-hits').count() === 1);
  await later.locator('.card-search').fill('Artikel 3');
  await sleep(150);
  check('Suche in Bereich filtert', await later.locator('.item:not(.hidden)').count() === 1);
  await later.locator('.card-search').fill('');
  // Mauerwerk: keine Spalte deutlich leerer als nötig, Unsortiert oben links
  const lanes = await m.evaluate(() => [...document.querySelectorAll('.lane')].map(l => l.children[0]?.id || ''));
  check('Unsortiert oben links', lanes[0] === 'unsorted', JSON.stringify(lanes));

  // ── Neuer Tab im ZWEITEN Fenster → bleibt unsortiert ──
  const before = await m.evaluate(() => state.groups[1].entries.length);
  await sw.evaluate(() => chrome.windows.create({ url: 'http://f.test:8090/' }));
  await sleep(1200);
  // ── Neuer leerer Tab im selben Fenster → bleibt unsortiert ──
  await sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'http://b.test/*' }); await chrome.tabs.create({ windowId: t.windowId, url: 'http://g.test:8090/' }); });
  await sleep(1000);
  let after = await m.evaluate(() => state.groups[1].entries.length);
  check('Neue Tabs außerhalb der Gruppe bleiben unsortiert', after === before, `${before} → ${after}`);

  // ── Neuer Tab IN der Tabgruppe von „Arbeit“ → kommt in Arbeit ──
  await sw.evaluate(async () => {
    const state = await __tabBereiche.state();
    const live = state.groups[1].entries.find(e => e.tabId != null);
    const t = await chrome.tabs.get(live.tabId);
    const n = await chrome.tabs.create({ windowId: t.windowId, url: 'http://h.test:8090/' });
    await chrome.tabs.group({ tabIds: [n.id], groupId: t.groupId });
  });
  await sleep(1200);
  after = await m.evaluate(() => state.groups[1].entries.map(e => e.url));
  check('Neuer Tab in der Tabgruppe kommt in den Bereich', after.some(u => u.includes('h.test')), after.join(', '));

  // ── Verwaltungsseite nie in einem Bereich ──
  check('Verwaltungsseite nie in Bereich', !(await m.evaluate(() => state.groups.some(g => g.entries.some(e => e.url.startsWith('chrome-extension'))))));

  // ── Stern ausgeblendet, wenn Einstellung aus ──
  check('★ ausgeblendet', await m.locator('.star').count() === 0);

  // ── Scrollleiste gestylt ──
  const sb = await m.evaluate(() => getComputedStyle(document.querySelector('.list')).scrollbarWidth);
  check('Scrollleiste schlank', sb === 'thin', sb);

  check('keine JS-Fehler', errors.length === 0, errors.join(' | '));
  srv.close();
  await finish(ctx);
});
