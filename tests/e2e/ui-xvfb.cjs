// Echter UI-Test: sichtbares Chromium auf virtuellem Bildschirm (Xvfb), echte Tastatur/Maus über xdotool.
// Ablauf wie im Alltag: Hintergrund schläft → Video-Tab mit Strg+W bzw. mittlerer Maustaste schließen → rückt nach?
// Start:  xvfb-run -a -s "-screen 0 1280x800x24" node tests/e2e/ui-xvfb.cjs
//         TAB_X = x-Position (Pixel) des 4. Tabs in der Tableiste (Standard 720 bei 1280 px Breite)
//         TB_SHOTS = Ordner für Screenshots (optional, braucht ImageMagick „import“)
const { execSync } = require('child_process');
const { launch, server, sleep, checker, run } = require('./lib.cjs');

const x = cmd => execSync(`xdotool ${cmd}`, { env: process.env }).toString().trim();
const shots = process.env.TB_SHOTS;
const shot = name => { if (shots) execSync(`import -window root ${shots}/${name}.png`); };

run(async () => {
  const { check, finish } = checker('Echte Oberfläche: Strg+W und mittlere Maustaste nach Einschlafen');
  const srv = server(8097, host => { const n = (/^v(\d+)/.exec(host) || [])[1] ?? '?'; return `<title>Video ${n}</title><h1>Video ${n}</h1>`; });
  const { ctx, sw, id } = await launch({ headless: false, viewport: null, extraArgs: ['--window-position=0,0', '--window-size=1280,800', '--no-first-run'] });
  for (const p of ctx.pages()) if (p.url() === 'about:blank') await p.close().catch(() => {});

  // Verwaltungsseite zuerst (ganz links), dann YouTube: 30 Videos, Limit 5, rollend, einschalten
  const m = await ctx.newPage();
  await m.goto(`chrome-extension://${id}/manager.html`);
  await sw.evaluate(async () => {
    await __tabBereiche.mutate(state => {
      const g = state.groups[2];
      Object.assign(g, { openLimit: 5, openOrder: 'newest', rolling: true });
      g.entries = Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, url: `http://v${i}.test:8097/`, title: `Video ${i}`, favIconUrl: '', tabId: null, addedAt: 1000 + i, pin: false, tentative: false }));
    });
    const g = (await __tabBereiche.state()).groups[2];
    await __tabBereiche.request({ type: 'activate', groupId: g.id });
  });
  await sleep(3000);
  const readGroup = () => m.evaluate(async () => (await (globalThis.browser ?? chrome).storage.local.get('state')).state.groups[2]);
  const liveTitles = async () => (await readGroup()).entries.filter(e => e.tabId != null).map(e => e.title).sort();
  check('Vorbereitung: 5 Videos offen', (await liveTitles()).length === 5, (await liveTitles()).join(', '));

  const cdp = await ctx.newCDPSession(m);
  await cdp.send('ServiceWorker.enable').catch(() => {});
  const sleepWorker = async () => { await cdp.send('ServiceWorker.stopAllWorkers'); await sleep(1500); };
  const activate = async title => {
    const e = (await readGroup()).entries.find(x => x.title === title);
    await m.evaluate(id => (globalThis.browser ?? chrome).tabs.update(id, { active: true }), e.tabId);
    await sleep(600);
  };
  const win = x('search --onlyvisible --class chromium | head -1') || x('search --onlyvisible --name "Video" | head -1');
  x(`windowfocus --sync ${win}`);

  // 1) Strg+W auf Video 27 (echter Tastendruck im Browserfenster)
  await sleepWorker();
  await activate('Video 27');
  x(`windowfocus --sync ${win}`); x('key --clearmodifiers ctrl+w');
  await sleep(3500);
  let live = await liveTitles();
  check('Strg+W nach Einschlafen → Video 24 rückt nach', live.length === 5 && live.includes('Video 24') && !live.includes('Video 27'), live.join(', '));
  shot('ui-after-ctrlw');

  // 2) Mittlere Maustaste auf einen Video-Tab in der Tableiste (welcher genau, hängt vom Layout ab –
  //    geprüft wird: der getroffene Tab verschwindet aus dem Bereich, das nächstneueste Video rückt nach)
  await sleepWorker();
  shot('ui-before-middle');
  const before = await liveTitles();
  x(`mousemove ${Number(process.env.TAB_X || 720)} 20 click 2`);
  await sleep(3500);
  live = await liveTitles();
  const closed = before.filter(t => !live.includes(t));
  const stillInArea = (await readGroup()).entries.some(e => closed.includes(e.title));
  check('Mittlere Maustaste nach Einschlafen → Tab entfernt, Video 23 rückt nach',
    closed.length === 1 && !stillInArea && live.length === 5 && live.includes('Video 23'),
    `geschlossen ${closed.join(', ') || '–'}; offen ${live.join(', ')}`);
  shot('ui-after-middle');

  srv.close();
  await finish(ctx);
});
