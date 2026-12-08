// OWNER: ui
// Minimap: iso-rotated (diamond) 2D canvas matching the screen orientation.
import type { GameCtx, RendererApi } from '../game';
import { T_DEEP, T_DIRT, T_FOREST, T_SHALLOWS, T_SHORE } from '../sim/types';
import { h } from './dom';

const W = 220;
const H = 110;
const S = 2; // backing-store scale

type RGB = [number, number, number];
const TERRAIN: RGB[] = [];
TERRAIN[0] = [138, 152, 84]; // meadow olive
TERRAIN[T_DIRT] = [196, 166, 112];
TERRAIN[T_FOREST] = [62, 90, 58];
TERRAIN[T_SHORE] = [219, 198, 146];
TERRAIN[T_SHALLOWS] = [158, 202, 194];
TERRAIN[T_DEEP] = [62, 134, 146];
const RES_COL: Record<string, RGB> = {
  gold: [240, 198, 40], stone: [176, 172, 164], berries: [196, 52, 44], 'tree-oak': [44, 70, 44], 'tree-pine': [36, 62, 48], fish: [214, 232, 228],
};
const UNSEEN: RGB = [30, 24, 18];

export interface Minimap {
  el: HTMLElement;
  update(dtMs: number): void;
  destroy(): void;
}

export function createMinimap(ctx: GameCtx, renderer: RendererApi, onCommand?: () => void): Minimap {
  const canvas = h('canvas', 'mf-minimap');
  canvas.width = W * S;
  canvas.height = H * S;
  const g = canvas.getContext('2d')!;
  const terrain = document.createElement('canvas');
  terrain.width = W * S;
  terrain.height = H * S;
  const tg = terrain.getContext('2d')!;
  const img = tg.createImageData(W * S, H * S);
  const el = h('div', 'mf-minimap-wrap', canvas);

  const size = () => ctx.sim.size;
  const toMini = (x: number, y: number) => {
    const k = W / (2 * size());
    return { x: (x - y) * k + W / 2, y: (x + y) * k * 0.5 };
  };
  const toCell = (mx: number, my: number) => {
    const k = W / (2 * size());
    const a = (mx - W / 2) / k;
    const b = my / (k * 0.5);
    return { x: (a + b) / 2, y: (b - a) / 2 };
  };

  let terrainT = 1e9;
  let dotsT = 1e9;
  const cellCol = new Int32Array(0x4000);
  let over: Int32Array = cellCol;

  function drawTerrain(): void {
    const sim = ctx.sim;
    const n = sim.size;
    const fog = ctx.revealAll ? null : sim.players[ctx.me]?.fog ?? null;
    if (over.length < n * n) over = new Int32Array(n * n);
    over.fill(-1, 0, n * n);
    for (const r of sim.resources) {
      const c = RES_COL[r.type];
      if (!c || r.dead) continue;
      const cx = Math.floor(r.x), cy = Math.floor(r.y);
      if (cx < 0 || cy < 0 || cx >= n || cy >= n) continue;
      over[cy * n + cx] = (c[0] << 16) | (c[1] << 8) | c[2];
    }
    const d = img.data;
    const PW = W * S, PH = H * S;
    const k = PW / (2 * n);
    let o = 0;
    for (let py = 0; py < PH; py++) {
      const b = (py + 0.5) / (k * 0.5);
      for (let px = 0; px < PW; px++, o += 4) {
        const a = (px + 0.5 - PW / 2) / k;
        const fx = (a + b) / 2, fy = (b - a) / 2;
        if (fx < 0 || fy < 0 || fx >= n || fy >= n) { d[o + 3] = 0; continue; }
        const i = Math.floor(fy) * n + Math.floor(fx);
        const f = fog ? fog[i] : 2;
        let r: number, gg: number, bb: number;
        if (f === 0) { r = UNSEEN[0]; gg = UNSEEN[1]; bb = UNSEEN[2]; }
        else {
          const ov = over[i];
          if (ov >= 0) { r = ov >> 16; gg = (ov >> 8) & 255; bb = ov & 255; }
          else { const t = TERRAIN[sim.terrain[i]] ?? TERRAIN[0]; r = t[0]; gg = t[1]; bb = t[2]; }
          // light paper mottling so it reads as painted
          const m = 1 + (((Math.floor(fx) * 7 + Math.floor(fy) * 13) % 5) - 2) * 0.012;
          const dim = f === 1 ? 0.58 : 1;
          r = r * m * dim + (f === 1 ? 14 : 0); gg = gg * m * dim + (f === 1 ? 11 : 0); bb = bb * m * dim + (f === 1 ? 8 : 0);
        }
        d[o] = r; d[o + 1] = gg; d[o + 2] = bb; d[o + 3] = 255;
      }
    }
    tg.putImageData(img, 0, 0);
  }

  function drawDots(): void {
    const sim = ctx.sim;
    const n = sim.size;
    const fog = ctx.revealAll ? null : sim.players[ctx.me]?.fog ?? null;
    const seen = (x: number, y: number) => {
      if (!fog) return true;
      const cx = Math.floor(x), cy = Math.floor(y);
      return cx >= 0 && cy >= 0 && cx < n && cy < n && fog[cy * n + cx] === 2;
    };
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.drawImage(terrain, 0, 0);
    g.setTransform(S, 0, 0, S, 0, 0);
    const k = W / (2 * n);
    const col = (owner: number) => {
      const p = sim.players[owner];
      return p ? `hsl(${p.hue} 78% ${owner === ctx.me ? 52 : 50}%)` : '#e8e0d0';
    };
    for (const b of sim.buildings) {
      if (b.dead || (b.owner !== ctx.me && !seen(b.x, b.y))) continue;
      const p = toMini(b.x, b.y);
      const hw = Math.max(2.2, b.size * k), hh = hw / 2;
      g.beginPath();
      g.moveTo(p.x, p.y - hh); g.lineTo(p.x + hw, p.y); g.lineTo(p.x, p.y + hh); g.lineTo(p.x - hw, p.y); g.closePath();
      g.fillStyle = col(b.owner);
      g.fill();
      g.lineWidth = 0.7;
      g.strokeStyle = '#2a1c10';
      g.stroke();
    }
    for (const u of sim.units) {
      if (u.dead || (u.owner !== ctx.me && !seen(u.x, u.y))) continue;
      const p = toMini(u.x, u.y);
      g.fillStyle = u.owner < 0 ? '#efe6cf' : col(u.owner);
      g.fillRect(p.x - 1.2, p.y - 1.2, 2.4, 2.4);
    }
    // selection highlights
    g.fillStyle = '#fff8e0';
    for (const id of ctx.selection) {
      const e = sim.get(id);
      if (!e || e.cls !== 'unit' || e.owner !== ctx.me) continue;
      const p = toMini(e.x, e.y);
      g.fillRect(p.x - 0.7, p.y - 0.7, 1.4, 1.4);
    }
    // camera viewport
    const cw = renderer.canvas.clientWidth || window.innerWidth;
    const ch = renderer.canvas.clientHeight || window.innerHeight;
    const corners = [[0, 0], [cw, 0], [cw, ch], [0, ch]].map(([sx, sy]) => {
      const w = renderer.screenToWorld(sx, sy);
      return toMini(w.x, w.y);
    });
    if (corners.every((c) => isFinite(c.x) && isFinite(c.y))) {
      g.beginPath();
      corners.forEach((c, i) => (i ? g.lineTo(c.x, c.y) : g.moveTo(c.x, c.y)));
      g.closePath();
      g.lineWidth = 2.2; g.strokeStyle = '#2a1c1099'; g.stroke();
      g.lineWidth = 1.1; g.strokeStyle = '#fff8e0'; g.stroke();
    }
    // pings
    const now = performance.now();
    for (const pg of ctx.pings) {
      if (pg.until < now) continue;
      const p = toMini(pg.x, pg.y);
      const ph = (now % 900) / 900;
      g.beginPath();
      g.arc(p.x, p.y, 2.5 + ph * 8, 0, Math.PI * 2);
      g.lineWidth = 1.6;
      g.strokeStyle = pg.kind === 'attack' ? `rgba(226,48,32,${1 - ph})` : `rgba(255,248,224,${1 - ph})`;
      g.stroke();
      g.beginPath();
      g.arc(p.x, p.y, 2, 0, Math.PI * 2);
      g.fillStyle = pg.kind === 'attack' ? '#e23020' : '#fff8e0';
      g.fill();
    }
  }

  function evCell(e: MouseEvent): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    const c = toCell(((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H);
    const n = size();
    return { x: Math.min(n - 0.01, Math.max(0, c.x)), y: Math.min(n - 0.01, Math.max(0, c.y)) };
  }

  let dragging = false;
  const onDown = (e: MouseEvent) => {
    e.preventDefault();
    const c = evCell(e);
    if (e.button === 0) {
      dragging = true;
      renderer.centerOn(c.x, c.y);
      dotsT = 1e9;
    } else if (e.button === 2) {
      const sim = ctx.sim;
      const ids = ctx.selection.filter((id) => {
        const en = sim.get(id);
        return !!en && !en.dead && en.owner === ctx.me && en.cls === 'unit';
      });
      if (!ids.length) return;
      const cmd = sim.smartCommand(ctx.me, ids, c.x, c.y, 0, e.shiftKey);
      if (cmd) {
        sim.cmd(ctx.me, cmd);
        ctx.markers.push({ x: c.x, y: c.y, until: performance.now() + 700, kind: 'move' });
        ctx.pings.push({ x: c.x, y: c.y, until: performance.now() + 900, kind: 'info' });
        onCommand?.();
      }
    }
  };
  const onMove = (e: MouseEvent) => {
    if (!dragging) return;
    const c = evCell(e);
    renderer.centerOn(c.x, c.y);
    dotsT = 1e9;
  };
  const onUp = () => { dragging = false; };
  const onCtx = (e: Event) => e.preventDefault();
  canvas.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  canvas.addEventListener('contextmenu', onCtx);

  return {
    el,
    update(dtMs: number) {
      terrainT += dtMs;
      dotsT += dtMs;
      let redraw = false;
      if (terrainT >= 500) { terrainT = 0; drawTerrain(); redraw = true; }
      if (redraw || dotsT >= 100) { dotsT = 0; drawDots(); }
    },
    destroy() {
      canvas.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      canvas.removeEventListener('contextmenu', onCtx);
    },
  };
}
