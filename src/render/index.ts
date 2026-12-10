// OWNER: render
// PixiJS v8 renderer for Merefold. Layers (bottom -> top):
//   baked terrain chunks · ground decals (farms, foundations, rubble) · selection rings / footprints ·
//   shadows + team rims · depth-sorted entities · projectiles + particles · fog sprite · bars / markers / ghost.
import { Application, Container } from 'pixi.js';
import type { Camera, GameCtx, RendererApi } from '../game';
import { CIVS } from '../data/defs';
import type { Ent } from '../sim/types';
import { Atlases } from './atlas';
import { Entities, type Rec, type View } from './entities';
import { Fog } from './fog';
import { FxAtlas, Particles, Projectiles } from './fx';
import { Overlay } from './overlay';
import { Terrain } from './terrain';

const PAD = 64; // world px of padding around the viewport for culling

export async function createRenderer(container: HTMLElement): Promise<RendererApi> {
  const app = new Application();
  await app.init({
    antialias: false,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
    background: 0x1d231c,
    preference: 'webgl',
    autoStart: false,
    width: container.clientWidth || 1280,
    height: container.clientHeight || 720,
    powerPreference: 'high-performance',
    eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
  });
  app.ticker.stop();
  // v0.5.0: Pixi's batch shader picks the texture through an if-chain over every bound sampler; on fill-bound
  // (software / weak) GPUs that per-pixel chain is a large part of the frame. A short chain costs a few more draw calls.
  {
    const mt = Number(new URLSearchParams(location.search).get('maxtex') ?? 4);
    const lim = (app.renderer as unknown as { limits?: { maxBatchableTextures: number } }).limits;
    if (lim && mt > 0) lim.maxBatchableTextures = Math.min(lim.maxBatchableTextures, mt);
  }
  const canvas = app.canvas as HTMLCanvasElement;
  canvas.style.display = 'block';
  container.appendChild(canvas);

  const atlases = new Atlases();
  await atlases.init();
  const fxAtlas = new FxAtlas();
  const terrain = new Terrain();
  const ents = new Entities();
  const parts = new Particles();
  const projs = new Projectiles();
  const fog = new Fog();
  const overlay = new Overlay();
  const fogHolder = new Container();

  const world = new Container();
  world.addChild(terrain.layer, ents.decals, overlay.ground, ents.unders, ents.layer, projs.layer, parts.layer, fogHolder, overlay.top);
  app.stage.addChild(world);

  const camera: Camera = { x: 0, y: 0, zoom: 1 };
  let ctx: GameCtx | null = null;
  let matchToken = 0;
  let vw = app.renderer.width / app.renderer.resolution, vh = app.renderer.height / app.renderer.resolution;
  let spritesDrawn = 0;
  let drawMs = 0;
  let destroyed = false;
  // v0.3.0 adaptive render scale: software GL is fill-rate bound (half the pixels = 60 fps), so a slow
  // stretch of frames lowers the backing resolution in steps; a fast stretch restores it. ?scale=1 pins it.
  const baseRes = Math.min(window.devicePixelRatio || 1, 2);
  const pinned = new URLSearchParams(location.search).get('scale');
  let scale = pinned ? Math.max(0.25, Math.min(1, Number(pinned) || 1)) : 1;
  let slowAcc = 0, slowN = 0, calmSince = 0, calmWait = 5000, upAt = -1e9;
  if (scale !== 1) app.renderer.resize(vw, vh, baseRes * scale);
  function adapt(dtMs: number, now: number): void {
    if (pinned || dtMs <= 0 || dtMs > 250) return;
    slowAcc += dtMs; slowN++;
    if (slowN < 45) return;
    const avg = slowAcc / slowN;
    slowAcc = 0; slowN = 0;
    let next = scale;
    if (avg > 24 && scale > 0.5) {
      next = scale - 0.25;
      if (now - upAt < 6000) calmWait = Math.min(120000, calmWait * 2); // the last step up did not hold: back off
    } else if (avg < 17.5 && scale < 1) {
      if (!calmSince) calmSince = now;
      if (now - calmSince > calmWait) { next = scale + 0.25; upAt = now; }
    } else calmSince = 0;
    if (next !== scale) { scale = next; calmSince = 0; app.renderer.resize(vw, vh, baseRes * scale); }
  }
  const view: View = { x0: 0, y0: 0, x1: 0, y1: 0, fog: null, me: 0, size: 64, tick: 0, alpha: 0, dtMs: 16, nowMs: 0 };

  function fogOf(c: GameCtx): Uint8Array | null {
    if (c.revealAll) return null;
    return c.sim.players[c.me]?.fog ?? null;
  }

  async function setMatch(c: GameCtx): Promise<void> {
    const token = ++matchToken;
    ctx = null;
    const sim = c.sim;
    await atlases.prepare(sim.players.map((p) => ({ civArt: CIVS[p.civ].art, hue: p.hue })));
    if (token !== matchToken || destroyed) return;
    fxAtlas.build(sim.players.map((p) => p.hue));
    parts.setAtlas(fxAtlas);
    projs.setAtlas(fxAtlas);
    ents.setMatch(sim, atlases, fxAtlas, parts);
    overlay.setMatch(fxAtlas, atlases, ents);
    await terrain.bake(sim.size, sim.terrain, atlases, sim.cfg?.seed ?? 1);
    if (token !== matchToken || destroyed) return;
    fogHolder.removeChildren();
    fogHolder.addChild(fog.init(sim.size));
    camera.x = 0;
    camera.y = sim.size * 16;
    ctx = c;
  }

  function frame(alpha: number, dtMs: number): void {
    if (destroyed) return;
    const t0 = performance.now();
    adapt(dtMs, t0);
    const c = ctx;
    if (!c) {
      app.renderer.render(app.stage);
      return;
    }
    const sim = c.sim;
    const z = camera.zoom > 0.05 ? camera.zoom : 1;
    const res = app.renderer.resolution;
    world.scale.set(z);
    world.position.set(Math.round((vw / 2 - camera.x * z) * res) / res, Math.round((vh / 2 - camera.y * z) * res) / res);
    const hw = vw / 2 / z, hh = vh / 2 / z;
    const v = view;
    v.x0 = camera.x - hw - PAD; v.x1 = camera.x + hw + PAD; v.y0 = camera.y - hh - PAD; v.y1 = camera.y + hh + PAD;
    v.fog = fogOf(c);
    v.me = c.me;
    v.size = sim.size;
    v.tick = sim.tick;
    v.alpha = alpha;
    v.dtMs = dtMs;
    v.nowMs = t0;

    let n = terrain.cull(v.x0 + PAD, v.y0 + PAD, v.x1 - PAD, v.y1 - PAD);
    if (v.fog) {
      fogHolder.visible = true;
      fog.update(v.fog, dtMs);
      n++;
    } else fogHolder.visible = false;
    ents.update(v);

    // sim events -> particles (main clears sim.events after everyone has read them)
    const evs = sim.events;
    const S = sim.size, fg = v.fog;
    for (let i = 0, m = Math.min(evs.length, 80); i < m; i++) {
      const e = evs[i];
      const t = e.t;
      if (t !== 'hit' && t !== 'died' && t !== 'built' && t !== 'depleted') continue;
      const wx = (e.x - e.y) * 32, wy = (e.x + e.y) * 16;
      if (wx < v.x0 || wx > v.x1 || wy < v.y0 || wy > v.y1) continue;
      if (fg) {
        const cx = e.x | 0, cy = e.y | 0;
        if (cx < 0 || cy < 0 || cx >= S || cy >= S || fg[cy * S + cx] !== 2) continue;
      }
      if (t === 'hit') parts.puff('hit', wx + (e.building ? (Math.random() - 0.5) * 30 : 0), wy - (e.building ? 10 + Math.random() * 20 : 6));
      else if (t === 'died') parts.puff(e.cls === 'building' ? 'bigdust' : 'dust', wx, wy);
      else if (t === 'built') parts.puff('sparkle', wx, wy - 12);
      else parts.puff(e.type.startsWith('tree') ? 'leaf' : 'dust', wx, wy);
    }
    projs.update(sim.projectiles, sim.tick + alpha, parts, v.x0, v.y0, v.x1, v.y1);
    n += parts.update(dtMs / 1000) + projs.drawn;
    overlay.draw(c, v);
    n += ents.drawn + overlay.drawn;
    app.renderer.render(app.stage);
    spritesDrawn = n;
    const dt = performance.now() - t0;
    drawMs = drawMs === 0 ? dt : drawMs * 0.9 + dt * 0.1;
  }

  function resize(w: number, h: number): void {
    if (destroyed || w <= 0 || h <= 0) return;
    vw = w;
    vh = h;
    app.renderer.resize(w, h, baseRes * scale);
  }

  function screenToWorld(sx: number, sy: number): { x: number; y: number } {
    const z = camera.zoom || 1;
    const a = ((sx - vw / 2) / z + camera.x) / 32, b = ((sy - vh / 2) / z + camera.y) / 16;
    return { x: (a + b) / 2, y: (b - a) / 2 };
  }

  function worldToScreen(x: number, y: number): { x: number; y: number } {
    const z = camera.zoom || 1;
    return { x: ((x - y) * 32 - camera.x) * z + vw / 2, y: ((x + y) * 16 - camera.y) * z + vh / 2 };
  }

  function inRect(r: Rec, wx: number, wy: number, shrink: number, lower: number): boolean {
    const hw = r.halfW * (1 - shrink);
    return wx >= r.wx - hw && wx <= r.wx + hw && wy <= r.wy + 4 && wy >= r.wy - r.top * lower * (1 - shrink * 0.5);
  }

  function pick(sx: number, sy: number, cycle = false): Ent | null {
    const c = ctx;
    if (!c) return null;
    const z = camera.zoom || 1;
    const wx = (sx - vw / 2) / z + camera.x, wy = (sy - vh / 2) / z + camera.y;
    let best: Rec | null = null;
    let bestD = -1e9;
    const uOn = ents.uOn;
    // v0.5.0: rank stacked units by own-first, then how close the cursor is to the body centre (was: front-most
    // wins, so a scout standing over a villager swallowed every click); a repeat click cycles through the stack.
    const hits: { r: Rec; d: number }[] = [];
    for (let i = 0; i < uOn.length; i++) {
      const r = uOn[i];
      if (r.e.dead) continue;
      const bx = wx - r.wx, by = wy - (r.wy - Math.min(18, r.top * 0.45));
      const d2 = bx * bx + by * by;
      if (inRect(r, wx, wy, 0.15, 1) || d2 < 14 * 14) {
        hits.push({ r, d: (r.e.owner === c.me ? 1000 : 0) - Math.sqrt(d2) + (r.e.x + r.e.y) * 0.01 });
      }
    }
    if (hits.length) {
      hits.sort((a, b) => b.d - a.d);
      let k = 0;
      const sel = c.selection;
      if (cycle && hits.length > 1 && sel.length === 1) {
        const j = hits.findIndex((h) => h.r.e.id === sel[0]);
        if (j >= 0) k = (j + 1) % hits.length;
      }
      return hits[k].r.e;
    }
    const cell = screenToWorld(sx, sy);
    const bOn = ents.bOn;
    for (let i = 0; i < bOn.length; i++) {
      const r = bOn[i], e = r.e;
      if (e.dead) continue;
      const inFoot = cell.x >= e.cx && cell.x < e.cx + e.size && cell.y >= e.cy && cell.y < e.cy + e.size;
      if (inFoot || (e.progress >= 0.25 && inRect(r, wx, wy, 0.1, 0.8))) {
        const d = e.x + e.y + (inFoot ? 100 : 0);
        if (d > bestD) { bestD = d; best = r; }
      }
    }
    if (best) return best.e;
    const rOn = ents.rOn;
    const ccx = Math.floor(cell.x), ccy = Math.floor(cell.y);
    for (let i = 0; i < rOn.length; i++) {
      const r = rOn[i], e = r.e;
      if (e.dead) continue;
      const inCell = Math.floor(e.x) === ccx && Math.floor(e.y) === ccy;
      if (inCell || inRect(r, wx, wy, 0.2, 0.9)) {
        const d = e.x + e.y + (inCell ? 100 : 0);
        if (d > bestD) { bestD = d; best = r; }
      }
    }
    return best ? best.e : null;
  }

  function pickRect(x0: number, y0: number, x1: number, y1: number): Ent[] {
    const out: Ent[] = [];
    const c = ctx;
    if (!c) return out;
    if (x0 > x1) { const t = x0; x0 = x1; x1 = t; }
    if (y0 > y1) { const t = y0; y0 = y1; y1 = t; }
    const z = camera.zoom || 1;
    const units = c.sim.units;
    for (let i = 0; i < units.length; i++) {
      const e = units[i];
      if (e.owner !== c.me || e.dead) continue;
      const sx = ((e.x - e.y) * 32 - camera.x) * z + vw / 2;
      const sy = ((e.x + e.y) * 16 - 18 - camera.y) * z + vh / 2;
      if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) out.push(e);
    }
    return out;
  }

  function visibleEnts(): Ent[] {
    const out: Ent[] = [];
    const x0 = view.x0 + PAD, x1 = view.x1 - PAD, y0 = view.y0 + PAD, y1 = view.y1 - PAD;
    for (const list of [ents.uOn, ents.bOn, ents.rOn] as Rec[][]) {
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        if (!r.e.dead && r.wx >= x0 && r.wx <= x1 && r.wy >= y0 && r.wy - r.top * 0.5 <= y1) out.push(r.e);
      }
    }
    return out;
  }

  function centerOn(x: number, y: number): void {
    camera.x = (x - y) * 32;
    camera.y = (x + y) * 16 + 50; // v0.5.0: target sits above screen centre, clear of the bottom HUD
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    ctx = null;
    terrain.clear();
    fog.destroy();
    ents.clear();
    fxAtlas.destroy();
    atlases.destroy();
    canvas.remove();
    app.destroy(false, { children: true });
  }

  return {
    canvas,
    get camera() { return camera; },
    set camera(c: Camera) { camera.x = c.x; camera.y = c.y; camera.zoom = c.zoom; },
    setMatch, frame, resize, screenToWorld, worldToScreen, pick, pickRect, visibleEnts, centerOn,
    stats: () => ({ sprites: spritesDrawn, drawMs, scale }),
    destroy,
    /** dev / probe only */
    _debug: {
      /** render n frames back-to-back with gl.finish(): [min, median] ms of true raster cost */
      bench(n = 30): number[] {
        const gl = (app.renderer as unknown as { gl: WebGL2RenderingContext }).gl;
        const px = new Uint8Array(4);
        const ts: number[] = [];
        for (let i = 0; i < n; i++) {
          const t = performance.now();
          frame(view.alpha, 16);
          gl.finish();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          ts.push(performance.now() - t);
        }
        ts.sort((a, b) => a - b);
        return [ts[0], ts[n >> 1]];
      },
      app, world, layers: { terrain: terrain.layer, decals: ents.decals, ground: overlay.ground, unders: ents.unders, ents: ents.layer, projs: projs.layer, parts: parts.layer, fog: fogHolder, top: overlay.top } },
  } as RendererApi;
}
