// OWNER: render
// Entry of render-dev.html. Params: ?real=1 (real sim) &fog=1 &zoom= &cx= &cy= (cell) &units= &civ= &civ2= &crowd=N
import { DEFAULT_SETTINGS, type GameCtx } from '../game';
import type { CivId, Sim } from '../sim/types';
import { createRenderer } from './index';
import { createFakeSim } from './dev-scene';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);

async function main() {
  const host = document.getElementById('world')!;
  const renderer = await createRenderer(host);
  renderer.resize(host.clientWidth, host.clientHeight);
  window.addEventListener('resize', () => renderer.resize(host.clientWidth, host.clientHeight));
  const civ = (q.get('civ') ?? 'britons') as CivId, civ2 = (q.get('civ2') ?? 'aztec') as CivId;
  let sim: Sim;
  if (q.has('real')) {
    const { createSim } = await import('../sim');
    sim = createSim({ seed: num('seed', 1), mapSize: 64, players: [{ civ, kind: 'human', hue: 220 }, { civ: civ2, kind: 'ai', difficulty: 'normal', hue: 4 }] });
    const crowd = num('crowd', 0);
    const th = sim.buildings.find((b) => b.owner === 0);
    if (crowd && th) {
      const types = ['militia', 'spearman', 'archer', 'knight', 'scout', 'villager'];
      for (let i = 0; i < crowd; i++) {
        const o = i & 1;
        sim.debugSpawn(o, types[(i >> 1) % types.length], th.x + 6 + (i % 12) * 0.7 + o * 1.5, th.y + 5 + Math.floor(i / 12) * 0.7);
      }
    }
  } else sim = createFakeSim({ units: num('units', 150), civs: [civ, civ2] });
  const ctx: GameCtx = {
    sim, me: 0, selection: [], placing: null, hover: 0, timeScale: 1, lastEvent: null, settings: { ...DEFAULT_SETTINGS },
    pings: [], markers: [], revealAll: !q.has('fog'),
  };
  const t0 = performance.now();
  await renderer.setMatch(ctx);
  const setMatchMs = performance.now() - t0;
  const th = sim.buildings.find((b) => b.owner === 0 && b.type === 'town');
  renderer.centerOn(num('cx', th ? th.x : 32), num('cy', th ? th.y : 32));
  renderer.camera.zoom = num('zoom', 1);

  const frameTimes: number[] = [];
  let last = performance.now(), acc = 0;
  const STEP = 50;
  const keys = new Set<string>();
  window.addEventListener('keydown', (e) => keys.add(e.key));
  window.addEventListener('keyup', (e) => keys.delete(e.key));
  window.addEventListener('wheel', (e) => { renderer.camera.zoom = Math.max(0.5, Math.min(2, renderer.camera.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); });
  window.addEventListener('mousemove', (e) => { ctx.hover = renderer.pick(e.clientX, e.clientY)?.id ?? 0; });
  window.addEventListener('mousedown', (e) => {
    const p = renderer.pick(e.clientX, e.clientY);
    const w = renderer.screenToWorld(e.clientX, e.clientY);
    if (e.button === 0) ctx.selection = p ? [p.id] : [];
    else ctx.markers.push({ x: w.x, y: w.y, until: performance.now() + 600, kind: p ? 'attack' : 'move' });
  });
  const hud = document.getElementById('hud')!;
  let hudT = 0;
  function loop(now: number) {
    const dt = Math.min(250, now - last);
    last = now;
    frameTimes.push(dt);
    if (frameTimes.length > 3600) frameTimes.shift();
    acc += dt * ctx.timeScale;
    let n = 0;
    while (acc >= STEP && n++ < 5) { sim.step(); acc -= STEP; }
    if (acc > STEP) acc = 0;
    const sp = (900 * dt) / 1000 / renderer.camera.zoom;
    if (keys.has('ArrowLeft')) renderer.camera.x -= sp;
    if (keys.has('ArrowRight')) renderer.camera.x += sp;
    if (keys.has('ArrowUp')) renderer.camera.y -= sp;
    if (keys.has('ArrowDown')) renderer.camera.y += sp;
    renderer.frame(ctx.timeScale ? acc / STEP : 1, dt);
    sim.events.length = 0;
    const tn = performance.now();
    if (ctx.markers.length) ctx.markers = ctx.markers.filter((m) => m.until > tn);
    if (ctx.pings.length) ctx.pings = ctx.pings.filter((m) => m.until > tn);
    if (now - hudT > 500) {
      hudT = now;
      const s = renderer.stats();
      const rec = frameTimes.slice(-60);
      hud.textContent = `${(1000 / (rec.reduce((a, b) => a + b, 0) / rec.length)).toFixed(0)} fps · ${s.sprites} sprites · draw ${s.drawMs.toFixed(2)} ms · units ${sim.units.length} · setMatch ${setMatchMs.toFixed(0)} ms`;
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  (window as any).__rd = {
    renderer, ctx, sim, frameTimes, setMatchMs,
    fps() {
      const a = frameTimes.slice().sort((x, y) => y - x);
      const avg = frameTimes.reduce((x, y) => x + y, 0) / frameTimes.length;
      const worst = a.slice(0, Math.max(1, Math.floor(a.length / 100)));
      return { frames: a.length, avg: 1000 / avg, low1: 1000 / (worst.reduce((x, y) => x + y, 0) / worst.length), drawMs: renderer.stats().drawMs, sprites: renderer.stats().sprites };
    },
  };
}
main().catch((e) => { console.error(e); document.getElementById('hud')!.textContent = 'ERR ' + (e?.stack ?? e); });
