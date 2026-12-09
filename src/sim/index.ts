// OWNER: sim
// createSim(): the deterministic 20 Hz simulation behind the `Sim` interface (see ./types.ts).
import { BUILDINGS, GATHER, UNITS, WONDER_HOLD_SEC } from '../data/defs';
import { updateBuilding, updateProjectiles } from './buildings';
import { buildOptions, execCommand, options, smartCommand } from './commands';
import { updateFog } from './fog';
import { DT, T_DEEP, type Command, type Cost, type EffectiveUnitStats, type Ent, type MatchConfig, type ProductionOption, type Res, type Sim } from './types';
import { separate, updateUnit } from './units';
import { World, type E } from './world';

const PATH_BUDGET = 9000; // A* node expansions per tick

class SimImpl extends World implements Sim {
  private perf = new Float64Array(100);
  private perfN = 0;
  /** All step durations (ms), for tools/simtest percentiles. */
  perfLog: number[] | null = null;

  constructor(cfg: MatchConfig) {
    super(cfg);
    for (const p of this.players) updateFog(this, p);
  }

  step(): void {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    this.inStep = true;
    this.tick++;
    const tick = this.tick;
    this.pf.budget = PATH_BUDGET;
    const units = this.units;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      u.px = u.x;
      u.py = u.y;
    }
    this.rebuildBuckets();
    // rotate the start index so path-budget starvation is shared fairly
    const n = units.length;
    const off = n ? tick % n : 0;
    for (let k = 0; k < n; k++) {
      const u = units[(k + off) % n];
      if (!u.dead) updateUnit(this, u);
    }
    separate(this);
    const bs = this.buildings;
    for (let i = 0; i < bs.length; i++) updateBuilding(this, bs[i]);
    updateProjectiles(this);
    this.inStep = false;
    this.flushDeaths();
    // corpses linger for display, then go
    if (tick % 10 === 0 && this.corpses.length) {
      let m = 0;
      for (let i = 0; i < this.corpses.length; i++) {
        const c = this.corpses[i];
        if (tick - c.deadAt >= (c.cls === 'building' ? 120 : 60)) this.ents.delete(c.id);
        else this.corpses[m++] = c;
      }
      this.corpses.length = m;
    }
    for (const p of this.players) {
      if ((tick + p.id * 2) % 5 === 0) updateFog(this, p);
      if (p.wonderLeft > 0 && this.winner < 0) {
        p.wonderLeft -= DT;
        if (p.wonderLeft <= 0) {
          p.wonderLeft = 0;
          for (const o of this.players) if (o !== p) o.defeated = true;
          this.declare('wonder');
        }
      }
    }
    if (t0) {
      const ms = performance.now() - t0;
      this.perf[this.perfN++ % 100] = ms;
      if (this.perfLog) this.perfLog.push(ms);
    }
  }

  cmd(owner: number, c: Command): void {
    execCommand(this, owner, c);
    this.flushDeaths();
  }

  smartCommand(owner: number, ids: number[], x: number, y: number, target: number, queue: boolean): Command | null {
    return smartCommand(this, owner, ids, x, y, target, queue);
  }
  options(buildingId: number): ProductionOption[] {
    return options(this, buildingId);
  }
  buildOptions(owner: number): ProductionOption[] {
    return buildOptions(this, owner);
  }

  unitStats(owner: number, unitId: string): EffectiveUnitStats {
    const p = this.players[owner];
    const s = p?.ust[unitId];
    if (s) return { hp: s.hp, atk: s.atk, range: s.range, armor: [s.armor[0], s.armor[1]], speed: s.speed, reload: s.reload, los: s.los };
    const b = p?.bst[unitId];
    const bd = BUILDINGS[unitId];
    if (b && bd) return { hp: Math.round(b.hp), atk: b.atk, range: b.range, armor: [b.armor[0], b.armor[1]], speed: 0, reload: bd.reload ?? 0, los: b.los };
    return { hp: 0, atk: 0, range: 0, armor: [0, 0], speed: 0, reload: 0, los: 0 };
  }

  hash(): number {
    let h = 0x811c9dc5;
    const mix = (v: number) => {
      h ^= v | 0;
      h = Math.imul(h, 0x01000193);
    };
    mix(this.tick);
    mix(this.rng.s);
    mix(this.nextId);
    for (const e of this.ents.values()) {
      if (e.cls === 'resource') { mix(e.id); mix(e.amount); continue; }
      mix(e.id); mix(e.owner); mix(Math.round(e.x * 1000)); mix(Math.round(e.y * 1000)); mix(Math.round(e.hp * 100));
      mix(Math.round(e.progress * 10000)); mix(e.carryN); mix(e.dead ? 1 : 0); mix(e.queue.length); mix(e.dir);
    }
    for (const p of this.players) {
      mix(Math.round(p.res.food * 100)); mix(Math.round(p.res.wood * 100)); mix(Math.round(p.res.gold * 100)); mix(Math.round(p.res.stone * 100));
      mix(p.pop); mix(p.popCap); mix(p.age); mix(p.techs.size); mix(p.stats.unitsKilled); mix(p.stats.unitsLost);
    }
    mix(this.projectiles.length);
    return h >>> 0;
  }

  debugSpawn(owner: number, type: string, x: number, y: number): Ent | null {
    if (UNITS[type]) return this.addUnit(owner, type, x, y);
    const bd = BUILDINGS[type];
    if (bd) {
      const cx = Math.round(x - bd.size / 2), cy = Math.round(y - bd.size / 2);
      const S = this.size;
      if (!this.players[owner] || cx < 0 || cy < 0 || cx + bd.size > S || cy + bd.size > S) return null;
      for (let yy = cy; yy < cy + bd.size; yy++) {
        for (let xx = cx; xx < cx + bd.size; xx++) {
          if (this.occ[yy * S + xx] || this.terrain[yy * S + xx] === T_DEEP) return null;
        }
      }
      const b = this.addBuilding(owner, type, cx, cy, true);
      if (b) this.recalcPop(this.players[owner]);
      if (b && type === 'wonder') {
        this.players[owner].wonderLeft = this.cfg.wonderHoldSec ?? WONDER_HOLD_SEC;
        this.events.push({ t: 'wonder', owner, phase: 'finished' });
      }
      return b;
    }
    if (GATHER.amount[type] !== undefined) return this.addResource(type, Math.floor(x), Math.floor(y));
    return null;
  }

  debugGive(owner: number, res: Cost): void {
    const p = this.players[owner];
    if (!p) return;
    for (const k of Object.keys(res) as Res[]) if (p.res[k] !== undefined) p.res[k] += res[k] ?? 0;
  }

  stuckUnits(sec: number): Ent[] {
    const lim = sec * 20;
    const out: Ent[] = [];
    for (const u of this.units) {
      if (u.order && !u.dead && this.tick - u.lastProgressTick >= lim) out.push(u);
    }
    return out;
  }

  perfMs(): number {
    const n = Math.min(this.perfN, 100);
    if (!n) return 0;
    let s = 0;
    for (let i = 0; i < n; i++) s += this.perf[i];
    return s / n;
  }
}

export function createSim(cfg: MatchConfig): Sim {
  return new SimImpl(cfg);
}

export type { E };
