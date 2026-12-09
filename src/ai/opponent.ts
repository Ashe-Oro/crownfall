// OWNER: ai
// The Merefold AI opponent. Plays through sim.cmd() only (no resource cheats) and reads enemy
// units/buildings only where its own fog says "visible" (plus a small memory of what it has seen).
// The same engine drives the scripted player bot (src/ai/bot.ts) with a different Profile.
import { BUILDINGS, MARKET, TECHS, UNITS, civHasUnit } from '../data/defs';
import { T_DIRT, TICK_HZ } from '../sim/types';
import type { Cost, Difficulty, Ent, PlayerState, Res, Sim } from '../sim/types';

// ---------------------------------------------------------------------------------------------
// Difficulty knobs — one table. Times are game-seconds.
// ---------------------------------------------------------------------------------------------
export interface Profile {
  name: string;
  /** Ticks between decision cycles (20 ticks = 1 s). Easy acts slowly. */
  think: number;
  /** Villager target per age (index = age-1). */
  villTarget: [number, number, number, number];
  /** Seconds between worker re-balances and the chance a due re-balance is actually carried out. */
  allocEvery: number;
  allocEff: number;
  /** Seconds an idle villager is left standing before being re-tasked (idle-time waste). */
  idleWaste: number;
  /** Earliest time to start saving for age 2 / 3 / 4 (Infinity = never). */
  ageClick: [number, number, number];
  /** Villagers required before saving for age 2 / 3 / 4 (ignored 90 s after ageClick). */
  ageVills: [number, number, number];
  barracksAt: number;
  firstAttack: number;
  waveInterval: number;
  /** First wave size, growth per wave, cap. */
  waveSize: number;
  waveGrowth: number;
  waveMax: number;
  /** Max soldiers (non-siege) per age. */
  maxArmy: [number, number, number, number];
  counters: boolean;
  ecoTechs: boolean;
  forgeTechs: boolean;
  siege: boolean;
  castle: boolean;
  market: boolean;
  /** Towers wanted in age 2 / age 3+. */
  towers: [number, number];
  /** Villagers fight back as a mob when the town hall is attacked. */
  mob: boolean;
  /** A wave retreats when it is outmatched and below this fraction of its launch strength. */
  retreatAt: number;
  /** Extra barracks / range / stable in age 3+. */
  extraProd: number;
  /** A maxed army may strike this fraction of firstAttack early. */
  strongEarly: number;
  /** Launch a wave only when home strength >= cautious x the enemy army seen recently (0 = attack on the timer regardless). */
  cautious: number;
  /** Rams wanted with a wave from age 3 (grows a little per wave). */
  rams: number;
  /** Eco first: range / stable / forge wait for the age-3 research (unless threatened). */
  lateMil: boolean;
  /** Decisive all-in pushes: reinforce continuously, rarely recall. */
  allIn: boolean;
  /** v0.3.0: below this fraction of the current wave size, soldiers are trained from raw stock (ignore escrow). */
  armyFloor: number;
  /** v0.4.0: raid squad size sent between waves at exposed camps/houses/villagers (0 = never). */
  raid: number;
}

export const PROFILES: Record<Difficulty, Profile> = {
  easy: {
    name: 'easy', raid: 0, armyFloor: 0.5, think: 40, villTarget: [10, 15, 20, 20], allocEvery: 14, allocEff: 0.5, idleWaste: 9,
    ageClick: [600, 1320, Infinity], ageVills: [10, 14, 99], barracksAt: 420,
    firstAttack: 960, waveInterval: 330, waveSize: 4, waveGrowth: 1, waveMax: 7, maxArmy: [3, 6, 9, 9],
    counters: false, ecoTechs: false, forgeTechs: false, siege: false, castle: false, market: false, towers: [0, 0],
    mob: false, retreatAt: 0.5, extraProd: 0, strongEarly: 1, cautious: 0, rams: 0, lateMil: false, allIn: false,
  },
  normal: {
    name: 'normal', raid: 4, armyFloor: 0.6, think: 10, villTarget: [20, 35, 46, 52], allocEvery: 5, allocEff: 0.9, idleWaste: 1.5,
    ageClick: [300, 480, 1080], ageVills: [15, 24, 34], barracksAt: 250,
    firstAttack: 520, waveInterval: 140, waveSize: 7, waveGrowth: 3, waveMax: 26, maxArmy: [6, 16, 30, 40],
    counters: true, ecoTechs: true, forgeTechs: true, siege: true, castle: true, market: true, towers: [1, 2],
    mob: true, retreatAt: 0.4, extraProd: 0, strongEarly: 0.85, cautious: 0, rams: 2, lateMil: false, allIn: false,
  },
  hard: {
    name: 'hard', raid: 5, armyFloor: 0, think: 6, villTarget: [22, 44, 60, 66], allocEvery: 3, allocEff: 1, idleWaste: 0,
    ageClick: [240, 600, 1260], ageVills: [16, 32, 44], barracksAt: 230,
    firstAttack: 690, waveInterval: 140, waveSize: 12, waveGrowth: 5, waveMax: 40, maxArmy: [4, 20, 44, 56],
    counters: true, ecoTechs: true, forgeTechs: true, siege: true, castle: false, market: false, towers: [1, 1],
    mob: true, retreatAt: 0.25, extraProd: 1, strongEarly: 0.9, cautious: 0, rams: 4, lateMil: false, allIn: true,
  },
};

// ---------------------------------------------------------------------------------------------
type Vec = { x: number; y: number };
interface Node { e: Ent; dh: number; dd: number }
interface MemB { id: number; type: string; x: number; y: number; size: number }
interface Want { key: string; cost: Cost; hard: boolean; run: () => boolean }
type Mode = 'idle' | 'muster' | 'attack' | 'retreat';
type UCls = 'vill' | 'scout' | 'inf' | 'spear' | 'archer' | 'cav' | 'eagle' | 'siege' | 'monk';

const RESL: Res[] = ['food', 'wood', 'gold', 'stone'];
const PROD_TYPES = ['barracks', 'range', 'stable', 'special', 'castle'];
const ZERO = (): Record<Res, number> => ({ food: 0, wood: 0, gold: 0, stone: 0 });
const hyp = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);

const UCLS: Record<string, UCls> = {};
for (const id of Object.keys(UNITS)) {
  const t = UNITS[id].tags;
  UCLS[id] = t.includes('villager') ? 'vill' : t.includes('scout') ? 'scout' : t.includes('siege') ? 'siege'
    : t.includes('monk') ? 'monk' : t.includes('cavalry') ? 'cav' : t.includes('eagle') ? 'eagle'
    : t.includes('archer') ? 'archer' : t.includes('spear') ? 'spear' : 'inf';
}
const USTR: Record<string, number> = {};
for (const id of Object.keys(UNITS)) {
  const d = UNITS[id];
  USTR[id] = UCLS[id] === 'siege' ? 5 : UCLS[id] === 'vill' ? 3 : UCLS[id] === 'monk' ? 2 : Math.sqrt(d.hp * Math.max(1, d.atk));
}
const isRamLike = (type: string) => (UNITS[type]?.bonus?.building ?? 0) >= 40;

export interface BrainInfo { mode: string; wave: number; army: number; alloc: Record<Res, number>; cur: Record<Res, number>; want: string; tgt: string }

export class Opponent {
  private readonly sim: Sim;
  private readonly me: number;
  private readonly P: Profile;
  private readonly p: PlayerState;
  private readonly foe: number;
  private readonly S: number;
  private home: Vec;
  private foeHome: Vec;
  private dirE: Vec;
  private homePt: Vec;
  private musterPt: Vec;
  private seed: number;
  private off: number;

  // census
  private vills: Ent[] = [];
  private idle: Ent[] = [];
  private army: Ent[] = [];
  private scouts: Ent[] = [];
  private bld: Record<string, Ent[]> = {};
  private done: Record<string, number> = {};
  private queued: Record<string, number> = {};
  private queuedTechs = new Set<string>();
  private cur = ZERO();
  private nodeLoad = new Map<number, number>();
  private farmer = new Map<number, number>();
  private builders = new Map<number, number>();
  private nBuilders = 0;
  private visEnemy: Ent[] = [];
  private memB = new Map<number, MemB>();
  private memU = new Map<number, { c: UCls; t: number; s: number }>();

  // map knowledge
  private reach: Uint8Array;
  private reachAt = -1e9;
  private nodes: Record<Res, Node[]> = { food: [], wood: [], gold: [], stone: [] };
  private nodesAt = -1e9;
  private badSites = new Map<string, number>();

  // economy
  private des = ZERO();
  private share: Record<Res, number> = { food: 0.6, wood: 0.4, gold: 0, stone: 0 };
  private allocAt = 0;
  private idleSince = new Map<number, number>();
  private fleeUntil = new Map<number, number>();
  private budget = ZERO();
  private wants: Want[] = [];
  private topWant = '';
  private blockedSince = 0;
  private blockedKey = '';
  private tradeAt = 0;
  private emergency = false;

  // military
  private mode: Mode = 'idle';
  private modeSince = 0;
  private wave = new Set<number>();
  // v0.4.0 raid squad (between waves): fast units that hit exposed camps / houses and their workers
  private raid = new Set<number>();
  private raidAt = 0;
  private raidSince = 0;
  private raidTgt = 0;
  private raidHome = false;
  private waveNo = 0;
  private waveStr0 = 0;
  private nextAttackAt: number;
  private target: MemB | null = null;
  private targetPt: Vec | null = null;
  private orderedKey = '';
  private sweep: Vec[] = [];
  private threat: Ent[] = [];
  private threatStr = 0;
  private threatPt: Vec | null = null;
  private defendKey = '';
  private scoutAt = 0;
  private scoutPhase = 0;
  private scoutGoal: Vec | null = null;
  private scoutGoalAt = 0;

  constructor(sim: Sim, me: number, profile: Profile) {
    this.sim = sim;
    this.me = me;
    this.P = profile;
    this.p = sim.players[me];
    this.foe = sim.players.findIndex((q, i) => i !== me);
    this.S = sim.size;
    const S = this.S;
    const th = sim.buildings.find((b) => b.owner === me && b.type === 'town');
    const any = th ?? sim.buildings.find((b) => b.owner === me) ?? sim.units.find((u) => u.owner === me);
    this.home = any ? { x: any.x, y: any.y } : { x: S / 2, y: S / 2 };
    this.foeHome = { x: S - this.home.x, y: S - this.home.y }; // map is point-symmetric
    const dl = hyp(this.home.x, this.home.y, this.foeHome.x, this.foeHome.y) || 1;
    this.dirE = { x: (this.foeHome.x - this.home.x) / dl, y: (this.foeHome.y - this.home.y) / dl };
    this.reach = new Uint8Array(S * S);
    this.homePt = this.home;
    this.musterPt = this.home;
    this.seed = ((sim.cfg.seed >>> 0) * 2654435761 + me * 97 + 13) >>> 0;
    this.off = me * 3;
    this.nextAttackAt = profile.firstAttack;
  }

  private rnd(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  info(): BrainInfo {
    return { mode: this.mode, wave: this.waveNo, army: this.army.length, alloc: { ...this.des }, cur: { ...this.cur }, want: this.topWant, tgt: this.target ? this.target.type : this.orderedKey };
  }

  // ------------------------------------------------------------------------------------------
  // main entry: called once per sim tick; work is staggered over the decision cycle
  // ------------------------------------------------------------------------------------------
  update(): void {
    const sim = this.sim;
    if (sim.winner >= 0 || this.p.defeated) return;
    const think = this.P.think;
    const slot = (sim.tick + this.off) % think;
    if (slot === 0) {
      this.census();
      this.defence();
    } else if (slot === 1) {
      const t = sim.time;
      if (t - this.reachAt > 12) this.refreshReach();
      else if (t - this.nodesAt > 5) this.refreshNodes();
      else if (t - this.allocAt >= this.P.allocEvery) { this.allocAt = t; this.rebalance(); }
    } else if (slot === 2) this.economy();
    else if (slot === 3) this.plan();
    else if (slot === 4) this.production();
    else if (slot === 5) { this.armyTick(); this.scoutTick(); }
  }

  // ------------------------------------------------------------------------------------------
  // census + memory (fog-respecting)
  // ------------------------------------------------------------------------------------------
  private census(): void {
    const sim = this.sim, me = this.me, fog = this.p.fog, S = this.S, now = sim.time;
    this.vills.length = 0; this.idle.length = 0; this.army.length = 0; this.scouts.length = 0; this.visEnemy.length = 0;
    this.bld = {}; this.done = {}; this.queued = {};
    this.queuedTechs.clear(); this.nodeLoad.clear(); this.farmer.clear(); this.builders.clear();
    this.nBuilders = 0;
    const cur = (this.cur = ZERO());
    for (const b of sim.buildings) {
      if (b.dead) continue;
      if (b.owner === me) {
        (this.bld[b.type] ??= []).push(b);
        if (b.progress >= 1) this.done[b.type] = (this.done[b.type] ?? 0) + 1;
        for (const q of b.queue) {
          if (q.kind === 'unit') this.queued[q.id] = (this.queued[q.id] ?? 0) + 1;
          else this.queuedTechs.add(q.id);
        }
      } else if (b.owner >= 0 && fog[(b.y | 0) * S + (b.x | 0)] === 2 && !this.memB.has(b.id)) {
        this.memB.set(b.id, { id: b.id, type: b.type, x: b.x, y: b.y, size: b.size });
      }
    }
    for (const u of sim.units) {
      if (u.dead) continue;
      if (u.owner === me) {
        const c = UCLS[u.type];
        if (c === 'vill') {
          this.vills.push(u);
          const o = u.order;
          if (!o) { this.idle.push(u); continue; }
          if (o.type === 'gather') {
            const t = sim.get(o.target);
            if (t && t.cls === 'building') { cur.food++; this.farmer.set(t.id, u.id); }
            else if (t && t.resType) { cur[t.resType]++; this.nodeLoad.set(t.id, (this.nodeLoad.get(t.id) ?? 0) + 1); }
            else if (u.carryRes) cur[u.carryRes]++;
          } else if (o.type === 'build') {
            this.nBuilders++;
            this.builders.set(o.target, (this.builders.get(o.target) ?? 0) + 1);
            const t = sim.get(o.target);
            if (t && t.type === 'farm') this.farmer.set(t.id, u.id);
          } else if (o.type === 'dropoff' && u.carryRes) cur[u.carryRes]++;
        } else if (c === 'scout') this.scouts.push(u);
        else if (c !== 'monk') this.army.push(u);
      } else if (u.owner >= 0 && fog[(u.y | 0) * S + (u.x | 0)] === 2) {
        this.visEnemy.push(u);
        const c = UCLS[u.type];
        if (c !== 'vill' && c !== 'scout' && c !== 'monk') this.memU.set(u.id, { c, t: now, s: USTR[u.type] });
      }
    }
    // forget remembered buildings whose site we can see is empty; forget stale army sightings
    for (const m of this.memB.values()) {
      if (fog[(m.y | 0) * S + (m.x | 0)] !== 2) continue;
      const e = sim.get(m.id);
      if (!e || e.dead) this.memB.delete(m.id);
    }
    if (this.memU.size > 0) {
      for (const [id, m] of this.memU) {
        if (now - m.t > 300) { this.memU.delete(id); continue; }
        if (now - m.t < 3) { const e = sim.get(id); if (!e || e.dead) this.memU.delete(id); } // died in our sight
      }
    }
    for (const id of this.wave) {
      const e = sim.get(id);
      if (!e || e.dead) this.wave.delete(id);
    }
    for (const id of this.raid) {
      const e = sim.get(id);
      if (!e || e.dead) this.raid.delete(id);
    }
  }

  private count(type: string): number { return this.bld[type]?.length ?? 0; }
  private finished(type: string): Ent | undefined { return this.bld[type]?.find((b) => b.progress >= 1); }

  // ------------------------------------------------------------------------------------------
  // map knowledge: reachability flood + known resource nodes
  // ------------------------------------------------------------------------------------------
  private refreshReach(): void {
    const sim = this.sim, S = this.S, reach = this.reach;
    this.reachAt = sim.time;
    reach.fill(0);
    const q: number[] = [];
    const hx = this.home.x | 0, hy = this.home.y | 0;
    for (let r = 0; r <= 6 && !q.length; r++) {
      for (let dy = -r; dy <= r && !q.length; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (sim.passable(hx + dx, hy + dy)) { q.push((hy + dy) * S + hx + dx); break; }
      }
    }
    if (q.length) reach[q[0]] = 1;
    for (let h = 0; h < q.length; h++) {
      const c = q[h], x = c % S, y = (c / S) | 0;
      if (x + 1 < S && !reach[c + 1] && sim.passable(x + 1, y)) { reach[c + 1] = 1; q.push(c + 1); }
      if (x > 0 && !reach[c - 1] && sim.passable(x - 1, y)) { reach[c - 1] = 1; q.push(c - 1); }
      if (y + 1 < S && !reach[c + S] && sim.passable(x, y + 1)) { reach[c + S] = 1; q.push(c + S); }
      if (y > 0 && !reach[c - S] && sim.passable(x, y - 1)) { reach[c - S] = 1; q.push(c - S); }
    }
    this.homePt = this.nearReach(this.home.x + this.dirE.x * 6.5, this.home.y + this.dirE.y * 6.5);
    const mx = this.home.x + (S / 2 - this.home.x) * 0.62, my = this.home.y + (S / 2 - this.home.y) * 0.62;
    this.musterPt = this.nearReach(mx, my);
  }

  private isReach(cx: number, cy: number): boolean {
    const S = this.S;
    return cx >= 0 && cy >= 0 && cx < S && cy < S && this.reach[cy * S + cx] === 1;
  }

  /** Centre of the reachable cell nearest to (x,y). */
  private nearReach(x: number, y: number): Vec {
    const cx = Math.min(this.S - 1, Math.max(0, x | 0)), cy = Math.min(this.S - 1, Math.max(0, y | 0));
    for (let r = 0; r <= 10; r++) {
      let best: Vec | null = null, bd = 1e9;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (!this.isReach(cx + dx, cy + dy)) continue;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = { x: cx + dx + 0.5, y: cy + dy + 0.5 }; }
      }
      if (best) return best;
    }
    return { x: this.home.x, y: this.home.y };
  }

  private distRect(x: number, y: number, b: Ent): number {
    const dx = x < b.cx ? b.cx - x : x > b.cx + b.size ? x - b.cx - b.size : 0;
    const dy = y < b.cy ? b.cy - y : y > b.cy + b.size ? y - b.cy - b.size : 0;
    return Math.sqrt(dx * dx + dy * dy);
  }

  private drops(res: Res): Ent[] {
    const out: Ent[] = [];
    for (const type of ['town', res === 'food' ? 'mill' : res === 'wood' ? 'lumbercamp' : 'minecamp']) {
      const l = this.bld[type];
      if (l) for (const b of l) out.push(b);
    }
    return out;
  }

  private refreshNodes(): void {
    const sim = this.sim, S = this.S, fog = this.p.fog, home = this.home, fh = this.foeHome;
    this.nodesAt = sim.time;
    const nodes: Record<Res, Node[]> = { food: [], wood: [], gold: [], stone: [] };
    this.nodes = nodes;
    const drops: Record<Res, Ent[]> = { food: this.drops('food'), wood: this.drops('wood'), gold: this.drops('gold'), stone: this.drops('stone') };
    for (const e of sim.resources) {
      const res = e.resType;
      if (!res || e.dead || e.amount <= 0) continue;
      const dx = e.x - home.x, dy = e.y - home.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > (res === 'wood' ? 484 : 900)) continue;
      if (d2 > (e.x - fh.x) * (e.x - fh.x) + (e.y - fh.y) * (e.y - fh.y)) continue; // stay on our side
      const cx = e.cx, cy = e.cy;
      if (fog[cy * S + cx] === 0) continue;
      if (!(this.isReach(cx, cy) || this.isReach(cx + 1, cy) || this.isReach(cx - 1, cy) || this.isReach(cx, cy + 1) || this.isReach(cx, cy - 1))) continue;
      let dd = 99;
      for (const b of drops[res]) {
        const d = this.distRect(e.x, e.y, b);
        if (d < dd) dd = d;
      }
      nodes[res].push({ e, dh: Math.sqrt(d2), dd });
    }
  }

  // ------------------------------------------------------------------------------------------
  // worker assignment
  // ------------------------------------------------------------------------------------------
  private nodeCap(type: string): number {
    return type === 'gold' || type === 'stone' ? 3 : type === 'fish' ? 3 : 2;
  }

  private unsafe(x: number, y: number): boolean {
    for (const t of this.threat) if (hyp(t.x, t.y, x, y) < 7) return true;
    return false;
  }

  private pickNode(v: Ent, res: Res, maxDD: number): Node | null {
    let best: Node | null = null, bs = 1e9;
    const danger = this.threat.length > 0;
    for (const n of this.nodes[res]) {
      const e = n.e;
      if (e.dead || e.amount <= 0 || n.dd > maxDD) continue;
      const load = this.nodeLoad.get(e.id) ?? 0;
      if (load >= this.nodeCap(e.type)) continue;
      if (danger && this.unsafe(e.x, e.y)) continue;
      const s = n.dd * 2 + hyp(v.x, v.y, e.x, e.y) * 0.3 + load * 0.6;
      if (s < bs) { bs = s; best = n; }
    }
    return best;
  }

  private gather(v: Ent, e: Ent): void {
    this.sim.cmd(this.me, { c: 'gather', ids: [v.id], target: e.id });
    this.nodeLoad.set(e.id, (this.nodeLoad.get(e.id) ?? 0) + 1);
  }

  private assign(v: Ent, res: Res): boolean {
    if (res === 'food') return this.assignFood(v);
    const n = this.pickNode(v, res, 99);
    if (!n) return false;
    this.gather(v, n.e);
    this.cur[res]++;
    return true;
  }

  private assignFood(v: Ent): boolean {
    const sim = this.sim;
    let n = this.pickNode(v, 'food', 6.5);
    if (n) { this.gather(v, n.e); this.cur.food++; return true; }
    const farms = this.bld.farm ?? [];
    let free: Ent | null = null, bd = 1e9;
    for (const f of farms) {
      if (this.farmer.has(f.id)) continue;
      const d = hyp(f.x, f.y, v.x, v.y);
      if (d < bd) { bd = d; free = f; }
    }
    if (free) {
      sim.cmd(this.me, { c: 'gather', ids: [v.id], target: free.id });
      this.farmer.set(free.id, v.id);
      this.cur.food++;
      return true;
    }
    // deer / further berries before paying for fields (a granary follows the gatherers)
    if (this.count('mill') < 3) {
      n = this.pickNode(v, 'food', 11);
      if (n && n.e.type !== 'fish') { this.gather(v, n.e); this.cur.food++; return true; }
    }
    if (this.p.res.wood >= BUILDINGS.farm.cost.wood! + (this.p.popCap - this.p.pop < 3 ? 30 : 0) && farms.length < 60) {
      const site = this.farmSite();
      if (site) {
        sim.cmd(this.me, { c: 'build', ids: [v.id], type: 'farm', cx: site.x, cy: site.y });
        this.cur.food++;
        this.reserveCells('farm', site.x, site.y);
        return true;
      }
    }
    n = this.pickNode(v, 'food', 16);
    if (n) { this.gather(v, n.e); this.cur.food++; return true; }
    return false;
  }

  private foodSpotFree(): boolean {
    for (const f of this.bld.farm ?? []) if (!this.farmer.has(f.id)) return true;
    const far = this.count('mill') < 3;
    for (const n of this.nodes.food) {
      const e = n.e;
      if (e.dead || e.amount <= 0) continue;
      if (n.dd > 6.5 && !(far && n.dd <= 11 && e.type !== 'fish')) continue;
      if ((this.nodeLoad.get(e.id) ?? 0) < this.nodeCap(e.type)) return true;
    }
    return false;
  }

  /** Move a villager from the most over-staffed resource (or an idle one) onto a new field. */
  private buildFarmWithSurplus(fromForagers: boolean): boolean {
    const site = this.farmSite();
    if (!site) return false;
    let pick: Ent | null = null, ps = -1e9;
    for (const v of this.vills) {
      if (v.dead || this.fleeUntil.has(v.id)) continue;
      const o = v.order;
      let s: number;
      if (!o) s = 100;
      else if (o.type === 'gather') {
        const t = this.sim.get(o.target);
        if (!t || t.cls === 'building' || !t.resType) continue;
        if (t.resType === 'food') {
          if (!fromForagers) continue;
          s = 50 - t.amount * 0.05;
        } else if (fromForagers) continue;
        else s = this.cur[t.resType] - this.des[t.resType];
      } else continue;
      s -= v.carryN * 0.05 + hyp(v.x, v.y, site.x, site.y) * 0.02;
      if (s > ps) { ps = s; pick = v; }
    }
    if (!pick) return false;
    this.sim.cmd(this.me, { c: 'build', ids: [pick.id], type: 'farm', cx: site.x, cy: site.y });
    if (!fromForagers) this.cur.food++;
    this.farmer.set(-(this.sim.tick), pick.id);
    this.reserveCells('farm', site.x, site.y);
    this.pendingType = 'farm';
    this.pendingAt = this.sim.time - 1;
    return true;
  }

  /** Cells claimed this cycle by a build command (the census has not seen the foundation yet). */
  private claimed: number[] = [];
  private reserveCells(type: string, cx: number, cy: number): void {
    const s = BUILDINGS[type].size;
    this.claimed.push(cx, cy, s);
  }
  private isClaimed(cx: number, cy: number, s: number): boolean {
    const c = this.claimed;
    for (let i = 0; i < c.length; i += 3) {
      if (cx < c[i] + c[i + 2] + 1 && cx + s + 1 > c[i] && cy < c[i + 1] + c[i + 2] + 1 && cy + s + 1 > c[i + 1]) return true;
    }
    return false;
  }

  private farmSite(): Vec | null {
    const sim = this.sim, S = this.S, terrain = sim.terrain;
    let best: Vec | null = null, bs = 1e9;
    const hubs = [...(this.bld.mill ?? []), ...(this.bld.town ?? [])].filter((b) => b.progress >= 1);
    for (const hub of hubs) {
      if (this.threat.length && this.unsafe(hub.x, hub.y)) continue;
      const isMill = hub.type === 'mill';
      const R = 5;
      for (let cy = hub.cy - R - 2; cy <= hub.cy + hub.size + R; cy++) {
        for (let cx = hub.cx - R - 2; cx <= hub.cx + hub.size + R; cx++) {
          const d = this.distRect(cx + 1, cy + 1, hub);
          if (d > R) continue;
          // keep the town hall's ford-side approach and the dirt road free
          if (cx < 0 || cy < 0 || cx + 2 > S || cy + 2 > S) continue;
          if (terrain[cy * S + cx] === T_DIRT || terrain[cy * S + cx + 1] === T_DIRT || terrain[(cy + 1) * S + cx] === T_DIRT || terrain[(cy + 1) * S + cx + 1] === T_DIRT) continue;
          const s = d + (isMill ? 0 : 0.8) + hyp(cx + 1, cy + 1, this.home.x, this.home.y) * 0.05;
          if (s >= bs) continue;
          if (!sim.canPlace(this.me, 'farm', cx, cy)) continue;
          if (!this.isReach(cx, cy) && !this.isReach(cx + 1, cy + 1)) continue;
          if (this.isClaimed(cx, cy, 2) && this.claimedOverlap(cx, cy, 2)) continue;
          bs = s; best = { x: cx, y: cy };
        }
      }
    }
    return best;
  }
  private claimedOverlap(cx: number, cy: number, s: number): boolean {
    const c = this.claimed;
    for (let i = 0; i < c.length; i += 3) {
      if (cx < c[i] + c[i + 2] && cx + s > c[i] && cy < c[i + 1] + c[i + 2] && cy + s > c[i + 1]) return true;
    }
    return false;
  }

  /** Desired worker split from what the plan needs next. */
  private computeDesired(): void {
    const P = this.P, p = this.p, age = p.age;
    const spend = ZERO();
    const H = 110;
    if (this.vills.length < P.villTarget[age - 1]) spend.food += (50 * H) / 20;
    for (const w of this.wants) {
      const k = w.hard ? 1 : 0.6;
      for (const r of RESL) spend[r] += (w.cost[r] ?? 0) * k;
    }
    // military flow
    const soldiers = this.soldierCount();
    if (soldiers < this.armyCap()) {
      const mix = this.desiredMix();
      let tw = 0;
      const avg = ZERO();
      for (const id of Object.keys(mix)) {
        tw += mix[id];
        for (const r of RESL) avg[r] += (UNITS[id].cost[r] ?? 0) * mix[id];
      }
      let nb = 0;
      for (const t of PROD_TYPES) nb += this.done[t] ?? 0;
      if (tw > 0 && nb > 0) for (const r of RESL) spend[r] += (avg[r] / tw) * nb * (H / 22);
    }
    spend.wood += 45 + 25 * age; // houses, farms (v0.2.0: was a flat 45; AIs ran dry of wood in age 2)
    // look ahead: the next age's buildings and price, fields once the wild food runs out
    const nowT = this.sim.time;
    if (age === 1 && this.queuedTechs.has('age2')) spend.wood += 340;
    if (age < 4 && nowT >= P.ageClick[age - 1] - 100 && nowT < P.ageClick[age - 1]) {
      const c = TECHS['age' + (age + 1)].cost;
      for (const r of RESL) spend[r] += (c[r] ?? 0) * 0.6;
    }
    let wild = 0;
    for (const n of this.nodes.food) if (n.dd <= 6.5 && !n.e.dead) wild += n.e.amount;
    const fw = Math.max(this.cur.food, this.des.food);
    if (wild < fw * 60) spend.wood += 60 * Math.min(8, Math.max(0, fw - (this.bld.farm?.length ?? 0)));
    const N = this.vills.length - this.nBuilders;
    const perVill = 0.29 * H; // what one villager brings in over the horizon
    const base: Record<Res, number> = age === 1 ? { food: 0.56, wood: 0.38, gold: 0.06, stone: 0 }
      : age === 2 ? { food: 0.42, wood: 0.34, gold: 0.2, stone: 0.04 } : { food: 0.38, wood: 0.3, gold: 0.25, stone: 0.07 };
    const w = ZERO();
    let sumW = 0, sumB = 0;
    for (const r of RESL) {
      const avail = this.nodes[r].length > 0 || (r === 'food' && ((this.bld.farm?.length ?? 0) > 0 || p.res.wood >= 60));
      if (!avail) { base[r] = 0; continue; }
      w[r] = Math.max(0, spend[r] - p.res[r]) / perVill;
      // a stockpile that already covers the plan does not need more hands
      if (p.res[r] >= spend[r] + 150) base[r] *= 0.2;
      sumW += w[r];
      sumB += base[r];
    }
    const sh = ZERO();
    let st = 0;
    for (const r of RESL) {
      if (sumW >= N * 0.85) sh[r] = (0.88 * w[r]) / sumW + (sumB > 0 ? (0.12 * base[r]) / sumB : 0);
      else sh[r] = w[r] / Math.max(1, N) + (sumB > 0 ? ((1 - sumW / Math.max(1, N)) * base[r]) / sumB : 0);
      st += sh[r];
    }
    if (st <= 0) { sh.food = 1; st = 1; }
    for (const r of RESL) this.share[r] = this.share[r] * 0.45 + (sh[r] / st) * 0.55;
    // integer split (largest remainder)
    let sum = 0;
    for (const r of RESL) sum += this.share[r];
    const des = ZERO();
    let used = 0;
    const rem: [Res, number][] = [];
    for (const r of RESL) {
      const x = (this.share[r] / sum) * N;
      des[r] = Math.floor(x);
      used += des[r];
      rem.push([r, x - des[r]]);
    }
    rem.sort((a, b) => b[1] - a[1]);
    for (let i = 0; used < N; i = (i + 1) % 4) { des[rem[i][0]]++; used++; }
    // something we are short of always gets at least one pair of hands
    for (const r of RESL) {
      if (w[r] > 0.05 && des[r] === 0 && N >= 8) {
        let big: Res = 'food';
        for (const q of RESL) if (des[q] > des[big]) big = q;
        des[big]--; des[r]++;
      }
    }
    this.des = des;
  }

  private rebalance(): void {
    if (!this.vills.length) return;
    this.computeDesired();
    if (this.rnd() > this.P.allocEff) return;
    const des = this.des, cur = this.cur;
    for (let moves = 0; moves < 3; moves++) {
      let from: Res | null = null, to: Res | null = null, sv = 0, dv = 0;
      for (const r of RESL) {
        const d = cur[r] - des[r];
        if (d > sv) { sv = d; from = r; }
        if (-d > dv) { dv = -d; to = r; }
      }
      if (!from || !to || sv < 1 || dv < 1) return;
      if (sv + dv < 3 && this.vills.length > 8) return;
      // move the villager carrying least (never farmers first: fields cost wood)
      let pick: Ent | null = null, ps = 1e9;
      for (const v of this.vills) {
        const o = v.order;
        if (!o || o.type !== 'gather') continue;
        const t = this.sim.get(o.target);
        if (!t) continue;
        const res: Res | null = t.cls === 'building' ? 'food' : t.resType;
        if (res !== from) continue;
        const s = v.carryN + (t.cls === 'building' ? 30 : 0);
        if (s < ps) { ps = s; pick = v; }
      }
      if (!pick) return;
      const before = cur[to];
      if (!this.assign(pick, to)) return;
      if (cur[to] > before) cur[from]--;
    }
  }

  // ------------------------------------------------------------------------------------------
  // economy cycle: idle villagers, villager production, untended foundations, repairs
  // ------------------------------------------------------------------------------------------
  private economy(): void {
    const sim = this.sim, me = this.me, P = this.P, p = this.p, now = sim.time;
    this.claimed.length = 0;
    if (this.reachAt < 0) { this.refreshReach(); this.refreshNodes(); this.computeDesired(); }

    // untended foundations / damaged buildings (repair when no threat around)
    if (this.vills.length) {
      for (const type of Object.keys(this.bld)) {
        for (const b of this.bld[type]) {
          const building = b.progress < 1;
          if (!building && !(b.hp < b.maxHp * 0.7 && now - b.lastHitTick / TICK_HZ > 12 && P.think <= 10)) continue;
          if (this.builders.get(b.id)) continue;
          if (this.threat.length && this.unsafe(b.x, b.y)) continue;
          const v = this.nearestVill(b.x, b.y, true);
          if (v) {
            sim.cmd(me, { c: 'repair', ids: [v.id], target: b.id });
            this.builders.set(b.id, 1);
          }
        }
      }
    }

    // idle villagers
    for (const v of this.idle) {
      if (v.dead || v.order) continue;
      const fu = this.fleeUntil.get(v.id);
      if (fu !== undefined) { if (now < fu) continue; this.fleeUntil.delete(v.id); }
      if (P.idleWaste > 0) {
        const since = this.idleSince.get(v.id);
        if (since === undefined) { this.idleSince.set(v.id, now); continue; }
        if (now - since < P.idleWaste) continue;
        this.idleSince.delete(v.id);
      }
      if (v.carryN > 0 && v.carryRes) { /* cargo is delivered by the gather cycle below */ }
      const order = RESL.slice().sort((a, b) => (this.des[b] - this.cur[b]) - (this.des[a] - this.cur[a]));
      for (const r of order) if (this.assign(v, r)) break;
    }

    // villagers
    const th = this.finished('town');
    if (th) {
      const want = P.villTarget[p.age - 1];
      const have = this.vills.length + (this.queued.villager ?? 0);
      const ageQueued = th.queue.some((q) => q.kind === 'tech');
      if (have < want && th.queue.length < 1 && !ageQueued && p.pop + (this.queued.villager ?? 0) < p.popCap) {
        // while still below the villager count the next age needs, villagers outrank the age-up savings
        // v0.3.0: also when the villager count fell well below target (raids): retrain before banking for the age
        const pri = (p.age <= 3 && this.vills.length < P.ageVills[p.age - 1]) || this.vills.length < want - 1;
        const food = pri || this.emergency ? p.res.food : this.budget.food;
        if (food >= 50 && p.res.food >= 50) {
          sim.cmd(me, { c: 'train', building: th.id, unit: 'villager' });
          this.budget.food -= 50;
        }
      }
    }
  }

  private nearestVill(x: number, y: number, notBuilder: boolean): Ent | null {
    let best: Ent | null = null, bd = 1e9;
    for (const v of this.vills) {
      if (v.dead) continue;
      const o = v.order;
      if (notBuilder && o && o.type === 'build') continue;
      if (this.fleeUntil.has(v.id)) continue;
      let d = hyp(v.x, v.y, x, y) + v.carryN * 0.15;
      if (!o) d -= 4;
      else if (o.type === 'gather') {
        const t = this.sim.get(o.target);
        if (t && t.cls === 'building') d += 6; // leave farmers on their fields
      }
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  // ------------------------------------------------------------------------------------------
  // building placement
  // ------------------------------------------------------------------------------------------
  private findSite(type: string, ox: number, oy: number, rMin: number, rMax: number, score: (x: number, y: number, d: number) => number, margin: number): Vec | null {
    const sim = this.sim, S = this.S, terrain = sim.terrain, me = this.me, now = sim.time;
    const size = BUILDINGS[type].size;
    let best: Vec | null = null, bs = 1e9;
    const x0 = Math.max(1, Math.floor(ox - rMax - size)), x1 = Math.min(S - size - 1, Math.ceil(ox + rMax));
    const y0 = Math.max(1, Math.floor(oy - rMax - size)), y1 = Math.min(S - size - 1, Math.ceil(oy + rMax));
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const mx = cx + size / 2, my = cy + size / 2;
        const d = hyp(mx, my, ox, oy);
        if (d < rMin || d > rMax) continue;
        const s = score(mx, my, d);
        if (s >= bs) continue;
        if (margin > 0) {
          let dirt = false;
          for (let y = cy; y < cy + size && !dirt; y++) for (let x = cx; x < cx + size; x++) if (terrain[y * S + x] === T_DIRT) { dirt = true; break; }
          if (dirt) continue;
        }
        if (!sim.canPlace(me, type, cx, cy)) continue;
        // ring around the footprint: must be walkable (lanes) and touch reachable ground
        let ok = true, touch = false;
        for (let y = cy - 1; y <= cy + size && ok; y++) {
          for (let x = cx - 1; x <= cx + size; x++) {
            if (x >= cx && x < cx + size && y >= cy && y < cy + size) continue;
            if (this.isReach(x, y)) touch = true;
            else if (margin > 0) { ok = false; break; }
          }
        }
        if (!ok || !touch) continue;
        if (margin > 0 && this.isClaimed(cx, cy, size)) continue;
        const bad = this.badSites.get(type + ':' + cx + ':' + cy);
        if (bad !== undefined && now - bad < 90) continue;
        bs = s; best = { x: cx, y: cy };
      }
    }
    // v0.2.0: never seal the route to the enemy (the bot once walled its own army in with a castle on the forest trail)
    if (best && this.cutsRoute(best.x, best.y, size)) {
      this.badSites.set(type + ':' + best.x + ':' + best.y, now + 1e6);
      if (++this.siteRetries <= 4) return this.findSite(type, ox, oy, rMin, rMax, score, margin);
      return null;
    }
    this.siteRetries = 0;
    return best;
  }

  private siteRetries = 0;
  private routeQ = new Int32Array(0);
  private routeSeen = new Uint8Array(0);

  /** Would a size x size footprint at (cx, cy) disconnect home from the enemy home? */
  private cutsRoute(cx: number, cy: number, size: number): boolean {
    const r0 = this.routeOpen(-1, -1, 0);
    return r0 && !this.routeOpen(cx, cy, size);
  }

  private routeOpen(bx: number, by: number, bs: number): boolean {
    const sim = this.sim, S = this.S;
    if (this.routeSeen.length !== S * S) { this.routeSeen = new Uint8Array(S * S); this.routeQ = new Int32Array(S * S); }
    const seen = this.routeSeen, q = this.routeQ;
    seen.fill(0);
    const inB = (x: number, y: number) => x >= bx && x < bx + bs && y >= by && y < by + bs;
    const free = (x: number, y: number) => x >= 0 && y >= 0 && x < S && y < S && sim.passable(x, y) && !inB(x, y);
    const h = this.homePt, f = this.foeHome;
    let qn = 0;
    const sx = h.x | 0, sy = h.y | 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const x = sx + dx, y = sy + dy;
      if (free(x, y) && !seen[y * S + x]) { seen[y * S + x] = 1; q[qn++] = y * S + x; }
    }
    for (let i = 0; i < qn; i++) {
      const c = q[i], x = c % S, y = (c / S) | 0;
      if (Math.abs(x - f.x) <= 4 && Math.abs(y - f.y) <= 4) return true;
      if (free(x + 1, y) && !seen[c + 1]) { seen[c + 1] = 1; q[qn++] = c + 1; }
      if (free(x - 1, y) && !seen[c - 1]) { seen[c - 1] = 1; q[qn++] = c - 1; }
      if (free(x, y + 1) && !seen[c + S]) { seen[c + S] = 1; q[qn++] = c + S; }
      if (free(x, y - 1) && !seen[c - S]) { seen[c - S] = 1; q[qn++] = c - S; }
    }
    return false;
  }

  private siteFor(type: string): Vec | null {
    const h = this.home, e = this.dirE;
    const dot = (x: number, y: number, d: number) => (d > 0.01 ? ((x - h.x) * e.x + (y - h.y) * e.y) / d : 0);
    for (const margin of [1, 0]) {
      const rx = margin ? 0 : 5;
      let s: Vec | null;
      if (type === 'house') s = this.findSite(type, h.x, h.y, 5, 13 + rx, (x, y, d) => d + 4 * dot(x, y, d), margin);
      else if (type === 'tower') {
        const n = this.count('tower');
        const side = n === 0 ? 0 : n % 2 ? 5 : -5;
        const tx = h.x + e.x * 7.5 - e.y * side, ty = h.y + e.y * 7.5 + e.x * side;
        s = this.findSite(type, h.x, h.y, 5, 13 + rx, (x, y) => hyp(x, y, tx, ty), margin);
      } else if (type === 'town') s = this.findSite(type, h.x, h.y, 0, 12 + rx, (_x, _y, d) => d, margin);
      else if (type === 'smith' || type === 'market' || type === 'monastery') s = this.findSite(type, h.x, h.y, 5.5, 13 + rx, (x, y, d) => d + 3 * Math.abs(dot(x, y, d)), margin);
      else if (type === 'castle') s = this.findSite(type, h.x, h.y, 7, 14 + rx, (x, y, d) => d * 0.5 - 4 * dot(x, y, d), margin);
      else s = this.findSite(type, h.x, h.y, 6, 13 + rx, (x, y, d) => d * 0.6 - 5 * dot(x, y, d), margin);
      if (s) return s;
    }
    return null;
  }

  private placeBuilding(type: string, site: Vec | null, nBuild: number): boolean {
    if (!site) return false;
    const sim = this.sim, def = BUILDINGS[type];
    const cxm = site.x + def.size / 2, cym = site.y + def.size / 2;
    const ids: number[] = [];
    const used = new Set<number>();
    for (let i = 0; i < nBuild; i++) {
      let best: Ent | null = null, bd = 1e9;
      for (const v of this.vills) {
        if (v.dead || used.has(v.id) || this.fleeUntil.has(v.id)) continue;
        const o = v.order;
        if (o && o.type === 'build') continue;
        let d = hyp(v.x, v.y, cxm, cym) + v.carryN * 0.15;
        if (!o) d -= 4;
        else if (o.type === 'gather') { const t = sim.get(o.target); if (t && t.cls === 'building') d += 6; }
        if (d < bd) { bd = d; best = v; }
      }
      if (!best) break;
      used.add(best.id);
      ids.push(best.id);
    }
    if (!ids.length) return false;
    const before = this.p.res.wood + this.p.res.stone + this.p.res.gold;
    sim.cmd(this.me, { c: 'build', ids, type, cx: site.x, cy: site.y });
    const after = this.p.res.wood + this.p.res.stone + this.p.res.gold;
    if (after >= before) { this.badSites.set(type + ':' + site.x + ':' + site.y, sim.time); return false; }
    this.reserveCells(type, site.x, site.y);
    (this.bld[type] ??= []); // the census picks the foundation up next cycle
    this.pendingType = type;
    this.pendingAt = sim.time;
    return true;
  }
  private pendingType = '';
  private pendingAt = -1e9;

  /** Camp site near the best under-served cluster of `res`, or null if no camp is needed. */
  private campSite(res: Res, type: string): Vec | null {
    const nodes = this.nodes[res];
    if (!nodes.length) return null;
    const workers = Math.max(this.cur[res], this.des[res]);
    let served = 0;
    const SD = res === 'wood' ? 3.6 : 3.1;
    for (const n of nodes) if (n.dd <= SD && !n.e.dead && n.e.type !== 'fish') served++;
    const needServed = res === 'wood' ? Math.max(3, Math.ceil(workers * 0.6)) : res === 'food' ? 2 : Math.max(1, Math.ceil(workers / 3));
    if (served >= needServed) return null;
    // anchor: unserved node nearest home with the densest neighbourhood
    const cand = nodes.filter((n) => n.dd > SD && !n.e.dead && n.e.type !== 'fish' && !(this.threat.length && this.unsafe(n.e.x, n.e.y)));
    if (!cand.length) return null;
    cand.sort((a, b) => a.dh - b.dh);
    const top = cand.slice(0, res === 'wood' ? 14 : 6);
    let anchor: Node | null = null, as = -1e9;
    for (const n of top) {
      let dens = 0;
      for (const m of cand) if (Math.abs(m.e.x - n.e.x) <= 3 && Math.abs(m.e.y - n.e.y) <= 3) dens++;
      const s = Math.min(dens, 10) * (res === 'wood' ? 1 : 2.5) - n.dh * 1.2;
      if (s > as) { as = s; anchor = n; }
    }
    if (!anchor) return null;
    if (res === 'food' && anchor.dh > 20) return null;
    const ax = anchor.e.x, ay = anchor.e.y, h = this.home;
    return this.findSite(type, ax, ay, 0, 4.2, (x, y) => {
      let near = 0;
      for (const m of cand) if (Math.abs(m.e.x - x) <= 4 && Math.abs(m.e.y - y) <= 4) near++;
      return hyp(x, y, ax, ay) * 1.5 + hyp(x, y, h.x, h.y) * 0.25 - Math.min(near, 12) * 0.7;
    }, 0);
  }

  // ------------------------------------------------------------------------------------------
  // build plan: ordered wants with escrow (a blocked hard want reserves its cost)
  // ------------------------------------------------------------------------------------------
  private soldierCount(): number {
    let n = 0;
    for (const u of this.army) if (UCLS[u.type] !== 'siege') n++;
    for (const id of Object.keys(this.queued)) if (UCLS[id] !== 'siege' && UCLS[id] !== 'vill' && UCLS[id] !== 'scout' && UCLS[id] !== 'monk') n += this.queued[id];
    return n;
  }
  private armyCap(): number {
    const P = this.P, age = this.p.age;
    return this.done.barracks || this.done.range || this.done.stable || this.done.special ? P.maxArmy[age - 1] : 0;
  }
  private waveSizeNow(): number {
    const P = this.P;
    return Math.min(P.waveMax, P.waveSize + P.waveGrowth * this.waveNo, P.maxArmy[this.p.age - 1]);
  }

  private buildWant(wants: Want[], type: string, hard: boolean, nBuild: number, site?: () => Vec | null): void {
    const def = BUILDINGS[type];
    if (def.age > this.p.age) return;
    wants.push({ key: 'b:' + type, cost: def.cost, hard, run: () => this.placeBuilding(type, site ? site() : this.siteFor(type), nBuild) });
  }

  private techWant(wants: Want[], id: string, hard = false): void {
    const t = TECHS[id], p = this.p;
    if (!t || p.techs.has(id) || this.queuedTechs.has(id) || t.age > p.age) return;
    if (t.requires && !p.techs.has(t.requires)) return;
    const b = this.bld[t.at]?.find((x) => x.progress >= 1 && x.queue.length === 0);
    if (!b) return;
    wants.push({ key: 't:' + id, cost: t.cost, hard, run: () => { this.sim.cmd(this.me, { c: 'research', building: b.id, tech: id }); this.queuedTechs.add(id); return true; } });
  }

  private underConstruction(type: string): number {
    let n = 0;
    const l = this.bld[type];
    if (l) for (const b of l) if (b.progress < 1) n++;
    if (this.pendingType === type && this.sim.time - this.pendingAt < 2) n++;
    return n;
  }

  private plan(): void {
    const sim = this.sim, P = this.P, p = this.p, now = sim.time, age = p.age;
    const wants: Want[] = [];
    if (!this.vills.length) { this.wants = wants; this.budget = { ...p.res }; return; }
    const nv = this.vills.length;
    const anyPending = now - this.pendingAt < 1.5;

    // 1. town hall lost
    if (!this.count('town')) this.buildWant(wants, 'town', true, 4);

    // 2. houses ahead of the cap
    let prodN = 0;
    for (const t of PROD_TYPES) prodN += this.done[t] ?? 0;
    const housesUp = this.underConstruction('house');
    const room = p.popCap + housesUp * 5 - p.pop;
    const head = Math.min(9, 2 + prodN + (this.done.town ? 1 : 0));
    if (p.popCap + housesUp * 5 < 200 && room <= head && housesUp < (age >= 3 ? 2 : 1)) this.buildWant(wants, 'house', true, 1);

    // 2b. fields: food hands with nowhere to work get a farm before other wood is spent
    const nFarms = this.bld.farm?.length ?? 0;
    if (nFarms < 60 && this.underConstruction('farm') < 3) {
      if (this.des.food - this.cur.food >= 1 && !this.foodSpotFree()) {
        wants.push({ key: 'b:farm', cost: BUILDINGS.farm.cost, hard: true, run: () => this.buildFarmWithSurplus(false) });
      } else if (nFarms < this.des.food) {
        // the wild food is about to run out: start moving foragers onto fields before it does
        let wild = 0;
        for (const n of this.nodes.food) if (n.dd <= 6.5 && !n.e.dead) wild += n.e.amount;
        if (wild < (this.cur.food - nFarms) * 50) wants.push({ key: 'b:farm', cost: BUILDINGS.farm.cost, hard: true, run: () => this.buildFarmWithSurplus(true) });
      }
    }

    // 3. drop-off camps (expand to new patches as near ones deplete)
    const campsUp = this.underConstruction('lumbercamp') + this.underConstruction('mill') + this.underConstruction('minecamp');
    if (campsUp === 0 && !anyPending) {
      if (this.cur.wood >= 3 && this.count('lumbercamp') < 6) {
        const s = this.campSite('wood', 'lumbercamp');
        if (s) this.buildWant(wants, 'lumbercamp', true, 1, () => s);
      }
      if (this.cur.food >= 3 && this.count('mill') < 3) {
        const s = this.campSite('food', 'mill');
        if (s) this.buildWant(wants, 'mill', true, 1, () => s);
      }
      if (this.cur.gold >= 2 && this.count('minecamp') < 5) {
        const s = this.campSite('gold', 'minecamp');
        if (s) this.buildWant(wants, 'minecamp', true, 1, () => s);
      }
      if (this.cur.stone >= 2 && this.count('minecamp') < 5 && !wants.some((w) => w.key === 'b:minecamp')) {
        const s = this.campSite('stone', 'minecamp');
        if (s) this.buildWant(wants, 'minecamp', false, 1, () => s);
      }
    }

    // 4. first barracks
    if (now >= P.barracksAt && !this.count('barracks')) this.buildWant(wants, 'barracks', true, 2);

    // 5. age-up on the timeline
    const th = this.finished('town');
    if (th && age < 4 && now >= P.ageClick[age - 1] && !this.queuedTechs.has('age' + (age + 1))) {
      let enough = nv + (this.queued.villager ?? 0) >= P.ageVills[age - 1] || now >= P.ageClick[age - 1] + 90;
      // the last age is a luxury: only once the army is in decent shape (or much later)
      if (age === 3 && this.soldierCount() < P.maxArmy[2] * 0.6 && now < P.ageClick[2] + 360) enough = false;
      if (enough) {
        const id = 'age' + (age + 1);
        wants.push({
          key: 't:' + id, cost: TECHS[id].cost, hard: true,
          run: () => { sim.cmd(this.me, { c: 'research', building: th.id, tech: id }); this.queuedTechs.add(id); return true; },
        });
      }
    }

    // 6. military + support buildings
    if (age >= 2) {
      if (!this.count('barracks')) this.buildWant(wants, 'barracks', true, 2);
      // eco-first profiles hold the age-2 military buildings back until the age-3 research is under way
      const mil = !P.lateMil || age >= 3 || this.queuedTechs.has('age3') || this.emergency || this.memU.size >= 3 || now >= P.firstAttack - 90;
      if (mil && !this.count('range')) this.buildWant(wants, 'range', true, 2);
      if (mil && !this.count('stable')) this.buildWant(wants, 'stable', true, 2);
      if (age >= 3 && !this.count('special')) this.buildWant(wants, 'special', true, 2);
      if (mil && P.forgeTechs && !this.count('smith')) this.buildWant(wants, 'smith', false, 2);
      const tw = P.towers[age >= 3 ? 1 : 0];
      if (this.count('tower') < tw && !this.underConstruction('tower')) this.buildWant(wants, 'tower', false, 1);
    }
    if (age >= 3) {
      if (P.market && !this.count('market')) this.buildWant(wants, 'market', false, 2);
      if (P.castle && !this.count('castle')) this.buildWant(wants, 'castle', false, 4);
      for (const t of ['barracks', 'range', 'stable']) {
        if (this.count(t) < 1 + P.extraProd && !this.underConstruction(t)) this.buildWant(wants, t, false, 2);
      }
    }

    // 7. techs
    if (P.ecoTechs && age >= 2) {
      if (this.cur.wood >= 5) this.techWant(wants, 'bowsaw');
      if (nv >= 20 && th && !th.queue.length) this.techWant(wants, 'handcarts');
      if ((this.bld.farm?.length ?? 0) >= 3) this.techWant(wants, 'oxyokes', true);
      if (this.cur.gold + this.cur.stone >= 5) this.techWant(wants, 'quarrywedges');
      if (age >= 3) {
        this.techWant(wants, 'twohandsaw');
        if ((this.bld.farm?.length ?? 0) >= 8) this.techWant(wants, 'threefield');
      }
    }
    if (P.forgeTechs && age >= 2 && this.done.smith) {
      let melee = 0, arch = 0, cav = 0;
      for (const u of this.army) {
        const c = UCLS[u.type];
        if (c === 'archer') arch++; else if (c !== 'siege') melee++;
        if (c === 'cav' || c === 'eagle') cav++;
      }
      if (melee >= 3) this.techWant(wants, 'temperedblades');
      if (melee + arch >= 5) this.techWant(wants, 'quiltedjacks');
      if (arch >= 3) this.techWant(wants, 'fletchedshafts');
      if (age >= 3) {
        if (melee >= 6) this.techWant(wants, 'patternwelding');
        if (melee + arch >= 8) this.techWant(wants, 'mailshirts');
        if (arch >= 5) this.techWant(wants, 'needlepoints');
        if (cav >= 4) this.techWant(wants, 'farriers');
      }
      if (P.towers[1] > 0 && this.count('tower') >= 2 && th && !th.queue.length) this.techWant(wants, 'watchbells');
    }

    // evaluate in order
    const budget = { ...p.res };
    const softReserve = this.soldierCount() >= Math.min(P.maxArmy[age - 1] * 0.5, this.waveSizeNow()) && !this.emergency;
    let acted = anyPending;
    let top = '';
    const left: Want[] = [];
    for (const w of wants) {
      let ok = true;
      for (const r of RESL) if ((w.cost[r] ?? 0) > 0 && budget[r] < (w.cost[r] ?? 0)) { ok = false; break; }
      if (ok && !acted) {
        if (w.run()) {
          acted = true;
          for (const r of RESL) budget[r] -= w.cost[r] ?? 0;
        }
        continue; // no site / no builder: do not reserve, try again next cycle
      }
      left.push(w);
      if (w.hard || softReserve) {
        if (!ok && !top) top = w.key;
        for (const r of RESL) budget[r] -= w.cost[r] ?? 0;
      }
    }
    this.wants = left;
    this.budget = budget;
    this.topWant = top;
    if (top !== this.blockedKey) { this.blockedKey = top; this.blockedSince = now; }

    // market: unblock a long-stalled want, dump big surpluses
    if (this.done.market && now - this.tradeAt > 4) {
      this.tradeAt = now;
      const stalled = top && now - this.blockedSince > 25;
      let did = false;
      if (stalled) {
        for (const r of ['food', 'wood', 'stone'] as Res[]) {
          if (budget[r] < 0 && p.res.gold >= MARKET.buyCosts + 60 && budget.gold >= MARKET.buyCosts) {
            sim.cmd(this.me, { c: 'trade', owner: this.me, res: r, buy: true });
            did = true;
            break;
          }
        }
      }
      if (!did) {
        for (const r of ['food', 'wood', 'stone'] as Res[]) {
          const surplus = budget[r] > (budget.gold < 0 && stalled ? 350 : 1100);
          if (surplus && p.res[r] >= MARKET.lot) { sim.cmd(this.me, { c: 'trade', owner: this.me, res: r, buy: false }); break; }
        }
      }
    }
  }

  // ------------------------------------------------------------------------------------------
  // military production
  // ------------------------------------------------------------------------------------------
  /** Desired soldier mix (unit id -> weight), countering what has been seen. */
  private desiredMix(): Record<string, number> {
    const p = this.p, civ = p.civ, age = p.age, P = this.P;
    const w: Record<string, number> = {};
    const has = (id: string) => civHasUnit(id, civ) && UNITS[id].age <= age && (this.done[UNITS[id].trainedAt] ?? 0) > 0;
    const cavId = civ === 'aztec' ? 'eagle' : 'rider';
    let uniq = '';
    for (const id of Object.keys(UNITS)) if (UNITS[id].trainedAt === 'special' && civHasUnit(id, civ)) uniq = id;
    if (has('sword')) w.sword = 3;
    if (has('spear')) w.spear = age === 1 ? 2 : 1.6;
    if (has('archer')) w.archer = 3;
    if (has(cavId)) w[cavId] = 2.2;
    if (uniq && has(uniq)) w[uniq] = 3.2;
    if (P.counters) {
      const f: Record<string, number> = { inf: 0, spear: 0, archer: 0, cav: 0, eagle: 0, siege: 0 };
      let n = 0;
      for (const m of this.memU.values()) { f[m.c] = (f[m.c] ?? 0) + 1; n++; }
      if (n >= 4) {
        for (const k of Object.keys(f)) f[k] /= n;
        const mul = (id: string, k: number) => { if (w[id] !== undefined) w[id] *= Math.max(0.1, k); };
        mul('spear', 0.35 + 3.2 * f.cav + 0.3 * f.eagle);
        mul(cavId, (0.55 + 2.4 * f.archer + 1.5 * f.siege) * (1 - 0.7 * f.spear));
        mul('archer', (0.5 + 1.6 * (f.inf + f.spear)) * (1 - 0.5 * f.cav - 0.4 * f.eagle));
        mul('sword', 0.6 + 1.4 * f.spear + 1.5 * f.eagle + 0.4 * f.inf);
        if (uniq) {
          if (UCLS[uniq] === 'archer') mul(uniq, (0.5 + 1.6 * (f.inf + f.spear)) * (1 - 0.4 * f.cav));
          else mul(uniq, 0.7 + 1.2 * f.inf + 0.8 * f.spear + 1.2 * f.eagle);
        }
      }
    }
    return w;
  }

  private canPay(cost: Cost, raw: boolean): boolean {
    const b = raw ? this.p.res : this.budget, r = this.p.res;
    for (const k of RESL) {
      const c = cost[k] ?? 0;
      if (c > 0 && (b[k] < c || r[k] < c)) return false;
    }
    return true;
  }

  private production(): void {
    const sim = this.sim, me = this.me, P = this.P, p = this.p, age = p.age;
    if (p.pop >= p.popCap) return;
    const have: Record<string, number> = {};
    let total = 0, rams = 0, mangs = 0, trebs = 0;
    for (const u of this.army) {
      if (u.type === 'ram') rams++; else if (u.type === 'mangonel') mangs++; else if (u.type === 'trebuchet') trebs++;
      else { have[u.type] = (have[u.type] ?? 0) + 1; total++; }
    }
    for (const id of Object.keys(this.queued)) {
      const c = UCLS[id];
      if (c === 'vill' || c === 'scout' || c === 'monk') continue;
      if (id === 'ram') rams += this.queued[id]; else if (id === 'mangonel') mangs += this.queued[id]; else if (id === 'trebuchet') trebs += this.queued[id];
      else { have[id] = (have[id] ?? 0) + this.queued[id]; total += this.queued[id]; }
    }
    // v0.3.0: an army floor ignores age-up / building escrow so a wiped army is rebuilt instead of idling for minutes
    const floor = this.p.age >= 2 && this.sim.time >= this.P.barracksAt ? Math.ceil(Math.min(this.waveSizeNow(), this.armyCap()) * this.P.armyFloor) : 0;
    const raw = this.emergency || total < floor;
    const cap = this.armyCap();
    const mix = this.desiredMix();
    let tw = 0;
    for (const id of Object.keys(mix)) tw += mix[id];
    const train = (b: Ent, id: string): boolean => {
      if (!this.canPay(UNITS[id].cost, raw)) return false;
      sim.cmd(me, { c: 'train', building: b.id, unit: id });
      for (const r of RESL) this.budget[r] -= UNITS[id].cost[r] ?? 0;
      return true;
    };
    // siege wanted
    const enemyForts = P.siege ? [...this.memB.values()].filter((m) => m.type === 'tower' || m.type === 'castle').length : 0;
    const ramWant = P.siege && age >= 3 && total >= 6 ? Math.min(6, P.rams + Math.min(2, this.waveNo) + (enemyForts ? 1 : 0)) : 0;
    const mangWant = P.siege && age >= 3 && this.done.castle && total >= 10 ? 2 : 0;
    const trebWant = P.siege && age >= 4 && this.done.castle && total >= 10 ? 2 : 0;
    let popRoom = p.popCap - p.pop;
    for (const id of Object.keys(this.queued)) popRoom -= this.queued[id];
    for (const type of PROD_TYPES) {
      const l = this.bld[type];
      if (!l) continue;
      for (const b of l) {
        if (b.progress < 1 || b.queue.length >= 1 || popRoom <= 0) continue;
        if (b.rallyX < 0 || hyp(b.rallyX, b.rallyY, this.homePt.x, this.homePt.y) > 1) sim.cmd(me, { c: 'rally', building: b.id, x: this.homePt.x, y: this.homePt.y });
        if (type === 'barracks' && rams < ramWant && !raw) { if (train(b, 'ram')) { rams++; popRoom--; } continue; }
        if (type === 'castle') {
          if (trebs < trebWant && !raw) { if (train(b, 'trebuchet')) { trebs++; popRoom--; } }
          else if (mangs < mangWant) { if (train(b, 'mangonel')) { mangs++; popRoom--; } }
          continue;
        }
        if (total >= cap || tw <= 0) continue;
        let pick = '', pd = -1e9;
        for (const id of Object.keys(mix)) {
          if (UNITS[id].trainedAt !== type) continue;
          const d = mix[id] / tw - (have[id] ?? 0) / Math.max(1, total + 1);
          if (d > pd) { pd = d; pick = id; }
        }
        // a building whose units are all over-represented sits out unless the army is small
        if (!pick || (pd < -0.12 && total >= 6)) continue;
        if (!this.canPay(UNITS[pick].cost, raw)) {
          // short of what the ideal unit costs: take another this building can make from what is piling up
          // (a small army has noisy shares: any affordable unit beats an idle building)
          let alt = '', ad = total < 10 ? -1e9 : -0.3;
          for (const id of Object.keys(mix)) {
            if (UNITS[id].trainedAt !== type || id === pick || !this.canPay(UNITS[id].cost, raw)) continue;
            const d = mix[id] / tw - (have[id] ?? 0) / Math.max(1, total + 1);
            if (d > ad) { ad = d; alt = id; }
          }
          if (!alt) continue;
          pick = alt;
        }
        if (train(b, pick)) { have[pick] = (have[pick] ?? 0) + 1; total++; popRoom--; }
      }
    }
  }

  // ------------------------------------------------------------------------------------------
  // defence: threat detection, villager flight / mob
  // ------------------------------------------------------------------------------------------
  private defence(): void {
    const sim = this.sim, me = this.me, P = this.P, now = sim.time, home = this.home;
    const threat = this.threat;
    threat.length = 0;
    let str = 0, sx = 0, sy = 0;
    const mine: Ent[] = [];
    if (this.visEnemy.length) for (const k of Object.keys(this.bld)) for (const b of this.bld[k]) mine.push(b);
    for (const e of this.visEnemy) {
      const c = UCLS[e.type];
      if (c === 'vill' || c === 'monk') continue;
      if (c === 'scout' && !e.targetId) continue;
      let near = hyp(e.x, e.y, home.x, home.y) < 15;
      if (!near) for (const b of mine) if (this.distRect(e.x, e.y, b) < 7.5) { near = true; break; }
      if (!near) continue;
      threat.push(e);
      str += USTR[e.type] * (e.hp / e.maxHp);
      sx += e.x; sy += e.y;
    }
    this.threatStr = str;
    this.threatPt = threat.length ? { x: sx / threat.length, y: sy / threat.length } : null;
    const homeStr = this.strength(this.army.filter((u) => !this.wave.has(u.id) || this.mode !== 'attack'));
    this.emergency = threat.length >= 2 && str > homeStr * 0.8;
    if (!threat.length) { if (this.fleeUntil.size) for (const [id, t] of this.fleeUntil) if (now > t) this.fleeUntil.delete(id); return; }

    // villagers: mob when the hall is under attack and we can win, else step away from melee attackers
    const th = this.bld.town?.[0];
    const thHit = !!th && th.lastHitTick > 0 && sim.tick - th.lastHitTick < 120;
    const foot = threat.filter((e) => UNITS[e.type].range === 0);
    const rams = threat.filter((e) => isRamLike(e.type));
    const fighters = threat.length - rams.length;
    const defenders = this.army.filter((u) => hyp(u.x, u.y, home.x, home.y) < 16).length;
    const mob = P.mob && this.vills.length >= 6 && ((thHit && fighters * 3.5 <= this.vills.length && fighters <= 6) || (fighters === 0 && rams.length > 0));
    if (mob) {
      const ids: number[] = [];
      const tgt = (fighters ? threat.filter((e) => !isRamLike(e.type)) : rams).sort((a, b) => hyp(a.x, a.y, home.x, home.y) - hyp(b.x, b.y, home.x, home.y))[0];
      for (const v of this.vills) {
        if (hyp(v.x, v.y, tgt.x, tgt.y) > 9) continue;
        if (v.order && v.order.type === 'attack') continue;
        ids.push(v.id);
        if (ids.length >= (fighters ? fighters * 4 + 2 : rams.length * 5)) break;
      }
      if (ids.length) sim.cmd(me, { c: 'attack', ids, target: tgt.id });
      return;
    }
    if (foot.length && defenders < threat.length) {
      for (const v of this.vills) {
        if (this.fleeUntil.has(v.id) && now < this.fleeUntil.get(v.id)!) continue;
        let danger: Ent | null = null;
        for (const e of foot) if (!isRamLike(e.type) && hyp(e.x, e.y, v.x, v.y) < 3.5) { danger = e; break; }
        if (!danger) continue;
        // a short dash to the far side of the hall (it shoots)
        let ax = home.x - danger.x, ay = home.y - danger.y;
        const al = Math.hypot(ax, ay) || 1;
        ax /= al; ay /= al;
        const g = this.nearReach(home.x + ax * 4.5, home.y + ay * 4.5);
        sim.cmd(me, { c: 'move', ids: [v.id], x: g.x, y: g.y });
        this.fleeUntil.set(v.id, now + 7);
      }
    }
  }

  private strength(us: Ent[]): number {
    let s = 0;
    for (const u of us) s += USTR[u.type] * (u.hp / u.maxHp);
    return s;
  }

  // ------------------------------------------------------------------------------------------
  // army control: rally -> muster -> attack -> retreat, with defence overriding
  // ------------------------------------------------------------------------------------------
  private setMode(m: Mode): void {
    this.mode = m;
    this.modeSince = this.sim.time;
    this.orderedKey = '';
    this.defendKey = '';
  }

  private moveGroup(us: Ent[], x: number, y: number, attackMove: boolean): void {
    if (!us.length) return;
    this.sim.cmd(this.me, { c: 'move', ids: us.map((u) => u.id), x, y, attackMove });
  }

  private armyTick(): void {
    const sim = this.sim, P = this.P, now = sim.time;
    this.raidTick();
    const army = this.army.filter((u) => !u.dead && !this.raid.has(u.id));
    if (!army.length) { if (this.mode !== 'idle') { this.endWave(); } return; }
    const homeUnits: Ent[] = [], waveUnits: Ent[] = [];
    for (const u of army) (this.wave.has(u.id) ? waveUnits : homeUnits).push(u);
    const threat = this.threat, tp = this.threatPt;

    // --- home defence (units not in an attacking wave) ---
    const defenders = this.mode === 'attack' ? homeUnits : army;
    if (tp && threat.length) {
      if (this.mode === 'muster' || this.mode === 'retreat') { this.wave.clear(); this.setMode('idle'); }
      // nearest threat to the hall first
      let near = threat[0], nd = 1e9;
      for (const e of threat) { const d = hyp(e.x, e.y, this.home.x, this.home.y); if (d < nd) { nd = d; near = e; } }
      const key = (near.x | 0) + ':' + (near.y | 0);
      const fresh = key !== this.defendKey;
      this.defendKey = key;
      const g = this.nearReach(near.x, near.y);
      const send: Ent[] = [], ramHunters: Ent[] = [];
      for (const u of defenders) {
        if (isRamLike(u.type)) continue;
        const o = u.order;
        if (!o || o.type === 'move' || (fresh && o.type === 'attackMove' && !u.targetId && hyp(o.x, o.y, g.x, g.y) > 3)) send.push(u);
      }
      // rams are ignored by attack-move target choice only if other units are near; hit them explicitly when alone
      const onlyRams = threat.every((e) => isRamLike(e.type));
      if (onlyRams) { for (const u of defenders) if (!isRamLike(u.type) && (!u.order || u.order.type !== 'attack')) ramHunters.push(u); }
      if (ramHunters.length) sim.cmd(this.me, { c: 'attack', ids: ramHunters.map((u) => u.id), target: near.id });
      else this.moveGroup(send, g.x, g.y, true);
      // recall the wave when home cannot cope
      if (this.mode === 'attack' && waveUnits.length) {
        const hs = this.strength(homeUnits) + (this.count('tower') + this.count('castle') * 3) * 12;
        const big = this.threatStr > hs * 1.3 + (P.allIn ? 110 : 25) && threat.length >= (P.allIn ? 7 : 3);
        if (big) { this.endWave(); this.nextAttackAt = Math.max(this.nextAttackAt, now + 50); }
      }
      if (this.mode !== 'attack') return;
    } else if (this.defendKey) {
      this.defendKey = '';
    }

    switch (this.mode) {
      case 'idle': {
        // park strays at the home rally
        const stray = homeUnits.filter((u) => !u.order && hyp(u.x, u.y, this.homePt.x, this.homePt.y) > 5.5);
        this.moveGroup(stray, this.homePt.x, this.homePt.y, false);
        let n = 0;
        for (const u of homeUnits) if (UCLS[u.type] !== 'siege') n++;
        const size = this.waveSizeNow();
        const cap = P.maxArmy[this.p.age - 1];
        const due = now >= this.nextAttackAt;
        const go = (due && n >= size) || (due && P.cautious === 0 && now >= this.nextAttackAt + 75 && n >= Math.max(4, Math.ceil(size * 0.6)))
          || (n >= cap * 0.95 && n >= 6 && now >= P.firstAttack * P.strongEarly && now >= this.nextAttackAt - P.waveInterval * 0.5);
        let ok = go;
        if (go && P.cautious > 0 && n < cap * 0.95) {
          let seen = 0;
          for (const m of this.memU.values()) if (now - m.t < 150) seen += m.s;
          ok = this.strength(homeUnits) >= P.cautious * seen;
        }
        if (ok) {
          for (const u of homeUnits) this.wave.add(u.id);
          this.setMode('muster');
          this.moveGroup(homeUnits, this.musterPt.x, this.musterPt.y, false);
        }
        break;
      }
      case 'muster': {
        for (const u of homeUnits) this.wave.add(u.id); // late arrivals join
        const all = army;
        let arrived = 0;
        for (const u of all) if (hyp(u.x, u.y, this.musterPt.x, this.musterPt.y) < 5.5) arrived++;
        const lag = all.filter((u) => !u.order && hyp(u.x, u.y, this.musterPt.x, this.musterPt.y) >= 5.5);
        this.moveGroup(lag, this.musterPt.x, this.musterPt.y, false);
        if (arrived >= all.length * 0.8 || now - this.modeSince > 50) {
          this.setMode('attack');
          this.waveStr0 = this.strength(all);
          this.target = null;
          this.targetPt = null;
          this.sweep.length = 0;
        }
        break;
      }
      case 'attack':
        this.attackTick(waveUnits, homeUnits);
        break;
      case 'retreat': {
        let back = 0;
        for (const u of army) if (hyp(u.x, u.y, this.homePt.x, this.homePt.y) < 8) back++;
        const lag = army.filter((u) => !u.order && hyp(u.x, u.y, this.homePt.x, this.homePt.y) >= 8);
        this.moveGroup(lag, this.homePt.x, this.homePt.y, false);
        if (back >= army.length * 0.6 || now - this.modeSince > 40) { this.wave.clear(); this.setMode('idle'); }
        break;
      }
    }
  }

  /** v0.4.0: waves razed nothing, so between waves a small fast squad raids the softest known target. */
  private raidTick(): void {
    const sim = this.sim, P = this.P, now = sim.time;
    if (!P.raid) return;
    const squad: Ent[] = [];
    for (const u of this.army) if (!u.dead && this.raid.has(u.id)) squad.push(u);
    if (!squad.length) {
      this.raid.clear();
      if (this.mode !== 'idle' || this.threat.length || this.p.age < 2 || now < this.raidAt || now < P.firstAttack + 45) return;
      // pick a soft target: drop camps / houses / mills, never towers, castles or the hall
      let best: MemB | null = null, bs = 1e9;
      for (const m of this.memB.values()) {
        if (m.type !== 'lumbercamp' && m.type !== 'minecamp' && m.type !== 'mill' && m.type !== 'house') continue;
        let s = hyp(m.x, m.y, this.foeHome.x, this.foeHome.y) * -1 + hyp(m.x, m.y, this.home.x, this.home.y) * 0.5;
        for (const o of this.memB.values()) if ((o.type === 'tower' || o.type === 'castle' || o.type === 'town') && hyp(o.x, o.y, m.x, m.y) < 8) s += 30;
        if (s < bs) { bs = s; best = m; }
      }
      if (!best) { this.raidAt = now + 30; return; }
      const home = this.army.filter((u) => !u.dead && !this.wave.has(u.id) && UCLS[u.type] !== 'siege' && UCLS[u.type] !== 'monk');
      if (home.length < P.raid + 3) { this.raidAt = now + 20; return; }
      // fastest first
      home.sort((a, b) => UNITS[b.type].speed - UNITS[a.type].speed);
      const pick = home.slice(0, P.raid);
      for (const u of pick) this.raid.add(u.id);
      this.raidTgt = best.id;
      this.raidSince = now;
      this.raidHome = false;
      this.raidAt = now + Math.max(70, P.waveInterval * 0.7);
      this.moveGroup(pick, best.x, best.y, true);
     
      return;
    }
    if (this.raidHome) {
      let back = 0;
      for (const u of squad) if (hyp(u.x, u.y, this.homePt.x, this.homePt.y) < 8) back++;
      if (back >= squad.length * 0.7 || now - this.raidSince > 50) this.raid.clear();
      return;
    }
    let cx = 0, cy = 0;
    for (const u of squad) { cx += u.x; cy += u.y; }
    cx /= squad.length; cy /= squad.length;
    let foe = 0;
    for (const e of this.visEnemy) {
      const c = UCLS[e.type];
      if (c !== 'vill' && c !== 'monk' && hyp(e.x, e.y, cx, cy) < 7) foe += USTR[e.type] * (e.hp / e.maxHp);
    }
    const goHome = () => { this.raidHome = true; this.raidSince = now; this.moveGroup(squad, this.homePt.x, this.homePt.y, false); };
    if (foe > this.strength(squad) * 1.1 || now - this.raidSince > 110) { goHome(); return; }
    let tgt = this.memB.get(this.raidTgt);
    if (!tgt) {
      // razed: hop to the next soft building nearby, else go home
      let bs = 13;
      tgt = undefined;
      for (const m of this.memB.values()) {
        if (m.type === 'tower' || m.type === 'castle' || m.type === 'town' || m.type === 'wall') continue;
        const d = hyp(m.x, m.y, cx, cy);
        if (d < bs) { bs = d; tgt = m; }
      }
      if (!tgt) { goHome(); return; }
      this.raidTgt = tgt.id;
      this.moveGroup(squad, tgt.x, tgt.y, true);
      return;
    }
    // near the target with nobody to fight: hit the building (attack-move already picks off workers)
    if (hyp(cx, cy, tgt.x, tgt.y) < 5 && foe === 0) {
      const idle = squad.filter((u) => !u.order || u.order.type === 'move' || (u.order.type === 'attackMove' && !u.targetId));
      if (idle.length) sim.cmd(this.me, { c: 'attack', ids: idle.map((u) => u.id), target: tgt.id });
    } else {
      const idle = squad.filter((u) => !u.order);
      this.moveGroup(idle, tgt.x, tgt.y, true);
    }
  }

  private endWave(): void {
    const now = this.sim.time;
    const us = this.army.filter((u) => !u.dead && this.wave.has(u.id));
    this.wave.clear();
    this.waveNo++;
    this.nextAttackAt = now + this.P.waveInterval;
    this.target = null;
    this.targetPt = null;
    if (us.length) {
      this.setMode('retreat');
      this.moveGroup(us, this.homePt.x, this.homePt.y, false);
    } else this.setMode('idle');
  }

  private pickTarget(x: number, y: number, forRam: boolean): MemB | null {
    let best: MemB | null = null, bs = 1e9;
    for (const m of this.memB.values()) {
      const def = BUILDINGS[m.type];
      if (!def) continue;
      let s = hyp(x, y, m.x, m.y);
      if (def.production) s -= 7;
      if (m.type === 'town') s += forRam ? 2 : 5;
      else if (m.type === 'castle') s += forRam ? 4 : 12;
      else if (m.type === 'tower') s -= forRam ? 9 : 1;
      else if (m.type === 'farm') s += 30;
      // v0.3.0: raiders go for exposed drop camps and houses first (waves used to raze nothing)
      else if (!forRam && (m.type === 'lumbercamp' || m.type === 'minecamp' || m.type === 'mill')) s -= 6;
      else if (!forRam && m.type === 'house') s -= 3;
      if (s < bs) { bs = s; best = m; }
    }
    return best;
  }

  private attackTick(wave: Ent[], homeUnits: Ent[]): void {
    const sim = this.sim, P = this.P, now = sim.time, fog = this.p.fog, S = this.S;
    if (!wave.length) { this.endWave(); return; }
    // reinforcements: fresh units at home join in groups
    const fresh = homeUnits.filter((u) => !u.order || hyp(u.x, u.y, this.homePt.x, this.homePt.y) < 6);
    if (!this.threat.length && fresh.length >= (P.allIn ? 3 : Math.max(4, Math.ceil(this.waveSizeNow() * 0.5)))) {
      for (const u of fresh) { this.wave.add(u.id); wave.push(u); }
      this.waveStr0 += this.strength(fresh) * 0.6;
      this.orderedKey = '';
    }
    // centroid of the main body (soldiers)
    let cx = 0, cy = 0, n = 0;
    for (const u of wave) if (UCLS[u.type] !== 'siege') { cx += u.x; cy += u.y; n++; }
    if (!n) { for (const u of wave) { cx += u.x; cy += u.y; n++; } }
    cx /= n; cy /= n;

    // enemies in sight near the body
    const foes: Ent[] = [];
    let foeStr = 0;
    for (const e of this.visEnemy) {
      const c = UCLS[e.type];
      if (c === 'vill' || c === 'monk') continue;
      if (hyp(e.x, e.y, cx, cy) < 11) { foes.push(e); foeStr += USTR[e.type] * (e.hp / e.maxHp); }
    }
    for (const m of this.memB.values()) {
      if ((m.type === 'tower' || m.type === 'castle' || m.type === 'town') && hyp(m.x, m.y, cx, cy) < 8) foeStr += m.type === 'castle' ? 45 : m.type === 'town' ? 18 : 14;
    }
    const myStr = this.strength(wave);
    // retreat when clearly lost
    const soldiers = wave.filter((u) => UCLS[u.type] !== 'siege').length;
    if ((myStr < this.waveStr0 * P.retreatAt && foeStr > myStr * 1.15) || (soldiers < 2 && foeStr > myStr) || (soldiers === 0 && !P.allIn)) {
      this.endWave();
      return;
    }

    // target
    let tgt = this.target;
    if (tgt && !this.memB.has(tgt.id)) tgt = null;
    if (!tgt || (sim.tick & 63) < P.think) tgt = this.pickTarget(cx, cy, false) ?? null;
    this.target = tgt;
    let pt: Vec;
    let key: string;
    if (tgt) { pt = { x: tgt.x, y: tgt.y }; key = 'b' + tgt.id; }
    else {
      // nothing known: go look — enemy start first, then sweep their half
      const fh = this.foeHome;
      if (fog[(fh.y | 0) * S + (fh.x | 0)] !== 2 && !this.sweep.length && hyp(cx, cy, fh.x, fh.y) > 4) { pt = this.nearReach(fh.x, fh.y); key = 'home'; }
      else {
        if (!this.sweep.length) this.buildSweep();
        while (this.sweep.length && (hyp(cx, cy, this.sweep[0].x, this.sweep[0].y) < 3.5 || fog[(this.sweep[0].y | 0) * S + (this.sweep[0].x | 0)] === 2)) this.sweep.shift();
        pt = this.sweep[0] ?? this.nearReach(fh.x, fh.y);
        key = 's' + (pt.x | 0) + ':' + (pt.y | 0);
      }
    }
    this.targetPt = pt;
    const changed = key !== this.orderedKey;
    this.orderedKey = key;

    const send: Ent[] = [], focus: Ent[] = [], ramIds: Map<number, number[]> = new Map();
    const fighting = foes.length > 0;
    for (const u of wave) {
      const o = u.order;
      if (isRamLike(u.type)) {
        // rams / trebuchets: straight at towers and production
        const cur = o && o.type === 'attack' ? sim.get(o.target) : undefined;
        if (cur && !cur.dead && cur.cls === 'building') continue;
        const rt = this.pickTarget(u.x, u.y, true);
        if (rt) { const l = ramIds.get(rt.id) ?? []; l.push(u.id); ramIds.set(rt.id, l); }
        else if (!o || changed) send.push(u);
        continue;
      }
      if (!o) { (tgt && !fighting && hyp(u.x, u.y, tgt.x, tgt.y) < 9 && (UNITS[u.type].atkType !== 'pierce') ? focus : send).push(u); continue; }
      if (o.type === 'attack') {
        const t = sim.get(o.target);
        if (t && !t.dead && t.cls === 'building') {
          // do not ignore defenders: drop the building when soldiers show up next to us
          if (fighting) { for (const e of foes) if (hyp(e.x, e.y, u.x, u.y) < 5 && !isRamLike(e.type)) { send.push(u); break; } }
          else if (tgt && t.id !== tgt.id && !BUILDINGS[t.type]?.production && t.type !== 'tower' && hyp(u.x, u.y, tgt.x, tgt.y) < 9 && UNITS[u.type].atkType !== 'pierce') focus.push(u);
        }
        continue;
      }
      if (o.type === 'attackMove') {
        if (changed && !u.targetId) send.push(u);
        else if (hyp(u.x, u.y, cx, cy) > 14 && !u.targetId && hyp(o.x, o.y, pt.x, pt.y) > 6) send.push(u);
        continue;
      }
      if (o.type === 'move' && now - this.modeSince > 3) send.push(u);
    }
    if (focus.length && tgt) sim.cmd(this.me, { c: 'attack', ids: focus.map((u) => u.id), target: tgt.id });
    for (const [id, ids] of ramIds) sim.cmd(this.me, { c: 'attack', ids, target: id });
    if (send.length) {
      // lone enemy rams near the body are not picked by attack-move when other targets exist: fine.
      this.moveGroup(send, pt.x, pt.y, true);
    }
  }

  private buildSweep(): void {
    const S = this.S, fh = this.foeHome, h = this.home, fog = this.p.fog;
    const pts: Vec[] = [];
    for (let y = 3; y < S; y += 6) for (let x = 3; x < S; x += 6) {
      if (hyp(x, y, fh.x, fh.y) > hyp(x, y, h.x, h.y) + 6) continue;
      if (!this.isReach(x, y)) continue;
      if (fog[y * S + x] === 2) continue;
      pts.push({ x: x + 0.5, y: y + 0.5 });
    }
    pts.sort((a, b) => hyp(a.x, a.y, fh.x, fh.y) - hyp(b.x, b.y, fh.x, fh.y));
    this.sweep = pts;
  }

  // ------------------------------------------------------------------------------------------
  // scouting: own side first, then find the enemy; go home when hurt
  // ------------------------------------------------------------------------------------------
  private scoutTick(): void {
    const sim = this.sim, now = sim.time, S = this.S, fog = this.p.fog;
    if (now - this.scoutAt < 2 || !this.scouts.length || this.reachAt < 0) return;
    this.scoutAt = now;
    const sc = this.scouts[0];
    if (sc.dead) return;
    if (this.scoutPhase === 3) {
      if (!sc.order && hyp(sc.x, sc.y, this.homePt.x, this.homePt.y) > 4) sim.cmd(this.me, { c: 'move', ids: [sc.id], x: this.homePt.x, y: this.homePt.y });
      return;
    }
    // hurt or chased deep in enemy land: retire to the rally point as a lookout
    if (sc.hp < sc.maxHp * 0.55 && this.scoutPhase >= 1) {
      this.scoutPhase = 3;
      sim.cmd(this.me, { c: 'move', ids: [sc.id], x: this.homePt.x, y: this.homePt.y });
      return;
    }
    const g = this.scoutGoal;
    if (g && sc.order && now - this.scoutGoalAt < 25 && fog[(g.y | 0) * S + (g.x | 0)] === 0) return;
    const h = this.home, fh = this.foeHome;
    if (this.scoutPhase === 0 && now > (this.P.think >= 40 ? 240 : 110)) this.scoutPhase = 1;
    const own = this.scoutPhase === 0;
    let best: Vec | null = null, bs = 1e9;
    for (let y = 1; y < S - 1; y += 2) {
      for (let x = 1; x < S - 1; x += 2) {
        const i = y * S + x;
        if (fog[i] !== 0 || !this.reach[i]) continue;
        const dh = hyp(x, y, h.x, h.y), de = hyp(x, y, fh.x, fh.y);
        let s: number;
        if (own) {
          if (dh > de || dh > 30) continue;
          s = hyp(x, y, sc.x, sc.y) + dh * 0.9;
        } else {
          if (de > 20) continue;
          s = hyp(x, y, sc.x, sc.y) * 0.6 + de;
        }
        if (s < bs) { bs = s; best = { x: x + 0.5, y: y + 0.5 }; }
      }
    }
    if (!best) {
      if (own) { this.scoutPhase = this.P.think >= 40 && now < 360 ? 0 : 1; if (this.scoutPhase === 0) return; this.scoutGoal = null; return; }
      this.scoutPhase = 3;
      return;
    }
    this.scoutGoal = best;
    this.scoutGoalAt = now;
    sim.cmd(this.me, { c: 'move', ids: [sc.id], x: best.x, y: best.y });
  }
}
