// OWNER: render
// Procedural FX atlas (soft blob, rings, per-player unit underlay = shadow + team rim), pooled particles, projectiles.
import { CanvasSource, Container, Rectangle, Sprite, Texture } from 'pixi.js';
import type { Projectile } from '../sim/types';
import { hsvToRgb } from './atlas';

export const UNDER_W = 44, UNDER_H = 26;

export class FxAtlas {
  source!: CanvasSource;
  blob!: Texture;
  px!: Texture;
  ring!: Texture;
  arrow!: Texture;
  flag!: Texture;
  shadow!: Texture;
  under: Texture[] = [];

  build(hues: number[]): void {
    this.destroy();
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const g = c.getContext('2d')!;
    // soft white blob
    let gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.45, 'rgba(255,255,255,0.75)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 32, 32);
    // solid pixel
    g.fillStyle = '#fff';
    g.fillRect(36, 2, 6, 6);
    // selection ring (iso ellipse)
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(24, 49, 21, 10.5, 0, 0, Math.PI * 2);
    g.stroke();
    // arrow shaft (sepia with a darker head; drawn pointing +x)
    g.fillStyle = '#6b5234';
    g.fillRect(52, 37, 13, 1);
    g.fillStyle = '#3d2e1c';
    g.fillRect(63, 36, 3, 3);
    g.fillStyle = '#d9cdb0';
    g.fillRect(52, 36, 2, 3);
    // rally flag: grey pole (tints darker), white pennant
    g.fillStyle = '#8a8a8a';
    g.fillRect(73, 34, 2, 22);
    g.fillStyle = '#fff';
    g.beginPath();
    g.moveTo(75, 35); g.lineTo(87, 39); g.lineTo(75, 44);
    g.fill();
    // soft dark ellipse shadow (64x32)
    g.save();
    g.translate(32, 82);
    g.scale(1, 0.5);
    gr = g.createRadialGradient(0, 0, 0, 0, 0, 32);
    gr.addColorStop(0, 'rgba(18,22,14,1)');
    gr.addColorStop(0.55, 'rgba(18,22,14,0.8)');
    gr.addColorStop(1, 'rgba(18,22,14,0)');
    g.fillStyle = gr;
    g.fillRect(-32, -32, 64, 64);
    g.restore();
    // per-player unit underlay: soft shadow pushed to the bottom-right + thin team-hue rim
    hues.slice(0, 5).forEach((hue, i) => {
      const x0 = i * (UNDER_W + 4), y0 = 104;
      g.save();
      g.translate(x0 + UNDER_W / 2 + 3, y0 + UNDER_H / 2 + 2);
      g.scale(1, 0.5);
      const sg = g.createRadialGradient(0, 0, 0, 0, 0, 16);
      sg.addColorStop(0, 'rgba(20,24,14,0.42)');
      sg.addColorStop(0.6, 'rgba(20,24,14,0.26)');
      sg.addColorStop(1, 'rgba(20,24,14,0)');
      g.fillStyle = sg;
      g.fillRect(-18, -18, 36, 36);
      g.restore();
      const [r, gg, b] = hsvToRgb(hue, 0.78, 0.95);
      g.strokeStyle = `rgba(${r | 0},${gg | 0},${b | 0},0.92)`;
      g.lineWidth = 2.8; // v0.4.0: 2.3 -> 2.8, fill 0.24 -> 0.34 (units read against dark forest)
      g.beginPath();
      g.ellipse(x0 + UNDER_W / 2, y0 + UNDER_H / 2, 12.5, 6.2, 0, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = `rgba(${r | 0},${gg | 0},${b | 0},0.34)`;
      g.fill();
    });
    this.source = new CanvasSource({ resource: c, scaleMode: 'linear' });
    const T = (x: number, y: number, w: number, h: number) => new Texture({ source: this.source, frame: new Rectangle(x, y, w, h) });
    this.blob = T(0, 0, 32, 32);
    this.px = T(38, 4, 2, 2);
    this.ring = T(0, 36, 48, 26);
    this.arrow = T(52, 36, 14, 3);
    this.flag = T(72, 34, 16, 22);
    this.shadow = T(0, 66, 64, 32);
    this.under = hues.slice(0, 5).map((_, i) => T(i * (UNDER_W + 4), 104, UNDER_W, UNDER_H));
  }

  destroy(): void {
    if (!this.source) return;
    for (const t of [this.blob, this.px, this.ring, this.arrow, this.flag, this.shadow, ...this.under]) t.destroy(false);
    this.source.destroy();
    this.under = [];
  }
}

const MAXP = 300;

export type PuffKind = 'hit' | 'dust' | 'bigdust' | 'leaf' | 'sparkle' | 'smoke' | 'ember' | 'fire';

export class Particles {
  readonly layer = new Container();
  private spr: Sprite[] = [];
  private x = new Float32Array(MAXP);
  private y = new Float32Array(MAXP);
  private vx = new Float32Array(MAXP);
  private vy = new Float32Array(MAXP);
  private ay = new Float32Array(MAXP);
  private life = new Float32Array(MAXP);
  private max = new Float32Array(MAXP);
  private s0 = new Float32Array(MAXP);
  private s1 = new Float32Array(MAXP);
  private a0 = new Float32Array(MAXP);
  private n = 0;
  private fx!: FxAtlas;
  alive = 0;

  setAtlas(fx: FxAtlas): void {
    this.fx = fx;
    for (const s of this.spr) s.texture = fx.blob;
    this.reset();
  }

  reset(): void {
    this.n = 0;
    for (const s of this.spr) s.visible = false;
  }

  private add(x: number, y: number, vx: number, vy: number, ay: number, life: number, s0: number, s1: number, a0: number, tint: number): void {
    let i = this.n;
    if (i >= MAXP) {
      // overwrite the oldest-looking slot (cheap: random)
      i = (Math.random() * MAXP) | 0;
    } else this.n++;
    let s = this.spr[i];
    if (!s) {
      s = new Sprite(this.fx.blob);
      s.anchor.set(0.5);
      this.spr[i] = s;
      this.layer.addChild(s);
    }
    this.x[i] = x; this.y[i] = y; this.vx[i] = vx; this.vy[i] = vy; this.ay[i] = ay;
    this.life[i] = life; this.max[i] = life; this.s0[i] = s0; this.s1[i] = s1; this.a0[i] = a0;
    s.tint = tint;
    s.visible = true;
  }

  puff(kind: PuffKind, x: number, y: number): void {
    const R = Math.random;
    switch (kind) {
      case 'hit':
        for (let i = 0; i < 3; i++) this.add(x + (R() - 0.5) * 8, y - 14 + (R() - 0.5) * 10, (R() - 0.5) * 30, -10 - R() * 20, 30, 0.28 + R() * 0.15, 4, 9, 0.7, i === 0 ? 0xf3ead0 : 0xcfc3a4);
        break;
      case 'dust':
        for (let i = 0; i < 6; i++) this.add(x + (R() - 0.5) * 14, y - 3 + (R() - 0.5) * 6, (R() - 0.5) * 36, -8 - R() * 16, 6, 0.5 + R() * 0.4, 6, 16, 0.5, 0xb5a68a);
        break;
      case 'bigdust':
        for (let i = 0; i < 16; i++) this.add(x + (R() - 0.5) * 60, y - 4 + (R() - 0.5) * 26, (R() - 0.5) * 60, -10 - R() * 26, 8, 0.8 + R() * 0.8, 12, 34, 0.5, i & 1 ? 0xa89a82 : 0x8f8372);
        break;
      case 'leaf':
        for (let i = 0; i < 7; i++) this.add(x + (R() - 0.5) * 20, y - 30 - R() * 24, (R() - 0.5) * 40, -20 - R() * 10, 110, 0.6 + R() * 0.4, 4, 5, 0.85, i & 1 ? 0x5f7a3c : 0x86913f);
        break;
      case 'sparkle':
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          this.add(x + Math.cos(a) * 10, y + Math.sin(a) * 5 - 8, Math.cos(a) * 70, Math.sin(a) * 35 - 12, 20, 0.6, 5, 3, 0.9, 0xfff0c0);
        }
        break;
      case 'smoke':
        this.add(x + (R() - 0.5) * 6, y, (R() - 0.5) * 6 + 5, -16 - R() * 8, -3, 1.4 + R() * 0.8, 7, 22, 0.42, R() < 0.5 ? 0x6e6659 : 0x857a68);
        break;
      case 'ember':
        this.add(x + (R() - 0.5) * 8, y + (R() - 0.5) * 4, (R() - 0.5) * 8, -14 - R() * 14, 0, 0.35 + R() * 0.3, 6, 2, 0.85, R() < 0.5 ? 0xd98a3a : 0xe0a850);
        break;
      case 'fire':
        this.add(x + (R() - 0.5) * 3, y + (R() - 0.5) * 3, (R() - 0.5) * 10, -6 - R() * 8, 0, 0.25 + R() * 0.15, 7, 3, 0.8, R() < 0.5 ? 0xd98a3a : 0xc9a24e);
        break;
    }
  }

  update(dt: number): number {
    let n = this.n;
    const spr = this.spr;
    for (let i = 0; i < n; i++) {
      const l = this.life[i] - dt;
      if (l <= 0) {
        // swap-remove: move last live particle into slot i
        n--;
        if (i !== n) {
          this.x[i] = this.x[n]; this.y[i] = this.y[n]; this.vx[i] = this.vx[n]; this.vy[i] = this.vy[n]; this.ay[i] = this.ay[n];
          this.life[i] = this.life[n]; this.max[i] = this.max[n]; this.s0[i] = this.s0[n]; this.s1[i] = this.s1[n]; this.a0[i] = this.a0[n];
          spr[i].tint = spr[n].tint;
        }
        spr[n].visible = false;
        i--;
        continue;
      }
      this.life[i] = l;
      this.vy[i] += this.ay[i] * dt;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
      const k = 1 - l / this.max[i];
      const s = spr[i];
      s.position.set(this.x[i], this.y[i]);
      const sc = (this.s0[i] + (this.s1[i] - this.s0[i]) * k) / 32;
      s.scale.set(sc);
      s.alpha = this.a0[i] * (k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85);
    }
    this.n = n;
    this.alive = n;
    return n;
  }
}

/** Arrows / bolts / stones / fire, drawn from sim.projectiles with pooled sprites. */
export class Projectiles {
  readonly layer = new Container();
  private pool: Sprite[] = [];
  private used = 0;
  private fx!: FxAtlas;
  private stones = new Map<number, Projectile>();
  private seen = new Set<number>();
  drawn = 0;

  setAtlas(fx: FxAtlas): void {
    this.fx = fx;
    for (const s of this.pool) s.visible = false;
    this.stones.clear();
  }

  private take(tex: Texture): Sprite {
    let s = this.pool[this.used];
    if (!s) {
      s = new Sprite(tex);
      this.pool[this.used] = s;
      this.layer.addChild(s);
    }
    this.used++;
    s.texture = tex;
    s.visible = true;
    s.rotation = 0;
    s.alpha = 1;
    s.tint = 0xffffff;
    return s;
  }

  update(list: Projectile[], tickF: number, parts: Particles, x0: number, y0: number, x1: number, y1: number): void {
    this.used = 0;
    const fx = this.fx;
    this.seen.clear();
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const span = p.t1 - p.t0;
      let t = span > 0 ? (tickF - p.t0) / span : 1;
      if (p.kind === 'stone') { this.seen.add(p.id); if (!this.stones.has(p.id)) this.stones.set(p.id, p); }
      if (t < 0) continue;
      if (t > 1) t = 1;
      const ax = (p.x0 - p.y0) * 32, ay = (p.x0 + p.y0) * 16 - 22;
      const bx = (p.x1 - p.y1) * 32, by = (p.x1 + p.y1) * 16 - 12;
      const dist = Math.hypot(bx - ax, by - ay);
      const gx = ax + (bx - ax) * t, gy = ay + (by - ay) * t;
      if (gx < x0 - 80 || gx > x1 + 80 || gy < y0 - 200 || gy > y1 + 80) continue;
      const arc = p.kind === 'stone' ? Math.min(150, dist * 0.42 + 10) : p.kind === 'fire' ? dist * 0.05 : Math.min(60, dist * 0.16 + 3);
      const hgt = 4 * arc * t * (1 - t);
      const y = gy - hgt;
      if (p.kind === 'arrow' || p.kind === 'bolt') {
        const s = this.take(fx.arrow);
        s.anchor.set(0.5);
        s.position.set(gx, y);
        // slope of the arc at t
        const dy = (by - ay) - 4 * arc * (1 - 2 * t);
        s.rotation = Math.atan2(dy, bx - ax);
        s.scale.set(p.kind === 'bolt' ? 1.5 : 1, p.kind === 'bolt' ? 1.3 : 1);
      } else if (p.kind === 'stone') {
        const sh = this.take(fx.shadow);
        sh.anchor.set(0.5);
        sh.position.set(gx + 2, gy + 12);
        sh.scale.set(0.2);
        sh.alpha = 0.3;
        const s = this.take(fx.blob);
        s.anchor.set(0.5);
        s.position.set(gx, y);
        s.scale.set(0.34);
        s.tint = 0x3a352c;
      } else {
        const s = this.take(fx.blob);
        s.anchor.set(0.5);
        s.position.set(gx, y);
        s.scale.set(0.3);
        s.tint = 0xd98a3a;
        s.alpha = 0.9;
        if (Math.random() < 0.7) parts.puff('fire', gx, y);
      }
    }
    for (let i = this.used; i < this.pool.length; i++) if (this.pool[i].visible) this.pool[i].visible = false;
    if (this.stones.size) {
      for (const [id, p] of this.stones) {
        if (this.seen.has(id)) continue;
        this.stones.delete(id);
        parts.puff('bigdust', (p.x1 - p.y1) * 32, (p.x1 + p.y1) * 16);
      }
    }
    this.drawn = this.used;
  }
}
