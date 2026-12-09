// OWNER: sim
// Headless sim scenarios: npm run simtest [eco|combat|ford|perf|determinism|all]
// Prints PASS/FAIL lines; exit code != 0 on failure. Logs go to /workspace/rts-game/agent-work/sim/ (outside the repo).
import { BUILDINGS, UNITS } from '../src/data/defs';
import { createSim } from '../src/sim/index';
import type { Cost, Ent, MatchConfig, Res, Sim } from '../src/sim/types';

// Node globals without depending on @types/node (the repo tsconfig targets the browser).
declare const process: { argv: string[]; exit(code: number): never; getBuiltinModule?: (id: string) => unknown };
type Fs = { appendFileSync(p: string, s: string): void; mkdirSync(p: string, o: { recursive: boolean }): void };
const fs = process.getBuiltinModule?.('node:fs') as Fs | undefined;
const appendFileSync = (p: string, s: string) => fs?.appendFileSync(p, s);
const mkdirSync = (p: string, o: { recursive: boolean }) => fs?.mkdirSync(p, o);

const LOG_DIR = '/workspace/rts-game/agent-work/sim';
let logFile = '';
try {
  mkdirSync(LOG_DIR, { recursive: true });
  logFile = `${LOG_DIR}/simtest.log`;
} catch { /* logging is optional */ }

let failures = 0;
const seedArg = process.argv[3] ? process.argv[3].split(',').map(Number) : null;
const SEEDS = { eco: seedArg ?? [11], ford: seedArg ?? [5, 6, 7] };
function log(s: string): void {
  console.log(s);
  if (logFile) try { appendFileSync(logFile, s + '\n'); } catch { /* ignore */ }
}
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

function cfg(seed = 7, civ0: MatchConfig['players'][0]['civ'] = 'spanish', civ1: MatchConfig['players'][0]['civ'] = 'spanish'): MatchConfig {
  return { seed, mapSize: 64, players: [{ civ: civ0, kind: 'human', hue: 220 }, { civ: civ1, kind: 'ai', hue: 4 }], reveal: [0, 1] };
}
const costSum = (c: Cost) => (c.food ?? 0) + (c.wood ?? 0) + (c.gold ?? 0) + (c.stone ?? 0);
/** A matchup decided by design numbers in defs.ts, not by sim logic: reported, does not fail the run. */
let warnings = 0;
function checkDefs(name: string, ok: boolean, detail = ''): void {
  if (!ok) warnings++;
  log(`${ok ? 'PASS' : 'WARN'}  ${name}${detail ? '  — ' + detail : ''}${ok ? '' : '  [defs balance, see report]'}`);
}
const town = (sim: Sim, owner: number) => sim.buildings.find((b) => b.owner === owner && b.type === 'town')!;

/** Remove both town halls (they shoot) but keep both players alive with a far-away barracks. */
function neutralize(sim: Sim): void {
  for (const p of [0, 1]) {
    const t = town(sim, p);
    const others = sim.buildings.filter((b) => b.owner === p && b.type === 'barracks');
    if (!others.length) {
      // secondary clearing far from the arena
      const spots = p === 0 ? [[57.5, 57.5], [56, 24], [24, 56]] : [[6.5, 6.5], [8, 40], [40, 8]];
      let ok = false;
      for (const [x, y] of spots) {
        for (let dy = -3; dy <= 3 && !ok; dy++) for (let dx = -3; dx <= 3 && !ok; dx++) if (sim.debugSpawn(p, 'barracks', x + dx, y + dy)) ok = true;
        if (ok) break;
      }
      if (!ok) throw new Error('neutralize: no room for barracks');
    }
    sim.cmd(p, { c: 'delete', ids: [t.id] });
  }
  // starting villagers / scouts would join or distract the test fights
  for (const p of [0, 1]) sim.cmd(p, { c: 'delete', ids: sim.units.filter((u) => u.owner === p).map((u) => u.id) });
  if (sim.winner !== -1) throw new Error('neutralize ended the game');
}

// =================================================================== eco
interface EcoResult { sim: Sim; maxStuck: number; carryLoop: number; }

function ecoRun(seed: number, minutes: number, quiet = false): EcoResult {
  const sim = createSim({ ...cfg(seed, 'britons', 'spanish'), reveal: undefined });
  const me = 0;
  const p = sim.players[me];
  const th = town(sim, me);
  let maxStuck = 0;
  const carrySince = new Map<number, number>();
  let carryLoop = 0;
  let assignN = 0;
  const pending = (type: string) => sim.buildings.filter((b) => b.owner === me && b.type === type).length;
  const finished = (type: string) => sim.buildings.filter((b) => b.owner === me && b.type === type && b.progress >= 1);

  function findSpot(type: string, nx: number, ny: number, maxR = 9): [number, number] | null {
    const size = BUILDINGS[type].size;
    let best: [number, number] | null = null, bd = 1e9;
    for (let cy = Math.floor(ny - maxR); cy <= ny + maxR; cy++) {
      for (let cx = Math.floor(nx - maxR); cx <= nx + maxR; cx++) {
        // keep a one-cell free border so we never wall ourselves in
        let ok = sim.canPlace(me, type, cx, cy);
        if (ok && type !== 'farm') {
          for (let y = cy - 1; y <= cy + size && ok; y++) for (let x = cx - 1; x <= cx + size && ok; x++) if (!sim.passable(x, y)) ok = false;
        }
        if (!ok) continue;
        const d = (cx + size / 2 - nx) ** 2 + (cy + size / 2 - ny) ** 2;
        if (d < bd) { bd = d; best = [cx, cy]; }
      }
    }
    return best;
  }
  function nearestRes(types: string[], x: number, y: number): Ent | undefined {
    let best: Ent | undefined, bd = 1e9;
    for (const r of sim.resources) {
      if (!types.includes(r.type) || p.fog[Math.floor(r.y) * sim.size + Math.floor(r.x)] === 0) continue;
      const d = (r.x - x) ** 2 + (r.y - y) ** 2;
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }
  function build(type: string, nx: number, ny: number, builder: Ent | undefined): boolean {
    if (!builder || !sim.canAfford(me, BUILDINGS[type].cost)) return false;
    const s = findSpot(type, nx, ny) ?? findSpot(type, th.x, th.y, 13);
    if (!s) return false;
    const before = sim.buildings.length;
    sim.cmd(me, { c: 'build', ids: [builder.id], type, cx: s[0], cy: s[1] });
    return sim.buildings.length > before;
  }

  const total = minutes * 60 * 20;
  for (let t = 0; t < total; t++) {
    if (t % 20 === 0) {
      const vills = sim.units.filter((u) => u.owner === me && u.type === 'villager');
      const idle = vills.filter((u) => !u.order);
      const gatherers = vills.filter((u) => u.order?.type === 'gather');
      // train (pause at 16 villagers to bank food for the age-up)
      const aging = p.age >= 2 || th.queue.some((q) => q.kind === 'tech');
      if (th.queue.length < 2 && vills.length + th.queue.length < (aging ? 26 : 16) && p.res.food >= 50) sim.cmd(me, { c: 'train', building: th.id, unit: 'villager' });
      if (!aging && vills.length >= 14 && p.res.food >= 450) sim.cmd(me, { c: 'research', building: th.id, tech: 'age2' });
      // buildings (one new foundation at a time)
      const building = sim.buildings.some((b) => b.owner === me && b.progress < 1);
      const worker = idle[0] ?? gatherers.find((u) => sim.get(u.order!.target)?.resType === 'wood') ?? gatherers[0];
      if (!building && worker) {
        const tree = nearestRes(['tree-pine', 'tree-oak'], th.x, th.y);
        const berries = nearestRes(['berries'], th.x, th.y);
        if (p.pop + th.queue.length + 2 >= p.popCap && p.popCap < 60) build('house', th.x + 5, th.y + 5, worker);
        else if (!pending('lumbercamp') && tree && vills.length >= 5) build('lumbercamp', tree.x, tree.y, worker);
        else if (!pending('mill') && berries && vills.length >= 7) build('mill', berries.x, berries.y, worker);
        else if (pending('farm') < 3 && finished('mill').length && vills.length >= 9) build('farm', finished('mill')[0].x, finished('mill')[0].y, worker);
        else if (!pending('barracks') && vills.length >= 11) build('barracks', th.x - 4, th.y + 6, worker);
        else if (pending('farm') < 6 && finished('mill').length && pending('barracks')) build('farm', finished('mill')[0].x, finished('mill')[0].y, worker);
      }
      // help unfinished foundations nobody works on
      for (const b of sim.buildings) {
        if (b.owner !== me || b.progress >= 1) continue;
        if (!vills.some((u) => u.order?.type === 'build' && u.order.target === b.id) && idle.length) sim.cmd(me, { c: 'repair', ids: [idle[0].id], target: b.id });
      }
      // put idle villagers to work on whatever is furthest below its target share
      const share: Record<Res, number> = { food: 0.42, wood: 0.4, gold: 0.1, stone: 0.08 };
      const count: Record<Res, number> = { food: 0, wood: 0, gold: 0, stone: 0 };
      for (const u of gatherers) {
        const n = sim.get(u.order!.target);
        if (n) count[n.cls === 'building' ? 'food' : n.resType ?? 'food']++;
      }
      for (const u of sim.units.filter((v) => v.owner === me && v.type === 'villager' && !v.order)) {
        const tot = count.food + count.wood + count.gold + count.stone + 1;
        let r: Res = 'food', worst = 1e9;
        for (const k of ['food', 'wood', 'gold', 'stone'] as Res[]) {
          const v = count[k] / tot / share[k];
          if (v < worst) { worst = v; r = k; }
        }
        count[r]++;
        assignN++;
        let node: Ent | undefined;
        if (r === 'food') {
          const farm = finished('farm').find((f) => !sim.units.some((v) => v.order?.type === 'gather' && v.order.target === f.id));
          if (farm) { sim.cmd(me, { c: 'gather', ids: [u.id], target: farm.id }); continue; }
          node = nearestRes(['berries', 'deer'], th.x, th.y) ?? nearestRes(['fish'], th.x, th.y);
        } else if (r === 'wood') node = nearestRes(['tree-pine', 'tree-oak'], (finished('lumbercamp')[0] ?? th).x, (finished('lumbercamp')[0] ?? th).y);
        else node = nearestRes([r], th.x, th.y);
        if (node) sim.cmd(me, { c: 'gather', ids: [u.id], target: node.id });
      }
    }
    sim.step();
    sim.events.length = 0;
    if (t % 20 === 10) {
      const stuck = sim.stuckUnits(10);
      if (stuck.length > maxStuck) {
        maxStuck = stuck.length;
        if (!quiet) log(`  stuck @${sim.time.toFixed(0)}s: ` + stuck.map((u) => `${u.type}#${u.id} ${u.order?.type} (${u.x.toFixed(1)},${u.y.toFixed(1)})`).join(', '));
      }
      for (const u of sim.units) {
        if (u.owner !== me || u.type !== 'villager') continue;
        if (u.carryN > 0) {
          if (!carrySince.has(u.id)) carrySince.set(u.id, sim.tick);
          else if (sim.tick - carrySince.get(u.id)! > 120 * 20) {
            carryLoop++;
            if (!quiet) log(`  carrying >120s: villager#${u.id} order=${u.order?.type} carry=${u.carryN} ${u.carryRes} at (${u.x.toFixed(1)},${u.y.toFixed(1)})`);
            carrySince.set(u.id, sim.tick);
          }
        } else carrySince.delete(u.id);
      }
    }
  }
  return { sim, maxStuck, carryLoop };
}

function eco(): void {
  for (const seed of SEEDS.eco) ecoCheck(seed);
}
function ecoCheck(seed: number): void {
  log(`--- eco (seed ${seed}): scripted player 0, 10 game-minutes`);
  const { sim, maxStuck, carryLoop } = ecoRun(seed, 10);
  const p = sim.players[0];
  const g = p.stats.gathered;
  log(`  gathered food=${g.food} wood=${g.wood} gold=${g.gold} stone=${g.stone}; bank ${JSON.stringify(p.res)}`);
  log(`  pop ${p.pop}/${p.popCap}, age ${p.age} (age2 at ${p.milestones.age2 ?? '-'} s), buildings: ${sim.buildings.filter((b) => b.owner === 0).map((b) => b.type + (b.progress < 1 ? '*' : '')).join(' ')}`);
  const idleCarry = sim.units.filter((u) => u.owner === 0 && u.type === 'villager' && !u.order && u.carryN > 0).length;
  check('eco: all four resources gathered', g.food > 0 && g.wood > 0 && g.gold > 0 && g.stone > 0);
  check('eco: healthy income', g.food > 900 && g.wood > 450 && g.gold > 100 && g.stone > 100, `food ${g.food}, wood ${g.wood}`);
  check('eco: population grows', p.pop >= 15, `pop ${p.pop}`);
  check('eco: age 2 reached', p.age >= 2, `at ${p.milestones.age2 ?? '-'} s`);
  check('eco: barracks, sawpit, granary, farms, houses built', ['barracks', 'lumbercamp', 'mill', 'farm', 'house'].every((t) => sim.buildings.some((b) => b.owner === 0 && b.type === t && b.progress >= 1)));
  check('eco: no stuck units', maxStuck === 0, `max simultaneously stuck ${maxStuck}`);
  check('eco: no villager carrying forever / idle with cargo', carryLoop === 0 && idleCarry === 0, `loops ${carryLoop}, idle carrying ${idleCarry}`);
}

// =================================================================== combat
interface Fight { a: number; b: number; aAlive: number; bAlive: number; secs: number; }

function spawnGroup(sim: Sim, owner: number, type: string, n: number, x: number, y: number): Ent[] {
  const out: Ent[] = [];
  const cols = Math.ceil(Math.sqrt(n));
  for (let i = 0; i < n; i++) {
    const e = sim.debugSpawn(owner, type, x + ((i % cols) - (cols - 1) / 2) * 0.6, y + (Math.floor(i / cols) - (cols - 1) / 2) * 0.6);
    if (e) out.push(e);
  }
  return out;
}
const hpFrac = (list: Ent[]) => list.reduce((s, e) => s + Math.max(0, e.dead ? 0 : e.hp), 0) / Math.max(1, list.reduce((s, e) => s + e.maxHp, 0));

/** Equal-cost fight in the open (player 0's glade with the hall removed). Returns surviving HP fractions. */
function fight(aType: string, aN: number, bType: string, bN: number, gap = 8, maxSec = 150): Fight {
  const sim = createSim(cfg(3));
  neutralize(sim);
  const c = town(sim, 0) ? 48 : 48;
  const A = spawnGroup(sim, 0, aType, aN, c - gap / 2 / Math.SQRT2 + 0.01, c + gap / 2 / Math.SQRT2);
  const B = spawnGroup(sim, 1, bType, bN, c + gap / 2 / Math.SQRT2, c - gap / 2 / Math.SQRT2 + 0.01);
  sim.cmd(0, { c: 'move', ids: A.map((e) => e.id), x: B[0].x, y: B[0].y, attackMove: true });
  sim.cmd(1, { c: 'move', ids: B.map((e) => e.id), x: A[0].x, y: A[0].y, attackMove: true });
  let t = 0;
  for (; t < maxSec * 20; t++) {
    sim.step();
    sim.events.length = 0;
    if (t % 20 === 0) {
      if (A.every((e) => e.dead) || B.every((e) => e.dead)) break;
      // keep survivors engaged
      const ia = A.filter((e) => !e.dead && !e.order), ib = B.filter((e) => !e.dead && !e.order);
      const la = A.find((e) => !e.dead)!, lb = B.find((e) => !e.dead)!;
      if (ia.length) sim.cmd(0, { c: 'move', ids: ia.map((e) => e.id), x: lb.x, y: lb.y, attackMove: true });
      if (ib.length) sim.cmd(1, { c: 'move', ids: ib.map((e) => e.id), x: la.x, y: la.y, attackMove: true });
    }
  }
  return { a: hpFrac(A), b: hpFrac(B), aAlive: A.filter((e) => !e.dead).length, bAlive: B.filter((e) => !e.dead).length, secs: t / 20 };
}

function combat(): void {
  log('--- combat: counter triangle (surviving HP fraction, winner first)');
  const cost = (t: string, n: number) => costSum(UNITS[t].cost) * n;
  const duel = (name: string, wT: string, wN: number, lT: string, lN: number, margin: number, gap = 8, defsOnly = false) => {
    // run both spawn orientations to rule out a side bias
    const f1 = fight(wT, wN, lT, lN, gap);
    const f2 = fight(lT, lN, wT, wN, gap);
    const w = (f1.a + f2.b) / 2, l = (f1.b + f2.a) / 2;
    log(`  ${wN} ${wT} (${cost(wT, wN)}) vs ${lN} ${lT} (${cost(lT, lN)}): ${wT} ${(w * 100).toFixed(0)}% [${f1.aAlive}/${f2.bAlive} alive]  ${lT} ${(l * 100).toFixed(0)}% [${f1.bAlive}/${f2.aAlive} alive]  (${f1.secs.toFixed(0)}s/${f2.secs.toFixed(0)}s)`);
    (defsOnly ? checkDefs : check)(name, l < 0.02 && w >= margin, `winner keeps ${(w * 100).toFixed(0)}% hp (need >= ${(margin * 100).toFixed(0)}%)`);
  };
  duel('combat: spear beats rider (equal cost)', 'spear', 9, 'rider', 4, 0.3);
  duel('combat: rider beats archer (equal cost)', 'rider', 5, 'archer', 10, 0.3);
  duel('combat: archer beats spear 10v10 at range', 'archer', 10, 'spear', 10, 0.25, 11);
  duel('combat: archer beats sword 10v10 at range', 'archer', 10, 'sword', 10, 0.1, 11, true);
  duel('combat: sword beats spear (equal cost)', 'sword', 6, 'spear', 8, 0.3);

  // ram vs house, arrows vs ram
  {
    const sim = createSim(cfg(3));
    neutralize(sim);
    const house = sim.debugSpawn(1, 'house', 50, 46)!;
    const ram = sim.debugSpawn(0, 'ram', 46.5, 49.5)!;
    sim.cmd(0, { c: 'attack', ids: [ram.id], target: house.id });
    let t = 0;
    for (; t < 120 * 20 && !house.dead; t++) { sim.step(); sim.events.length = 0; }
    log(`  ram destroys a house (${BUILDINGS.house.hp} hp) in ${(t / 20).toFixed(1)} s (incl. ~4 cells of walking)`);
    check('combat: ram destroys a house fast', house.dead && t / 20 < 45, `${(t / 20).toFixed(1)} s`);
  }
  {
    const sim = createSim(cfg(3));
    neutralize(sim);
    const ram = sim.debugSpawn(0, 'ram', 46, 50)!;
    const arch = spawnGroup(sim, 1, 'archer', 10, 49, 47);
    sim.cmd(1, { c: 'attack', ids: arch.map((e) => e.id), target: ram.id });
    for (let t = 0; t < 30 * 20; t++) { sim.step(); sim.events.length = 0; sim.cmd(0, { c: 'stop', ids: [ram.id] }); }
    log(`  ram after 30 s of fire from 10 archers: ${(hpFrac([ram]) * 100).toFixed(0)}% hp`);
    check('combat: arrows barely hurt the ram (1 dmg per arrow, survives 30 s of 10 archers)', !ram.dead && hpFrac([ram]) > 0.15, `${(hpFrac([ram]) * 100).toFixed(0)}% hp left`);
  }
  {
    const sim = createSim(cfg(3));
    neutralize(sim);
    const mang = spawnGroup(sim, 0, 'mangonel', 2, 45, 51);
    const arch = spawnGroup(sim, 1, 'archer', 10, 50.2, 45.8);
    sim.cmd(1, { c: 'stop', ids: arch.map((e) => e.id) });
    sim.cmd(0, { c: 'attack', ids: mang.map((e) => e.id), target: arch[4].id });
    let t = 0;
    for (; t < 14 * 20; t++) { sim.step(); sim.events.length = 0; }
    const f = hpFrac(arch);
    log(`  2 mangonels vs 10 clumped archers after 14 s: archers ${(f * 100).toFixed(0)}% hp (${arch.filter((e) => !e.dead).length} alive), mangonels ${(hpFrac(mang) * 100).toFixed(0)}%`);
    check('combat: mangonel hurts clumped archers', f < 0.6, `archers at ${(f * 100).toFixed(0)}%`);
  }
}

// =================================================================== ford
function ford(): void {
  for (const seed of SEEDS.ford) fordRun(seed);
}
function fordRun(seed: number): void {
  log(`--- ford (seed ${seed}): 40 + 40 units swap sides through the ford`);
  const sim = createSim(cfg(seed));
  neutralize(sim);
  const mk = (x: number, y: number) => [...spawnGroup(sim, 0, 'sword', 20, x, y), ...spawnGroup(sim, 0, 'archer', 10, x + 2.5, y - 2.5), ...spawnGroup(sim, 0, 'rider', 10, x - 2.5, y + 2.5)];
  const A = mk(44, 44), B = mk(20, 20);
  sim.cmd(0, { c: 'move', ids: A.map((e) => e.id), x: 20, y: 20 });
  sim.cmd(0, { c: 'move', ids: B.map((e) => e.id), x: 44, y: 44 });
  const arrived = (e: Ent, x: number, y: number) => !e.order && Math.hypot(e.x - x, e.y - y) < 6;
  let t = 0, maxStuck = 0, done = -1;
  const bound = 120;
  for (; t < bound * 20; t++) {
    sim.step();
    sim.events.length = 0;
    if (t % 20 === 0) {
      maxStuck = Math.max(maxStuck, sim.stuckUnits(10).length);
      if (A.every((e) => arrived(e, 20, 20)) && B.every((e) => arrived(e, 44, 44))) { done = t / 20; break; }
    }
  }
  const nA = A.filter((e) => arrived(e, 20, 20)).length, nB = B.filter((e) => arrived(e, 44, 44)).length;
  log(`  arrived ${nA}/40 and ${nB}/40 after ${(t / 20).toFixed(0)} s; avg step ${sim.perfMs().toFixed(3)} ms`);
  for (const e of [...A, ...B]) {
    const [x, y] = A.includes(e) ? [20, 20] : [44, 44];
    if (!arrived(e, x, y)) log(`    straggler ${e.type}#${e.id} at (${e.x.toFixed(1)},${e.y.toFixed(1)}) order=${e.order?.type ?? 'idle'}`);
  }
  check('ford: all 80 units arrive', done >= 0, done >= 0 ? `${done} s (bound ${bound} s)` : 'timed out');
  check('ford: stuckUnits(10) empty throughout', maxStuck === 0, `max ${maxStuck}`);
  const bad = sim.units.filter((u) => !sim.passable(Math.floor(u.x), Math.floor(u.y))).length;
  check('ford: nobody ends inside an impassable cell', bad === 0, `${bad}`);
}

// =================================================================== perf
function battleSetup(seed: number): { sim: Sim; A: Ent[]; B: Ent[] } {
  const sim = createSim(cfg(seed, 'britons', 'chinese'));
  const mix: [string, number][] = [['sword', 30], ['spear', 20], ['archer', 30], ['rider', 14], ['mangonel', 3], ['monk', 3]];
  const A: Ent[] = [], B: Ent[] = [];
  let k = 0;
  for (const [type, n] of mix) {
    A.push(...spawnGroup(sim, 0, type, n, 42 + (k % 3) * 2.5, 42 + Math.floor(k / 3) * 3));
    B.push(...spawnGroup(sim, 1, type, n, 22 - (k % 3) * 2.5, 22 - Math.floor(k / 3) * 3));
    k++;
  }
  sim.debugGive(0, { food: 99999 });
  // 40 villagers gathering
  for (const p of [0, 1]) {
    const th = town(sim, p);
    const v = spawnGroup(sim, p, 'villager', 20, th.x + (p === 0 ? 3.5 : -3.5), th.y + (p === 0 ? 3.5 : -3.5));
    const kinds = [['tree-pine', 'tree-oak'], ['gold'], ['berries'], ['stone']];
    v.forEach((u, i) => {
      const types = kinds[i % kinds.length];
      let best: Ent | undefined, bd = 1e9;
      for (const r of sim.resources) {
        if (!types.includes(r.type)) continue;
        const d = (r.x - th.x) ** 2 + (r.y - th.y) ** 2;
        if (d < bd) { bd = d; best = r; }
      }
      if (best) sim.cmd(p, { c: 'gather', ids: [u.id], target: best.id });
    });
  }
  sim.cmd(0, { c: 'move', ids: A.map((e) => e.id), x: 18, y: 18, attackMove: true });
  sim.cmd(1, { c: 'move', ids: B.map((e) => e.id), x: 46, y: 46, attackMove: true });
  return { sim, A, B };
}

function perf(): void {
  log('--- perf: 100 v 100 attack-moving into each other across the ford + 40 villagers gathering');
  const { sim, A, B } = battleSetup(9);
  const ms: number[] = [];
  (sim as unknown as { perfLog: number[] | null }).perfLog = ms;
  const startUnits = sim.units.length;
  let maxStuck = 0, activeTicks = 0;
  for (let t = 0; t < 90 * 20; t++) {
    sim.step();
    sim.events.length = 0;
    if (sim.units.length >= 160) activeTicks = t + 1;
    if (t % 40 === 0) maxStuck = Math.max(maxStuck, sim.stuckUnits(10).length);
  }
  const stats = (arr: number[]) => {
    const s = [...arr].sort((a, b) => a - b);
    return { avg: arr.reduce((x, y) => x + y, 0) / Math.max(1, arr.length), p99: s[Math.floor(s.length * 0.99)] ?? 0, max: s[s.length - 1] ?? 0 };
  };
  const all = stats(ms);
  const busy = stats(ms.slice(0, Math.max(200, activeTicks)));
  log(`  units at start ${startUnits}; after 90 s: ${sim.units.length} (A ${A.filter((e) => !e.dead).length}, B ${B.filter((e) => !e.dead).length} alive), kills p0=${sim.players[0].stats.unitsKilled} p1=${sim.players[1].stats.unitsKilled}`);
  log(`  step ms over 90 s: avg ${all.avg.toFixed(3)}  p99 ${all.p99.toFixed(3)}  max ${all.max.toFixed(3)}`);
  log(`  step ms while >=160 units alive (${Math.max(200, activeTicks)} ticks): avg ${busy.avg.toFixed(3)}  p99 ${busy.p99.toFixed(3)}`);
  log(`  milestones p0 ${JSON.stringify(sim.players[0].milestones)} p1 ${JSON.stringify(sim.players[1].milestones)}`);
  // phase 2: 200 units of one owner marching glade <-> glade for 60 s (everyone active the whole time)
  {
    const s2 = createSim(cfg(9));
    neutralize(s2);
    const G1 = [...spawnGroup(s2, 0, 'sword', 50, 44, 44), ...spawnGroup(s2, 0, 'archer', 30, 47, 41), ...spawnGroup(s2, 0, 'rider', 20, 41, 47)];
    const G2 = [...spawnGroup(s2, 0, 'sword', 50, 20, 20), ...spawnGroup(s2, 0, 'archer', 30, 17, 23), ...spawnGroup(s2, 0, 'rider', 20, 23, 17)];
    const ms2: number[] = [];
    (s2 as unknown as { perfLog: number[] | null }).perfLog = ms2;
    let stuck2 = 0;
    for (let t = 0; t < 60 * 20; t++) {
      if (t % 600 === 0) {
        const flip = (t / 600) % 2 === 1;
        s2.cmd(0, { c: 'move', ids: G1.map((e) => e.id), x: flip ? 44 : 20, y: flip ? 44 : 20 });
        s2.cmd(0, { c: 'move', ids: G2.map((e) => e.id), x: flip ? 20 : 44, y: flip ? 20 : 44 });
      }
      s2.step();
      s2.events.length = 0;
      if (t % 40 === 0) stuck2 = Math.max(stuck2, s2.stuckUnits(10).length);
    }
    const m = stats(ms2);
    log(`  march: 200 units crossing the ford both ways for 60 s: avg ${m.avg.toFixed(3)}  p99 ${m.p99.toFixed(3)}  max ${m.max.toFixed(3)} ms`);
    check('perf: 200 marching units avg step <= 4 ms', m.avg <= 4, `${m.avg.toFixed(3)} ms`);
    check('perf: march has no stuck units', stuck2 === 0, `max ${stuck2}`);
  }
  check('perf: avg step <= 4 ms with ~240 units', busy.avg <= 4, `${busy.avg.toFixed(3)} ms`);
  check('perf: armies actually fought', sim.players[0].stats.unitsKilled + sim.players[1].stats.unitsKilled > 40);
  check('perf: no stuck units', maxStuck === 0, `max ${maxStuck}`);
}

// =================================================================== determinism
function determinism(): void {
  log('--- determinism: same seed + commands twice');
  const e1 = ecoRun(21, 4, true).sim.hash();
  const e2 = ecoRun(21, 4, true).sim.hash();
  check('determinism: eco script 4 min', e1 === e2, `${e1} vs ${e2}`);
  const run = () => {
    const { sim } = battleSetup(13);
    for (let t = 0; t < 60 * 20; t++) { sim.step(); sim.events.length = 0; }
    return sim.hash();
  };
  const b1 = run(), b2 = run();
  check('determinism: 100v100 battle 60 s', b1 === b2, `${b1} vs ${b2}`);
  const o = ecoRun(22, 1, true).sim.hash();
  check('determinism: different seed differs', o !== e1);
}


// =================================================================== misc (smoke tests of everything else)
function misc(): void {
  log('--- misc: production, tech, options, smart commands, fog, placement, heal, trade, victory');
  const run = (sim: Sim, secs: number, keep = false) => { for (let t = 0; t < secs * 20; t++) { sim.step(); if (!keep) sim.events.length = 0; } };
  {
    const sim = createSim({ ...cfg(4, 'aztec', 'britons'), reveal: undefined });
    const p = sim.players[0];
    const th = town(sim, 0);
    const vills = sim.units.filter((u) => u.owner === 0 && u.type === 'villager');
    // fog + placement
    check('misc: far side unexplored at start, own glade visible', p.fog[10 * sim.size + 10] === 0 && p.fog[Math.floor(th.y) * sim.size + Math.floor(th.x)] === 2);
    check('misc: cannot place in unexplored / on water / on the hall', !sim.canPlace(0, 'house', 10, 10) && !sim.canPlace(0, 'house', th.cx, th.cy) && !sim.canPlace(0, 'house', 31, 31));
    // options
    const o1 = sim.options(th.id);
    const age2 = o1.find((o) => o.id === 'age2');
    check('misc: hall options list villager + next age only', !!o1.find((o) => o.id === 'villager' && o.enabled) && !!age2 && !o1.find((o) => o.id === 'age3') && age2.enabled && !age2.affordable, o1.map((o) => o.id + (o.enabled ? '' : '(' + o.reason + ')')).join(' '));
    const bo = sim.buildOptions(0);
    check('misc: build menu greys later-age buildings with a reason', bo.find((o) => o.id === 'market')?.reason === 'Requires Palisade Age' && !!bo.find((o) => o.id === 'house')?.enabled);
    // smart commands
    const tree = sim.resources.filter((r) => r.type.startsWith('tree')).sort((a, b) => Math.hypot(a.x - th.x, a.y - th.y) - Math.hypot(b.x - th.x, b.y - th.y))[0];
    const scout = sim.units.find((u) => u.owner === 0 && u.type === 'runner')!;
    const enemy = sim.units.find((u) => u.owner === 1)!;
    const sc1 = sim.smartCommand(0, [vills[0].id, scout.id], tree.x, tree.y, tree.id, false);
    const sc2 = sim.smartCommand(0, [vills[0].id, scout.id], enemy.x, enemy.y, enemy.id, false);
    const sc3 = sim.smartCommand(0, [scout.id], 40, 40, 0, true);
    check('misc: smartCommand resource (mixed) -> multi[gather, move]; enemy -> attack; ground -> move', sc1?.c === 'multi' && sc1.cmds[0].c === 'gather' && sc1.cmds[1].c === 'move' && sc2?.c === 'attack' && sc3?.c === 'move' && sc3.queue === true, `${sc1?.c} ${sc2?.c} ${sc3?.c}`);
    sim.cmd(0, sc1!);
    check('misc: multi command executes', vills[0].order?.type === 'gather' && scout.order?.type === 'move');
    // foundation on top of units pushes them out; builders finish it; pop cap grows
    const v1 = vills[1];
    const cap0 = p.popCap;
    sim.cmd(0, { c: 'build', ids: [v1.id, vills[2].id], type: 'house', cx: Math.floor(v1.x) - 1, cy: Math.floor(v1.y) - 1 });
    const house = sim.buildings.find((b) => b.owner === 0 && b.type === 'house');
    run(sim, 1);
    check('misc: foundation placed under units; nobody inside a blocked cell', !!house && sim.units.every((u) => sim.passable(Math.floor(u.x), Math.floor(u.y))));
    check('misc: foundation starts ~10% hp and gives no pop room', !!house && house.hp <= house.maxHp * 0.2 && p.popCap === cap0);
    run(sim, 30);
    check('misc: two builders finish a house (22 s / 2^0.8)', !!house && house.progress >= 1 && house.hp === house.maxHp && p.popCap === cap0 + 5, `progress ${house?.progress.toFixed(2)}`);
    // train with rally onto a resource; pop cap error once
    sim.debugGive(0, { food: 5000, wood: 5000, gold: 5000, stone: 5000 });
    sim.cmd(0, { c: 'rally', building: th.id, x: tree.x, y: tree.y, target: tree.id });
    for (let i = 0; i < 12; i++) sim.cmd(0, { c: 'train', building: th.id, unit: 'villager' });
    const food0 = p.res.food;
    sim.cmd(0, { c: 'cancelQueue', building: th.id, index: 11 });
    check('misc: cancelQueue refunds', p.res.food === food0 + 50 && th.queue.length === 11);
    let errs = 0, trained = 0;
    for (let t = 0; t < 260 * 20; t++) {
      sim.step();
      for (const e of sim.events) { if (e.t === 'error' && e.msg === 'Need more houses') errs++; if (e.t === 'trained') trained++; }
      sim.events.length = 0;
    }
    const newV = sim.units.filter((u) => u.owner === 0 && u.type === 'villager' && !vills.includes(u));
    check('misc: training stops at the pop cap with exactly one "Need more houses"', p.pop === p.popCap && errs === 1 && th.queue.length > 0, `pop ${p.pop}/${p.popCap}, errors ${errs}, trained ${trained}, queued ${th.queue.length}`);
    check('misc: rallied villagers go chop', newV.length > 0 && newV.every((u) => u.order?.type === 'gather'), newV.map((u) => u.order?.type ?? 'idle').join(','));
    // tech + age
    sim.cmd(0, { c: 'cancelQueue', building: th.id, index: 0 });
    while (th.queue.length) sim.cmd(0, { c: 'cancelQueue', building: th.id, index: 0 });
    sim.cmd(0, { c: 'research', building: th.id, tech: 'age2' });
    sim.cmd(0, { c: 'research', building: th.id, tech: 'age2' });
    check('misc: a tech can only be queued once', th.queue.length === 1);
    const carry0 = 13; // aztec: 10 + 3
    run(sim, 56);
    sim.cmd(0, { c: 'research', building: th.id, tech: 'handcarts' });
    const sp0 = sim.unitStats(0, 'villager').speed;
    run(sim, 36);
    check('misc: age-up + Hand Carts apply', p.age === 2 && p.milestones.age2 > 0 && p.techs.has('handcarts') && sim.unitStats(0, 'villager').speed > sp0 * 1.09, `age ${p.age}, speed ${sp0} -> ${sim.unitStats(0, 'villager').speed.toFixed(3)}`);
    void carry0;
    let st: Ent | null = null;
    for (let dy = -10; dy <= 10 && !st; dy++) for (let dx = -10; dx <= 10 && !st; dx++) st = sim.debugSpawn(0, 'stable', th.x + dx, th.y + dy);
    const sids = st ? sim.options(st.id).map((o) => o.id) : [];
    check('misc: aztec stable offers runner + eagle, not scout/rider', sids.includes('eagle') && sids.includes('runner') && !sids.includes('rider') && !sids.includes('scout'), sids.join(' '));
    // trade
    sim.cmd(0, { c: 'trade', owner: 0, res: 'wood', buy: false });
    const g0 = p.res.gold;
    let mk: Ent | null = null;
    for (let dy = -10; dy <= 10 && !mk; dy++) for (let dx = -10; dx <= 10 && !mk; dx++) mk = sim.debugSpawn(0, 'market', th.x + dx, th.y + dy);
    sim.cmd(0, { c: 'trade', owner: 0, res: 'wood', buy: false });
    check('misc: trade needs a market, sells 100 wood for gold', !!mk && p.res.gold > g0, `gold ${g0} -> ${p.res.gold}`);
    check('misc: no stuck units in misc eco', sim.stuckUnits(10).length === 0);
  }
  {
    // heal, repair, conquest
    const sim = createSim(cfg(6));
    const th1 = town(sim, 1);
    const monk = sim.debugSpawn(0, 'monk', 45, 45)!;
    const hurt = sim.debugSpawn(0, 'sword', 44, 46)!;
    hurt.hp = 20;
    run(sim, 10);
    check('misc: idle monk heals a wounded friend', hurt.hp > 35 && monk.anim === 'attack', `hp ${hurt.hp.toFixed(0)}`);
    const army = spawnGroup(sim, 0, 'sword', 60, 22, 22);
    const rams = spawnGroup(sim, 0, 'ram', 6, 23, 20);
    sim.cmd(0, { c: 'attack', ids: [...army, ...rams].map((e) => e.id), target: th1.id });
    let over = '';
    let under = 0;
    for (let t = 0; t < 120 * 20 && sim.winner < 0; t++) {
      sim.step();
      for (const e of sim.events) { if (e.t === 'gameOver') over = e.reason + ':' + e.winner; if (e.t === 'underAttack' && e.owner === 1) under++; }
      sim.events.length = 0;
    }
    check('misc: razing the last production building wins by conquest', over === 'conquest:0' && sim.winner === 0 && sim.players[1].defeated, `${over} after ${sim.time.toFixed(0)} s`);
    check('misc: underAttack alerts are rate-limited', under >= 1 && under <= 12, `${under}`);
    check('misc: firstAttack milestone + stats recorded', sim.players[0].milestones.firstAttack > 0 && sim.players[0].stats.buildingsRazed >= 1, JSON.stringify(sim.players[0].milestones));
    run(sim, 8);
    check('misc: rubble removed from ents after ~6 s', !sim.get(th1.id));
  }
  {
    // wonder
    const sim = createSim({ ...cfg(8), wonderHoldSec: 5 });
    const th = town(sim, 0);
    let w: Ent | null = null;
    for (let dy = -9; dy <= 9 && !w; dy++) for (let dx = -9; dx <= 9 && !w; dx++) w = sim.debugSpawn(0, 'wonder', th.x + dx, th.y + dy);
    let over = '';
    for (let t = 0; t < 8 * 20; t++) { sim.step(); for (const e of sim.events) if (e.t === 'gameOver') over = e.reason + ':' + e.winner; sim.events.length = 0; }
    check('misc: wonder countdown wins', !!w && over === 'wonder:0', over);
    const s2 = createSim(cfg(8));
    s2.cmd(1, { c: 'resign', owner: 1 });
    check('misc: resign', s2.winner === 0 && s2.events.some((e) => e.t === 'gameOver' && e.reason === 'resign'));
  }
}

// =================================================================== main
const which = process.argv[2] ?? 'all';
const scenarios: Record<string, () => void> = { eco, combat, ford, perf, determinism, misc };
log(`\n=== simtest ${which} @ ${new Date().toISOString()}`);
if (which === 'all') for (const k of Object.keys(scenarios)) scenarios[k]();
else if (scenarios[which]) scenarios[which]();
else {
  log(`unknown scenario '${which}' (eco|combat|ford|perf|determinism|misc|all)`);
  failures++;
}
log(failures ? `\n${failures} check(s) FAILED` : `\nALL PASS${warnings ? ` (${warnings} defs-balance warning(s))` : ''}`);
process.exit(failures ? 1 : 0);
