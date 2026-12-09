// OWNER: ai
// Headless full-match runner for the AI lane.
//   npx tsx tools/aimatch.ts --p0 bot --p1 normal --civ0 britons --civ1 spanish --seed 7 --minutes 35
//   npx tsx tools/aimatch.ts --matrix [--set full|quick|civs] [--jobs 6] [--minutes 32]
// Prints a per-minute timeline and a final JSON summary line. Logs go to /workspace/rts-game/agent-work/ai/.
import { createSim } from '../src/sim/index';
import { createBrain } from '../src/ai/index';
import type { CivId, Difficulty, MatchConfig, PlayerKind } from '../src/sim/types';

declare const process: { argv: string[]; exit(code: number): never; execPath: string; execArgv: string[]; getBuiltinModule: (id: string) => any };
const fs = process.getBuiltinModule('node:fs');
const cp = process.getBuiltinModule('node:child_process');

const OUT_DIR = '/workspace/rts-game/agent-work/ai';
try { fs.mkdirSync(OUT_DIR, { recursive: true }); } catch { /* optional */ }

function arg(name: string, def: string): string {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}
const flag = (name: string) => process.argv.includes('--' + name);

type Who = 'bot' | Difficulty;
interface Summary {
  p0: string; p1: string; civ0: string; civ1: string; seed: number;
  winner: number; winnerName: string; minutes: number;
  players: { who: string; civ: string; age: number; age2?: number; age3?: number; age4?: number; firstAttack?: number; attackWaves: number; camps: number; vills: number; army: number; trained: number; lost: number; killed: number; razed: number; brainMs: number }[];
  stuckMax: number; avgStepMs: number; wallSec: number;
}

function setup(who: Who, civ: CivId, hue: number): MatchConfig['players'][0] {
  const kind: PlayerKind = who === 'bot' ? 'bot' : 'ai';
  return { civ, kind, difficulty: who === 'bot' ? 'normal' : who, hue, name: who };
}

function runMatch(p0: Who, p1: Who, civ0: CivId, civ1: CivId, seed: number, minutes: number, quiet: boolean, log: (s: string) => void): Summary {
  const cfg: MatchConfig = { seed, mapSize: 64, players: [setup(p0, civ0, 220), setup(p1, civ1, 4)] };
  const sim = createSim(cfg);
  const whos = [p0, p1];
  const brains = cfg.players.map((p, i) => createBrain(sim, i, p.kind === 'bot' ? 'bot' : 'ai', p.difficulty ?? 'normal'));
  const brainMs = [0, 0];
  const camps = [0, 0];
  let stuckMax = 0, stepMs = 0;
  const maxTicks = Math.round(minutes * 60 * 20);
  const wall0 = performance.now();
  const fmt = (n: number) => String(Math.round(n)).padStart(4);
  while (sim.tick < maxTicks && sim.winner < 0) {
    const t0 = performance.now();
    sim.step();
    const t1 = performance.now();
    stepMs += t1 - t0;
    for (let i = 0; i < brains.length; i++) {
      const a = performance.now();
      brains[i].update();
      brainMs[i] += performance.now() - a;
    }
    for (const ev of sim.events) {
      if (ev.t === 'built' && (ev.type === 'lumbercamp' || ev.type === 'minecamp' || ev.type === 'mill')) camps[ev.owner]++;
    }
    sim.events.length = 0;
    if (sim.tick % 1200 === 0) {
      const stuck = sim.stuckUnits(10).length;
      if (stuck > stuckMax) stuckMax = stuck;
      if (!quiet) {
        let line = `${String(sim.tick / 1200).padStart(2)}m`;
        for (let i = 0; i < 2; i++) {
          const p = sim.players[i];
          let v = 0, m = 0, b = 0;
          for (const u of sim.units) if (u.owner === i) { if (u.type === 'villager') v++; else m++; }
          for (const bb of sim.buildings) if (bb.owner === i) b++;
          const info = (brains[i] as any).info?.();
          line += ` | ${whos[i].padEnd(6)} A${p.age} pop${fmt(p.pop)}/${String(p.popCap).padEnd(3)} v${fmt(v)} m${fmt(m)} f${fmt(p.res.food)} w${fmt(p.res.wood)} g${fmt(p.res.gold)} s${fmt(p.res.stone)} b${fmt(b)}`;
          if (info && flag('verbose')) line += ` [${info.mode} w${info.wave} ${info.cur.food}/${info.cur.wood}/${info.cur.gold}/${info.cur.stone} ${info.want}]`;
        }
        if (stuck) line += ` | stuck ${stuck}`;
        log(line);
      }
    }
  }
  const ticks = sim.tick;
  const r1 = (n: number | undefined) => (n === undefined ? undefined : Math.round(n / 6) / 10);
  const sum: Summary = {
    p0, p1, civ0, civ1, seed,
    winner: sim.winner, winnerName: sim.winner >= 0 ? whos[sim.winner] : 'none', minutes: Math.round((sim.time / 60) * 10) / 10,
    players: sim.players.map((p, i) => {
      let v = 0, m = 0;
      for (const u of sim.units) if (u.owner === i) { if (u.type === 'villager') v++; else m++; }
      return {
        who: whos[i], civ: p.civ, age: p.age, age2: r1(p.milestones.age2), age3: r1(p.milestones.age3), age4: r1(p.milestones.age4),
        firstAttack: r1(p.milestones.firstAttack), attackWaves: p.milestones.attackWaves ?? 0, camps: camps[i], vills: v, army: m,
        trained: p.stats.unitsTrained, lost: p.stats.unitsLost, killed: p.stats.unitsKilled, razed: p.stats.buildingsRazed,
        brainMs: Math.round((brainMs[i] / Math.max(1, ticks)) * 10000) / 10000,
      };
    }),
    stuckMax, avgStepMs: Math.round((stepMs / Math.max(1, ticks)) * 1000) / 1000, wallSec: Math.round((performance.now() - wall0) / 100) / 10,
  };
  return sum;
}

// ---------------------------------------------------------------------------------------------
const CIVS: CivId[] = ['britons', 'spanish', 'chinese', 'aztec'];

async function matrix(): Promise<void> {
  const minutes = Number(arg('minutes', '32'));
  const jobs = Number(arg('jobs', '6'));
  const set = arg('set', 'full');
  const seeds = arg('seeds', set === 'quick' ? '1,2,3' : '1,2,3,4,5').split(',').map(Number);
  interface Job { p0: Who; p1: Who; civ0: CivId; civ1: CivId; seed: number; out?: Summary }
  const list: Job[] = [];
  if (set === 'civs') {
    // every civ as the AI (normal) and as the bot
    CIVS.forEach((c, i) => {
      list.push({ p0: 'bot', p1: 'normal', civ0: c, civ1: CIVS[(i + 1) % 4], seed: 20 + i });
      list.push({ p0: 'bot', p1: 'hard', civ0: CIVS[(i + 2) % 4], civ1: c, seed: 30 + i });
      list.push({ p0: 'easy', p1: 'normal', civ0: c, civ1: CIVS[(i + 3) % 4], seed: 40 + i });
    });
  } else {
    for (const d of ['easy', 'normal', 'hard'] as Difficulty[]) {
      seeds.forEach((seed, k) => {
        // rotate civ pairings (incl. Aztec on both sides) and which side the bot plays
        const civ0 = CIVS[(k + (d === 'normal' ? 1 : 0)) % 4], civ1 = CIVS[(k * 3 + 1 + (d === 'hard' ? 2 : 0)) % 4];
        if (k % 2 === 0) list.push({ p0: 'bot', p1: d, civ0, civ1, seed });
        else list.push({ p0: d, p1: 'bot', civ0, civ1, seed });
      });
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `${OUT_DIR}/matrix-${set}-${stamp}.jsonl`;
  let next = 0, running = 0, doneN = 0;
  await new Promise<void>((resolve) => {
    const pump = () => {
      while (running < jobs && next < list.length) {
        const j = list[next++];
        running++;
        const args = [...process.execArgv, process.argv[1], '--p0', j.p0, '--p1', j.p1, '--civ0', j.civ0, '--civ1', j.civ1, '--seed', String(j.seed), '--minutes', String(minutes), '--quiet'];
        cp.execFile(process.execPath, args, { maxBuffer: 1 << 24 }, (err: any, stdout: string) => {
          running--; doneN++;
          const line = stdout.trim().split('\n').filter((l: string) => l.startsWith('{')).pop();
          if (line) { j.out = JSON.parse(line); fs.appendFileSync(file, line + '\n'); }
          else console.log(`match failed: ${j.p0} vs ${j.p1} seed ${j.seed}: ${err ? String(err).slice(0, 300) : 'no output'}`);
          console.log(`[${doneN}/${list.length}] ${j.p0}(${j.civ0}) vs ${j.p1}(${j.civ1}) seed ${j.seed} -> ${j.out ? j.out.winnerName + ' @' + j.out.minutes + 'm' : 'ERR'}`);
          if (next >= list.length && running === 0) resolve(); else pump();
        });
      }
    };
    pump();
  });
  // table
  const pad = (s: unknown, n: number) => String(s ?? '-').padEnd(n);
  console.log('\n' + ['match', 'civs', 'seed', 'winner', 'min', 'who', 'age2', 'age3', 'age4', '1stAtk', 'waves', 'camps', 'brain ms', 'stuck'].map((h, i) => pad(h, [16, 18, 5, 7, 6, 7, 6, 6, 6, 7, 6, 6, 9, 5][i])).join(''));
  const wins: Record<string, [number, number]> = {};
  for (const j of list) {
    const o = j.out;
    if (!o) continue;
    const ai = j.p0 === 'bot' ? j.p1 : j.p0;
    const key = `bot vs ${ai}`;
    wins[key] ??= [0, 0];
    wins[key][1]++;
    if (o.winnerName === 'bot') wins[key][0]++;
    o.players.forEach((pl, i) => {
      console.log([
        pad(i === 0 ? `${j.p0} v ${j.p1}` : '', 16), pad(i === 0 ? `${j.civ0}/${j.civ1}` : '', 18), pad(i === 0 ? j.seed : '', 5), pad(i === 0 ? o.winnerName : '', 7), pad(i === 0 ? o.minutes : '', 6),
        pad(pl.who, 7), pad(pl.age2, 6), pad(pl.age3, 6), pad(pl.age4, 6), pad(pl.firstAttack, 7), pad(pl.attackWaves, 6), pad(pl.camps, 6), pad(pl.brainMs, 9), pad(i === 0 ? o.stuckMax : '', 5),
      ].join(''));
    });
  }
  console.log('');
  for (const k of Object.keys(wins)) console.log(`${k}: bot wins ${wins[k][0]}/${wins[k][1]}`);
  console.log(`results: ${file}`);
}

if (flag('matrix')) {
  matrix().then(() => process.exit(0));
} else {
  const p0 = arg('p0', 'bot') as Who, p1 = arg('p1', 'normal') as Who;
  const civ0 = arg('civ0', 'britons') as CivId, civ1 = arg('civ1', 'spanish') as CivId;
  const seed = Number(arg('seed', '7')), minutes = Number(arg('minutes', '35'));
  const quiet = flag('quiet');
  const logFile = `${OUT_DIR}/match-${p0}-${p1}-${civ0}-${civ1}-s${seed}.log`;
  if (!quiet) try { fs.writeFileSync(logFile, ''); } catch { /* optional */ }
  const log = (s: string) => {
    console.log(s);
    if (!quiet) try { fs.appendFileSync(logFile, s + '\n'); } catch { /* optional */ }
  };
  const sum = runMatch(p0, p1, civ0, civ1, seed, minutes, quiet, log);
  log(JSON.stringify(sum));
  process.exit(0);
}
