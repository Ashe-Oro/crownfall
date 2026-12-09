// OWNER: render
// Dev-only fake `Sim` for render-dev.html: terrain with a river / ford / glades, forests, two towns in various
// build states, ~150 units cycling through every anim + direction, circling squads, projectiles and hit events.
import { BUILDINGS, GATHER, UNITS } from '../data/defs';
import { dirFromVec } from '../iso';
import type { Anim, CivId, Dir8, Ent, EntClass, PlayerState, Projectile, Sim, SimEvent } from '../sim/types';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface FakeOpts { units?: number; civs?: [CivId, CivId]; fog?: boolean }

export function createFakeSim(opts: FakeOpts = {}): Sim {
  const S = 64;
  const R = rng(7);
  const terrain = new Uint8Array(S * S);
  const civs = opts.civs ?? ['britons', 'aztec'];
  // ---- terrain: river along a wavy anti-diagonal band, ford in the middle, shore ring, forests, path
  const riverD = (x: number, y: number) => Math.abs(x + y - 62 - Math.sin((x - y) * 0.16) * 5) ;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = riverD(x, y);
      const ford = Math.abs(x - y) < 3.2;
      let t = 0;
      if (d < 2.4) t = ford ? 4 : 5;
      else if (d < 3.6) t = ford ? 1 : 3;
      else {
        const f = Math.sin(x * 0.31 + 1) * Math.cos(y * 0.27) + Math.sin((x + y) * 0.13) * 0.7 + Math.sin(x * 0.9) * Math.sin(y * 0.8) * 0.25;
        const edge = Math.min(x, y, S - 1 - x, S - 1 - y);
        if (f > 0.55 || edge < 3) t = 2;
        if (Math.abs(x - y + Math.sin(x * 0.3) * 2.5) < 1.1) t = 1; // path through the ford
      }
      terrain[y * S + x] = t;
    }
  }
  const clearing = (cx: number, cy: number, r: number) => {
    for (let y = Math.max(0, cy - r); y <= Math.min(S - 1, cy + r); y++)
      for (let x = Math.max(0, cx - r); x <= Math.min(S - 1, cx + r); x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r && terrain[y * S + x] === 2) terrain[y * S + x] = 0;
  };
  clearing(17, 17, 11);
  clearing(46, 46, 11);
  clearing(31, 20, 6);

  let nextId = 1;
  const ents = new Map<number, Ent>();
  const units: Ent[] = [], buildings: Ent[] = [], resources: Ent[] = [];
  const occ = new Uint8Array(S * S);
  const mk = (cls: EntClass, type: string, owner: number, x: number, y: number): Ent => {
    const e: Ent = {
      id: nextId++, cls, type, owner, x, y, px: x, py: y, hp: 100, maxHp: 100, dead: false, deadAt: 0,
      dir: 0, anim: 'idle', animStart: 0, order: null, orders: [], carryRes: null, carryN: 0, variant: 0, lastProgressTick: 0, targetId: 0,
      size: 1, cx: Math.floor(x), cy: Math.floor(y), progress: 1, queue: [], rallyX: -1, rallyY: -1, rallyTarget: 0, lastHitTick: 0, amount: 0, resType: null,
    };
    ents.set(e.id, e);
    return e;
  };
  const addB = (owner: number, type: string, cx: number, cy: number, progress = 1, hpFrac = 1): Ent => {
    const d = BUILDINGS[type];
    const e = mk('building', type, owner, cx + d.size / 2, cy + d.size / 2);
    e.size = d.size; e.cx = cx; e.cy = cy; e.maxHp = d.hp; e.hp = d.hp * hpFrac; e.progress = progress;
    for (let y = cy; y < cy + d.size; y++) for (let x = cx; x < cx + d.size; x++) { occ[y * S + x] = 1; if (terrain[y * S + x] > 1) terrain[y * S + x] = 0; }
    buildings.push(e);
    return e;
  };
  const addU = (owner: number, type: string, x: number, y: number): Ent => {
    const d = UNITS[type];
    const e = mk('unit', type, owner, x, y);
    e.maxHp = d.hp; e.hp = d.hp; e.variant = e.id & 1;
    units.push(e);
    return e;
  };
  const addR = (type: string, cx: number, cy: number): Ent | null => {
    if (cx < 0 || cy < 0 || cx >= S || cy >= S || occ[cy * S + cx]) return null;
    const e = mk('resource', type, -1, cx + 0.5, cy + 0.5);
    e.amount = GATHER.amount[type] ?? 100; e.resType = GATHER.yields[type] ?? null;
    occ[cy * S + cx] = 1;
    resources.push(e);
    return e;
  };

  // ---- towns: player 0 (north glade), player 1 (south glade)
  const town0: [string, number, number, number?, number?][] = [
    ['town', 15, 15], ['house', 21, 13], ['house', 21, 16], ['barracks', 10, 20], ['mill', 12, 11], ['farm', 15, 20], ['farm', 17, 20],
    ['range', 21, 20, 0.6], ['house', 24, 13, 0.1], ['tower', 23, 24], ['lumbercamp', 9, 15], ['smith', 10, 10, 1, 0.4], ['house', 18, 11, 1, 0.2],
    ['market', 19, 24, 0.35], ['stable', 14, 25, 0.85], ['minecamp', 25, 17],
  ];
  for (const [t, x, y, pr, hp] of town0) addB(0, t, x, y, pr ?? 1, hp ?? 1);
  const town1: [string, number, number, number?, number?][] = [
    ['town', 44, 44], ['house', 50, 42], ['house', 50, 45], ['barracks', 40, 49], ['castle', 49, 49], ['monastery', 39, 41],
    ['range', 44, 38, 1, 0.35], ['house', 41, 45, 0.5], ['tower', 38, 38], ['mill', 53, 47], ['farm', 44, 49], ['special', 46, 53, 0.7],
  ];
  for (const [t, x, y, pr, hp] of town1) addB(1, t, x, y, pr ?? 1, hp ?? 1);
  const building = buildings.find((b) => b.progress === 0.1)!;
  buildings[0].rallyX = 20.5; buildings[0].rallyY = 19.5;
  buildings[0].queue.push({ kind: 'unit', id: 'villager', t: 8, total: 20 });

  // ---- resources
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    if (terrain[y * S + x] === 2 && R() < 0.8) addR(R() < 0.8 ? 'tree-pine' : 'tree-oak', x, y);
    else if (terrain[y * S + x] === 0 && R() < 0.012) addR('tree-oak', x, y);
  }
  for (const [x, y] of [[26, 9], [27, 9], [26, 10], [27, 10], [38, 52], [39, 52]]) addR('gold', x, y);
  for (const [x, y] of [[8, 24], [9, 24], [8, 25], [55, 40], [56, 40]]) addR('stone', x, y);
  for (const [x, y] of [[12, 16], [13, 17], [12, 17], [48, 39], [49, 39], [48, 40]]) addR('berries', x, y);
  for (const [x, y] of [[24, 27], [30, 25], [37, 34]]) addR('deer', x, y);
  addR('boar', 28, 22);
  for (let k = 0; k < 6; k++) { const x = 20 + k * 5; const y = 62 - x; if (terrain[y * S + x] === 5) { occ[y * S + x] = 0; addR('fish', x, y); } }

  // ---- units
  const want = opts.units ?? 150;
  const lines0 = ['villager', 'militia', 'spearman', 'archer', 'scout', 'knight', 'monk', 'ram', 'mangonel', 'trebuchet'];
  const ids = Object.keys(UNITS);
  const usable = (civ: CivId) => ids.filter((id) => {
    const d = UNITS[id];
    return (!d.civs || d.civs.includes(civ)) && !(d.notCivs && d.notCivs.includes(civ));
  });
  const u0 = usable(civs[0]), u1 = usable(civs[1]);
  void lines0;
  const ANIMS: Anim[] = ['idle', 'walk', 'attack', 'work'];
  // showcase grid: every type x 8 dirs, anim cycles over time
  const showcase: Ent[] = [];
  u0.forEach((t, i) => { for (let d = 0; d < 4; d++) { const e = addU(0, t, 27 + d * 1.1 - i * 0.0, 12 + i * 1.0); e.dir = (d * 2 + (i & 1)) as Dir8; showcase.push(e); } });
  // circling squads (interpolation test)
  interface Circ { e: Ent; cx: number; cy: number; r: number; w: number; ph: number }
  const circ: Circ[] = [];
  const battle: Ent[] = [];
  let k = 0;
  while (units.length < want) {
    const owner = k & 1;
    const pool = owner ? u1 : u0;
    const t = pool[(k >> 1) % pool.length];
    if (k % 5 === 0) {
      const e = addU(owner, t, 0, 0);
      const c: Circ = { e, cx: owner ? 40 : 24, cy: owner ? 36 : 24, r: 1.5 + ((k / 5) % 4) * 0.8, w: (0.5 + R() * 0.4) * (k % 10 === 0 ? 1 : -1), ph: R() * 6.28 };
      e.anim = 'walk';
      circ.push(c);
    } else {
      // battle line across the ford
      const side = owner ? 1 : -1;
      const along = (R() - 0.5) * 14, depth = 0.8 + R() * 3.5;
      const e = addU(owner, t, 31.5 + along * 0.7 + side * depth * 0.7, 31.5 - along * 0.7 + side * depth * 0.7);
      e.dir = dirFromVec(-side, -side);
      e.anim = 'attack';
      e.animStart = -Math.floor(R() * 20);
      e.hp = e.maxHp * (0.3 + R() * 0.7);
      battle.push(e);
    }
    k++;
  }

  const fogs = [new Uint8Array(S * S), new Uint8Array(S * S)];
  const players = civs.map((civ, i) => ({
    id: i, civ, kind: i ? 'ai' : 'human', difficulty: 'normal', name: 'P' + i, hue: i ? 4 : 220,
    res: { food: 500, wood: 500, gold: 300, stone: 200 }, pop: 50, popCap: 100, age: 2, techs: new Set<string>(), fog: fogs[i],
    stats: {} as PlayerState['stats'], defeated: false, wonderLeft: -1, milestones: {},
  })) as unknown as PlayerState[];

  const projectiles: Projectile[] = [];
  const events: SimEvent[] = [];
  let pid = 1;
  const PR = rng(99);

  function updateFog() {
    const f = fogs[0];
    for (let i = 0; i < f.length; i++) if (f[i] === 2) f[i] = 1;
    const see = (x: number, y: number, r: number) => {
      const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(S - 1, Math.ceil(x + r));
      const y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(S - 1, Math.ceil(y + r));
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) if ((xx + 0.5 - x) ** 2 + (yy + 0.5 - y) ** 2 <= r * r) f[yy * S + xx] = 2;
    };
    for (const u of units) if (u.owner === 0) see(u.x, u.y, 5);
    for (const b of buildings) if (b.owner === 0) see(b.x, b.y, 6);
  }
  updateFog();

  const sim = {
    cfg: { seed: 7, mapSize: S, players: civs.map((civ, i) => ({ civ, kind: i ? 'ai' : 'human', hue: i ? 4 : 220 })) },
    size: S,
    tick: 0,
    get time() { return this.tick / 20; },
    terrain, ents, units, buildings, resources, players, projectiles, events,
    winner: -1,
    step() {
      const tick = ++this.tick;
      for (const u of units) { u.px = u.x; u.py = u.y; }
      for (const c of circ) {
        const a = c.ph + (tick / 20) * c.w;
        const nx = c.cx + Math.cos(a) * c.r, ny = c.cy + Math.sin(a) * c.r;
        c.e.dir = dirFromVec(nx - c.e.x, ny - c.e.y);
        c.e.x = nx; c.e.y = ny;
        if (tick === 1) { c.e.px = nx; c.e.py = ny; }
      }
      if (tick % 50 === 0) {
        const phase = Math.floor(tick / 50);
        for (let i = 0; i < showcase.length; i++) {
          const e = showcase[i];
          const an = ANIMS[(phase + (i >> 2)) % 4];
          if (e.anim !== an) { e.anim = an; e.animStart = tick; }
          if (phase % 4 === 0) e.dir = ((e.dir + 1) % 8) as Dir8;
        }
      }
      // construction loop on one house
      building.progress = ((tick / 20) % 16) / 16;
      building.hp = building.maxHp * Math.max(0.05, building.progress);
      // battle: projectiles + hits
      if (battle.length > 1) {
        for (let n = 0; n < 2; n++) {
          if (PR() < 0.5) {
            const a = battle[(PR() * battle.length) | 0], b = battle[(PR() * battle.length) | 0];
            if (a.owner !== b.owner) {
              const def = UNITS[a.type];
              if (def.proj) projectiles.push({ id: pid++, kind: def.proj, x0: a.x, y0: a.y, x1: b.x, y1: b.y, t0: tick, t1: tick + 8 + Math.floor(Math.hypot(a.x - b.x, a.y - b.y) * 2.2), owner: a.owner });
              else events.push({ t: 'hit', x: b.x, y: b.y, melee: true, building: false });
              b.lastHitTick = tick;
            }
          }
        }
        if (tick % 9 === 0) {
          const a = battle[(PR() * battle.length) | 0];
          projectiles.push({ id: pid++, kind: tick % 27 === 0 ? 'stone' : tick % 18 === 0 ? 'fire' : 'bolt', x0: a.x, y0: a.y, x1: 31 + PR() * 2, y1: 31 + PR() * 2, t0: tick, t1: tick + 24, owner: a.owner });
        }
      }
      for (let i = projectiles.length - 1; i >= 0; i--) {
        const p = projectiles[i];
        if (tick >= p.t1) {
          events.push({ t: 'hit', x: p.x1, y: p.y1, melee: false, building: false });
          projectiles.splice(i, 1);
        }
      }
      if (tick % 4 === 0) updateFog();
    },
    cmd() {},
    get(id: number) { return ents.get(id); },
    canPlace(_o: number, type: string, cx: number, cy: number) {
      const sz = BUILDINGS[type]?.size ?? 1;
      for (let y = cy; y < cy + sz; y++) for (let x = cx; x < cx + sz; x++) if (x < 0 || y < 0 || x >= S || y >= S || occ[y * S + x] || terrain[y * S + x] >= 3) return false;
      return true;
    },
    canAfford: () => true,
    passable: () => true,
    smartCommand: () => null,
    options: () => [],
    buildOptions: () => [],
    unitStats: () => ({ hp: 1, atk: 1, range: 0, armor: [0, 0], speed: 1, reload: 1, los: 5 }),
    near: () => [],
    hash: () => 0,
    debugSpawn: () => null,
    debugGive() {},
    stuckUnits: () => [],
    perfMs: () => 0,
    /** dev helper: kill an entity (death / rubble display) */
    kill(id: number) {
      const e = ents.get(id);
      if (!e || e.dead) return;
      e.dead = true; e.deadAt = this.tick; e.hp = 0;
      const list = e.cls === 'unit' ? units : e.cls === 'building' ? buildings : resources;
      const i = list.indexOf(e);
      if (i >= 0) list.splice(i, 1);
      events.push(e.cls === 'resource' ? { t: 'depleted', x: e.x, y: e.y, type: e.type } : { t: 'died', x: e.x, y: e.y, id, owner: e.owner, cls: e.cls, type: e.type });
    },
  };
  return sim as unknown as Sim;
}
