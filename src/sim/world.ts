// OWNER: sim
// World state: entities, occupancy grids, spatial buckets, per-player effective stats, damage and death.
import {
  BUILDINGS, CIVS, GATHER, POP_CAP_MAX, START_RES, TECHS, UNITS,
  type BuildingDef, type DamageType, type Tag, type TechEffect, type UnitDef,
} from '../data/defs';
import { generateMap, resourceBlocks, type MapData } from './mapgen';
import { Pathfinder } from './path';
import { Rng } from './rng';
import {
  T_DEEP, T_DIRT, T_FOREST, T_MEADOW,
  type Anim, type Cost, type EffectiveUnitStats, type Ent, type EntClass, type MatchConfig, type Order,
  type PlayerState, type Projectile, type Res, type SimEvent,
} from './types';

/** Internal entity: public Ent + sim-private working fields. */
export const HARD_GATHER = 1.15;

export interface E extends Ent {
  def: UnitDef | null;
  bdef: BuildingDef | null;
  tags: Tag[];
  radius: number;
  military: boolean;
  villager: boolean;
  // movement
  st: number; // order sub-state
  path: number[];
  pi: number;
  hasPath: boolean;
  pathPartial: boolean;
  goalKey: number;
  pathTick: number;
  pathFail: number;
  blocked: number;
  ax: number; // progress anchor
  ay: number;
  chX: number; // chase snapshot
  chY: number;
  chId: number;
  noDirectUntil: number;
  mv: boolean; // moved along a path this tick
  ghost: boolean; // ignores unit collision (workers)
  // combat
  nextAtk: number;
  tgt: number;
  homeX: number;
  homeY: number;
  auto: boolean;
  ignoreId: number;
  ignoreUntil: number;
  // economy
  gKind: string;
  dropId: number;
  acc: number;
  buildSite: number;
  // building
  nBuilders: number;
  farmer: number;
  popWarned: boolean;
  blocks: boolean;
}

export interface UStats extends EffectiveUnitStats {
  trainTime: number;
  carry: number;
}
export interface BStats {
  hp: number;
  los: number;
  range: number;
  atk: number;
  armor: [number, number];
}
export interface P extends PlayerState {
  ust: Record<string, UStats>;
  bst: Record<string, BStats>;
  grate: Record<string, number>; // effective gather rate per resource type key
  buildRate: number;
  startX: number;
  startY: number;
  queued: Set<string>; // techs in some queue
  ua: Map<number, number>; // under-attack rate limiter: area -> tick
  atkers: Map<number, number>; // attack-wave tracker: unit id -> tick
  waveUntil: number;
  revealed: boolean;
}
export interface Proj extends Projectile {
  tid: number; // homing target (0 = ground)
  atk: number;
  atkType: DamageType;
  bonus: Partial<Record<Tag, number>> | undefined;
  splash: number;
  src: number;
}

export const BUCKET = 2;
const B_TAGS: Tag[] = ['building'];
const T_TAGS: Tag[] = ['building', 'tower'];

export function costOf(c: Cost, r: Res): number {
  return c[r] ?? 0;
}

export class World {
  readonly cfg: MatchConfig;
  readonly size: number;
  tick = 0;
  terrain: Uint8Array;
  ents = new Map<number, Ent>();
  units: E[] = [];
  buildings: E[] = [];
  resources: E[] = [];
  players: P[] = [];
  projectiles: Proj[] = [];
  events: SimEvent[] = [];
  winner = -1;

  block: Uint8Array;
  occ: Int32Array;
  pf: Pathfinder;
  rng: Rng;
  nextId = 1;
  nextProj = 1;
  bw: number;
  buckets: E[][];
  dying: E[] = [];
  corpses: E[] = [];
  map: MapData;
  inStep = false;

  constructor(cfg: MatchConfig) {
    this.cfg = cfg;
    this.rng = new Rng(cfg.seed);
    const map = (this.map = generateMap(cfg, this.rng));
    const S = (this.size = map.size);
    this.terrain = map.terrain;
    this.block = new Uint8Array(S * S);
    this.occ = new Int32Array(S * S);
    for (let i = 0; i < S * S; i++) if (this.terrain[i] === T_DEEP) this.block[i] = 1;
    this.pf = new Pathfinder(S, this.block, this.terrain);
    this.bw = Math.ceil(S / BUCKET);
    this.buckets = [];
    for (let i = 0; i < this.bw * this.bw; i++) this.buckets.push([]);

    for (let i = 0; i < cfg.players.length; i++) {
      const ps = cfg.players[i];
      const civ = CIVS[ps.civ] ?? CIVS.britons;
      const res = { ...START_RES };
      if (civ.startResDelta) for (const k of Object.keys(civ.startResDelta) as Res[]) res[k] = Math.max(0, res[k] + (civ.startResDelta[k] ?? 0));
      const revealed = !!cfg.reveal && cfg.reveal.includes(i);
      const p: P = {
        id: i, civ: civ.id, kind: ps.kind, difficulty: ps.difficulty ?? 'normal', name: ps.name ?? civ.name, hue: ps.hue,
        res, pop: 0, popCap: 0, age: 1, techs: new Set(), fog: new Uint8Array(S * S).fill(revealed ? 2 : 0),
        stats: { unitsTrained: 0, unitsLost: 0, unitsKilled: 0, buildingsBuilt: 0, buildingsLost: 0, buildingsRazed: 0, gathered: { food: 0, wood: 0, gold: 0, stone: 0 }, techs: 0 },
        defeated: false, wonderLeft: -1, milestones: {},
        ust: {}, bst: {}, grate: {}, buildRate: 1,
        startX: map.starts[i]?.x ?? S / 2, startY: map.starts[i]?.y ?? S / 2,
        queued: new Set(), ua: new Map(), atkers: new Map(), waveUntil: -1, revealed,
      };
      this.players.push(p);
      this.recompute(p);
    }
    for (const s of map.spawns) {
      if (s.cls === 'resource') this.addResource(s.type, s.x, s.y);
      else if (s.owner < this.players.length) {
        if (s.cls === 'building') this.addBuilding(s.owner, s.type, s.x, s.y, true);
        else this.addUnit(s.owner, s.type, s.x, s.y);
      }
    }
    for (const p of this.players) this.recalcPop(p);
  }

  get time(): number {
    return this.tick / 20;
  }

  // ------------------------------------------------------------------ entities
  private mk(cls: EntClass, type: string, owner: number, x: number, y: number): E {
    const e: E = {
      id: this.nextId++, cls, type, owner, x, y, px: x, py: y, hp: 1, maxHp: 1, dead: false, deadAt: 0,
      dir: 0, anim: 'idle', animStart: this.tick, order: null, orders: [], carryRes: null, carryN: 0, variant: 0,
      lastProgressTick: this.tick, targetId: 0,
      size: 1, cx: Math.floor(x), cy: Math.floor(y), progress: 1, queue: [], rallyX: -1, rallyY: -1, rallyTarget: 0, lastHitTick: 0,
      amount: 0, resType: null,
      def: null, bdef: null, tags: B_TAGS, radius: 0.25, military: false, villager: false,
      st: 0, path: [], pi: 0, hasPath: false, pathPartial: false, goalKey: 0, pathTick: 0, pathFail: 0, blocked: 0,
      ax: x, ay: y, chX: 0, chY: 0, chId: 0, noDirectUntil: 0, mv: false, ghost: false,
      nextAtk: 0, tgt: 0, homeX: x, homeY: y, auto: false, ignoreId: 0, ignoreUntil: 0,
      gKind: '', dropId: 0, acc: 0, buildSite: 0,
      nBuilders: 0, farmer: 0, popWarned: false, blocks: false,
    };
    this.ents.set(e.id, e);
    return e;
  }

  addUnit(owner: number, type: string, x: number, y: number): E | null {
    const def = UNITS[type];
    const p = this.players[owner];
    if (!def || !p) return null;
    const S = this.size;
    x = Math.min(S - 0.01, Math.max(0.01, x));
    y = Math.min(S - 0.01, Math.max(0.01, y));
    if (this.block[(y | 0) * S + (x | 0)]) {
      const f = this.pf.nearestFree(x | 0, y | 0, 16);
      if (f < 0) return null;
      x = (f % S) + 0.5;
      y = ((f / S) | 0) + 0.5;
    }
    const e = this.mk('unit', type, owner, x, y);
    e.def = def;
    e.tags = def.tags;
    e.radius = def.radius;
    e.military = def.tags.includes('military');
    e.villager = def.tags.includes('villager');
    e.maxHp = e.hp = p.ust[type].hp;
    e.variant = e.villager ? this.rng.int(2) : 0;
    e.dir = owner === 0 ? 4 : 0;
    this.units.push(e);
    p.pop++;
    return e;
  }

  addBuilding(owner: number, type: string, cx: number, cy: number, finished: boolean): E | null {
    const def = BUILDINGS[type];
    const p = this.players[owner];
    if (!def || !p) return null;
    const e = this.mk('building', type, owner, cx + def.size / 2, cy + def.size / 2);
    e.bdef = def;
    e.tags = def.atk ? T_TAGS : B_TAGS;
    e.size = def.size;
    e.cx = cx;
    e.cy = cy;
    e.maxHp = Math.round(p.bst[type].hp);
    e.progress = finished ? 1 : 0;
    e.hp = finished ? e.maxHp : Math.max(1, Math.round(e.maxHp * 0.1));
    e.blocks = !def.walkable;
    this.buildings.push(e);
    this.setCells(e, true);
    return e;
  }

  addResource(type: string, cx: number, cy: number): E | null {
    const S = this.size;
    if (GATHER.amount[type] === undefined || cx < 0 || cy < 0 || cx >= S || cy >= S) return null;
    if (this.occ[cy * S + cx]) return null;
    const e = this.mk('resource', type, -1, cx + 0.5, cy + 0.5);
    e.cx = cx;
    e.cy = cy;
    e.amount = GATHER.amount[type];
    e.resType = GATHER.yields[type];
    e.hp = e.maxHp = 1;
    e.variant = this.rng.int(4);
    e.blocks = resourceBlocks(type);
    this.resources.push(e);
    this.setCells(e, true);
    return e;
  }

  setCells(e: E, on: boolean): void {
    const S = this.size;
    for (let y = e.cy; y < e.cy + e.size; y++) {
      for (let x = e.cx; x < e.cx + e.size; x++) {
        if (x < 0 || y < 0 || x >= S || y >= S) continue;
        const i = y * S + x;
        if (on) {
          this.occ[i] = e.id;
          if (e.blocks) this.block[i] = 1;
        } else if (this.occ[i] === e.id) {
          this.occ[i] = 0;
          this.block[i] = this.terrain[i] === T_DEEP ? 1 : 0;
        }
      }
    }
  }

  /** Remove a depleted resource node. */
  deplete(node: E): void {
    if (node.dead) return;
    node.dead = true;
    node.deadAt = this.tick;
    node.amount = 0;
    this.setCells(node, false);
    const i = this.resources.indexOf(node);
    if (i >= 0) this.resources.splice(i, 1);
    this.ents.delete(node.id);
    this.events.push({ t: 'depleted', x: node.x, y: node.y, type: node.type });
  }

  get(id: number): E | undefined {
    return this.ents.get(id) as E | undefined;
  }
  /** Live entity or undefined. */
  live(id: number): E | undefined {
    if (!id) return undefined;
    const e = this.ents.get(id) as E | undefined;
    return e && !e.dead ? e : undefined;
  }

  passable(cx: number, cy: number): boolean {
    const S = this.size;
    if (cx < 0 || cy < 0 || cx >= S || cy >= S) return false;
    return this.block[cy * S + cx] === 0;
  }

  canAfford(owner: number, cost: Cost): boolean {
    const p = this.players[owner];
    if (!p) return false;
    return p.res.food >= costOf(cost, 'food') && p.res.wood >= costOf(cost, 'wood') && p.res.gold >= costOf(cost, 'gold') && p.res.stone >= costOf(cost, 'stone');
  }
  pay(p: P, cost: Cost, sign: number): void {
    p.res.food -= sign * costOf(cost, 'food');
    p.res.wood -= sign * costOf(cost, 'wood');
    p.res.gold -= sign * costOf(cost, 'gold');
    p.res.stone -= sign * costOf(cost, 'stone');
  }
  /** Emits "Not enough X" and returns false if the player cannot pay. */
  checkPay(p: P, cost: Cost): boolean {
    for (const r of ['food', 'wood', 'gold', 'stone'] as Res[]) {
      if (p.res[r] < costOf(cost, r)) {
        this.events.push({ t: 'error', owner: p.id, msg: 'Not enough ' + r });
        return false;
      }
    }
    return true;
  }

  canPlace(owner: number, type: string, cx: number, cy: number): boolean {
    const def = BUILDINGS[type];
    const p = this.players[owner];
    if (!def || !p) return false;
    const S = this.size;
    if (cx < 0 || cy < 0 || cx + def.size > S || cy + def.size > S) return false;
    for (let y = cy; y < cy + def.size; y++) {
      for (let x = cx; x < cx + def.size; x++) {
        const i = y * S + x;
        const t = this.terrain[i];
        if (t !== T_MEADOW && t !== T_DIRT && t !== T_FOREST) return false;
        if (this.occ[i] !== 0) return false;
        if (!p.revealed && p.fog[i] === 0) return false;
      }
    }
    return true;
  }

  // ------------------------------------------------------------------ effective stats
  private mod(effs: TechEffect[], stat: TechEffect['stat'], base: number, tags: Tag[] | null, isBuilding: boolean): number {
    let add = 0, mul = 1;
    for (const e of effs) {
      if (e.stat !== stat) continue;
      if (e.tags) {
        if (!tags) continue;
        let ok = false;
        for (const t of e.tags) {
          if (t === '*') { if (!isBuilding) ok = true; } else if (tags.includes(t)) ok = true;
        }
        if (!ok) continue;
      }
      add += e.add ?? 0;
      mul *= e.mul ?? 1;
    }
    return (base + add) * mul;
  }

  recompute(p: P): void {
    const effs: TechEffect[] = [...CIVS[p.civ].effects];
    for (const t of p.techs) if (TECHS[t]) effs.push(...TECHS[t].effects);
    for (const id of Object.keys(UNITS)) {
      const d = UNITS[id];
      p.ust[id] = {
        hp: Math.round(this.mod(effs, 'hp', d.hp, d.tags, false)),
        atk: d.atk > 0 ? this.mod(effs, 'atk', d.atk, d.tags, false) : 0,
        range: d.range > 0 ? this.mod(effs, 'range', d.range, d.tags, false) : 0,
        armor: [this.mod(effs, 'armorMelee', d.armor[0], d.tags, false), this.mod(effs, 'armorPierce', d.armor[1], d.tags, false)],
        speed: this.mod(effs, 'speed', d.speed, d.tags, false),
        reload: d.reload,
        los: this.mod(effs, 'los', d.los, d.tags, false),
        trainTime: this.mod(effs, 'trainTime', d.time, d.tags, false),
        carry: Math.round(this.mod(effs, 'carry', GATHER.carry, d.tags, false)),
      };
    }
    for (const id of Object.keys(BUILDINGS)) {
      const d = BUILDINGS[id];
      const tags = d.atk ? T_TAGS : B_TAGS;
      p.bst[id] = {
        hp: this.mod(effs, 'hp', d.hp, tags, true),
        los: this.mod(effs, 'los', d.los, tags, true),
        range: d.range ? this.mod(effs, 'range', d.range, tags, true) : 0,
        atk: d.atk ? this.mod(effs, 'atk', d.atk, tags, true) : 0,
        armor: [this.mod(effs, 'armorMelee', d.armor[0], tags, true), this.mod(effs, 'armorPierce', d.armor[1], tags, true)],
      };
    }
    for (const k of Object.keys(GATHER.rate)) {
      let m = this.mod(effs, ('gather.' + GATHER.yields[k]) as TechEffect['stat'], 1, null, false);
      if (k === 'farm') m *= this.mod(effs, 'gather.farm', 1, null, false);
      // v0.2.0: Hard AI gathers 15% faster (an open handicap; its build order alone lost to the scripted bot)
      if (p.kind === 'ai' && p.difficulty === 'hard') m *= HARD_GATHER;
      p.grate[k] = GATHER.rate[k] * m;
    }
    p.buildRate = this.mod(effs, 'buildRate', 1, null, false);
    // apply hp changes to existing entities
    for (const u of this.units) {
      if (u.owner !== p.id) continue;
      const nh = p.ust[u.type].hp;
      if (nh !== u.maxHp) { u.hp = Math.max(1, u.hp + (nh - u.maxHp)); u.maxHp = nh; }
    }
    for (const b of this.buildings) {
      if (b.owner !== p.id) continue;
      const nh = Math.round(p.bst[b.type].hp);
      if (nh !== b.maxHp) { b.hp = Math.max(1, Math.round((b.hp * nh) / b.maxHp)); b.maxHp = nh; }
    }
  }

  recalcPop(p: P): void {
    let cap = 0;
    for (const b of this.buildings) if (b.owner === p.id && !b.dead && b.progress >= 1) cap += b.bdef!.pop ?? 0;
    p.popCap = Math.min(POP_CAP_MAX, cap);
  }

  // ------------------------------------------------------------------ geometry
  distRect(x: number, y: number, b: E): number {
    const dx = x < b.cx ? b.cx - x : x > b.cx + b.size ? x - b.cx - b.size : 0;
    const dy = y < b.cy ? b.cy - y : y > b.cy + b.size ? y - b.cy - b.size : 0;
    return Math.sqrt(dx * dx + dy * dy);
  }

  rebuildBuckets(): void {
    const buckets = this.buckets, bw = this.bw;
    for (let i = 0; i < buckets.length; i++) buckets[i].length = 0;
    const units = this.units;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      buckets[((u.y / BUCKET) | 0) * bw + ((u.x / BUCKET) | 0)].push(u);
    }
  }

  near(x: number, y: number, r: number, filter?: (e: Ent) => boolean): Ent[] {
    const out: Ent[] = [];
    const r2 = r * r;
    for (const u of this.units) {
      const dx = u.x - x, dy = u.y - y;
      if (dx * dx + dy * dy <= r2 && !u.dead && (!filter || filter(u))) out.push(u);
    }
    for (const b of this.buildings) {
      if (!b.dead && this.distRect(x, y, b) <= r && (!filter || filter(b))) out.push(b);
    }
    const S = this.size;
    const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(S - 1, Math.floor(x + r));
    const y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(S - 1, Math.floor(y + r));
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const id = this.occ[cy * S + cx];
        if (!id) continue;
        const e = this.ents.get(id) as E | undefined;
        if (!e || e.cls !== 'resource' || e.dead) continue;
        const dx = e.x - x, dy = e.y - y;
        if (dx * dx + dy * dy <= r2 && (!filter || filter(e))) out.push(e);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ damage / death
  calcDmg(atk: number, type: DamageType, bonus: Partial<Record<Tag, number>> | undefined, t: E): number {
    let b = 0;
    if (bonus) {
      const tags = t.tags;
      for (let i = 0; i < tags.length; i++) b += bonus[tags[i]] ?? 0;
    }
    let armor = 0;
    if (type !== 'siege') {
      const p = this.players[t.owner];
      if (p) {
        const a = t.cls === 'unit' ? p.ust[t.type].armor : p.bst[t.type].armor;
        armor = a[type === 'melee' ? 0 : 1];
      }
    }
    const d = atk + b - armor;
    return d < 1 ? 1 : d;
  }

  /** Apply damage. src = attacking entity (may be dead/undefined for late projectiles). */
  hit(t: E, dmg: number, srcOwner: number, src: E | undefined, melee: boolean): void {
    if (t.dead || t.cls === 'resource') return;
    const tick = this.tick;
    t.hp -= dmg;
    t.lastHitTick = tick;
    const isB = t.cls === 'building';
    this.events.push({ t: 'hit', x: t.x, y: t.y, melee, building: isB });
    const tp = this.players[t.owner];
    if (tp) {
      const area = ((t.y / 16) | 0) * 64 + ((t.x / 16) | 0);
      const last = tp.ua.get(area);
      if (last === undefined || tick - last >= 200) {
        tp.ua.set(area, tick);
        this.events.push({ t: 'underAttack', owner: t.owner, x: t.x, y: t.y, building: isB });
      }
    }
    const sp = this.players[srcOwner];
    if (sp && src && src.cls === 'unit' && src.military && tp) this.noteAttack(sp, tp, src);
    if (t.hp <= 0) {
      this.kill(t, srcOwner);
      return;
    }
    if (!isB && src && !src.dead && t.military && t.def!.atk > 0) {
      if (!t.order) {
        t.order = { type: 'attack', x: t.x, y: t.y, target: src.id };
        this.resetOrderState(t);
        t.auto = true;
        t.homeX = t.x;
        t.homeY = t.y;
      } else if (t.order.type === 'attackMove' && !t.tgt) {
        t.tgt = src.id;
        t.homeX = t.x;
        t.homeY = t.y;
      }
    }
  }

  private noteAttack(sp: P, tp: P, src: E): void {
    // inside the enemy's half (closer to their start than ours) or within 14 cells of an enemy town hall
    const de = (src.x - tp.startX) ** 2 + (src.y - tp.startY) ** 2;
    const dm = (src.x - sp.startX) ** 2 + (src.y - sp.startY) ** 2;
    if (!(de < dm || de < 196)) return;
    const tick = this.tick;
    sp.atkers.set(src.id, tick);
    if (sp.atkers.size < 4) return;
    let n = 0;
    for (const [id, tk] of sp.atkers) {
      if (tick - tk > 400) sp.atkers.delete(id);
      else n++;
    }
    if (n >= 4) {
      if (tick > sp.waveUntil) {
        sp.milestones.attackWaves = (sp.milestones.attackWaves ?? 0) + 1;
        if (sp.milestones.firstAttack === undefined) sp.milestones.firstAttack = this.time;
      }
      sp.waveUntil = tick + 1200;
    }
  }

  resetOrderState(u: E): void {
    u.st = 0;
    u.goalKey = 0;
    u.hasPath = false;
    u.path.length = 0;
    u.pi = 0;
    u.tgt = 0;
    u.chId = 0;
    u.targetId = 0;
    u.pathFail = 0;
    u.blocked = 0;
    u.auto = false;
    u.ax = u.x;
    u.ay = u.y;
    u.lastProgressTick = this.tick;
    const o = u.order;
    u.ghost = u.villager && !!o && (o.type === 'gather' || o.type === 'build' || o.type === 'dropoff');
  }

  kill(e: E, byOwner: number, countStats = true): void {
    if (e.dead) return;
    e.dead = true;
    e.deadAt = this.tick;
    e.hp = 0;
    e.anim = 'die';
    e.animStart = this.tick;
    e.order = null;
    e.orders.length = 0;
    e.targetId = 0;
    this.dying.push(e);
    const p = this.players[e.owner];
    const k = this.players[byOwner];
    if (countStats) {
      if (e.cls === 'unit') {
        if (p) p.stats.unitsLost++;
        if (k && k !== p) k.stats.unitsKilled++;
      } else {
        if (p) p.stats.buildingsLost++;
        if (k && k !== p) k.stats.buildingsRazed++;
      }
    }
    this.events.push({ t: 'died', x: e.x, y: e.y, id: e.id, owner: e.owner, cls: e.cls, type: e.type });
    if (!this.inStep) this.flushDeaths();
  }

  flushDeaths(): void {
    if (!this.dying.length) return;
    let buildingDied = false;
    for (const e of this.dying) {
      const p = this.players[e.owner];
      if (e.cls === 'unit') {
        const i = this.units.indexOf(e);
        if (i >= 0) this.units.splice(i, 1);
        if (p) p.pop--;
      } else {
        const i = this.buildings.indexOf(e);
        if (i >= 0) this.buildings.splice(i, 1);
        this.setCells(e, false);
        buildingDied = true;
        if (p) {
          for (const q of e.queue) if (q.kind === 'tech') p.queued.delete(q.id);
          e.queue.length = 0;
          this.recalcPop(p);
          if (e.type === 'wonder') {
            if (e.progress >= 1) p.wonderLeft = -1;
            this.events.push({ t: 'wonder', owner: p.id, phase: 'destroyed' });
          }
        }
      }
      this.corpses.push(e);
    }
    this.dying.length = 0;
    if (buildingDied) this.checkVictory();
  }

  checkVictory(): void {
    if (this.winner >= 0) return;
    for (const p of this.players) {
      if (p.defeated) continue;
      let has = false;
      for (const b of this.buildings) {
        if (b.owner === p.id && !b.dead && b.bdef!.production) { has = true; break; }
      }
      if (!has) p.defeated = true;
    }
    this.declare('conquest');
  }

  declare(reason: 'conquest' | 'wonder' | 'resign'): void {
    if (this.winner >= 0) return;
    const alive = this.players.filter((p) => !p.defeated);
    if (alive.length === 1 && this.players.length > 1) {
      this.winner = alive[0].id;
      this.events.push({ t: 'gameOver', winner: this.winner, reason });
    }
  }

  setAnim(u: E, a: Anim): void {
    if (u.anim !== a) {
      u.anim = a;
      u.animStart = this.tick;
    }
  }
}

export type { Order };
