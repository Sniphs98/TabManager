// Rollendes Fenster: Wird ein offener Tab geschlossen/entfernt/verschoben/angepinnt, rückt der
// nächstneueste nach. Beim Schließen eines ganzen Fensters rückt nichts nach.
const { launch, server, sleep, state, request, checker, run } = require('./lib.cjs');

run(async () => {
  const { check, finish } = checker('Rollendes Fenster: Nachrücken');
  const srv = server(8094, host => `<title>Video ${(/^v(\d+)/.exec(host) || [])[1] ?? '?'}</title>`);
  const { ctx, sw, managerUrl } = await launch();
  const errors = [];

  // YouTube-Bereich: 30 gespeicherte Videos (0 alt … 29 neu), Limit 10 neueste, rollend
  await sw.evaluate(() => __tabBereiche.mutate(state => {
    const g = state.groups[2];
    Object.assign(g, { openLimit: 10, openOrder: 'newest', rolling: true });
    g.entries = Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, url: `http://v${i}.test:8094/`, title: `Video ${i}`, favIconUrl: '', tabId: null, addedAt: 1000 + i, pin: false, tentative: false }));
  }));

  const m = await ctx.newPage();
  m.on('pageerror', e => errors.push(e.message));
  await m.goto(managerUrl);
  await sleep(700);
  const yt = m.locator('.card', { has: m.locator('.card-title', { hasText: 'YouTube' }) });
  const g = () => state(sw).then(s => s.groups[2]);
  const live = async () => (await g()).entries.filter(e => e.tabId != null && !e.pin).map(e => Number(e.title.split(' ')[1])).sort((a, b) => b - a);
  const entry = async n => (await g()).entries.find(e => e.title === 'Video ' + n);

  await yt.locator('.toggle').click();
  await sleep(2500);
  let l = await live();
  check('Einschalten: 10 neueste offen', l.length === 10 && l[0] === 29 && l[9] === 20, l.join(','));

  // 1) Tab im Browser schließen → Eintrag weg, Video 19 rückt nach
  await sw.evaluate(id => chrome.tabs.remove(id), (await entry(25)).tabId);
  await sleep(1800);
  l = await live();
  const total = (await g()).entries.length;
  check('Tab geschlossen → nächstneuester rückt nach', l.length === 10 && l.includes(19) && !l.includes(25) && total === 29, `${l.join(',')} (gesamt ${total})`);

  const liveIds = (await g()).entries.filter(e => e.tabId != null).map(e => e.tabId);
  const wins = await sw.evaluate(async ids => new Set((await Promise.all(ids.map(i => chrome.tabs.get(i)))).map(t => t.windowId)).size, liveIds);
  check('Nachrücker im selben Fenster', wins === 1, `${wins} Fenster`);

  // 2) In der Karte mit × entfernen → Video 18 rückt nach
  await m.bringToFront();
  const item = yt.locator('.item[data-title="Video 28"]');
  await item.hover();
  await item.locator('.x').click();
  await sleep(1800);
  l = await live();
  check('× in der Karte → nächstneuester rückt nach', l.length === 10 && l.includes(18) && !l.includes(28), l.join(','));

  // 3) Offenen Tab in einen anderen (ausgeschalteten) Bereich verschieben → Video 17 rückt nach
  const s3 = await state(sw);
  await request(sw, { type: 'moveEntries', entryIds: [(await entry(27)).id], groupId: s3.groups[3].id });
  await sleep(1800);
  l = await live();
  check('Verschoben → nächstneuester rückt nach', l.length === 10 && l.includes(17) && !l.includes(27), l.join(','));

  // 4) Offenen Tab anpinnen → zählt extra, Video 16 rückt nach
  await request(sw, { type: 'setPin', entryIds: [(await entry(29)).id], pin: true });
  await sleep(1800);
  l = await live();
  check('Angepinnt → 10 + Pin, Video 16 rückt nach', l.length === 10 && l.includes(16) && (await entry(29)).tabId != null, l.join(','));
  check('keine JS-Fehler', errors.length === 0, errors.join(' | '));

  // 5) Ganzes Fenster schließen → KEIN Nachrücken (vorher Ersatzfenster öffnen, sonst endet der Browser)
  const anyTab = (await g()).entries.find(x => x.tabId != null).tabId;
  await sw.evaluate(async tabId => {
    await chrome.windows.create({ url: 'about:blank' });
    await chrome.windows.remove((await chrome.tabs.get(tabId)).windowId);
  }, anyTab);
  await sleep(2500);
  const after = await g();
  const open = after.entries.filter(e => e.tabId != null).length;
  const reopened = await sw.evaluate(async () => (await chrome.tabs.query({})).filter(t => /v\d+\.test/.test(t.url || t.pendingUrl || '')).length);
  check('Fenster geschlossen → nichts rückt nach, alles gespeichert', open === 0 && after.entries.length === 27 && reopened === 0, `offen ${open}, gesamt ${after.entries.length}, wieder geöffnet ${reopened}`);

  srv.close();
  await finish(ctx);
});
