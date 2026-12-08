import { chromium } from 'playwright';
const out = '/workspace/rts-game/agent-work/ui-shots/';
const scenes = process.argv.slice(2);
const all = ['title', 'civ', 'howto', 'settings', 'villager', 'barracks', 'multi', 'end', 'market', 'pause', 'town'];
const b = await chromium.launch();
const pg = await b.newPage({ viewport: { width: 1280, height: 720 } });
pg.on('pageerror', (e) => console.log('PAGEERROR', e.message));
pg.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) console.log('CONSOLE', m.text()); });
for (const s of scenes.length ? scenes : all) {
  await pg.goto(`http://127.0.0.1:5199/ui-dev.html?scene=${s}`);
  await pg.waitForTimeout(900);
  if (s === 'villager') { await pg.mouse.move(1040, 580); await pg.waitForTimeout(250); }
  if (s === 'barracks') { await pg.mouse.move(1090, 580); await pg.waitForTimeout(250); }
  await pg.screenshot({ path: out + s + '.png' });
  console.log('shot', s);
}
await b.close();
