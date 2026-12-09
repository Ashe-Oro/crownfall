// OWNER: sim
// Buildings: construction / repair progress, production queues, defensive fire; projectiles.
import { TECHS, WONDER_HOLD_SEC } from '../data/defs';
import { DT } from './types';
import { findNode, gatherOrder, hostile, kindOf, setOrder } from './units';
import { BUCKET, type E, type Proj, type World } from './world';

export function finishBuilding(w: World, b: E): void {
  const p = w.players[b.owner];
  b.progress = 1;
  if (b.hp > b.maxHp) b.hp = b.maxHp;
  p.stats.buildingsBuilt++;
  w.recalcPop(p);
  w.events.push({ t: 'built', id: b.id, owner: b.owner, x: b.x, y: b.y, type: b.type });
  if (b.type === 'wonder') {
    p.wonderLeft = w.cfg.wonderHoldSec ?? WONDER_HOLD_SEC;
    w.events.push({ t: 'wonder', owner: b.owner, phase: 'finished' });
  }
}

/** Free cell on the ring around the footprint nearest to (rx,ry). Returns cell index or -1. */
function spawnCell(w: World, b: E, rx: number, ry: number): number {
  const S = w.size;
  let best = -1, bd = 1e9;
  for (let ring = 1; ring <= 3 && best < 0; ring++) {
    const x0 = b.cx - ring, x1 = b.cx + b.size - 1 + ring, y0 = b.cy - ring, y1 = b.cy + b.size - 1 + ring;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (x !== x0 && x !== x1 && y !== y0 && y !== y1) continue;
        if (x < 0 || y < 0 || x >= S || y >= S || w.block[y * S + x]) continue;
        const d = (x + 0.5 - rx) ** 2 + (y + 0.5 - ry) ** 2;
        if (d < bd) { bd = d; best = y * S + x; }
      }
    }
  }
  return best;
}

function completeTech(w: World, b: E, id: string): void {
  const p = w.players[b.owner];
  const t = TECHS[id];
  p.queued.delete(id);
  if (!t || p.techs.has(id)) return;
  p.techs.add(id);
  p.stats.techs++;
  w.recompute(p);
  w.events.push({ t: 'researched', owner: p.id, tech: id });
  if (t.setsAge && t.setsAge > p.age) {
    p.age = t.setsAge;
    p.milestones['age' + t.setsAge] = w.time;
    w.events.push({ t: 'ageUp', owner: p.id, age: t.setsAge });
  }
}

function produce(w: World, b: E): void {
  const q = b.queue[0];
  const p = w.players[b.owner];
  if (q.t < q.total) q.t = Math.min(q.total, q.t + DT);
  if (q.t < q.total) return;
  if (q.kind === 'tech') {
    b.queue.shift();
    completeTech(w, b, q.id);
    return;
  }
  if (p.pop >= p.popCap) {
    if (!b.popWarned) {
      b.popWarned = true;
      w.events.push({ t: 'error', owner: p.id, msg: 'Need more houses' });
    }
    return;
  }
  const S = w.size;
  const hasRally = b.rallyX >= 0;
  const cell = spawnCell(w, b, hasRally ? b.rallyX : b.x + (S / 2 - b.x) * 0.3, hasRally ? b.rallyY : b.y + (S / 2 - b.y) * 0.3);
  if (cell < 0) return;
  const u = w.addUnit(b.owner, q.id, (cell % S) + 0.5, ((cell / S) | 0) + 0.5);
  if (!u) return;
  b.queue.shift();
  b.popWarned = false;
  p.stats.unitsTrained++;
  w.events.push({ t: 'trained', id: u.id, owner: u.owner, x: u.x, y: u.y, type: u.type });
  let rt = w.live(b.rallyTarget);
  if (!rt && b.rallyTarget && b.gKind && u.villager) {
    // the rallied resource is used up: carry on with the nearest of the same kind
    rt = findNode(w, b.rallyX, b.rallyY, b.rallyX, b.rallyY, b.gKind, 8.5, 0) ?? undefined;
    if (rt) b.rallyTarget = rt.id;
  }
  if (rt && u.villager && (rt.cls === 'resource' || (rt.cls === 'building' && rt.owner === u.owner && rt.type === 'farm'))) {
    setOrder(w, u, gatherOrder(rt), false);
    u.gKind = rt.cls === 'building' ? 'farm' : kindOf(rt.type);
  } else if (rt && u.villager && rt.cls === 'building' && rt.owner === u.owner && rt.progress < 1) {
    setOrder(w, u, { type: 'build', x: rt.x, y: rt.y, target: rt.id }, false);
  } else if (hasRally) {
    // small deterministic spread so rallied units do not stack on one point
    const a = u.id * 2.399963, r = 0.35 + ((u.id * 5) % 7) * 0.12;
    setOrder(w, u, { type: 'move', x: b.rallyX + Math.cos(a) * r, y: b.rallyY + Math.sin(a) * r, target: 0 }, false);
  }
}

function defend(w: World, b: E): void {
  const st = w.players[b.owner].bst[b.type];
  if (w.tick < b.nextAtk) return;
  let t = w.live(b.tgt);
  if (t && w.distRect(t.x, t.y, b) > st.range) t = undefined;
  if (!t) {
    b.tgt = 0;
    if ((w.tick + b.id) % 8 !== 0) return;
    const r = st.range + b.size / 2 + 0.5;
    const bw = w.bw;
    const x0 = Math.max(0, ((b.x - r) / BUCKET) | 0), x1 = Math.min(bw - 1, ((b.x + r) / BUCKET) | 0);
    const y0 = Math.max(0, ((b.y - r) / BUCKET) | 0), y1 = Math.min(bw - 1, ((b.y + r) / BUCKET) | 0);
    let bd = st.range;
    for (let by = y0; by <= y1; by++) {
      for (let bx = x0; bx <= x1; bx++) {
        const arr = w.buckets[by * bw + bx];
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i];
          if (v.dead || !hostile(w, b.owner, v.owner)) continue;
          const d = w.distRect(v.x, v.y, b);
          if (d < bd || (d === bd && t && v.id < t.id)) { bd = d; t = v; }
        }
      }
    }
    if (!t) return;
    b.tgt = t.id;
  }
  b.nextAtk = w.tick + Math.max(1, Math.round((b.bdef!.reload ?? 2) * 20));
  b.targetId = t.id;
  const dx = t.x - b.x, dy = t.y - b.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  w.projectiles.push({
    id: w.nextProj++, kind: 'arrow', x0: b.x, y0: b.y, x1: t.x, y1: t.y, t0: w.tick, t1: w.tick + Math.max(2, Math.ceil((dist / 10) * 20)),
    owner: b.owner, tid: t.id, atk: st.atk, atkType: 'pierce', bonus: undefined, splash: 0, src: b.id,
  });
  w.events.push({ t: 'shoot', x: b.x, y: b.y, kind: 'arrow' });
}

export function updateBuilding(w: World, b: E): void {
  if (b.dead) return;
  const p = w.players[b.owner];
  const def = b.bdef!;
  if (b.nBuilders > 0) {
    const rate = Math.pow(b.nBuilders, 0.8) * p.buildRate;
    if (b.progress < 1) {
      const dp = (rate * DT) / def.time;
      b.progress += dp;
      b.hp = Math.min(b.maxHp, b.hp + b.maxHp * 0.9 * dp);
      if (b.progress >= 1) finishBuilding(w, b);
    } else if (b.hp < b.maxHp) {
      // repair: free, 1.5x construction speed
      b.hp = Math.min(b.maxHp, b.hp + ((b.maxHp * rate * DT) / def.time) * 1.5);
    }
    b.nBuilders = 0;
  }
  if (b.progress < 1) return;
  if (b.queue.length) produce(w, b);
  if (def.atk) defend(w, b);
}

function impact(w: World, pr: Proj): void {
  const src = w.get(pr.src);
  if (pr.tid) {
    const t = w.live(pr.tid);
    if (t) w.hit(t, w.calcDmg(pr.atk, pr.atkType, pr.bonus, t), pr.owner, src, false);
    return;
  }
  const r = pr.splash;
  const bw = w.bw;
  const x0 = Math.max(0, ((pr.x1 - r - 0.5) / BUCKET) | 0), x1 = Math.min(bw - 1, ((pr.x1 + r + 0.5) / BUCKET) | 0);
  const y0 = Math.max(0, ((pr.y1 - r - 0.5) / BUCKET) | 0), y1 = Math.min(bw - 1, ((pr.y1 + r + 0.5) / BUCKET) | 0);
  for (let by = y0; by <= y1; by++) {
    for (let bx = x0; bx <= x1; bx++) {
      const arr = w.buckets[by * bw + bx];
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v.dead || !hostile(w, pr.owner, v.owner)) continue;
        const dx = v.x - pr.x1, dy = v.y - pr.y1;
        const rr = r + v.radius * 0.5;
        if (dx * dx + dy * dy <= rr * rr) w.hit(v, w.calcDmg(pr.atk, pr.atkType, pr.bonus, v), pr.owner, src, false);
      }
    }
  }
  const bs = w.buildings;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (b.dead || !hostile(w, pr.owner, b.owner)) continue;
    if (w.distRect(pr.x1, pr.y1, b) <= r * 0.5) w.hit(b, w.calcDmg(pr.atk, pr.atkType, pr.bonus, b), pr.owner, src, false);
  }
}

export function updateProjectiles(w: World): void {
  const ps = w.projectiles;
  let n = 0;
  for (let i = 0; i < ps.length; i++) {
    const pr = ps[i];
    if (pr.tid) {
      // simple homing: keep the end point on the target for the renderer
      const t = w.live(pr.tid);
      if (t) { pr.x1 = t.x; pr.y1 = t.y; }
    }
    if (w.tick >= pr.t1) impact(w, pr);
    else ps[n++] = pr;
  }
  ps.length = n;
}
