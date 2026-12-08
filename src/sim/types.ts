// OWNER: integration (shared contract — change only via the lead; see docs/CONTRACT.md)
// Public shape of the simulation. The sim is deterministic, fixed-tick, and has NO DOM / Pixi imports
// so it can run headless (tools/simtest.ts) and fast-forwarded (?autotest).

export const TICK_HZ = 20;
export const DT = 1 / TICK_HZ;

export type Res = 'food' | 'wood' | 'gold' | 'stone';
export const RES: Res[] = ['food', 'wood', 'gold', 'stone'];
export type Cost = Partial<Record<Res, number>>;
export type CivId = 'britons' | 'spanish' | 'chinese' | 'aztec';
export type Difficulty = 'easy' | 'normal' | 'hard';
export type PlayerKind = 'human' | 'ai' | 'bot';

/** Terrain codes stored in Sim.terrain (Uint8Array, index = cy * size + cx). */
export const T_MEADOW = 0; // open grass, buildable
export const T_DIRT = 1; // paths / trodden earth, buildable
export const T_FOREST = 2; // dark forest floor (walkable when no tree stands on it), buildable once cleared
export const T_SHORE = 3; // sandy bank beside water, walkable, NOT buildable
export const T_SHALLOWS = 4; // ford, walkable (slower), NOT buildable
export const T_DEEP = 5; // river, impassable

export interface PlayerSetup {
  civ: CivId;
  kind: PlayerKind;
  difficulty?: Difficulty; // for kind 'ai'
  name?: string;
  /** Team hue in degrees (HSV). Player 0 default 220 (cobalt), player 1 default 4 (vermilion). */
  hue: number;
}

export interface MatchConfig {
  seed: number;
  mapSize: number; // cells per side (default 64)
  players: PlayerSetup[]; // index = player id. Phase 1: exactly 2.
  /** Seconds a finished wonder must stand to win. */
  wonderHoldSec?: number;
  /** Reveal whole map for player ids listed (debug). */
  reveal?: number[];
}

export type EntClass = 'unit' | 'building' | 'resource';
export type Anim = 'idle' | 'walk' | 'attack' | 'work' | 'die';

/**
 * Screen-space facing, clockwise starting at screen-south (toward the viewer).
 * 0=S 1=SW 2=W 3=NW 4=N 5=NE 6=E 7=SE. Use dirFromVec() in src/iso.ts.
 */
export type Dir8 = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type OrderType =
  | 'move'
  | 'attackMove'
  | 'attack'
  | 'gather'
  | 'build' // build or repair `target`
  | 'dropoff'
  | 'heal'
  | 'hold';

export interface Order {
  type: OrderType;
  x: number;
  y: number;
  target: number; // entity id or 0
}

export interface QueueItem {
  kind: 'unit' | 'tech';
  id: string; // unit def id or tech id (age-ups are techs 'age2' | 'age3' | 'age4')
  t: number; // seconds done
  total: number; // seconds needed
}

/** One struct for everything on the map. Fields not relevant to a class keep their defaults. */
export interface Ent {
  id: number; // > 0, never reused
  cls: EntClass;
  type: string; // def id: unit id, building id, or resource type ('tree-oak','tree-pine','berries','gold','stone','fish','deer','boar')
  owner: number; // player id, -1 = gaia
  /** Cell-space position (float). Units: feet. Buildings: footprint centre. Resources: centre of their cell(s). */
  x: number;
  y: number;
  /** Previous-tick position (render interpolation). */
  px: number;
  py: number;
  hp: number;
  maxHp: number;
  dead: boolean; // true once removed from play (may linger for a death/rubble display, see deadAt)
  deadAt: number; // tick of death, 0 if alive

  // ---- unit ----
  dir: Dir8;
  anim: Anim;
  animStart: number; // tick when `anim` began
  order: Order | null; // current order (null = idle)
  orders: Order[]; // shift-queued orders after the current one
  carryRes: Res | null;
  carryN: number;
  /** Variant for art (villagers: 0 = male, 1 = female). */
  variant: number;
  /** Tick of last successful position progress while having a move-type order (stuck detection). */
  lastProgressTick: number;
  /** id of entity currently being attacked/worked, 0 if none (for render facing/effects). */
  targetId: number;

  // ---- building ----
  size: number; // footprint cells per side (also set for resources: 1)
  cx: number; // top-left (min x, min y) cell of footprint
  cy: number;
  progress: number; // construction 0..1 ; 1 = complete
  queue: QueueItem[]; // production queue (front is active)
  rallyX: number; // -1 if unset
  rallyY: number;
  rallyTarget: number; // entity id (e.g. a resource) or 0
  lastHitTick: number; // tick last damaged (0 never) — render damage flash / UI alerts

  // ---- resource ----
  amount: number; // remaining resource
  resType: Res | null; // what it yields
}

export interface PlayerStats {
  unitsTrained: number;
  unitsLost: number;
  unitsKilled: number;
  buildingsBuilt: number;
  buildingsLost: number;
  buildingsRazed: number;
  gathered: Record<Res, number>;
  techs: number;
}

export interface PlayerState {
  id: number;
  civ: CivId;
  kind: PlayerKind;
  difficulty: Difficulty;
  name: string;
  hue: number;
  res: Record<Res, number>;
  pop: number;
  popCap: number;
  age: 1 | 2 | 3 | 4;
  techs: Set<string>;
  /** Fog per cell: 0 unexplored, 1 explored (remembered), 2 visible now. */
  fog: Uint8Array;
  stats: PlayerStats;
  defeated: boolean;
  /** Seconds left until wonder victory, -1 if no finished wonder. */
  wonderLeft: number;
  /** Time-stamped milestones for the probe: e.g. {age2: 412.5, firstAttack: 655} (seconds). */
  milestones: Record<string, number>;
}

export interface Projectile {
  id: number;
  kind: 'arrow' | 'bolt' | 'stone' | 'fire';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  t0: number; // launch tick
  t1: number; // impact tick
  owner: number;
}

export type SimEvent =
  | { t: 'hit'; x: number; y: number; melee: boolean; building: boolean }
  | { t: 'shoot'; x: number; y: number; kind: Projectile['kind'] }
  | { t: 'chop' | 'mine' | 'forage' | 'farm' | 'hammer'; x: number; y: number }
  | { t: 'died'; x: number; y: number; id: number; owner: number; cls: EntClass; type: string }
  | { t: 'placed'; id: number; owner: number; x: number; y: number }
  | { t: 'built'; id: number; owner: number; x: number; y: number; type: string }
  | { t: 'trained'; id: number; owner: number; x: number; y: number; type: string }
  | { t: 'researched'; owner: number; tech: string }
  | { t: 'ageUp'; owner: number; age: number }
  | { t: 'underAttack'; owner: number; x: number; y: number; building: boolean }
  | { t: 'depleted'; x: number; y: number; type: string }
  | { t: 'error'; owner: number; msg: string } // e.g. "Not enough wood", "Need more houses", "Can't build there"
  | { t: 'wonder'; owner: number; phase: 'started' | 'finished' | 'destroyed' }
  | { t: 'gameOver'; winner: number; reason: 'conquest' | 'wonder' | 'resign' };

export type Command =
  | { c: 'move'; ids: number[]; x: number; y: number; queue?: boolean; attackMove?: boolean }
  | { c: 'attack'; ids: number[]; target: number; queue?: boolean }
  | { c: 'gather'; ids: number[]; target: number; queue?: boolean }
  /** Place a foundation (cost deducted now, refunded on cancel) and send `ids` to build it. */
  | { c: 'build'; ids: number[]; type: string; cx: number; cy: number; queue?: boolean }
  /** Help build / repair an existing building. */
  | { c: 'repair'; ids: number[]; target: number; queue?: boolean }
  | { c: 'heal'; ids: number[]; target: number }
  | { c: 'train'; building: number; unit: string }
  | { c: 'research'; building: number; tech: string }
  | { c: 'cancelQueue'; building: number; index: number }
  | { c: 'rally'; building: number; x: number; y: number; target?: number }
  | { c: 'stop'; ids: number[] }
  | { c: 'delete'; ids: number[] }
  /** Market: sell 100 of `res` for gold, or buy 100 of `res` with gold. */
  | { c: 'trade'; owner: number; res: Res; buy: boolean }
  | { c: 'resign'; owner: number }
  /** (sim lane addition) Several commands issued as one — returned by smartCommand for mixed selections. */
  | { c: 'multi'; cmds: Command[] };

export interface Sim {
  readonly cfg: MatchConfig;
  readonly size: number;
  tick: number;
  /** Seconds of game time = tick * DT. */
  readonly time: number;
  terrain: Uint8Array;
  /** All live entities + recently dead ones (kept ~3 s for death display, then removed). */
  ents: Map<number, Ent>;
  /** Convenience lists of LIVE entities, maintained by the sim (do not mutate). */
  units: Ent[];
  buildings: Ent[];
  resources: Ent[];
  players: PlayerState[];
  projectiles: Projectile[];
  /** Events of the most recent step() calls. The main loop clears it after consumers have read it. */
  events: SimEvent[];
  /** -1 while running, else the winning player id. */
  winner: number;

  step(): void;
  /** Issue a command for a player. Invalid commands are ignored (with an 'error' event where useful). */
  cmd(owner: number, c: Command): void;

  // ---- queries (pure) ----
  get(id: number): Ent | undefined;
  /** Can `owner` place building `type` with top-left cell (cx,cy)? Checks terrain, occupancy, explored fog. */
  canPlace(owner: number, type: string, cx: number, cy: number): boolean;
  canAfford(owner: number, cost: Cost): boolean;
  /** Is the cell walkable right now (terrain + buildings + trees/resources)? */
  passable(cx: number, cy: number): boolean;
  /** What would a right-click by these units on (x,y)/target do? Returns the command to issue (or null). */
  smartCommand(owner: number, ids: number[], x: number, y: number, target: number, queue: boolean): Command | null;
  /** Units/buildings a production building can currently make, with reasons when locked. */
  options(buildingId: number): ProductionOption[];
  /** Buildings a villager of `owner` can place right now. */
  buildOptions(owner: number): ProductionOption[];
  /** Effective (tech/civ-modified) stats for display and AI evaluation. */
  unitStats(owner: number, unitId: string): EffectiveUnitStats;
  /** Entities within radius (cells) of a point; optional filter. */
  near(x: number, y: number, r: number, filter?: (e: Ent) => boolean): Ent[];
  /** FNV-style hash of sim state for determinism checks. */
  hash(): number;

  // ---- debug / test hooks (used by tools/simtest.ts, the probe and ?debug) ----
  /** Spawn a finished unit or building (type = def id) or resource for `owner` at cell-space (x,y). */
  debugSpawn(owner: number, type: string, x: number, y: number): Ent | null;
  debugGive(owner: number, res: Cost): void;
  /** Units that have a move-type order but made no progress for >= `sec` seconds. */
  stuckUnits(sec: number): Ent[];
  /** Average ms per step() over the last ~100 steps. */
  perfMs(): number;
}

export interface ProductionOption {
  kind: 'unit' | 'tech' | 'building';
  id: string;
  name: string;
  cost: Cost;
  time: number;
  enabled: boolean; // age + prerequisites met and not already researched/queued
  affordable: boolean;
  /** Short reason when !enabled, e.g. "Requires Palisade Age". */
  reason?: string;
  hotkey: string; // single uppercase letter
  desc: string;
}

export interface EffectiveUnitStats {
  hp: number;
  atk: number;
  range: number;
  armor: [number, number];
  speed: number;
  reload: number;
  los: number;
}
