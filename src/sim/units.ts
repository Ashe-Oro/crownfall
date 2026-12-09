// OWNER: sim
// Per-unit behaviour: movement along paths, soft separation, gathering, building, combat, healing.
import { dirFromVec } from '../iso';
import { DT, T_SHALLOWS, type Order } from './types';
import { BUCKET, type E, type P, type World } from './world';

const REACH = 0.9; // max distance to a footprint edge for working / melee on it
const scratch: number[] = [];

export function pointKey(x: number, y: number): number {
  return (Math.round(x * 8) * 4096 + Math.round(y * 8)) * 4 + 2;
}

function face(u: E, dx: number, dy: number): void {
  if (dx * dx + dy * dy > 1e-8) u.dir = dirFromVec(dx, dy);
}

// ------------------------------------------------------------------ orders
export function setOrder(w: World, u: E, o: Order, queue: boolean): void {
  if (queue && u.order) {
    if (u.orders.length < 32) u.orders.push(o);
    return;
  }
  u.order = o;
  if (!queue) u.orders.length = 0;
  w.resetOrderState(u);
}

export function nextOrder(w: World, u: E): void {
  u.order = u.orders.length ? u.orders.shift()! : null;
  w.resetOrderState(u);
  if (!u.order) w.setAnim(u, 'idle');
}

export function stopUnit(w: World, u: E): void {
  u.order = null;
  u.orders.length = 0;
  w.resetOrderState(u);
  w.setAnim(u, 'idle');
}

// ------------------------------------------------------------------ movement
function tryMove(w: World, u: E, nx: number, ny: number): boolean {
  const S = w.size, block = w.block;
  if (nx < 0.05) nx = 0.05; else if (nx > S - 0.05) nx = S - 0.05;
  if (ny < 0.05) ny = 0.05; else if (ny > S - 0.05) ny = S - 0.05;
  const cx0 = u.x | 0, cy0 = u.y | 0, cx1 = nx | 0, cy1 = ny | 0;
  if (cx0 === cx1 && cy0 === cy1) { u.x = nx; u.y = ny; return true; }
  const b = block[cy1 * S + cx1];
  if (cx0 !== cx1 && cy0 !== cy1) {
    const bx = block[cy0 * S + cx1], by = block[cy1 * S + cx0];
    if (!b && !bx && !by) { u.x = nx; u.y = ny; return true; }
    if (!bx) { u.x = nx; return true; }
    if (!by) { u.y = ny; return true; }
    return false;
  }
  if (!b) { u.x = nx; u.y = ny; return true; }
  // slide along the wall inside the current cell
  if (cx0 !== cx1) { if (Math.abs(ny - u.y) > 0.01) { u.y = ny; return true; } }
  else if (Math.abs(nx - u.x) > 0.01) { u.x = nx; return true; }
  return false;
}

/** 1 reached, 0 moving, -1 blocked. */
function stepToward(w: World, u: E, tx: number, ty: number): number {
  let sp = w.players[u.owner].ust[u.type].speed * DT;
  if (w.terrain[(u.y | 0) * w.size + (u.x | 0)] === T_SHALLOWS) sp *= 0.8;
  const dx = tx - u.x, dy = ty - u.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1e-6) return 1;
  let ok: boolean, reached = false;
  if (d <= sp) {
    ok = tryMove(w, u, tx, ty);
    reached = ok && Math.abs(u.x - tx) < 1e-6 && Math.abs(u.y - ty) < 1e-6;
  } else ok = tryMove(w, u, u.x + (dx / d) * sp, u.y + (dy / d) * sp);
  face(u, dx, dy);
  w.setAnim(u, 'walk');
  u.mv = true;
  return reached ? 1 : ok ? 0 : -1;
}

function noteProgress(w: World, u: E): void {
  const dx = u.x - u.ax, dy = u.y - u.ay;
  if (dx * dx + dy * dy > 0.09) {
    u.ax = u.x;
    u.ay = u.y;
    u.lastProgressTick = w.tick;
  }
}

/**
 * Walk toward a point (t = null) or next to an entity footprint (t). Returns 0 moving, 1 arrived, 2 failed.
 * For entities: arrived when the footprint edge is within stopAt, or the path ended within `reach`.
 */
export function approach(w: World, u: E, gx: number, gy: number, t: E | null, reach: number, stopAt: number): number {
  const key = t ? t.id * 4 + 1 : pointKey(gx, gy);
  if (u.goalKey !== key) {
    u.goalKey = key;
    u.path.length = 0;
    u.pi = 0;
    u.hasPath = false;
    u.pathFail = 0;
    u.blocked = 0;
    u.ax = u.x;
    u.ay = u.y;
    u.lastProgressTick = w.tick;
  }
  let d = 0;
  if (t) {
    d = w.distRect(u.x, u.y, t);
    if (d <= stopAt) return 1;
  } else {
    const dx = gx - u.x, dy = gy - u.y;
    if (dx * dx + dy * dy < 0.0064) return 1;
  }
  if (!u.hasPath) {
    if (w.pf.budget <= 0) {
      u.lastProgressTick = w.tick;
      w.setAnim(u, 'idle');
      return 0;
    }
    const code = t
      ? w.pf.find(u.x, u.y, t.cx, t.cy, t.cx + t.size - 1, t.cy + t.size - 1, true, u.path)
      : w.pf.findPoint(u.x, u.y, gx, gy, u.path);
    u.hasPath = true;
    u.pi = 0;
    u.pathPartial = code !== 1;
    u.pathTick = w.tick;
    if (code === -1) return t && d <= reach ? 1 : 2;
    const n = u.path.length;
    if (t && code === 1 && n >= 2) {
      // spread workers inside the arrival cell
      u.path[n - 2] += (((u.id * 7) % 5) - 2) * 0.1;
      u.path[n - 1] += (((u.id * 13) % 5) - 2) * 0.1;
    }
  }
  if (u.pi >= u.path.length) {
    if (t) {
      if (d <= reach) return 1;
      if (u.pathPartial || ++u.pathFail > 2) return 2;
      u.hasPath = false;
      return 0;
    }
    return 1; // as close as we can get
  }
  const r = stepToward(w, u, u.path[u.pi], u.path[u.pi + 1]);
  if (r === 1) {
    u.pi += 2;
    u.blocked = 0;
  } else if (r === -1) {
    if (++u.blocked >= 4) {
      u.blocked = 0;
      u.hasPath = false;
      if (++u.pathFail > 4) return 2;
    }
  } else u.blocked = 0;
  noteProgress(w, u);
  if (w.tick - u.lastProgressTick > 50) {
    // no headway for 2.5 s: re-path, then give up
    if (++u.pathFail > 2) {
      if (!t) {
        const dx = gx - u.x, dy = gy - u.y;
        if (dx * dx + dy * dy < 4) return 1;
      }
      return 2;
    }
    u.hasPath = false;
    u.ax = u.x;
    u.ay = u.y;
    u.lastProgressTick = w.tick - 10;
  }
  return 0;
}

/** Move toward a (possibly moving) unit. 0 moving, 2 failed. */
function chase(w: World, u: E, t: E): number {
  const dx = t.x - u.x, dy = t.y - u.y;
  if (dx * dx + dy * dy < 49 && w.tick >= u.noDirectUntil && w.pf.lineClear(u.x, u.y, t.x, t.y, false)) {
    u.goalKey = 0;
    u.hasPath = false;
    u.chId = 0;
    const r = stepToward(w, u, t.x, t.y);
    if (r === -1) u.noDirectUntil = w.tick + 20;
    else u.lastProgressTick = w.tick;
    return 0;
  }
  const sx = t.x - u.chX, sy = t.y - u.chY;
  if (u.chId !== t.id || (sx * sx + sy * sy > 2.25 && w.tick - u.pathTick >= 15)) {
    u.chId = t.id;
    u.chX = t.x;
    u.chY = t.y;
  }
  const r = approach(w, u, u.chX, u.chY, null, 0, 0);
  if (r === 1) u.chId = 0;
  return r === 2 ? 2 : 0;
}

function pushOut(w: World, u: E): void {
  const S = w.size;
  const f = w.pf.nearestFree(u.x | 0, u.y | 0, 20);
  if (f < 0) return;
  const cx = f % S, cy = (f / S) | 0;
  // nearest point inside the free cell
  u.x = Math.min(cx + 0.85, Math.max(cx + 0.15, u.x));
  u.y = Math.min(cy + 0.85, Math.max(cy + 0.15, u.y));
  u.hasPath = false;
  u.goalKey = 0;
}

// ------------------------------------------------------------------ target acquisition
export function hostile(w: World, a: number, b: number): boolean {
  return a !== b && a >= 0 && b >= 0;
}

export function acquire(w: World, u: E, range: number): E | null {
  const def = u.def!;
  const bw = w.bw, buckets = w.buckets;
  const minR = def.minRange ?? 0;
  const siegeB = (def.bonus?.building ?? 0) >= 40;
  let best: E | null = null, bd = 1e9, bdReal = 0;
  if (!siegeB) {
    const x0 = Math.max(0, ((u.x - range) / BUCKET) | 0), x1 = Math.min(bw - 1, ((u.x + range) / BUCKET) | 0);
    const y0 = Math.max(0, ((u.y - range) / BUCKET) | 0), y1 = Math.min(bw - 1, ((u.y + range) / BUCKET) | 0);
    for (let by = y0; by <= y1; by++) {
      for (let bx = x0; bx <= x1; bx++) {
        const arr = buckets[by * bw + bx];
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i];
          if (v.owner === u.owner || v.owner < 0 || v.dead) continue;
          if (v.id === u.ignoreId && w.tick < u.ignoreUntil) continue;
          const dx = v.x - u.x, dy = v.y - u.y;
          const d = Math.sqrt(dx * dx + dy * dy) - v.radius;
          if (d > range || d < minR) continue;
          const score = v.military ? d : d + 2.5;
          if (score < bd || (score === bd && v.id < best!.id)) { bd = score; best = v; bdReal = d; }
        }
      }
    }
  }
  if (!best) {
    const bs = w.buildings;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.owner === u.owner || b.owner < 0 || b.dead) continue;
      if (b.id === u.ignoreId && w.tick < u.ignoreUntil) continue;
      const d = w.distRect(u.x, u.y, b);
      if (d > range || d < minR) continue;
      if (d < bd) { bd = d; best = b; bdReal = d; }
    }
    if (!best) return null;
  }
  // reachability: don't chase things we cannot walk to (e.g. across the river)
  const myRange = w.players[u.owner].ust[u.type].range;
  if (bdReal > myRange + 0.5) {
    let ok: boolean, scratchUsed = true;
    if (best.cls === 'building') ok = w.pf.find(u.x, u.y, best.cx, best.cy, best.cx + best.size - 1, best.cy + best.size - 1, true, scratch, 500) === 1;
    else if (w.pf.lineClear(u.x, u.y, best.x, best.y, false)) { ok = true; scratchUsed = false; }
    else ok = w.pf.find(u.x, u.y, best.x | 0, best.y | 0, best.x | 0, best.y | 0, false, scratch, 500) === 1;
    if (ok && scratchUsed) {
      // a long detour is as good as unreachable for an auto-target (avoids leash ping-pong)
      let len = 0, lx = u.x, ly = u.y;
      for (let i = 0; i < scratch.length; i += 2) { len += Math.hypot(scratch[i] - lx, scratch[i + 1] - ly); lx = scratch[i]; ly = scratch[i + 1]; }
      if (len > range + 3) ok = false;
    }
    if (!ok) {
      u.ignoreId = best.id;
      u.ignoreUntil = w.tick + 100;
      return null;
    }
  }
  return best;
}

// ------------------------------------------------------------------ combat
function fire(w: World, u: E, t: E): void {
  const def = u.def!;
  const st = w.players[u.owner].ust[u.type];
  u.anim = 'attack';
  u.animStart = w.tick;
  u.nextAtk = w.tick + Math.max(1, Math.round(st.reload * 20));
  if (def.proj && st.range > 0) {
    const kind = def.proj;
    const dx = t.x - u.x, dy = t.y - u.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const speed = kind === 'stone' ? 6 : kind === 'fire' ? 8 : 10;
    const homing = kind === 'arrow' || kind === 'bolt';
    w.projectiles.push({
      id: w.nextProj++, kind, x0: u.x, y0: u.y, x1: t.x, y1: t.y, t0: w.tick, t1: w.tick + Math.max(2, Math.ceil((dist / speed) * 20)),
      owner: u.owner, tid: homing ? t.id : 0, atk: st.atk, atkType: def.atkType, bonus: def.bonus, splash: homing ? 0 : (def.splash ?? 0.4), src: u.id,
    });
    w.events.push({ t: 'shoot', x: u.x, y: u.y, kind });
  } else {
    w.hit(t, w.calcDmg(st.atk, def.atkType, def.bonus, t), u.owner, u, true);
  }
}

/** Chase + attack target. 0 ongoing, 1 drop target (dead / cannot fire), 2 unreachable. */
function engage(w: World, u: E, t: E, soft: boolean): number {
  const st = w.players[u.owner].ust[u.type];
  const isB = t.cls === 'building';
  let d: number, need: number;
  if (isB) {
    d = w.distRect(u.x, u.y, t);
    need = st.range > 0 ? st.range : REACH + 0.1;
  } else {
    const dx = t.x - u.x, dy = t.y - u.y;
    d = Math.sqrt(dx * dx + dy * dy) - t.radius;
    need = st.range > 0 ? st.range : u.radius + 0.3;
  }
  const minR = u.def!.minRange ?? 0;
  if (minR > 0 && d < minR) {
    if (soft) return 1;
    w.setAnim(u, 'idle');
    u.lastProgressTick = w.tick;
    return 0;
  }
  if (d <= need) {
    u.lastProgressTick = w.tick;
    face(u, t.x - u.x, t.y - u.y);
    u.targetId = t.id;
    if (w.tick >= u.nextAtk) fire(w, u, t);
    else if (u.anim === 'walk' || u.anim === 'work') w.setAnim(u, 'idle');
    return 0;
  }
  u.targetId = 0;
  if (isB) {
    const r = approach(w, u, 0, 0, t, need, need - 0.15);
    return r === 2 ? 2 : 0;
  }
  // v0.4.0: a unit target we cannot get any closer to (e.g. archers in a pocket sealed by buildings) is given up
  // after 4 s without progress, so the attacker re-targets instead of standing still forever.
  if (w.tick - u.lastProgressTick > 80) return 2;
  return chase(w, u, t);
}

// ------------------------------------------------------------------ economy helpers
export function kindOf(type: string): string {
  return type.startsWith('tree') ? 'tree' : type;
}
function kindMatch(kind: string, type: string): boolean {
  if (kind === 'tree') return type.startsWith('tree');
  if (kind === 'food') return type === 'berries' || type === 'deer' || type === 'boar' || type === 'fish';
  if (kind === 'mine') return type === 'gold' || type === 'stone';
  return type === kind;
}

/** Nearest (by walking steps from the unit) resource of `kind` within maxR of (cx,cy) that has a reachable side. */
export function findNode(w: World, fromX: number, fromY: number, cx: number, cy: number, kind: string, maxR: number, exclude: number): E | null {
  const S = w.size, pf = w.pf, block = w.block, occ = w.occ;
  const q = pf.q, mark = pf.mark;
  const mid = ++pf.markId;
  let head = 0, tail = 0;
  const sx = Math.min(S - 1, Math.max(0, fromX | 0)), sy = Math.min(S - 1, Math.max(0, fromY | 0));
  q[tail++] = sy * S + sx;
  mark[sy * S + sx] = mid;
  const lim = maxR + 3;
  const r2 = maxR * maxR;
  while (head < tail) {
    const c = q[head++];
    const x = c % S, y = (c / S) | 0;
    for (let k = 0; k < 5; k++) {
      const nx = k === 1 ? x + 1 : k === 2 ? x - 1 : x;
      const ny = k === 3 ? y + 1 : k === 4 ? y - 1 : y;
      if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
      const ni = ny * S + nx;
      const id = occ[ni];
      if (id && id !== exclude) {
        const e = w.ents.get(id) as E | undefined;
        if (e && e.cls === 'resource' && !e.dead && e.amount > 0 && kindMatch(kind, e.type)) {
          const dx = e.x - cx, dy = e.y - cy;
          if (dx * dx + dy * dy <= r2) return e;
        }
      }
      if (k === 0 || block[ni] || mark[ni] === mid) continue;
      if (Math.abs(nx + 0.5 - cx) > lim || Math.abs(ny + 0.5 - cy) > lim) continue;
      mark[ni] = mid;
      q[tail++] = ni;
    }
  }
  return null;
}

function farmerValid(w: World, farm: E, self: E): boolean {
  if (!farm.farmer || farm.farmer === self.id) return false;
  const f = w.live(farm.farmer);
  return !!f && !!f.order && f.order.type === 'gather' && f.order.target === farm.id;
}

function findFreeFarm(w: World, u: E, exclude: number): E | null {
  let best: E | null = null, bd = 14 * 14;
  for (const b of w.buildings) {
    if (b.owner !== u.owner || b.type !== 'farm' || b.dead || b.progress < 1 || b.id === exclude) continue;
    if (farmerValid(w, b, u)) continue;
    const dx = b.x - u.x, dy = b.y - u.y;
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = b; }
  }
  return best;
}

function findDrop(w: World, u: E): E | null {
  const res = u.carryRes;
  if (!res) return null;
  let best: E | null = null, bd = 1e9;
  for (const b of w.buildings) {
    if (b.owner !== u.owner || b.dead || b.progress < 1) continue;
    const dr = b.bdef!.dropoff;
    if (!dr || !dr.includes(res)) continue;
    const d = w.distRect(u.x, u.y, b);
    if (d < bd) { bd = d; best = b; }
  }
  return best;
}

function deposit(w: World, u: E): void {
  if (u.carryRes && u.carryN > 0) {
    const p = w.players[u.owner];
    p.res[u.carryRes] += u.carryN;
    p.stats.gathered[u.carryRes] += u.carryN;
  }
  u.carryN = 0;
  u.carryRes = null;
}

export function gatherOrder(node: E): Order {
  return { type: 'gather', x: node.x, y: node.y, target: node.id };
}

function gatherUpdate(w: World, u: E, o: Order): void {
  const p = w.players[u.owner];
  const cap = p.ust[u.type].carry;
  if (u.st === 2) {
    // carrying cargo home
    let drop = w.live(u.dropId);
    if (!drop || drop.progress < 1 || drop.owner !== u.owner) {
      drop = findDrop(w, u) ?? undefined;
      if (!drop) { stopUnit(w, u); return; }
      u.dropId = drop.id;
    }
    const r = approach(w, u, 0, 0, drop, REACH, 0.3);
    if (r === 1) {
      deposit(w, u);
      u.st = 0;
    } else if (r === 2) stopUnit(w, u);
    return;
  }
  let node = w.live(o.target);
  const isFarm = !!node && node.cls === 'building';
  if (node && (isFarm ? node.owner !== u.owner || node.type !== 'farm' || node.progress < 1 : node.cls !== 'resource' || node.amount <= 0)) node = undefined;
  if (node && isFarm && farmerValid(w, node, u)) {
    node = findFreeFarm(w, u, node.id) ?? undefined;
    if (!node) { stopUnit(w, u); return; }
    o.target = node.id; o.x = node.x; o.y = node.y;
    u.st = 0;
  }
  if (!node) {
    // node gone: nearest of the same kind, else bring in what we carry and stop
    const kind = u.gKind || 'tree';
    const rep = kind === 'farm' ? findFreeFarm(w, u, 0) : findNode(w, u.x, u.y, o.x, o.y, kind, 8.5, 0);
    if (rep) {
      o.target = rep.id; o.x = rep.x; o.y = rep.y;
      u.st = 0;
      node = rep;
    } else {
      if (u.carryN > 0 && findDrop(w, u)) {
        u.order = { type: 'dropoff', x: u.x, y: u.y, target: 0 };
        w.resetOrderState(u);
      } else if (u.orders.length) nextOrder(w, u);
      else stopUnit(w, u);
      return;
    }
  }
  const farm = node.cls === 'building';
  u.gKind = farm ? 'farm' : kindOf(node.type);
  if (farm) node.farmer = u.id;
  const resType = farm ? 'food' : node.resType!;
  if (u.carryN >= cap && u.carryRes === resType) {
    u.st = 2;
    u.dropId = 0;
    return;
  }
  if (u.st === 0) {
    const r = farm
      ? approach(w, u, node.x + (((u.id * 7) % 5) - 2) * 0.15, node.y + (((u.id * 13) % 5) - 2) * 0.15, null, 0, 0)
      : approach(w, u, 0, 0, node, REACH, 0.3);
    if (r === 1) {
      u.st = 1;
      u.acc = 0;
    } else if (r === 2) {
      const rep = farm ? null : findNode(w, u.x, u.y, o.x, o.y, u.gKind, 8.5, node.id);
      if (rep) { o.target = rep.id; o.x = rep.x; o.y = rep.y; u.goalKey = 0; }
      else stopUnit(w, u);
    }
    return;
  }
  // working
  if (u.carryRes !== resType) { u.carryRes = resType; u.carryN = 0; }
  w.setAnim(u, 'work');
  face(u, node.x - u.x, node.y - u.y);
  u.targetId = node.id;
  u.lastProgressTick = w.tick;
  u.acc += p.grate[farm ? 'farm' : node.type] * DT;
  while (u.acc >= 1 && u.carryN < cap) {
    u.acc -= 1;
    u.carryN++;
    if (!farm && --node.amount <= 0) break;
  }
  if ((w.tick + u.id * 7) % 24 === 0) {
    const t = node.type;
    w.events.push({ t: farm ? 'farm' : t.startsWith('tree') ? 'chop' : t === 'gold' || t === 'stone' ? 'mine' : 'forage', x: node.x, y: node.y });
  }
  if (!farm && node.amount <= 0) w.deplete(node);
  if (u.carryN >= cap) {
    u.st = 2;
    u.dropId = 0;
    u.targetId = 0;
  }
}

function autoContinue(w: World, u: E, b: E): void {
  const mine = u.buildSite === b.id;
  u.buildSite = 0;
  if (u.orders.length || !mine) { nextOrder(w, u); return; }
  let node: E | null = null;
  if (b.type === 'lumbercamp') node = findNode(w, u.x, u.y, b.x, b.y, 'tree', 9, 0);
  else if (b.type === 'minecamp') node = findNode(w, u.x, u.y, b.x, b.y, 'mine', 9, 0);
  else if (b.type === 'mill') node = findNode(w, u.x, u.y, b.x, b.y, 'food', 9, 0);
  else if (b.type === 'farm') node = farmerValid(w, b, u) ? findFreeFarm(w, u, b.id) : b;
  if (node) {
    u.order = gatherOrder(node);
    w.resetOrderState(u);
    u.gKind = node.cls === 'building' ? 'farm' : kindOf(node.type);
    if (node.cls === 'building') node.farmer = u.id;
  } else nextOrder(w, u);
}

function buildUpdate(w: World, u: E, o: Order): void {
  const b = w.live(o.target);
  if (!b || b.cls !== 'building' || b.owner !== u.owner) { nextOrder(w, u); return; }
  if (b.progress >= 1 && b.hp >= b.maxHp) { autoContinue(w, u, b); return; }
  const r = approach(w, u, 0, 0, b, REACH, 0.3);
  if (r === 1) {
    w.setAnim(u, 'work');
    face(u, b.x - u.x, b.y - u.y);
    u.targetId = b.id;
    u.lastProgressTick = w.tick;
    b.nBuilders++;
    if (b.progress < 1) u.buildSite = b.id;
    if ((w.tick + u.id * 7) % 20 === 0) w.events.push({ t: 'hammer', x: b.x, y: b.y });
  } else if (r === 2) nextOrder(w, u);
}

// ------------------------------------------------------------------ idle behaviour
function monkIdle(w: World, u: E): void {
  const st = w.players[u.owner].ust[u.type];
  if (u.tgt) {
    const t = w.live(u.tgt);
    if (t && t.hp < t.maxHp) {
      const dx = t.x - u.x, dy = t.y - u.y;
      if (dx * dx + dy * dy <= (st.range + 0.5) * (st.range + 0.5)) {
        t.hp = Math.min(t.maxHp, t.hp + u.def!.heal! * DT);
        w.setAnim(u, 'attack');
        face(u, dx, dy);
        u.targetId = t.id;
        return;
      }
    }
    u.tgt = 0;
    u.targetId = 0;
  }
  w.setAnim(u, 'idle');
  if ((w.tick + u.id) % 10 !== 0) return;
  const r = st.range + 0.5;
  let best: E | null = null, bd = r * r;
  const bw = w.bw;
  const x0 = Math.max(0, ((u.x - r) / BUCKET) | 0), x1 = Math.min(bw - 1, ((u.x + r) / BUCKET) | 0);
  const y0 = Math.max(0, ((u.y - r) / BUCKET) | 0), y1 = Math.min(bw - 1, ((u.y + r) / BUCKET) | 0);
  for (let by = y0; by <= y1; by++) {
    for (let bx = x0; bx <= x1; bx++) {
      const arr = w.buckets[by * bw + bx];
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v.owner !== u.owner || v === u || v.dead || v.hp >= v.maxHp) continue;
        const dx = v.x - u.x, dy = v.y - u.y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = v; }
      }
    }
  }
  if (best) u.tgt = best.id;
}

function idleUpdate(w: World, u: E): void {
  u.lastProgressTick = w.tick;
  if (u.def!.heal) { monkIdle(w, u); return; }
  w.setAnim(u, 'idle');
  u.targetId = 0;
  if (u.military && u.def!.atk > 0 && (w.tick + u.id) % 8 === 0) {
    const t = acquire(w, u, w.players[u.owner].ust[u.type].los);
    if (t) {
      u.order = { type: 'attack', x: u.x, y: u.y, target: t.id };
      w.resetOrderState(u);
      u.auto = true;
      u.homeX = u.x;
      u.homeY = u.y;
    }
  }
}

// ------------------------------------------------------------------ main per-unit update
export function updateUnit(w: World, u: E): void {
  u.mv = false;
  const S = w.size;
  if (w.block[(u.y | 0) * S + (u.x | 0)]) pushOut(w, u);
  const o = u.order;
  if (!o) { idleUpdate(w, u); return; }
  switch (o.type) {
    case 'move': {
      if (approach(w, u, o.x, o.y, null, 0, 0) !== 0) nextOrder(w, u);
      break;
    }
    case 'attackMove': {
      if (u.tgt) {
        const t = w.live(u.tgt);
        const hx = u.x - u.homeX, hy = u.y - u.homeY;
        let r = 1;
        if (t && hx * hx + hy * hy < 100) r = engage(w, u, t, true);
        if (r !== 0) {
          if (t && r === 2) { u.ignoreId = t.id; u.ignoreUntil = w.tick + 100; }
          u.tgt = 0;
          u.targetId = 0;
          u.goalKey = 0;
          u.hasPath = false;
        }
        break;
      }
      if (u.def!.atk > 0 && (w.tick + u.id) % 8 === 0) {
        const t = acquire(w, u, w.players[u.owner].ust[u.type].los);
        if (t) {
          u.tgt = t.id;
          u.homeX = u.x;
          u.homeY = u.y;
          u.goalKey = 0;
          u.hasPath = false;
          break;
        }
      }
      if (approach(w, u, o.x, o.y, null, 0, 0) !== 0) nextOrder(w, u);
      break;
    }
    case 'attack': {
      const t = w.live(o.target);
      if (!t || t.cls === 'resource' || !hostile(w, u.owner, t.owner) || u.def!.atk <= 0) { nextOrder(w, u); break; }
      if (u.auto) {
        const hx = u.x - u.homeX, hy = u.y - u.homeY;
        if (hx * hx + hy * hy > 64) {
          u.ignoreId = t.id;
          u.ignoreUntil = w.tick + 100;
          u.order = { type: 'move', x: u.homeX, y: u.homeY, target: 0 };
          w.resetOrderState(u);
          break;
        }
      }
      const r = engage(w, u, t, u.auto);
      if (r !== 0) {
        if (r === 2 || u.auto) { u.ignoreId = t.id; u.ignoreUntil = w.tick + 100; }
        nextOrder(w, u);
      }
      break;
    }
    case 'gather':
      gatherUpdate(w, u, o);
      break;
    case 'build':
      buildUpdate(w, u, o);
      break;
    case 'dropoff': {
      let b = w.live(o.target);
      if (!u.carryRes || u.carryN <= 0) { nextOrder(w, u); break; }
      if (!b || b.owner !== u.owner || b.progress < 1 || !b.bdef?.dropoff?.includes(u.carryRes)) {
        b = findDrop(w, u) ?? undefined;
        if (!b) { nextOrder(w, u); break; }
        o.target = b.id;
      }
      const r = approach(w, u, 0, 0, b, REACH, 0.3);
      if (r === 1) { deposit(w, u); nextOrder(w, u); }
      else if (r === 2) nextOrder(w, u);
      break;
    }
    case 'heal': {
      const t = w.live(o.target);
      const heal = u.def!.heal;
      if (!heal || !t || t.cls !== 'unit' || t.owner !== u.owner || t.hp >= t.maxHp || t === u) { nextOrder(w, u); break; }
      const dx = t.x - u.x, dy = t.y - u.y;
      const rg = w.players[u.owner].ust[u.type].range;
      if (dx * dx + dy * dy <= rg * rg) {
        t.hp = Math.min(t.maxHp, t.hp + heal * DT);
        w.setAnim(u, 'attack');
        face(u, dx, dy);
        u.targetId = t.id;
        u.lastProgressTick = w.tick;
      } else if (chase(w, u, t) === 2) nextOrder(w, u);
      break;
    }
    default:
      idleUpdate(w, u);
  }
}

// ------------------------------------------------------------------ soft separation
export function separate(w: World): void {
  const units = w.units, bw = w.bw, buckets = w.buckets;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.ghost || u.dead) continue;
    const bx = (u.x / BUCKET) | 0, by = (u.y / BUCKET) | 0;
    let px = 0, py = 0;
    const umv = u.mv;
    const busy = !umv && (u.anim === 'attack' || u.anim === 'work');
    for (let yy = by - 1; yy <= by + 1; yy++) {
      if (yy < 0 || yy >= bw) continue;
      for (let xx = bx - 1; xx <= bx + 1; xx++) {
        if (xx < 0 || xx >= bw) continue;
        const arr = buckets[yy * bw + xx];
        for (let k = 0; k < arr.length; k++) {
          const v = arr[k];
          if (v === u || v.ghost || v.dead) continue;
          // v0.3.0: soldiers keep ~18% more room so battles read as lines, not one blob
          const rr = (u.radius + v.radius) * (u.military && v.military ? 1.18 : 1);
          let dx = u.x - v.x, dy = u.y - v.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= rr * rr) continue;
          let d = Math.sqrt(d2);
          if (d < 1e-4) {
            const a = (u.id - v.id) * 2.399963;
            dx = Math.cos(a); dy = Math.sin(a); d = 1;
            if (u.id < v.id) { dx = -dx; dy = -dy; }
          } else { dx /= d; dy /= d; d = 1; }
          const ov = rr - Math.sqrt(d2);
          let wgt: number;
          if (umv) wgt = v.mv ? 0.5 : 0.25;
          else if (v.mv) wgt = busy ? 0.3 : 1;
          else wgt = 0.5;
          px += dx * ov * wgt;
          py += dy * ov * wgt;
        }
      }
    }
    if (px !== 0 || py !== 0) {
      px *= 0.6; py *= 0.6;
      const m = Math.sqrt(px * px + py * py);
      const max = umv ? w.players[u.owner].ust[u.type].speed * DT * 0.5 : 0.07;
      if (m > max) { px *= max / m; py *= max / m; }
      tryMove(w, u, u.x + px, u.y + py);
    }
  }
}

export type { P };
