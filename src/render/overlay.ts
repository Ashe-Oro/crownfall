// OWNER: render
// Selection rings, HP / progress bars, rally flags, command markers, pings and the placement ghost.
import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import type { GameCtx } from '../game';
import { BUILDINGS } from '../data/defs';
import type { Ent } from '../sim/types';
import { hueColor, type Atlases } from './atlas';
import type { Entities, Rec, View } from './entities';
import type { FxAtlas } from './fx';

const IVORY = 0xfff4d6, RED = 0xd9483a, OCHRE = 0xdcb44c, SEPIA = 0x4a3a26, PAPER = 0xe9dfc4;

function barColor(f: number): number {
  // green -> ochre -> red
  let r: number, g: number, b: number;
  if (f > 0.5) { const k = (f - 0.5) * 2; r = 201 + (104 - 201) * k; g = 162 + (156 - 162) * k; b = 58 + (62 - 58) * k; }
  else { const k = f * 2; r = 184 + (201 - 184) * k; g = 66 + (162 - 66) * k; b = 46 + (58 - 46) * k; }
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
}

class Pool {
  private items: Sprite[] = [];
  private used = 0;
  constructor(private layer: Container) {}
  take(tex: Texture): Sprite {
    let s = this.items[this.used];
    if (!s) {
      s = new Sprite(tex);
      this.items[this.used] = s;
      this.layer.addChild(s);
    }
    this.used++;
    if (s.texture !== tex) s.texture = tex;
    s.visible = true;
    s.alpha = 1;
    return s;
  }
  end(): number {
    for (let i = this.used; i < this.items.length; i++) {
      if (!this.items[i].visible) break;
      this.items[i].visible = false;
    }
    const n = this.used;
    this.used = 0;
    return n;
  }
  clear(): void {
    for (const s of this.items) s.destroy();
    this.items.length = 0;
    this.used = 0;
  }
}

export class Overlay {
  /** below entities: rings + footprint outlines */
  readonly ground = new Container();
  /** above fog: bars, flags, markers, ghost */
  readonly top = new Container();
  private groundG = new Graphics();
  private topG = new Graphics();
  private rings: Pool;
  private bars: Pool;
  private pingPool: Pool;
  private ghost = new Sprite();
  private fx!: FxAtlas;
  private atlases!: Atlases;
  private ents!: Entities;
  private sel = new Set<number>();
  private gDirty = false;
  private tDirty = false;
  drawn = 0;

  constructor() {
    const ringLayer = new Container();
    this.ground.addChild(this.groundG, ringLayer);
    this.rings = new Pool(ringLayer);
    const barLayer = new Container();
    this.ghost.visible = false;
    this.top.addChild(this.ghost, this.topG, barLayer);
    this.bars = new Pool(barLayer);
    this.pingPool = new Pool(barLayer);
  }

  setMatch(fx: FxAtlas, atlases: Atlases, ents: Entities): void {
    this.rings.clear();
    this.bars.clear();
    this.pingPool.clear();
    this.fx = fx;
    this.atlases = atlases;
    this.ents = ents;
    this.ghost.visible = false;
  }

  private bar(x: number, y: number, w: number, frac: number, color: number): void {
    const px = this.fx.px;
    x = Math.round(x - w / 2);
    y = Math.round(y);
    const b = this.bars.take(px);
    b.tint = SEPIA;
    b.position.set(x - 1, y - 1);
    b.scale.set((w + 2) / 2, 2.5);
    const p = this.bars.take(px);
    p.tint = PAPER;
    p.position.set(x, y);
    p.scale.set(w / 2, 1.5);
    if (frac > 0) {
      const f = this.bars.take(px);
      f.tint = color;
      f.position.set(x, y);
      f.scale.set(Math.max(1, Math.round(w * Math.min(1, frac))) / 2, 1.5);
    }
  }

  private ring(r: Rec, scale: number, tint: number, alpha: number): void {
    const s = this.rings.take(this.fx.ring);
    s.anchor.set(0.5);
    s.position.set(r.wx, r.wy);
    s.scale.set(scale);
    s.tint = tint;
    s.alpha = alpha;
  }

  private diamond(g: Graphics, cx: number, cy: number, size: number, color: number, width: number, alpha: number): void {
    const x = (cx - cy) * 32, y = (cx + cy) * 16;
    g.poly([x, y, x + size * 32, y + size * 16, x, y + size * 32, x - size * 32, y + size * 16], true).stroke({ width, color, alpha });
  }

  private relColor(e: Ent, me: number): number {
    return e.cls === 'resource' || e.owner < 0 ? OCHRE : e.owner === me ? IVORY : RED;
  }

  draw(ctx: GameCtx, v: View): void {
    const sim = ctx.sim, me = ctx.me, ents = this.ents;
    const sel = this.sel;
    sel.clear();
    for (let i = 0; i < ctx.selection.length; i++) sel.add(ctx.selection[i]);
    const gG = this.groundG, tG = this.topG;
    if (this.gDirty) { gG.clear(); this.gDirty = false; }
    if (this.tDirty) { tG.clear(); this.tDirty = false; }
    const hover = ctx.hover;
    const recent = v.tick - 50;

    // ---- units
    const uOn = ents.uOn;
    for (let i = 0; i < uOn.length; i++) {
      const r = uOn[i], e = r.e;
      const isSel = sel.has(e.id);
      if (isSel) this.ring(r, r.underScale * 0.62, this.relColor(e, me), 0.95);
      else if (e.id === hover) this.ring(r, r.underScale * 0.62, this.relColor(e, me), 0.45);
      if (isSel ? e.hp < e.maxHp || sel.size <= 24 : e.id === hover || (e.lastHitTick > recent && e.lastHitTick > 0 && e.hp < e.maxHp)) {
        // v0.2.0: unselected units in a fight show their team hue so the two sides read apart
        // v0.3.0: unselected fighters get a slim 14 px team-hue bar so a big fight is not a wall of bars
        if (isSel || e.id === hover) this.bar(r.wx, r.wy - r.top - 7, 24, e.hp / e.maxHp, barColor(e.hp / e.maxHp));
        else this.bar(r.wx, r.wy - r.top - 5, 14, e.hp / e.maxHp, hueColor(sim.players[e.owner]?.hue ?? 220));
      }
    }
    // ---- buildings
    const bOn = ents.bOn;
    for (let i = 0; i < bOn.length; i++) {
      const r = bOn[i], e = r.e;
      const isSel = sel.has(e.id);
      const w = 22 + e.size * 14;
      const topY = r.wy - Math.max(r.top, e.size * 16) - 10;
      if (isSel || e.id === hover) {
        this.diamond(gG, e.cx, e.cy, e.size, this.relColor(e, me), isSel ? 2 : 1.5, isSel ? 0.95 : 0.5);
        this.gDirty = true;
      }
      if (e.progress < 1) {
        this.bar(r.wx, topY, w, e.progress, 0x7aa0b8);
        if (e.hp < e.maxHp && (isSel || e.lastHitTick > recent)) this.bar(r.wx, topY - 7, w, e.hp / e.maxHp, barColor(e.hp / e.maxHp));
      } else if (isSel || e.id === hover || (e.lastHitTick > recent && e.lastHitTick > 0 && e.hp < e.maxHp)) {
        this.bar(r.wx, topY, w, e.hp / e.maxHp, barColor(e.hp / e.maxHp));
      }
      if (isSel && e.owner === me) {
        if (e.queue.length) {
          const q = e.queue[0];
          this.bar(r.wx, r.wy + e.size * 16 + 6, w, q.total > 0 ? q.t / q.total : 0, 0xd8c690);
        }
        if (e.rallyX >= 0) {
          const fx = (e.rallyX - e.rallyY) * 32, fy = (e.rallyX + e.rallyY) * 16;
          const dx = fx - r.wx, dy = fy - r.wy;
          const len = Math.hypot(dx, dy);
          const n = Math.min(80, Math.floor(len / 9));
          const ph = (v.nowMs * 0.002) % 1;
          for (let k = 0; k < n; k++) {
            const t = (k + ph) / n;
            tG.rect(r.wx + dx * t - 1, r.wy + dy * t - 1, 2, 2);
          }
          if (n) tG.fill({ color: IVORY, alpha: 0.75 });
          tG.ellipse(fx, fy, 7, 3.5).stroke({ width: 1.5, color: IVORY, alpha: 0.8 });
          this.tDirty = true;
          const f = this.bars.take(this.fx.flag);
          f.tint = hueColor(sim.players[e.owner]?.hue ?? 220);
          f.position.set(Math.round(fx) - 2, Math.round(fy) - 22);
          f.scale.set(1);
        }
      }
    }
    // ---- resources (selected / hovered only)
    if (sel.size || hover) {
      const rOn = ents.rOn;
      for (let i = 0; i < rOn.length; i++) {
        const r = rOn[i], e = r.e;
        const isSel = sel.has(e.id);
        if (isSel || e.id === hover) this.ring(r, 1.25, OCHRE, isSel ? 0.95 : 0.45);
      }
    }
    // ---- command markers + pings
    const now = performance.now();
    const ms = ctx.markers;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      const left = m.until - now;
      if (left <= 0) continue;
      const p = Math.min(1, left / 550);
      const x = (m.x - m.y) * 32, y = (m.x + m.y) * 16;
      const color = m.kind === 'attack' ? RED : m.kind === 'gather' ? OCHRE : m.kind === 'rally' ? IVORY : 0xcfe8a8;
      const rad = 5 + 15 * p;
      tG.ellipse(x, y, rad, rad * 0.5).stroke({ width: 2, color, alpha: Math.min(1, p * 2.2) });
      tG.ellipse(x, y, 2.5, 1.3).fill({ color, alpha: Math.min(1, p * 2.2) });
      if (m.kind === 'rally') {
        const f = this.bars.take(this.fx.flag);
        f.tint = hueColor(sim.players[me]?.hue ?? 220);
        f.position.set(Math.round(x) - 2, Math.round(y) - 22 - (1 - p) * 4);
        f.scale.set(1);
        f.alpha = Math.min(1, p * 2);
      }
      this.tDirty = true;
    }
    const ps = ctx.pings;
    for (let i = 0; i < ps.length; i++) {
      const pg = ps[i];
      const left = pg.until - now;
      if (left <= 0) continue;
      const ph = 1 - ((left % 1100) / 1100);
      const x = (pg.x - pg.y) * 32, y = (pg.x + pg.y) * 16;
      const color = pg.kind === 'attack' ? RED : IVORY;
      const rad = 10 + 46 * ph;
      // v0.3.0: pooled ring sprites (re-stroking Graphics ellipses every frame of a fight churned the GC)
      const rad2 = 10 + 46 * ((ph + 0.5) % 1);
      for (const [rr, a] of [[rad, (1 - ph) * 0.9], [rad2, (1 - ((ph + 0.5) % 1)) * 0.6]] as const) {
        const sp = this.pingPool.take(this.fx.ring);
        sp.anchor.set(0.5);
        sp.position.set(x, y);
        sp.scale.set(rr / 22);
        sp.tint = color;
        sp.alpha = a;
      }
    }
    // ---- placement ghost
    const pl = ctx.placing;
    const gh = this.ghost;
    if (pl && BUILDINGS[pl.type]) {
      const size = BUILDINGS[pl.type].size;
      const ft = this.atlases.frame(ents.buildingKey(me, pl.type), me);
      const mx = pl.cx + size / 2, my = pl.cy + size / 2;
      if (ft) {
        gh.texture = ft.tex;
        gh.anchor.set(ft.ax, ft.ay);
        gh.scale.set(ft.scale);
        gh.position.set((mx - my) * 32, (mx + my) * 16);
        gh.tint = pl.ok ? 0xb4f2a4 : 0xf29a8c;
        gh.alpha = 0.62;
        gh.visible = true;
      } else gh.visible = false;
      const color = pl.ok ? 0xa8e890 : 0xe86a58;
      for (let yy = 0; yy < size; yy++) for (let xx = 0; xx < size; xx++) this.diamond(tG, pl.cx + xx, pl.cy + yy, 1, color, 1, 0.35);
      this.diamond(tG, pl.cx, pl.cy, size, color, 2, 0.9);
      this.tDirty = true;
    } else if (gh.visible) gh.visible = false;

    this.drawn = this.rings.end() + this.bars.end() + this.pingPool.end();
  }
}
