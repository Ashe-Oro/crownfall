// OWNER: sim
// Command validation / execution, right-click semantics, production + build menus.
import { AGE_NAMES, BUILDINGS, MARKET, TECHS, UNITS, buildingName, civHasUnit, unitName } from '../data/defs';
import { gatherOrder, hostile, kindOf, pointKey, setOrder, stopUnit } from './units';
import type { Command, Order, ProductionOption } from './types';
import type { E, P, World } from './world';

function ownUnits(w: World, owner: number, ids: number[]): E[] {
  const out: E[] = [];
  if (!Array.isArray(ids)) return out;
  for (const id of ids) {
    const e = w.live(id);
    if (e && e.cls === 'unit' && e.owner === owner && !out.includes(e)) out.push(e);
  }
  return out;
}

function err(w: World, owner: number, msg: string): void {
  w.events.push({ t: 'error', owner, msg });
}

/** Compact formation slots around (x,y): rings with clear line of walk to the centre. */
function formation(w: World, x: number, y: number, n: number, out: number[]): void {
  out.length = 0;
  out.push(x, y);
  const sp = 0.74;
  for (let k = 1; out.length / 2 < n && k <= 14; k++) {
    const m = 6 * k;
    for (let j = 0; j < m && out.length / 2 < n; j++) {
      const a = (j / m) * Math.PI * 2 + k * 0.5;
      const px = x + Math.cos(a) * sp * k, py = y + Math.sin(a) * sp * k;
      if (w.pf.blockedAt(px, py) || !w.pf.lineClear(x, y, px, py, false)) continue;
      out.push(px, py);
    }
  }
  while (out.length / 2 < n) out.push(x, y);
}

const slotBuf: number[] = [];

function cmdMove(w: World, owner: number, ids: number[], x: number, y: number, queue: boolean, attackMove: boolean): void {
  const us = ownUnits(w, owner, ids);
  if (!us.length || !isFinite(x) || !isFinite(y)) return;
  const S = w.size;
  x = Math.min(S - 0.1, Math.max(0.1, x));
  y = Math.min(S - 0.1, Math.max(0.1, y));
  if (w.block[(y | 0) * S + (x | 0)]) {
    const f = w.pf.nearestFree(x | 0, y | 0, 16);
    if (f < 0) return;
    x = (f % S) + 0.5;
    y = ((f / S) | 0) + 0.5;
  }
  const type = attackMove ? 'attackMove' : 'move';
  if (us.length === 1) {
    setOrder(w, us[0], { type, x, y, target: 0 }, queue);
    return;
  }
  const n = us.length;
  formation(w, x, y, n, slotBuf);
  // nearest units pick first
  us.sort((a, b) => (a.x - x) ** 2 + (a.y - y) ** 2 - ((b.x - x) ** 2 + (b.y - y) ** 2) || a.id - b.id);
  const useField = n >= 5 && !queue;
  if (useField) w.pf.field(x | 0, y | 0);
  const taken = new Uint8Array(n);
  for (const u of us) {
    let bi = 0, bd = 1e9;
    for (let i = 0; i < n; i++) {
      if (taken[i]) continue;
      const d = (slotBuf[i * 2] - u.x) ** 2 + (slotBuf[i * 2 + 1] - u.y) ** 2;
      if (d < bd) { bd = d; bi = i; }
    }
    taken[bi] = 1;
    const sx = slotBuf[bi * 2], sy = slotBuf[bi * 2 + 1];
    const wasIdle = !u.order;
    setOrder(w, u, { type, x: sx, y: sy, target: 0 }, queue);
    if (useField && (!queue || wasIdle) && w.pf.trace(u.x, u.y, u.path)) {
      const len = u.path.length;
      const ax = len >= 4 ? u.path[len - 4] : u.x, ay = len >= 4 ? u.path[len - 3] : u.y;
      if (len >= 2 && w.pf.lineClear(ax, ay, sx, sy, true)) { u.path[len - 2] = sx; u.path[len - 1] = sy; }
      else u.path.push(sx, sy);
      u.hasPath = true;
      u.pathPartial = false;
      u.pi = 0;
      u.pathTick = w.tick;
      u.goalKey = pointKey(sx, sy);
    }
  }
}

/** Send non-working units to stand near an entity. */
function moveNear(w: World, owner: number, us: E[], t: E, queue: boolean): void {
  if (us.length) cmdMove(w, owner, us.map((u) => u.id), t.x, t.y, queue, false);
}

function removeBuildingRefund(w: World, p: P, b: E): void {
  for (const q of b.queue) {
    if (q.kind === 'unit') w.pay(p, UNITS[q.id].cost, -1);
    else { w.pay(p, TECHS[q.id].cost, -1); p.queued.delete(q.id); }
  }
  b.queue.length = 0;
  if (b.progress < 1) w.pay(p, b.bdef!.cost, -1);
}

function unitLock(w: World, p: P, b: E | null, id: string): string | undefined {
  const d = UNITS[id];
  if (b && b.progress < 1) return 'Under construction';
  if (d.age > p.age) return 'Requires ' + AGE_NAMES[d.age];
  return undefined;
}

function techLock(w: World, p: P, b: E | null, id: string): string | undefined {
  const t = TECHS[id];
  if (b && b.progress < 1) return 'Under construction';
  if (p.techs.has(id)) return 'Already researched';
  if (p.queued.has(id)) return 'Researching';
  if (t.age > p.age) return 'Requires ' + AGE_NAMES[t.age];
  if (t.requires && !p.techs.has(t.requires)) return 'Requires ' + (TECHS[t.requires]?.name ?? t.requires);
  if (t.setsAge && t.setsAge !== p.age + 1) return t.setsAge <= p.age ? 'Already researched' : 'Requires ' + AGE_NAMES[t.setsAge - 1];
  return undefined;
}

function buildLock(w: World, p: P, id: string): string | undefined {
  const d = BUILDINGS[id];
  if (d.age > p.age) return 'Requires ' + AGE_NAMES[d.age];
  if (d.limit !== undefined) {
    let n = 0;
    for (const b of w.buildings) if (b.owner === p.id && b.type === id && !b.dead) n++;
    if (n >= d.limit) return 'Limit reached';
  }
  return undefined;
}

export function options(w: World, buildingId: number): ProductionOption[] {
  const b = w.live(buildingId);
  const out: ProductionOption[] = [];
  if (!b || b.cls !== 'building') return out;
  const p = w.players[b.owner];
  if (!p) return out;
  for (const id of Object.keys(UNITS)) {
    const d = UNITS[id];
    if (d.trainedAt !== b.type || !civHasUnit(id, p.civ)) continue;
    const reason = unitLock(w, p, b, id);
    out.push({ kind: 'unit', id, name: unitName(id, p.civ), cost: d.cost, time: p.ust[id].trainTime, enabled: !reason, affordable: w.canAfford(p.id, d.cost), reason, hotkey: d.hotkey, desc: d.desc });
  }
  for (const id of Object.keys(TECHS)) {
    const t = TECHS[id];
    if (t.at !== b.type) continue;
    if (p.techs.has(id)) continue; // done: hide
    if (t.setsAge && t.setsAge !== p.age + 1) continue; // only the next age-up
    if (t.requires && !p.techs.has(t.requires) && TECHS[t.requires]?.hotkey === t.hotkey) continue; // chain: show one step
    const reason = techLock(w, p, b, id);
    out.push({ kind: 'tech', id, name: t.name, cost: t.cost, time: t.time, enabled: !reason, affordable: w.canAfford(p.id, t.cost), reason, hotkey: t.hotkey, desc: t.desc });
  }
  return out;
}

export function buildOptions(w: World, owner: number): ProductionOption[] {
  const p = w.players[owner];
  const out: ProductionOption[] = [];
  if (!p) return out;
  for (const id of Object.keys(BUILDINGS)) {
    const d = BUILDINGS[id];
    const reason = buildLock(w, p, id);
    out.push({ kind: 'building', id, name: buildingName(id, p.civ), cost: d.cost, time: d.time, enabled: !reason, affordable: w.canAfford(owner, d.cost), reason, hotkey: d.hotkey, desc: d.desc });
  }
  return out;
}

export function execCommand(w: World, owner: number, c: Command, depth = 0): void {
  const p = w.players[owner];
  if (!p || !c || p.defeated) return;
  switch (c.c) {
    case 'multi': {
      if (depth < 2 && Array.isArray(c.cmds)) for (const s of c.cmds) execCommand(w, owner, s, depth + 1);
      break;
    }
    case 'move':
      cmdMove(w, owner, c.ids, c.x, c.y, !!c.queue, !!c.attackMove);
      break;
    case 'attack': {
      const t = w.live(c.target);
      if (!t || t.cls === 'resource' || !hostile(w, owner, t.owner)) break;
      const us = ownUnits(w, owner, c.ids);
      const rest: E[] = [];
      for (const u of us) {
        if (u.def!.atk > 0) setOrder(w, u, { type: 'attack', x: t.x, y: t.y, target: t.id }, !!c.queue);
        else rest.push(u);
      }
      moveNear(w, owner, rest, t, !!c.queue);
      break;
    }
    case 'gather': {
      const t = w.live(c.target);
      if (!t) break;
      const us = ownUnits(w, owner, c.ids).filter((u) => u.villager);
      if (t.cls === 'building') {
        if (t.owner !== owner || t.type !== 'farm') break;
        const type = t.progress < 1 ? 'build' : 'gather';
        for (const u of us) {
          setOrder(w, u, { type, x: t.x, y: t.y, target: t.id }, !!c.queue);
          if (type === 'gather' && !c.queue) u.gKind = 'farm';
        }
        break;
      }
      if (t.cls !== 'resource' || t.amount <= 0) break;
      for (const u of us) {
        setOrder(w, u, gatherOrder(t), !!c.queue);
        if (!c.queue || u.order!.target === t.id) u.gKind = kindOf(t.type);
      }
      break;
    }
    case 'build': {
      const def = BUILDINGS[c.type];
      if (!def) break;
      const lock = buildLock(w, p, c.type);
      if (lock) { err(w, owner, lock); break; }
      if (!w.canPlace(owner, c.type, c.cx | 0, c.cy | 0)) { err(w, owner, "Can't build there"); break; }
      if (!w.checkPay(p, def.cost)) break;
      w.pay(p, def.cost, 1);
      const b = w.addBuilding(owner, c.type, c.cx | 0, c.cy | 0, false);
      if (!b) { w.pay(p, def.cost, -1); break; }
      w.events.push({ t: 'placed', id: b.id, owner, x: b.x, y: b.y });
      if (c.type === 'wonder') w.events.push({ t: 'wonder', owner, phase: 'started' });
      for (const u of ownUnits(w, owner, c.ids)) {
        if (u.villager) setOrder(w, u, { type: 'build', x: b.x, y: b.y, target: b.id }, !!c.queue);
      }
      break;
    }
    case 'repair': {
      const t = w.live(c.target);
      if (!t || t.cls !== 'building' || t.owner !== owner) break;
      const us = ownUnits(w, owner, c.ids);
      const work = t.progress < 1 || t.hp < t.maxHp;
      const rest: E[] = [];
      for (const u of us) {
        if (!u.villager) { rest.push(u); continue; }
        let o: Order | null = null;
        if (work) o = { type: 'build', x: t.x, y: t.y, target: t.id };
        else if (u.carryN > 0 && u.carryRes && t.bdef!.dropoff?.includes(u.carryRes)) o = { type: 'dropoff', x: t.x, y: t.y, target: t.id };
        if (o) setOrder(w, u, o, !!c.queue);
        else rest.push(u);
      }
      moveNear(w, owner, rest, t, !!c.queue);
      break;
    }
    case 'heal': {
      const t = w.live(c.target);
      if (!t || t.cls !== 'unit' || t.owner !== owner) break;
      for (const u of ownUnits(w, owner, c.ids)) {
        if (u.def!.heal && u !== t) setOrder(w, u, { type: 'heal', x: t.x, y: t.y, target: t.id }, false);
      }
      break;
    }
    case 'train': {
      const b = w.live(c.building);
      const d = UNITS[c.unit];
      if (!b || b.cls !== 'building' || b.owner !== owner || !d || d.trainedAt !== b.type || !civHasUnit(c.unit, p.civ)) break;
      const lock = unitLock(w, p, b, c.unit);
      if (lock) { err(w, owner, lock); break; }
      if (b.queue.length >= 15) { err(w, owner, 'Queue is full'); break; }
      if (!w.checkPay(p, d.cost)) break;
      w.pay(p, d.cost, 1);
      b.queue.push({ kind: 'unit', id: c.unit, t: 0, total: p.ust[c.unit].trainTime });
      break;
    }
    case 'research': {
      const b = w.live(c.building);
      const t = TECHS[c.tech];
      if (!b || b.cls !== 'building' || b.owner !== owner || !t || t.at !== b.type) break;
      const lock = techLock(w, p, b, c.tech);
      if (lock) { err(w, owner, lock); break; }
      if (b.queue.length >= 15) { err(w, owner, 'Queue is full'); break; }
      if (!w.checkPay(p, t.cost)) break;
      w.pay(p, t.cost, 1);
      p.queued.add(c.tech);
      b.queue.push({ kind: 'tech', id: c.tech, t: 0, total: t.time });
      break;
    }
    case 'cancelQueue': {
      const b = w.live(c.building);
      if (!b || b.cls !== 'building' || b.owner !== owner) break;
      const q = b.queue[c.index];
      if (!q) break;
      b.queue.splice(c.index, 1);
      if (q.kind === 'unit') w.pay(p, UNITS[q.id].cost, -1);
      else { w.pay(p, TECHS[q.id].cost, -1); p.queued.delete(q.id); }
      b.popWarned = false;
      break;
    }
    case 'rally': {
      const b = w.live(c.building);
      if (!b || b.cls !== 'building' || b.owner !== owner || !isFinite(c.x) || !isFinite(c.y)) break;
      b.rallyX = Math.min(w.size - 0.1, Math.max(0.1, c.x));
      b.rallyY = Math.min(w.size - 0.1, Math.max(0.1, c.y));
      b.rallyTarget = c.target && w.live(c.target) ? c.target : 0;
      const rt = w.live(b.rallyTarget);
      b.gKind = rt && rt.cls === 'resource' ? kindOf(rt.type) : '';
      break;
    }
    case 'stop':
      for (const u of ownUnits(w, owner, c.ids)) stopUnit(w, u);
      break;
    case 'delete': {
      if (!Array.isArray(c.ids)) break;
      for (const id of c.ids) {
        const e = w.live(id);
        if (!e || e.owner !== owner || e.cls === 'resource') continue;
        if (e.cls === 'building') removeBuildingRefund(w, p, e);
        w.kill(e, -1, false);
      }
      break;
    }
    case 'trade': {
      if (c.res === 'gold' || p.res[c.res] === undefined) break;
      let market = false;
      for (const b of w.buildings) if (b.owner === owner && b.type === 'market' && b.progress >= 1 && !b.dead) { market = true; break; }
      if (!market) { err(w, owner, 'Requires a Market'); break; }
      if (c.buy) {
        if (p.res.gold < MARKET.buyCosts) { err(w, owner, 'Not enough gold'); break; }
        p.res.gold -= MARKET.buyCosts;
        p.res[c.res] += MARKET.lot;
      } else {
        if (p.res[c.res] < MARKET.lot) { err(w, owner, 'Not enough ' + c.res); break; }
        p.res[c.res] -= MARKET.lot;
        p.res.gold += MARKET.sellGets;
      }
      break;
    }
    case 'resign': {
      if (w.winner >= 0) break;
      p.defeated = true;
      w.declare('resign');
      break;
    }
  }
}

export function smartCommand(w: World, owner: number, ids: number[], x: number, y: number, target: number, queue: boolean): Command | null {
  const us = ownUnits(w, owner, ids);
  if (!us.length) return null;
  const all = us.map((u) => u.id);
  const vill = us.filter((u) => u.villager);
  const others = us.filter((u) => !u.villager);
  const q = queue || undefined;
  const move = (list: E[], mx: number, my: number): Command => ({ c: 'move', ids: list.map((u) => u.id), x: mx, y: my, queue: q });
  const pair = (main: Command, rest: E[], t: E): Command => (rest.length ? { c: 'multi', cmds: [main, move(rest, t.x, t.y)] } : main);
  const t = w.live(target);
  if (t) {
    if (t.cls !== 'resource' && hostile(w, owner, t.owner)) {
      const fighters = us.filter((u) => u.def!.atk > 0);
      if (fighters.length) return pair({ c: 'attack', ids: fighters.map((u) => u.id), target: t.id, queue: q }, us.filter((u) => u.def!.atk <= 0), t);
      return move(us, t.x, t.y);
    }
    if (t.cls === 'building' && t.owner === owner) {
      if (vill.length) {
        if (t.progress < 1 || t.hp < t.maxHp) return pair({ c: 'repair', ids: vill.map((u) => u.id), target: t.id, queue: q }, others, t);
        if (t.type === 'farm') return pair({ c: 'gather', ids: vill.map((u) => u.id), target: t.id, queue: q }, others, t);
        const carriers = vill.filter((u) => u.carryN > 0 && u.carryRes && t.bdef!.dropoff?.includes(u.carryRes));
        if (carriers.length) {
          // 'repair' on an intact drop-off building = deliver cargo
          return pair({ c: 'repair', ids: carriers.map((u) => u.id), target: t.id, queue: q }, us.filter((u) => !carriers.includes(u)), t);
        }
      }
      return move(us, t.x, t.y);
    }
    if (t.cls === 'resource' && vill.length && t.amount > 0) return pair({ c: 'gather', ids: vill.map((u) => u.id), target: t.id, queue: q }, others, t);
    if (t.cls === 'unit' && t.owner === owner && t.hp < t.maxHp) {
      const monks = us.filter((u) => u.def!.heal && u !== t);
      if (monks.length) return pair({ c: 'heal', ids: monks.map((u) => u.id), target: t.id }, us.filter((u) => !monks.includes(u)), t);
    }
    return move(us, t.x, t.y);
  }
  return { c: 'move', ids: all, x, y, queue: q };
}
