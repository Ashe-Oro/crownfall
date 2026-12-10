// OWNER: tests
// Merefold probe: drives the real game in headless chromium with real mouse/keyboard input, fixed seed.
//   npm run probe                      -> builds if needed, serves dist/ on :5310, runs everything
//   node tools/probe/probe.mjs --url http://localhost:5173/ --seed 7 --diff normal --media
// Output (never in the repo): /workspace/rts-game/agent-work/rounds/probe-<stamp>/{report.json,report.md,*.png,*.webm}
// --media also copies the six key screenshots + an mp4 clip to /workspace/rts-game/media/.
import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const flag = (n) => argv.includes('--' + n);
const SEED = Number(arg('seed', '3')); // v0.5.0: seed 3 = the typical outcome (bot beats Normal on 10 of 11 headless seeds); seed 7 is the one Normal win
const DIFF = arg('diff', 'normal');
const CIV = arg('civ', 'britons');
const AICIV = arg('aiCiv', 'spanish');
const SPEED = Number(arg('speed', '24'));
const MAX_MIN = Number(arg('minutes', '35'));
const MEDIA = flag('media');
const CLIP_MIN = Number(arg('clipAt', '25'));
const MEDIA_DIR = arg('mediaDir', '/workspace/rts-game/media');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = arg('out', `/workspace/rts-game/agent-work/rounds/probe-${stamp}`);
fs.mkdirSync(OUT, { recursive: true });
const W = 1280, H = 720;
const report = { seed: SEED, diff: DIFF, civs: [CIV, AICIV], gl: 'swiftshader (software GL floor; no GPU on box)', checks: {}, perf: {}, match: {}, shots: [], errors: [] };
const log = (...a) => console.log('[probe]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (name, ok, detail = '') => { report.checks[name] = { ok: !!ok, detail }; log(ok ? 'PASS' : 'FAIL', name, detail); };

// ---------- server ----------
let server = null;
let URL0 = arg('url', '');
if (!URL0) {
  if (!fs.existsSync(path.join(ROOT, 'dist/index.html')) || flag('build')) execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
  server = spawn(path.join(ROOT, 'node_modules/.bin/vite'), ['preview', '--port', '5310', '--strictPort'], { cwd: ROOT, stdio: 'ignore', detached: true });
  URL0 = 'http://localhost:5310/';
  for (let i = 0; i < 50; i++) { try { if ((await fetch(URL0)).ok) break; } catch { /* wait */ } await sleep(200); }
}
const stopServer = () => { if (server) { try { process.kill(-server.pid); } catch { /* gone */ } server = null; } };
process.on('exit', stopServer);

const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
const shot = async (page, name) => { const f = path.join(OUT, name + '.png'); await page.screenshot({ path: f }); report.shots.push(f); return f; };
const watchErrors = (page, tag) => {
  page.on('pageerror', (e) => report.errors.push(`${tag}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') report.errors.push(`${tag}: ${m.text()}`); });
};
const fpsStats = (ft) => {
  const s = [...ft].sort((a, b) => b - a);
  const avgMs = ft.reduce((a, b) => a + b, 0) / ft.length;
  const worst = s.slice(0, Math.max(1, Math.floor(s.length / 100)));
  return { frames: ft.length, avgFps: +(1000 / avgMs).toFixed(1), low1Fps: +(1000 / (worst.reduce((a, b) => a + b, 0) / worst.length)).toFixed(1) };
};
// screen position of a world (cell) point
const scr = (page, x, y) => page.evaluate(([x, y]) => window.__merefold.renderer.worldToScreen(x, y), [x, y]);

try {
  // ======================= A: menus + real-input play =======================
  {
    const ctxA = await browser.newContext({ viewport: { width: W, height: H } });
    const page = await ctxA.newPage();
    watchErrors(page, 'menus');
    const t0 = Date.now();
    await page.goto(URL0);
    await page.getByRole('button', { name: 'Play', exact: true }).waitFor({ timeout: 20000 });
    report.perf.titleInteractiveMs = Date.now() - t0;
    const bytes = await page.evaluate(() => performance.getEntriesByType('resource').reduce((a, r) => a + (r.transferSize || r.encodedBodySize || 0), 0));
    report.perf.initialLoadMB = +(bytes / 1048576).toFixed(2);
    await sleep(800);
    await shot(page, '01-title');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await sleep(700);
    // v0.4.0: pick the SAME civs + difficulty as the autotest match below, using the pills
    const cap = (w) => w[0].toUpperCase() + w.slice(1);
    await page.locator('.mf-pills-me button', { hasText: cap(CIV) }).click();
    await page.locator('.mf-pills-foe button', { hasText: cap(AICIV) }).click();
    await page.getByRole('button', { name: cap(DIFF), exact: true }).click();
    await sleep(300);
    await shot(page, '02-civ-select');
    const tStart = Date.now();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.waitForFunction(() => window.__merefold?.sim && window.__merefold.sim.tick > 5, null, { timeout: 30000 });
    report.perf.matchStartMs = Date.now() - tStart;
    report.perf.loadedMBAfterMatchStart = +((await page.evaluate(() => performance.getEntriesByType('resource').reduce((a, r) => a + (r.transferSize || r.encodedBodySize || 0), 0))) / 1048576).toFixed(2);
    const cfg = await page.evaluate(() => window.__merefold.sim.players.map((p) => `${p.civ}/${p.kind}/${p.difficulty}`));
    check('menu: civ + difficulty choice reaches the match', cfg[0].startsWith(CIV + '/human') && cfg[1] === `${AICIV}/ai/${DIFF}`, cfg.join(' vs '));
    await sleep(500);

    const ev = (fn, a) => page.evaluate(fn, a);
    const mine = () => ev(() => { const m = window.__merefold; return m.sim.units.filter((u) => u.owner === m.ctx.me && !u.dead).map((u) => ({ id: u.id, type: u.type, x: u.x, y: u.y, order: u.order?.type ?? null })); });
    const sel = () => ev(() => window.__merefold.ctx.selection.slice());

    // H selects the town hall; Q trains a villager
    await page.mouse.move(W / 2, H / 2);
    await page.keyboard.press('h');
    await sleep(150);
    const th = await ev(() => { const m = window.__merefold; const b = m.sim.get(m.ctx.selection[0]); return b ? { id: b.id, type: b.type, x: b.x, y: b.y, q: b.queue.length } : null; });
    check('H selects town hall', th?.type === 'town', JSON.stringify(th));
    await page.keyboard.press('q');
    await sleep(200);
    const q1 = await ev((id) => window.__merefold.sim.get(id).queue.length, th.id);
    check('Q queues a villager at the hall', q1 > th.q, `queue ${th.q} -> ${q1}`);
    // right-click ground with hall selected = rally point
    {
      const p = await scr(page, th.x + 4, th.y + 3);
      await page.mouse.click(p.x, p.y, { button: 'right' });
      await sleep(150);
      const rally = await ev((id) => { const b = window.__merefold.sim.get(id); return b.rallyX >= 0 ? [b.rallyX, b.rallyY, b.rallyTarget] : null; }, th.id);
      check('right-click sets rally point', !!rally, JSON.stringify(rally));
    }
    await page.keyboard.press('Escape');

    // click-select a villager
    let us = (await mine()).filter((u) => u.type === 'villager');
    const v0 = us[0];
    let p = await scr(page, v0.x, v0.y);
    await page.mouse.click(p.x, p.y - 10);
    await sleep(150);
    let s = await sel();
    if (s.length !== 1) report.errors.push(`click-select debug: pick=${await ev(([x, y]) => window.__merefold.renderer.pick(x, y)?.id, [p.x, p.y - 10])} v0=${v0.id} sel=${s}`);
    check('left-click selects a villager', s.length === 1 && us.some((u) => u.id === s[0]), `sel=${s}`);

    // box select all villagers
    const pts = await Promise.all(us.map((u) => scr(page, u.x, u.y)));
    const x0 = Math.min(...pts.map((q) => q.x)) - 30, x1 = Math.max(...pts.map((q) => q.x)) + 30;
    const y0 = Math.min(...pts.map((q) => q.y)) - 50, y1 = Math.max(...pts.map((q) => q.y)) + 20;
    await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 }); await page.mouse.move(x1, y1, { steps: 4 }); await page.mouse.up();
    await sleep(150);
    s = await sel();
    check('drag box selects villagers', s.length >= Math.min(3, us.length), `selected ${s.length} (box drawn around the ${us.length} starting villagers; trained ones may walk in)`);

    // control group
    await page.keyboard.press('Control+1');
    await page.keyboard.press('Escape');
    await page.keyboard.press('1');
    await sleep(100);
    const s2 = await sel();
    check('ctrl+1 / 1 control group', s2.length === s.length && s2.length > 0, `${s2.length}`);

    // right-click a tree with the group -> gather
    const tree = await ev(([x, y]) => { const m = window.__merefold; let best = null, bd = 1e9; for (const r of m.sim.resources) { if (r.dead || !String(r.type).startsWith('tree')) continue; if (m.sim.players[m.ctx.me].fog[(r.y | 0) * m.sim.size + (r.x | 0)] !== 2) continue; const d = Math.hypot(r.x - x, r.y - y); if (d < bd) { bd = d; best = { id: r.id, x: r.x, y: r.y }; } } return best; }, [th.x, th.y]);
    const gatherIds = s2.slice(0, Math.max(1, s2.length - 1));
    if (tree) {
      if (gatherIds.length < s2.length) {
        // shift-click deselect is not guaranteed; just reselect subset via group + click
      }
      p = await scr(page, tree.x, tree.y - 0.3);
      await page.mouse.click(p.x, p.y, { button: 'right' });
      await sleep(1500);
      const carrying = await ev((ids) => ids.map((id) => window.__merefold.sim.get(id)).filter((u) => u && (u.order?.type === 'gather' || u.order?.type === 'dropoff' || u.carryN > 0)).length, s2);
      const others = await ev((ids) => ids.map((id) => window.__merefold.sim.get(id)).filter((u) => u && !(u.order?.type === 'gather' || u.order?.type === 'dropoff' || u.carryN > 0)).map((u) => `${u.type}:${u.order?.type ?? 'idle'}`).join(','), s2);
      const nVill = await ev((ids) => ids.filter((id) => window.__merefold.sim.get(id)?.type === 'villager').length, s2);
      check('right-click tree -> villagers gather', carrying > 0, `${carrying}/${nVill} villagers gathering${others ? ' (not gathering: ' + others + ')' : ''}`);
    } else check('right-click tree -> villagers gather', false, 'no visible tree found');

    // B, Q -> place a house with a click (v0.4.0: centre the camera first so the villager is never under a HUD panel)
    // ...and pick a villager with no other unit standing over it (the scout sometimes covered v0 -> clicked the scout)
    const bv = await ev((id0) => {
      const m = window.__merefold, us = m.sim.units.filter((u) => !u.dead);
      const vs = us.filter((u) => u.owner === m.ctx.me && u.type === 'villager');
      const lone = vs.find((v) => !us.some((o) => o !== v && Math.hypot(o.x - v.x, o.y - v.y) < 1.2)) ?? vs.find((v) => v.id === id0) ?? vs[0];
      m.renderer.centerOn(lone.x, lone.y);
      return lone.id;
    }, v0.id);
    await sleep(100);
    p = await scr(page, ...(await ev((id) => { const u = window.__merefold.sim.get(id); return [u.x, u.y]; }, bv)));
    await page.mouse.click(p.x, p.y - 10);
    await sleep(100);
    await page.keyboard.press('b');
    await page.keyboard.press('q');
    await sleep(100);
    const placingType = await ev(() => window.__merefold.ctx.placing?.type ?? null);
    const selDbg = await ev(() => { const m = window.__merefold; return m.ctx.selection.map((id) => m.sim.get(id)?.type).join(',') + ' wood=' + Math.round(m.sim.players[m.ctx.me].res.wood); });
    const spot = await ev(([x, y]) => { const m = window.__merefold; for (let r = 4; r < 12; r++) for (let a = 0; a < 16; a++) { const cx = Math.round(x + r * Math.cos(a * 0.39)), cy = Math.round(y + r * Math.sin(a * 0.39)); if (m.sim.canPlace(m.ctx.me, 'house', cx - 1, cy - 1) && m.sim.canPlace(m.ctx.me, 'house', cx, cy) && m.sim.canPlace(m.ctx.me, 'house', cx - 1, cy) && m.sim.canPlace(m.ctx.me, 'house', cx, cy - 1)) return { cx, cy }; } return null; }, [th.x, th.y]);
    const nB0 = await ev(() => window.__merefold.sim.buildings.filter((b) => b.owner === window.__merefold.ctx.me).length);
    if (spot) {
      p = await scr(page, spot.cx, spot.cy);
      await page.mouse.move(p.x - 10, p.y - 10);
      await page.mouse.move(p.x, p.y, { steps: 3 });
      await sleep(100);
      await page.mouse.click(p.x, p.y);
      await sleep(300);
    }
    const nB1 = await ev(() => window.__merefold.sim.buildings.filter((b) => b.owner === window.__merefold.ctx.me).length);
    check('B,Q + click places a house foundation', placingType === 'house' && nB1 > nB0, `placing=${placingType} buildings ${nB0}->${nB1} sel=${selDbg}`);

    // minimap click moves the camera
    const cam0 = await ev(() => ({ ...window.__merefold.renderer.camera }));
    const mm = await page.locator('.mf-minimap').boundingBox();
    if (mm) await page.mouse.click(mm.x + mm.width * 0.75, mm.y + mm.height * 0.5);
    await sleep(200);
    const cam1 = await ev(() => ({ ...window.__merefold.renderer.camera }));
    check('minimap click jumps camera', Math.hypot(cam1.x - cam0.x, cam1.y - cam0.y) > 50, `moved ${Math.round(Math.hypot(cam1.x - cam0.x, cam1.y - cam0.y))}px`);
    await page.keyboard.press('h');
    // keyboard scroll
    const c2 = await ev(() => ({ ...window.__merefold.renderer.camera }));
    await page.keyboard.press('Escape');
    await page.keyboard.down('ArrowRight'); await sleep(400); await page.keyboard.up('ArrowRight');
    const c3 = await ev(() => ({ ...window.__merefold.renderer.camera }));
    check('arrow keys scroll', c3.x - c2.x > 20, `dx=${Math.round(c3.x - c2.x)}`);
    // let the house get built a bit and see construction stage
    await ev(() => { window.__merefold.ctx.timeScale = 6; });
    await sleep(5000);
    const hb = await ev(() => { const m = window.__merefold; const h = m.sim.buildings.find((b) => b.owner === m.ctx.me && b.type === 'house'); return h ? { progress: +h.progress.toFixed(2), hp: Math.round(h.hp) } : null; });
    check('house construction progresses', !!hb && hb.progress > 0, JSON.stringify(hb));
    await ev(() => { window.__merefold.ctx.timeScale = 1; });
    const goal = await page.evaluate(() => { const g = document.querySelector('.mf-goal'); return g && !g.hidden ? g.textContent : ''; });
    check('opening goal line shown to a human', goal.startsWith('Next:'), goal);
    // an attack alert toast is clickable and jumps the camera
    const camA = await ev(() => ({ ...window.__merefold.renderer.camera }));
    await ev(() => { const m = window.__merefold; const foe = m.sim.units.find((u) => u.owner !== m.ctx.me); m.sim.events.push({ t: 'underAttack', owner: m.ctx.me, x: foe.x, y: foe.y, building: false }); });
    await sleep(400);
    const tEl = await page.$('.mf-toast.is-link');
    if (tEl) { await tEl.click(); await sleep(300); }
    const camB = await ev(() => ({ ...window.__merefold.renderer.camera }));
    check('attack toast click jumps camera', !!tEl && (Math.hypot(camB.x - camA.x, camB.y - camA.y) > 50), tEl ? 'clicked' : 'no clickable toast');
    await shot(page, 'human-opening');
    await ctxA.close();
  }

  // ======================= B: perf with mass battles =======================
  if (!flag('no-perf')) {
   // v0.3.0: 'auto' = shipped adaptive render scale; 'full' = pinned full resolution (software-GL fill-rate floor)
   for (const mode of ['auto', 'full']) {
    const sfx = mode === 'auto' ? '' : 'Full';
    const ctxB = await browser.newContext({ viewport: { width: W, height: H } });
    const page = await ctxB.newPage();
    watchErrors(page, 'perf');
    await page.goto(`${URL0}?quick&reveal&seed=${SEED}&speed=1${mode === 'full' ? '&scale=1' : ''}`);
    await page.waitForFunction(() => window.__merefold?.sim?.tick > 5, null, { timeout: 30000 });
    for (const n of [60, 100]) {
      const info = await page.evaluate((n) => {
        const m = window.__merefold; const sim = m.sim;
        for (const u of sim.units) if (u.cls === 'unit' && u.type !== 'villager' && !u.dead && u.owner >= 0 && u.__probe) u.hp = 0;
        // find an open area in the middle of the map
        const S = sim.size; let cx = S / 2, cy = S / 2, best = -1;
        for (let y = 8; y < S - 8; y += 2) for (let x = 8; x < S - 8; x += 2) {
          let ok = 0; for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) if (sim.passable(x + dx, y + dy)) ok++;
          const score = ok - Math.hypot(x - S / 2, y - S / 2) * 0.5; if (score > best) { best = score; cx = x; cy = y; }
        }
        const types = ['sword', 'spear', 'archer'];
        const ids = [[], []];
        for (let i = 0; i < n; i++) for (let o = 0; o < 2; o++) {
          const t = types[i % 3];
          const e = sim.debugSpawn(o, t, cx + (o ? 3 : -3) + ((i % 6) - 2.5) * 0.7, cy + (Math.floor(i / 6) - n / 12) * 0.55);
          if (e) { e.__probe = 1; ids[o].push(e.id); }
        }
        // v0.4.0: staged units are over the house cap; lift the cap so the HUD doesn't read "69/6", hide the goal line
        for (const p of sim.players) p.popCap = Math.max(p.popCap, Math.min(200, p.pop + 20));
        const g = document.querySelector('.mf-goal'); if (g) g.style.display = 'none';
        sim.cmd(0, { c: 'move', ids: ids[0], x: cx + 4, y: cy, attackMove: true });
        sim.cmd(1, { c: 'move', ids: ids[1], x: cx - 4, y: cy, attackMove: true });
        m.renderer.centerOn(cx, cy);
        m.frameTimes.length = 0;
        return { cx, cy, spawned: ids[0].length + ids[1].length };
      }, n);
      await sleep(1500);
      await page.evaluate(() => { window.__merefold.frameTimes.length = 0; });
      await sleep(8000);
      const r = await page.evaluate(() => { const m = window.__merefold; return { ft: m.frameTimes.slice(), units: m.sim.units.filter((u) => !u.dead).length, onScreen: m.renderer.visibleEnts().filter((e) => e.cls === 'unit').length, simMs: m.sim.perfMs(), draw: m.renderer.stats() }; });
      report.perf[`battle${n * 2}${sfx}`] = { ...fpsStats(r.ft), totalUnits: r.units, unitsOnScreen: r.onScreen, simTickMs: +r.simMs.toFixed(3), sprites: r.draw.sprites, drawMs: +r.draw.drawMs.toFixed(2), renderScale: r.draw.scale };
      log('perf', mode, n * 2, JSON.stringify(report.perf[`battle${n * 2}${sfx}`]));
      if (n === 100) await shot(page, 'perf-battle200' + sfx);
    }
    // pure sim tick cost at 200+ units (no rendering): step 200 ticks synchronously
    if (mode === 'auto') report.perf.simTickMs200 = await page.evaluate(() => { const s = window.__merefold.sim; const t0 = performance.now(); for (let i = 0; i < 100; i++) s.step(); return +((performance.now() - t0) / 100).toFixed(3); });
    await ctxB.close();
   }
  }

  // ======================= C: full autotest match (bot vs AI), recorded =======================
  if (!flag('no-match')) {
    const ctxC = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } } });
    const vT0 = Date.now();
    const page = await ctxC.newPage();
    watchErrors(page, 'match');
    await page.goto(`${URL0}?autotest&seed=${SEED}&diff=${DIFF}&civ=${CIV}&aiCiv=${AICIV}&speed=${SPEED}`);
    await page.waitForFunction(() => window.__merefold?.sim?.tick > 5, null, { timeout: 30000 });
    const status = () => page.evaluate(() => {
      const m = window.__merefold, s = m.sim;
      const pl = s.players.map((p, i) => {
        let v = 0, mil = 0; for (const u of s.units) if (u.owner === i && !u.dead) { if (u.type === 'villager') v++; else mil++; }
        return { age: p.age, vills: v, army: mil, pop: p.pop, cap: p.popCap, ms: { ...p.milestones }, stats: { ...p.stats } };
      });
      return { min: s.tick / 1200, winner: s.winner, stuck: s.stuckUnits(10).length, simMs: s.perfMs(), pl };
    });
    // find the best on-screen fight: point with most units of both teams within r cells
    const findFight = () => page.evaluate(() => {
      const s = window.__merefold.sim; const us = s.units.filter((u) => !u.dead && u.type !== 'villager' && u.owner >= 0);
      let best = null;
      for (const u of us) {
        let a = 0, b = 0; for (const o of us) if (Math.abs(o.x - u.x) < 7 && Math.abs(o.y - u.y) < 7) { if (o.owner === 0) a++; else b++; }
        const sc = Math.min(a, b) * 2 + a + b; if (a >= 3 && b >= 3 && (!best || sc > best.sc)) best = { sc, a, b, x: u.x, y: u.y };
      }
      return best;
    });
    const timeline = [];
    let bestFight = 0, townShot = false, earlyShot = false, clip = null, st;
    const atSpeed = async (scale, fn) => { await page.evaluate((v) => { window.__merefold.ctx.timeScale = v; }, scale); await fn(); await page.evaluate((v) => { window.__merefold.ctx.timeScale = v; }, SPEED); };
    for (;;) {
      await sleep(1500);
      st = await status();
      if (!timeline.length || st.min - timeline[timeline.length - 1].min >= 1 || st.winner >= 0) timeline.push(st);
      if (!earlyShot && st.min >= 3.5) {
        earlyShot = true;
        await atSpeed(1, async () => { await page.evaluate(() => { const m = window.__merefold; const th = m.sim.buildings.find((b) => b.owner === 0 && b.type === 'town'); m.renderer.centerOn(th.x + 1, th.y + 2); }); await sleep(900); await shot(page, '03-early-economy'); });
      }
      // mid-game town with two teams: enemy army inside my town
      if (!townShot && st.min > 6) {
        // two teams in a town: >= 3 soldiers of one side within 7 cells of the other side's buildings
        const near = await page.evaluate(() => {
          const s = window.__merefold.sim; let best = null;
          for (const b of s.buildings) {
            if (b.dead || b.owner < 0) continue;
            const foes = s.units.filter((u) => u.owner >= 0 && u.owner !== b.owner && !u.dead && u.type !== 'villager' && Math.hypot(u.x - b.x, u.y - b.y) < 7);
            const homeBs = s.buildings.filter((o) => o.owner === b.owner && !o.dead && Math.hypot(o.x - b.x, o.y - b.y) < 9).length;
            const sc = foes.length * 2 + homeBs;
            if (foes.length >= 3 && homeBs >= 3 && (!best || sc > best.sc)) { const fx = foes.reduce((a, u) => a + u.x, 0) / foes.length, fy = foes.reduce((a, u) => a + u.y, 0) / foes.length; best = { sc, x: (fx + b.x) / 2, y: (fy + b.y) / 2, n: foes.length }; }
          }
          return best;
        });
        if (near) {
          townShot = true;
          await atSpeed(1, async () => { await page.keyboard.press('h'); await sleep(150); await page.evaluate(([x, y]) => window.__merefold.renderer.centerOn(x, y), [near.x, near.y]); await sleep(900); await shot(page, '04-midgame-town'); });
        }
      }
      const f = await findFight();
      if (f && f.a + f.b >= 14 && f.sc > bestFight * 1.25) {
        bestFight = f.sc;
        await atSpeed(1, async () => { await page.evaluate(([x, y]) => window.__merefold.renderer.centerOn(x, y), [f.x, f.y]); await sleep(700); await shot(page, '05-battle'); });
      }
      // gameplay clip: the late push (sustained fighting at a town), camera follows the fight or the bot's army
      if (!clip && st.min > CLIP_MIN && f && f.a + f.b >= 10) {
        const start = (Date.now() - vT0) / 1000;
        await atSpeed(1.5, async () => {
          for (let i = 0; i < 32; i++) {
            const g = (await findFight()) ?? (await page.evaluate(() => { const us = window.__merefold.sim.units.filter((u) => u.owner === 0 && !u.dead && u.type !== 'villager'); if (!us.length) return null; us.sort((a, b) => a.x + a.y - b.x - b.y); const m = us[us.length >> 1]; return { x: m.x, y: m.y }; }));
            if (g) await page.evaluate(([x, y]) => { const r = window.__merefold.renderer; const w = r.worldToScreen(x, y); if (Math.hypot(w.x - 640, w.y - 360) > 140) r.centerOn(x, y); }, [g.x, g.y]);
            await sleep(1000);
          }
        });
        clip = { start, dur: 32 };
      }
      if (st.winner >= 0 || st.min >= MAX_MIN) break;
    }
    if (st.winner < 0) { await page.evaluate(() => { window.__merefold.ctx.timeScale = 0; }); }
    await sleep(2500);
    await shot(page, '06-end-screen');
    if (!townShot) report.errors.push('note: no army reached a town; 04-midgame-town not captured');
    const end = await status();
    const P = end.pl;
    report.match = {
      winner: end.winner, minutes: +end.min.toFixed(1),
      stuckMax: Math.max(...timeline.map((t) => t.stuck)), avgSimTickMs: +(timeline.reduce((a, t) => a + t.simMs, 0) / timeline.length).toFixed(3),
      ai: { age: P[1].age, milestones: P[1].ms, vills: P[1].vills, army: P[1].army, stats: P[1].stats },
      bot: { age: P[0].age, milestones: P[0].ms, vills: P[0].vills, army: P[0].army, stats: P[0].stats },
      timeline: timeline.map((t) => `${t.min.toFixed(1)}m bot A${t.pl[0].age} v${t.pl[0].vills} m${t.pl[0].army} | ai A${t.pl[1].age} v${t.pl[1].vills} m${t.pl[1].army}${t.stuck ? ' stuck ' + t.stuck : ''}`),
    };
    const video = page.video();
    await ctxC.close();
    const webm = await video.path();
    report.video = { webm, clip };
    if (clip) {
      const mp4 = path.join(OUT, 'battle-clip.mp4');
      try {
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(clip.start), '-i', webm, '-t', String(clip.dur), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-movflags', '+faststart', mp4]);
        report.video.mp4 = mp4;
      } catch (e) { report.errors.push('ffmpeg: ' + e.message); }
    }
  }
} catch (e) {
  report.errors.push('probe crash: ' + (e.stack || e.message));
} finally {
  await browser.close();
  stopServer();
}

// ---------- report ----------
const checks = Object.entries(report.checks);
const md = [
  `# Probe ${stamp} (seed ${SEED}, bot ${CIV} vs ${DIFF} AI ${AICIV})`, '',
  `GL: ${report.gl}`, '',
  '## Real-input checks', ...checks.map(([k, v]) => `- ${v.ok ? 'PASS' : 'FAIL'} ${k} — ${v.detail}`), '',
  '## Perf', '```', JSON.stringify(report.perf, null, 1), '```', '',
  '## Match', `winner: ${report.match.winner === 0 ? 'bot (player 0)' : report.match.winner === 1 ? 'AI' : 'none'} at ${report.match.minutes} min, stuck max ${report.match.stuckMax}, avg sim tick ${report.match.avgSimTickMs} ms`,
  `AI milestones (s): ${JSON.stringify(report.match.ai?.milestones)}`, `Bot milestones (s): ${JSON.stringify(report.match.bot?.milestones)}`,
  '```', ...(report.match.timeline ?? []), '```', '',
  `Video: ${JSON.stringify(report.video)}`, '', '## Errors', ...(report.errors.length ? report.errors.map((e) => '- ' + e) : ['- none']),
].join('\n');
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
fs.writeFileSync(path.join(OUT, 'report.md'), md);
if (MEDIA) {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  for (const f of report.shots) if (/\/0\d-/.test(f)) fs.copyFileSync(f, path.join(MEDIA_DIR, path.basename(f)));
  if (report.video?.mp4) fs.copyFileSync(report.video.mp4, path.join(MEDIA_DIR, 'merefold-battle.mp4'));
}
log('report:', path.join(OUT, 'report.md'));
log(`checks ${checks.filter(([, v]) => v.ok).length}/${checks.length} passed; errors ${report.errors.length}`);
process.exit(0);
