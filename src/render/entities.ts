// OWNER: render
// Sprite records for units, buildings and resources. One record per entity id, sprites are reused/hidden,
// only things inside the padded viewport are touched each frame.
import { Container, Sprite } from 'pixi.js';
import { BUILDINGS, CIVS, GATHER, UNITS } from '../data/defs';
import { TICK_HZ, type Ent, type Sim } from '../sim/types';
import { metaFor, type Atlases, type FrameTex } from './atlas';
import type { FxAtlas, Particles } from './fx';

export interface View {
  /** padded world-px view rect */
  x0: number; y0: number; x1: number; y1: number;
  /** fog array of the local player, or null when everything is revealed */
  fog: Uint8Array | null;
  me: number;
  size: number;
  tick: number;
  alpha: number;
  dtMs: number;
  nowMs: number;
}

interface UnitArt {
  clips: FrameTex[][]; // [anim * 5 + dir], anim: 0 idle 1 walk 2 attack; dir: s se e ne n
  fps: number[];
  isStatic: boolean;
  scale: number;
  under: number;
}

export interface Rec {
  e: Ent;
  spr: Sprite;
  /** world px of the feet / footprint centre as drawn last frame */
  wx: number;
  wy: number;
  /** sprite extent above the pivot and half width, world px */
  top: number;
  halfW: number;
  on: boolean;
}
export interface URec extends Rec {
  under: Sprite;
  art: UnitArt;
  ft: FrameTex | null;
  flip: boolean;
  seen: number;
  death: number;
  underScale: number;
}
export interface BRec extends Rec {
  decal: Sprite;
  shadow: Sprite;
  key: string;
  stage: string;
  flat: boolean;
  seen: number;
  death: number;
  smokeT: number;
}
export interface RRec extends Rec {
  shadow: Sprite | null;
  fish: boolean;
  tree: boolean;
  base: number;
  amt: number;
  ex: number;
  ey: number;
  seen: number;
  explored: boolean;
}

const DIR_IDX = [0, 1, 2, 3, 4, 3, 2, 1];
const DIR_FLIP = [false, true, true, true, false, false, false, false];
const DIR_KEYS = ['s', 'se', 'e', 'ne', 'n'];
const ANIM_KEYS = ['idle', 'walk', 'attack'];

function hashId(id: number, salt: number): number {
  let h = (Math.imul(id, 2654435761) + Math.imul(salt, 40503)) | 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

export class Entities {
  readonly decals = new Container(); // farms, foundations, rubble
  readonly unders = new Container(); // shadows + team rims
  readonly layer = new Container(); // depth-sorted standing things
  private sim!: Sim;
  private atlases!: Atlases;
  private fx!: FxAtlas;
  private parts!: Particles;
  private arts = new Map<string, UnitArt>();
  private uMap = new Map<number, URec>();
  private bMap = new Map<number, BRec>();
  private rMap = new Map<number, RRec>();
  private uList: URec[] = [];
  private bList: BRec[] = [];
  private rList: RRec[] = [];
  /** records drawn this frame (picking, overlays, visibleEnts) */
  uOn: URec[] = [];
  bOn: BRec[] = [];
  rOn: RRec[] = [];
  private frameNo = 0;
  private resLen = -1;
  private spritePool: Sprite[] = [];
  drawn = 0;

  constructor() {
    this.layer.sortableChildren = true;
    this.decals.sortableChildren = true;
    // v0.3.0: Pixi's sortChildren uses Array.sort, which allocates on every frame over the whole layer
    // (thousands of trees). Depth order barely changes frame to frame, so sort in place by insertion.
    this.layer.sortChildren = insertionSortChildren;
    this.decals.sortChildren = insertionSortChildren;
  }

  setMatch(sim: Sim, atlases: Atlases, fx: FxAtlas, parts: Particles): void {
    this.clear();
    this.sim = sim;
    this.treeCells = null;
    this.atlases = atlases;
    this.fx = fx;
    this.parts = parts;
  }

  clear(): void {
    for (const c of [this.decals, this.unders, this.layer]) {
      for (const ch of c.removeChildren()) ch.destroy();
    }
    this.spritePool.length = 0;
    this.arts.clear();
    this.uMap.clear(); this.bMap.clear(); this.rMap.clear();
    this.uList.length = 0; this.bList.length = 0; this.rList.length = 0;
    this.uOn.length = 0; this.bOn.length = 0; this.rOn.length = 0;
    this.resLen = -1;
  }

  private sprite(parent: Container): Sprite {
    const s = this.spritePool.pop() ?? new Sprite();
    s.visible = false;
    s.alpha = 1;
    s.tint = 0xffffff;
    s.rotation = 0;
    s.scale.set(1);
    parent.addChild(s);
    return s;
  }

  private release(s: Sprite | null): void {
    if (!s) return;
    s.removeFromParent();
    this.spritePool.push(s);
  }

  private civArt(owner: number): string {
    const p = this.sim.players[owner];
    return p ? CIVS[p.civ].art : 'br';
  }

  // ------------------------------------------------------------------ units
  private unitArt(e: Ent): UnitArt {
    const k = e.owner + '|' + e.type + '|' + e.variant;
    let a = this.arts.get(k);
    if (a) return a;
    const def = UNITS[e.type];
    const civ = this.civArt(e.owner);
    let line = def ? def.art : 'inf';
    if (line === 'villager') line = e.variant ? 'villager-f' : 'villager-m';
    const base = `u/${civ}/${line}`;
    const idx = this.atlases.index;
    const clips: FrameTex[][] = [];
    const fps: number[] = [];
    let any: FrameTex[] | null = null;
    for (let ai = 0; ai < 3; ai++) {
      fps.push(metaFor(`${base}/${ANIM_KEYS[ai]}`).fps ?? (ai === 1 ? 10 : ai === 2 ? 12 : 1));
      for (let di = 0; di < 5; di++) {
        const keys = idx.anims[`${base}/${ANIM_KEYS[ai]}/${DIR_KEYS[di]}`] ?? [];
        const clip: FrameTex[] = [];
        for (const fk of keys) {
          const ft = this.atlases.frame(fk, e.owner);
          if (ft) clip.push(ft);
        }
        clips.push(clip);
        if (clip.length && !any) any = clip;
      }
    }
    if (!any) {
      const t = this.fx.blob;
      any = [{ tex: t, ax: 0.5, ay: 0.9, w: 32, h: 32, ox: 16, oy: 29, scale: 1 }];
    }
    for (let i = 0; i < clips.length; i++) if (!clips[i].length) clips[i] = clips[i % 5].length ? clips[i % 5] : any;
    const m = metaFor(base);
    const radius = def ? def.radius : 0.25;
    a = { clips, fps, isStatic: !!m.static, scale: def?.artScale ?? 1, under: Math.max(0.8, Math.min(2.2, radius / 0.25)) * (def?.tags.includes('mounted') ? 1.15 : 1) };
    this.arts.set(k, a);
    return a;
  }

  private addUnit(e: Ent): URec {
    const art = this.unitArt(e);
    const under = this.sprite(this.unders);
    under.texture = this.fx.under[Math.max(0, Math.min(this.fx.under.length - 1, e.owner))] ?? this.fx.shadow;
    under.anchor.set(0.5);
    under.scale.set(art.under);
    const spr = this.sprite(this.layer);
    const r: URec = { e, spr, under, art, ft: null, flip: false, wx: 0, wy: 0, top: 48, halfW: 12, on: false, seen: 0, death: 0, underScale: art.under };
    this.uMap.set(e.id, r);
    this.uList.push(r);
    return r;
  }

  private drawUnit(r: URec, v: View): void {
    const e = r.e;
    const dying = r.death > 0;
    const a = dying ? 1 : v.alpha;
    const x = e.px + (e.x - e.px) * a, y = e.py + (e.y - e.py) * a;
    const wx = (x - y) * 32, wy = (x + y) * 16;
    r.wx = wx; r.wy = wy;
    let on = wx > v.x0 && wx < v.x1 && wy > v.y0 && wy < v.y1 + 40;
    if (on && v.fog && e.owner !== v.me) {
      const cx = x | 0, cy = y | 0;
      if (cx < 0 || cy < 0 || cx >= v.size || cy >= v.size || v.fog[cy * v.size + cx] !== 2) on = false;
    }
    if (!on) {
      if (r.on) { r.on = false; r.spr.visible = false; r.under.visible = false; }
      return;
    }
    const spr = r.spr, art = r.art;
    if (!r.on) { r.on = true; spr.visible = true; r.under.visible = true; }
    const ai = dying ? 0 : e.anim === 'walk' ? 1 : e.anim === 'attack' || e.anim === 'work' ? 2 : 0;
    const clip = art.clips[ai * 5 + DIR_IDX[e.dir]];
    const n = clip.length;
    let fi = 0;
    if (n > 1) {
      fi = Math.floor(((v.tick - e.animStart + v.alpha) / TICK_HZ) * art.fps[ai]) % n;
      if (fi < 0) fi = 0;
    }
    const ft = clip[fi];
    const flip = DIR_FLIP[e.dir];
    const s = art.scale * ft.scale;
    if (r.ft !== ft || r.flip !== flip) {
      if (r.ft !== ft) {
        spr.texture = ft.tex;
        spr.anchor.set(ft.ax, ft.ay);
        r.top = ft.oy * s;
        r.halfW = ft.w * s * 0.5;
      }
      spr.scale.set(flip ? -s : s, s);
      r.ft = ft;
      r.flip = flip;
    }
    // whole-pixel placement keeps 1:1 sprites crisp under linear filtering
    let px: number, py: number;
    if (s === 1) {
      px = flip ? Math.round(wx + ft.ox) - ft.ox : Math.round(wx - ft.ox) + ft.ox;
      py = Math.round(wy - ft.oy) + ft.oy;
    } else { px = wx; py = wy; }
    if (dying) {
      const k = Math.min(1, r.death / 1000);
      spr.alpha = 1 - k * k;
      spr.rotation = (flip ? -1 : 1) * k * (2 - k) * 1.15;
      py += k * 5;
      r.under.alpha = 1 - k;
    } else if (art.isStatic && ai === 1) {
      const t = v.nowMs * 0.011 + e.id;
      py -= Math.abs(Math.sin(t)) * 1.4;
      spr.rotation = Math.sin(t) * 0.022;
    } else if (spr.rotation !== 0) spr.rotation = 0;
    spr.position.set(px, py);
    spr.zIndex = x + y + (e.id % 64) * 1e-5;
    r.under.position.set(wx, wy);
    this.uOn.push(r);
  }

  private syncUnits(v: View): void {
    const units = this.sim.units, map = this.uMap, fno = this.frameNo;
    this.uOn.length = 0;
    for (let i = 0; i < units.length; i++) {
      const e = units[i];
      let r = map.get(e.id);
      if (!r) r = this.addUnit(e);
      r.seen = fno;
      this.drawUnit(r, v);
    }
    const list = this.uList;
    if (list.length === units.length) return;
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      if (r.seen === fno) continue;
      r.death += v.dtMs;
      if (!r.e.dead || r.death > 1000) {
        this.release(r.spr);
        this.release(r.under);
        map.delete(r.e.id);
        list[i] = list[list.length - 1];
        list.pop();
        continue;
      }
      this.drawUnit(r, v);
      if (r.on) this.uOn.pop(); // dying units are drawn but not pickable / selectable
    }
  }

  // -------------------------------------------------------------- buildings
  buildingKey(owner: number, type: string): string {
    const def = BUILDINGS[type];
    const art = def ? def.art : type;
    const k = `b/${this.civArt(owner)}/${art}`;
    return this.atlases.has(k) ? k : `b/x/${art}`;
  }

  private addBuilding(e: Ent): BRec {
    const def = BUILDINGS[e.type];
    const flat = !!def?.walkable;
    const spr = this.sprite(flat ? this.decals : this.layer);
    const decal = this.sprite(this.decals);
    const shadow = this.sprite(this.unders);
    const p = { x: (e.x - e.y) * 32, y: (e.x + e.y) * 16 };
    shadow.texture = this.fx.shadow;
    shadow.anchor.set(0.5);
    shadow.scale.set(e.size * 0.98, e.size * 0.98);
    shadow.position.set(p.x + e.size * 8, p.y + e.size * 4.5);
    shadow.alpha = 0.3;
    spr.position.set(p.x, p.y);
    decal.position.set(p.x, p.y);
    const d = e.x + e.y;
    spr.zIndex = d;
    decal.zIndex = d - 0.01;
    const r: BRec = { e, spr, decal, shadow, key: this.buildingKey(e.owner, e.type), stage: '', flat, wx: p.x, wy: p.y, top: 40, halfW: e.size * 32, on: false, seen: 0, death: 0, smokeT: 0 };
    this.bMap.set(e.id, r);
    this.bList.push(r);
    return r;
  }

  private setTex(s: Sprite, ft: FrameTex | null, r?: BRec): boolean {
    if (!ft) { s.visible = false; return false; }
    s.texture = ft.tex;
    s.anchor.set(ft.ax, ft.ay);
    s.scale.set(ft.scale);
    s.visible = true;
    if (r) { r.top = ft.oy * ft.scale; r.halfW = ft.w * ft.scale * 0.5; }
    return true;
  }

  private applyStage(r: BRec, stage: string): void {
    r.stage = stage;
    const e = r.e, A = this.atlases, key = r.key, own = e.owner;
    const spr = r.spr, decal = r.decal;
    spr.tint = 0xffffff;
    spr.alpha = 1;
    decal.alpha = 1;
    const c = stage.charCodeAt(0);
    if (c === 82 /* R */) {
      spr.visible = false;
      r.shadow.visible = false;
      this.setTex(decal, A.frame(key + '/rubble', own) ?? A.frame(`b/x/rubble/${e.size}`, own));
      return;
    }
    const foundation = () => this.setTex(decal, A.frame(key + '/foundation', own) ?? A.frame(`b/x/foundation/${e.size}`, own));
    if (c === 70 /* F */) {
      spr.visible = false;
      r.shadow.visible = false;
      foundation();
      r.top = 20; r.halfW = e.size * 30;
      return;
    }
    r.shadow.visible = !r.flat;
    if (c === 67 /* C */) {
      const b50 = A.frame(key + '/build50', own);
      if (b50) {
        this.setTex(spr, b50, r);
        decal.visible = false;
      } else {
        const base = A.frame(key, own);
        const lvl = Number(stage.slice(1));
        if (base) this.setTex(spr, A.frameCrop(key, own, base.h * (1 - lvl / 12)), r);
        spr.tint = 0xe6d6b6;
        if (r.flat) decal.visible = false; else foundation();
      }
      return;
    }
    decal.visible = false;
    if (c === 68 /* D */) {
      const dm = A.frame(key + '/damaged', own);
      if (dm) this.setTex(spr, dm, r);
      else { this.setTex(spr, A.frame(key, own), r); spr.tint = 0xb4a999; }
      return;
    }
    this.setTex(spr, A.frame(key, own), r);
  }

  private drawBuilding(r: BRec, v: View): void {
    const e = r.e;
    let on = r.wx + r.halfW + 30 > v.x0 + 60 && r.wx - r.halfW - 30 < v.x1 - 60 && r.wy + e.size * 16 + 20 > v.y0 + 60 && r.wy - r.top - 20 < v.y1 - 60;
    if (on && v.fog && e.owner !== v.me) {
      const S = v.size, f = v.fog, h = e.size - 1;
      const cx = Math.max(0, Math.min(S - 1, e.cx)), cy = Math.max(0, Math.min(S - 1, e.cy));
      const cx2 = Math.min(S - 1, cx + h), cy2 = Math.min(S - 1, cy + h);
      on = (f[cy * S + cx] | f[cy * S + cx2] | f[cy2 * S + cx] | f[cy2 * S + cx2] | f[((cy + cy2) >> 1) * S + ((cx + cx2) >> 1)]) !== 0;
    }
    if (!on) {
      if (r.on) { r.on = false; r.spr.visible = false; r.decal.visible = false; r.shadow.visible = false; r.stage = ''; }
      return;
    }
    r.on = true;
    let stage: string;
    if (r.death > 0) stage = 'R';
    else if (e.progress < 0.25) stage = 'F';
    else if (e.progress < 1) stage = 'C' + Math.max(3, Math.min(11, Math.floor(e.progress * 12)));
    else if (e.hp < e.maxHp * 0.5) stage = 'D';
    else stage = 'N';
    if (stage !== r.stage) this.applyStage(r, stage);
    if (r.death > 0) {
      const left = 6000 - r.death;
      r.decal.alpha = left < 1500 ? Math.max(0, left / 1500) : 1;
      return;
    }
    if (stage === 'D') {
      r.smokeT -= v.dtMs;
      if (r.smokeT <= 0) {
        const bad = e.hp < e.maxHp * 0.25;
        r.smokeT = bad ? 150 : 330;
        const ox = (hashId(e.id, (v.nowMs / 900) | 0) - 0.5) * e.size * 26;
        this.parts.puff('smoke', r.wx + ox, r.wy - r.top * 0.55);
        if (bad) this.parts.puff('ember', r.wx + ox * 0.7, r.wy - r.top * 0.3);
      }
    }
    this.bOn.push(r);
  }

  private syncBuildings(v: View): void {
    const bs = this.sim.buildings, map = this.bMap, fno = this.frameNo;
    this.bOn.length = 0;
    for (let i = 0; i < bs.length; i++) {
      const e = bs[i];
      let r = map.get(e.id);
      if (!r) r = this.addBuilding(e);
      r.seen = fno;
      this.drawBuilding(r, v);
    }
    const list = this.bList;
    if (list.length === bs.length) return;
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      if (r.seen === fno) continue;
      r.death += v.dtMs;
      if (!r.e.dead || r.death > 6000) {
        this.release(r.spr); this.release(r.decal); this.release(r.shadow);
        map.delete(r.e.id);
        list[i] = list[list.length - 1];
        list.pop();
        continue;
      }
      this.drawBuilding(r, v);
    }
  }

  // -------------------------------------------------------------- resources
  private treeCells: Set<number> | null = null;
  private treeInterior(e: Ent): boolean {
    if (!this.treeCells) {
      this.treeCells = new Set();
      for (const r of this.sim.resources) if (!r.dead && (r.type === 'tree-oak' || r.type === 'tree-pine')) this.treeCells.add(Math.floor(r.x) * 4096 + Math.floor(r.y));
    }
    const x = Math.floor(e.x), y = Math.floor(e.y), T = this.treeCells;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && !T.has((x + dx) * 4096 + y + dy)) return false;
    return true;
  }
  private addResource(e: Ent): RRec {
    const A = this.atlases;
    const id = e.id;
    const tree = e.type === 'tree-oak' || e.type === 'tree-pine';
    const animal = e.type === 'deer' || e.type === 'boar' || e.type === 'sheep';
    let key: string;
    let flip = false;
    if (tree) key = `r/${e.type}/${(hashId(id, 1) * (metaFor('r/' + e.type).variants ?? 4)) | 0}`;
    else if (animal) {
      key = `a/${e.type}/${DIR_KEYS[(hashId(id, 2) * 4) | 0]}`;
      flip = hashId(id, 3) < 0.5;
    } else key = 'r/' + e.type;
    const ft = A.frame(key, -1);
    const spr = this.sprite(this.layer);
    let base = ft ? ft.scale : 1;
    let jx = 0, jy = 0;
    if (tree) {
      base *= 0.9 + hashId(id, 4) * 0.25;
      jx = Math.round((hashId(id, 5) - 0.5) * 8);
      jy = Math.round((hashId(id, 6) - 0.5) * 6);
    }
    const wx = (e.x - e.y) * 32 + jx, wy = (e.x + e.y) * 16 + jy;
    let shadow: Sprite | null = null;
    // v0.4.0 fill-rate: trees boxed in on all 8 sides cast their shadow under neighbouring canopies anyway —
    // skip those shadow quads (about half the forest; the unders layer was ~20% of raster time).
    if (tree || animal) if (!tree || !this.treeInterior(e)) {
      shadow = this.sprite(this.unders);
      shadow.texture = this.fx.shadow;
      shadow.anchor.set(0.5);
      const ss = tree ? 0.62 * base : 0.42;
      shadow.scale.set(ss, ss);
      shadow.alpha = tree ? 0.42 : 0.3;
      shadow.position.set(wx + (tree ? 6 : 3), wy + (tree ? 2 : 1));
    }
    if (ft) {
      spr.texture = ft.tex;
      spr.anchor.set(ft.ax, ft.ay);
    } else {
      spr.texture = this.fx.blob;
      spr.anchor.set(0.5, 0.8);
    }
    spr.scale.set(flip ? -base : base, base);
    spr.position.set(wx, wy);
    spr.zIndex = e.x + e.y + jy / 32 + (id % 64) * 1e-5;
    const r: RRec = {
      e, spr, shadow, wx, wy, top: (ft ? ft.oy : 20) * base, halfW: (ft ? ft.w : 20) * base * 0.5, on: false,
      fish: e.type === 'fish', tree, base, amt: e.amount, ex: e.x, ey: e.y, seen: 0, explored: false,
    };
    this.rMap.set(id, r);
    this.rList.push(r);
    return r;
  }

  private syncResources(v: View): void {
    const res = this.sim.resources, fno = this.frameNo;
    const full = res.length !== this.resLen || fno % 30 === 0;
    if (full) {
      this.resLen = res.length;
      for (let i = 0; i < res.length; i++) {
        const e = res[i];
        const r = this.rMap.get(e.id) ?? this.addResource(e);
        r.seen = fno;
      }
    }
    const list = this.rList;
    const S = v.size, fog = v.fog;
    this.rOn.length = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      const e = r.e;
      if (e.dead || (full && r.seen !== fno)) {
        this.release(r.spr);
        this.release(r.shadow);
        this.rMap.delete(e.id);
        list[i] = list[list.length - 1];
        list.pop();
        continue;
      }
      if (e.x !== r.ex || e.y !== r.ey) {
        // animals may wander
        const dx = (e.x - e.y) * 32 - (r.ex - r.ey) * 32, dy = (e.x + e.y) * 16 - (r.ex + r.ey) * 16;
        r.wx += dx; r.wy += dy; r.ex = e.x; r.ey = e.y;
        r.spr.position.set(r.wx, r.wy);
        r.spr.zIndex = e.x + e.y;
        if (r.shadow) r.shadow.position.set(r.wx + 3, r.wy + 1);
      }
      let on = r.wx + r.halfW > v.x0 + 40 && r.wx - r.halfW < v.x1 - 40 && r.wy > v.y0 + 50 && r.wy - r.top < v.y1 - 60;
      if (on && fog) {
        if (!r.explored) {
          const cx = e.x | 0, cy = e.y | 0;
          r.explored = cx >= 0 && cy >= 0 && cx < S && cy < S && fog[cy * S + cx] !== 0;
        }
        on = r.explored;
      }
      if (on !== r.on) {
        r.on = on;
        r.spr.visible = on;
        if (r.shadow) r.shadow.visible = on;
      }
      if (!on) continue;
      if (r.fish) {
        const t = v.nowMs * 0.002 + e.id;
        r.spr.alpha = 0.72 + 0.2 * Math.sin(t);
        r.spr.y = r.wy + Math.sin(t * 0.8) * 1.5;
      } else if (r.tree && e.amount !== r.amt) {
        r.amt = e.amount;
        const fullAmt = GATHER.amount[e.type] ?? 100;
        const k = e.amount / (fullAmt * 0.3);
        const s = r.base * (k >= 1 ? 1 : 0.8 + 0.2 * Math.max(0, k));
        r.spr.scale.set(s);
      }
      this.rOn.push(r);
    }
  }

  update(v: View): void {
    this.frameNo++;
    this.syncResources(v);
    this.syncBuildings(v);
    this.syncUnits(v);
    this.drawn = this.uOn.length * 2 + this.bOn.length * 2 + this.rOn.length * 2;
  }

  unit(id: number): URec | undefined { return this.uMap.get(id); }
  building(id: number): BRec | undefined { return this.bMap.get(id); }
  resource(id: number): RRec | undefined { return this.rMap.get(id); }
}

function byZ(a: Container, b: Container): number { return a.zIndex - b.zIndex; }
/** In-place, allocation-free depth sort for nearly-sorted children (falls back to Array.sort when badly out of order). */
function insertionSortChildren(this: Container): void {
  if (!this.sortDirty) return;
  this.sortDirty = false;
  const a = this.children;
  let descents = 0;
  for (let i = 1; i < a.length; i++) if (a[i - 1].zIndex > a[i].zIndex && ++descents > 400) break;
  if (descents === 0) return;
  if (descents > 400) { a.sort(byZ); return; }
  for (let i = 1; i < a.length; i++) {
    const x = a[i], z = x.zIndex;
    let j = i - 1;
    if (a[j].zIndex <= z) continue;
    while (j >= 0 && a[j].zIndex > z) { a[j + 1] = a[j]; j--; }
    a[j + 1] = x;
  }
}
