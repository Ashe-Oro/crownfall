// OWNER: ui
// Dev-only harness: mounts menus + HUD + controller against a FAKE sim and a 2D-canvas fake renderer.
// Open /ui-dev.html?scene=title|civ|howto|settings|villager|barracks|multi|market|pause|end|play
import { BUILDINGS, CIVS, START_RES, TECHS, UNITS, buildingName, civHasUnit, unitName } from '../data/defs';
import type { Camera, GameCtx, RendererApi } from '../game';
import { cellToPx, pxToCell } from '../iso';
import { DT, RES, T_DEEP, T_DIRT, T_FOREST, T_SHALLOWS, T_SHORE, type Command, type Cost, type Ent, type MatchConfig, type PlayerState, type ProductionOption, type Sim, type SimEvent } from '../sim/types';
import { createController } from '../input/controller';
import { createHud, type Hud } from './hud';
import { showMenus } from './menus';
import { loadSettings } from './settings';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fakeSim(cfg: MatchConfig): Sim {
  const size = cfg.mapSize;
  const rand = rng(cfg.seed);
  const terrain = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.abs(x + y - size + Math.sin((x - y) * 0.16) * 7);
      let t = 0;
      if (d < 1.6) t = T_DEEP;
      else if (d < 2.6) t = T_SHALLOWS;
      else if (d < 3.6) t = T_SHORE;
      else if (Math.sin(x * 0.45) * Math.cos(y * 0.38) + Math.sin((x + y) * 0.21) > 1.05) t = T_FOREST;
      else if (Math.hypot(x - 13, y - 13) < 5 || Math.hypot(x - 50, y - 50) < 5) t = T_DIRT;
      if (Math.abs(x - y) < 2 && d < 2.6) t = T_SHALLOWS;
      terrain[y * size + x] = t;
    }
  }
  const ents = new Map<number, Ent>();
  const units: Ent[] = [];
  const buildings: Ent[] = [];
  const resources: Ent[] = [];
  const events: SimEvent[] = [];
  let nextId = 1;
  const players: PlayerState[] = cfg.players.map((p, i) => ({
    id: i, civ: p.civ, kind: p.kind, difficulty: p.difficulty ?? 'normal', name: p.name ?? (i === 0 ? 'You' : 'Rival'), hue: p.hue,
    res: { ...START_RES }, pop: 0, popCap: 10, age: 1, techs: new Set<string>(), fog: new Uint8Array(size * size),
    stats: { unitsTrained: 0, unitsLost: 0, unitsKilled: 0, buildingsBuilt: 0, buildingsLost: 0, buildingsRazed: 0, gathered: { food: 0, wood: 0, gold: 0, stone: 0 }, techs: 0 },
    defeated: false, wonderLeft: -1, milestones: {},
  }));

  function mk(cls: Ent['cls'], type: string, owner: number, x: number, y: number): Ent {
    const ud = UNITS[type], bd = BUILDINGS[type];
    const sz = cls === 'building' ? bd?.size ?? 1 : 1;
    const hp = cls === 'unit' ? ud?.hp ?? 10 : cls === 'building' ? bd?.hp ?? 100 : 0;
    const e: Ent = {
      id: nextId++, cls, type, owner, x, y, px: x, py: y, hp, maxHp: hp, dead: false, deadAt: 0,
      dir: 0, anim: 'idle', animStart: 0, order: null, orders: [], carryRes: null, carryN: 0, variant: Math.floor(rand() * 2), lastProgressTick: 0, targetId: 0,
      size: sz, cx: Math.round(x - sz / 2), cy: Math.round(y - sz / 2), progress: 1, queue: [], rallyX: -1, rallyY: -1, rallyTarget: 0, lastHitTick: 0,
      amount: 0, resType: null,
    };
    if (cls === 'building') { e.x = e.cx + sz / 2; e.y = e.cy + sz / 2; }
    ents.set(e.id, e);
    (cls === 'unit' ? units : cls === 'building' ? buildings : resources).push(e);
    return e;
  }
  function res(type: string, x: number, y: number): void {
    const e = mk('resource', type, -1, x + 0.5, y + 0.5);
    e.amount = type === 'gold' ? 800 : type === 'stone' ? 700 : 110;
    e.resType = type === 'gold' ? 'gold' : type === 'stone' ? 'stone' : type.startsWith('tree') ? 'wood' : 'food';
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (terrain[y * size + x] === T_FOREST && rand() < 0.7) res(rand() < 0.5 ? 'tree-oak' : 'tree-pine', x, y);
  for (const [bx, by] of [[13, 13], [50, 50]]) {
    for (let i = 0; i < 5; i++) res('gold', bx + 7 + (i % 3), by - 4 + Math.floor(i / 3));
    for (let i = 0; i < 4; i++) res('stone', bx - 6 + (i % 2), by + 6 + Math.floor(i / 2));
    for (let i = 0; i < 6; i++) res('berries', bx + 5 + (i % 3), by + 5 + Math.floor(i / 3));
  }

  const afford = (owner: number, cost: Cost) => RES.every((r) => (cost[r] ?? 0) <= players[owner].res[r]);
  const pay = (owner: number, cost: Cost) => RES.forEach((r) => (players[owner].res[r] -= cost[r] ?? 0));
  const remove = (e: Ent) => {
    e.dead = true;
    ents.delete(e.id);
    for (const l of [units, buildings, resources]) { const i = l.indexOf(e); if (i >= 0) l.splice(i, 1); }
  };

  function refog(): void {
    for (const p of players) {
      const f = p.fog;
      for (let i = 0; i < f.length; i++) if (f[i] === 2) f[i] = 1;
      for (const e of [...units, ...buildings]) {
        if (e.owner !== p.id) continue;
        const r = (e.cls === 'unit' ? UNITS[e.type]?.los : BUILDINGS[e.type]?.los) ?? 5;
        const x0 = Math.max(0, Math.floor(e.x - r)), x1 = Math.min(size - 1, Math.ceil(e.x + r));
        const y0 = Math.max(0, Math.floor(e.y - r)), y1 = Math.min(size - 1, Math.ceil(e.y + r));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if ((x - e.x) ** 2 + (y - e.y) ** 2 <= r * r) f[y * size + x] = 2;
      }
    }
  }

  const sim: Sim = {
    cfg, size, tick: 0,
    get time() { return sim.tick * DT; },
    terrain, ents, units, buildings, resources, players, projectiles: [], events, winner: -1,
    step() {
      sim.tick++;
      for (const b of buildings) {
        if (b.progress < 1) {
          b.progress = Math.min(1, b.progress + DT / 8);
          b.hp = b.maxHp * Math.max(0.1, b.progress);
          if (b.progress >= 1) events.push({ t: 'built', id: b.id, owner: b.owner, x: b.x, y: b.y, type: b.type });
          continue;
        }
        const q = b.queue[0];
        if (!q) continue;
        q.t += DT;
        if (q.t >= q.total) {
          b.queue.shift();
          if (q.kind === 'unit') {
            const u = mk('unit', q.id, b.owner, b.x + b.size / 2 + 0.6 + rand(), b.y + b.size / 2 + 0.6 + rand());
            players[b.owner].pop++;
            players[b.owner].stats.unitsTrained++;
            events.push({ t: 'trained', id: u.id, owner: b.owner, x: u.x, y: u.y, type: q.id });
          } else {
            const td = TECHS[q.id];
            players[b.owner].techs.add(q.id);
            players[b.owner].stats.techs++;
            if (td?.setsAge) { players[b.owner].age = td.setsAge; events.push({ t: 'ageUp', owner: b.owner, age: td.setsAge }); }
            events.push({ t: 'researched', owner: b.owner, tech: q.id });
          }
        }
      }
      for (const u of units) {
        u.px = u.x; u.py = u.y;
        const o = u.order;
        if (!o) continue;
        const dx = o.x - u.x, dy = o.y - u.y, d = Math.hypot(dx, dy);
        const sp = (UNITS[u.type]?.speed ?? 1) * DT;
        if (d <= sp) { u.x = o.x; u.y = o.y; u.order = u.orders.shift() ?? null; }
        else { u.x += (dx / d) * sp; u.y += (dy / d) * sp; }
      }
      for (const p of players) if (p.wonderLeft > 0) p.wonderLeft = Math.max(0, p.wonderLeft - DT);
      if (sim.tick % 5 === 0) refog();
    },
    cmd(owner: number, c: Command) {
      const p = players[owner];
      const err = (msg: string) => events.push({ t: 'error', owner, msg });
      switch (c.c) {
        case 'move':
          c.ids.forEach((id, i) => {
            const u = ents.get(id);
            if (!u || u.cls !== 'unit') return;
            const o = { type: c.attackMove ? ('attackMove' as const) : ('move' as const), x: c.x + (i % 4) * 0.5, y: c.y + Math.floor(i / 4) * 0.5, target: 0 };
            if (c.queue && u.order) u.orders.push(o); else { u.order = o; u.orders = []; }
          });
          break;
        case 'gather': case 'attack': case 'repair': case 'heal': {
          const t = ents.get(c.target);
          if (!t) break;
          for (const id of c.ids) { const u = ents.get(id); if (u) u.order = { type: c.c === 'attack' ? 'attack' : 'gather', x: t.x + 0.8, y: t.y + 0.8, target: t.id }; }
          break;
        }
        case 'stop': for (const id of c.ids) { const u = ents.get(id); if (u) { u.order = null; u.orders = []; } } break;
        case 'delete': for (const id of c.ids) { const e = ents.get(id); if (e && e.owner === owner) { events.push({ t: 'died', x: e.x, y: e.y, id, owner, cls: e.cls, type: e.type }); remove(e); } } break;
        case 'build': {
          const d = BUILDINGS[c.type];
          if (!d) break;
          if (!afford(owner, d.cost)) { const r = RES.find((x) => (d.cost[x] ?? 0) > p.res[x]); err('Not enough ' + r); break; }
          if (!sim.canPlace(owner, c.type, c.cx, c.cy)) { err("Can't build there"); break; }
          pay(owner, d.cost);
          const b = mk('building', c.type, owner, c.cx + d.size / 2, c.cy + d.size / 2);
          b.progress = 0.01;
          events.push({ t: 'placed', id: b.id, owner, x: b.x, y: b.y });
          for (const id of c.ids) { const u = ents.get(id); if (u) u.order = { type: 'build', x: b.x + d.size / 2 + 0.4, y: b.y, target: b.id }; }
          break;
        }
        case 'train': {
          const b = ents.get(c.building), d = UNITS[c.unit];
          if (!b || !d) break;
          if (!afford(owner, d.cost)) { const r = RES.find((x) => (d.cost[x] ?? 0) > p.res[x]); err('Not enough ' + r); break; }
          if (p.pop + buildings.reduce((n, x) => n + (x.owner === owner ? x.queue.filter((q) => q.kind === 'unit').length : 0), 0) >= p.popCap) { err('Need more houses'); break; }
          pay(owner, d.cost);
          b.queue.push({ kind: 'unit', id: c.unit, t: 0, total: d.time });
          break;
        }
        case 'research': {
          const b = ents.get(c.building), d = TECHS[c.tech];
          if (!b || !d) break;
          if (!afford(owner, d.cost)) { const r = RES.find((x) => (d.cost[x] ?? 0) > p.res[x]); err('Not enough ' + r); break; }
          pay(owner, d.cost);
          b.queue.push({ kind: 'tech', id: c.tech, t: 0, total: d.time });
          break;
        }
        case 'cancelQueue': { const b = ents.get(c.building); if (b) b.queue.splice(c.index, 1); break; }
        case 'rally': { const b = ents.get(c.building); if (b) { b.rallyX = c.x; b.rallyY = c.y; } break; }
        case 'trade':
          if (c.buy) { if (p.res.gold < 140) { err('Not enough gold'); break; } p.res.gold -= 140; p.res[c.res] += 100; }
          else { if (p.res[c.res] < 100) { err('Not enough ' + c.res); break; } p.res[c.res] -= 100; p.res.gold += 65; }
          break;
        case 'resign':
          sim.winner = 1 - owner;
          events.push({ t: 'gameOver', winner: 1 - owner, reason: 'resign' });
          break;
      }
    },
    get: (id) => ents.get(id),
    canPlace(owner, type, cx, cy) {
      const d = BUILDINGS[type];
      if (!d) return false;
      for (let y = cy; y < cy + d.size; y++) for (let x = cx; x < cx + d.size; x++) {
        if (x < 0 || y < 0 || x >= size || y >= size) return false;
        const t = terrain[y * size + x];
        if (t >= T_SHORE || players[owner].fog[y * size + x] === 0) return false;
        for (const b of buildings) if (x >= b.cx && x < b.cx + b.size && y >= b.cy && y < b.cy + b.size) return false;
        for (const r of resources) if (Math.floor(r.x) === x && Math.floor(r.y) === y) return false;
      }
      return true;
    },
    canAfford: afford,
    passable: (cx, cy) => terrain[cy * size + cx] !== T_DEEP,
    smartCommand(owner, ids, x, y, target, queue) {
      if (!ids.length) return null;
      const t = target ? ents.get(target) : undefined;
      if (t && t.cls === 'resource') return { c: 'gather', ids, target, queue };
      if (t && t.owner >= 0 && t.owner !== owner) return { c: 'attack', ids, target, queue };
      if (t && t.cls === 'building' && t.owner === owner && t.progress < 1) return { c: 'repair', ids, target, queue };
      return { c: 'move', ids, x, y, queue };
    },
    options(buildingId) {
      const b = ents.get(buildingId);
      if (!b) return [];
      const p = players[b.owner];
      const out: ProductionOption[] = [];
      for (const u of Object.values(UNITS)) {
        if (u.trainedAt !== b.type || !civHasUnit(u.id, p.civ)) continue;
        const en = p.age >= u.age;
        out.push({ kind: 'unit', id: u.id, name: unitName(u.id, p.civ), cost: u.cost, time: u.time, enabled: en, affordable: afford(b.owner, u.cost), reason: en ? undefined : 'Requires the ' + ['', 'Hearth Age', 'Palisade Age', 'Guildhall Age', 'Crown Age'][u.age], hotkey: u.hotkey, desc: u.desc });
      }
      for (const t of Object.values(TECHS)) {
        if (t.at !== b.type || p.techs.has(t.id) || p.age < t.age - (t.setsAge ? 0 : 1)) continue;
        if (t.setsAge && t.setsAge !== p.age + 1) continue;
        if (t.requires && !p.techs.has(t.requires)) continue;
        const queued = buildings.some((x) => x.owner === b.owner && x.queue.some((q) => q.id === t.id));
        const en = p.age >= t.age && !queued;
        out.push({ kind: 'tech', id: t.id, name: t.name, cost: t.cost, time: t.time, enabled: en, affordable: afford(b.owner, t.cost), reason: queued ? 'Already being researched' : en ? undefined : 'Requires the ' + ['', 'Hearth Age', 'Palisade Age', 'Guildhall Age', 'Crown Age'][t.age], hotkey: t.hotkey, desc: t.desc });
      }
      return out;
    },
    buildOptions(owner) {
      const p = players[owner];
      return Object.values(BUILDINGS).map((d) => {
        const en = p.age >= d.age;
        return { kind: 'building' as const, id: d.id, name: buildingName(d.id, p.civ), cost: d.cost, time: d.time, enabled: en, affordable: afford(owner, d.cost), reason: en ? undefined : 'Requires the ' + ['', 'Hearth Age', 'Palisade Age', 'Guildhall Age', 'Crown Age'][d.age], hotkey: d.hotkey, desc: d.desc };
      });
    },
    unitStats(_owner, unitId) {
      const d = UNITS[unitId];
      return { hp: d.hp, atk: d.atk, range: d.range, armor: d.armor, speed: d.speed, reload: d.reload, los: d.los };
    },
    near: (x, y, r, filter) => [...ents.values()].filter((e) => Math.hypot(e.x - x, e.y - y) <= r && (!filter || filter(e))),
    hash: () => 0,
    debugSpawn(owner, type, x, y) {
      const cls = UNITS[type] ? 'unit' : BUILDINGS[type] ? 'building' : 'resource';
      const e = mk(cls, type, owner, x, y);
      if (cls === 'unit' && owner >= 0) players[owner].pop++;
      return e;
    },
    debugGive(owner, c) { RES.forEach((r) => (players[owner].res[r] += c[r] ?? 0)); },
    stuckUnits: () => [],
    perfMs: () => 0,
  };

  // starting towns
  const bases: [number, number][] = [[13, 13], [50, 50]];
  players.forEach((p, i) => {
    const [bx, by] = bases[i];
    sim.debugSpawn(i, 'town', bx, by);
    for (let k = 0; k < CIVS[p.civ].startVillagers + 2; k++) sim.debugSpawn(i, 'villager', bx + 3 + (k % 3) * 0.8, by + 3 + Math.floor(k / 3) * 0.8);
    sim.debugSpawn(i, 'house', bx - 5, by - 2);
    sim.debugSpawn(i, 'barracks', bx + 6, by + 1);
    sim.debugSpawn(i, 'market', bx - 4, by + 4);
    for (let k = 0; k < 7; k++) sim.debugSpawn(i, k < 4 ? 'sword' : 'spear', bx + 9 + (k % 4) * 0.7, by + 5 + Math.floor(k / 4) * 0.7);
    sim.debugSpawn(i, 'scout', bx + 2, by + 8);
  });
  refog();
  return sim;
}

const TERR_COL = ['#93a45c', '#c4a670', '#4a6a44', '#dbc692', '#9ecac2', '#3e8692'];

function fakeRenderer(canvas: HTMLCanvasElement, getCtx: () => GameCtx | null): RendererApi {
  const g = canvas.getContext('2d')!;
  const camera: Camera = { x: 0, y: 420, zoom: 1 };
  const W = () => canvas.clientWidth, H = () => canvas.clientHeight;
  const api: RendererApi = {
    canvas, camera,
    async setMatch() { /* nothing to load */ },
    resize(w, h) { canvas.width = w; canvas.height = h; },
    screenToWorld(sx, sy) { return pxToCell((sx - W() / 2) / camera.zoom + camera.x, (sy - H() / 2) / camera.zoom + camera.y); },
    worldToScreen(x, y) { const p = cellToPx(x, y); return { x: (p.x - camera.x) * camera.zoom + W() / 2, y: (p.y - camera.y) * camera.zoom + H() / 2 }; },
    pick(sx, sy) {
      const c = getCtx();
      if (!c) return null;
      let best: Ent | null = null, bd = 1e9;
      for (const e of c.sim.ents.values()) {
        if (e.dead) continue;
        const p = api.worldToScreen(e.x, e.y);
        const r = (e.cls === 'building' ? e.size * 20 : 14) * camera.zoom;
        const d = Math.hypot(p.x - sx, p.y - (e.cls === 'unit' ? 8 : 0) - sy);
        if (d < r && d < bd) { bd = d; best = e; }
      }
      return best;
    },
    pickRect(x0, y0, x1, y1) {
      const c = getCtx();
      if (!c) return [];
      return c.sim.units.filter((u) => { if (u.owner !== c.me) return false; const p = api.worldToScreen(u.x, u.y); return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1; });
    },
    visibleEnts() {
      const c = getCtx();
      if (!c) return [];
      return [...c.sim.ents.values()].filter((e) => { const p = api.worldToScreen(e.x, e.y); return p.x >= 0 && p.y >= 0 && p.x <= W() && p.y <= H(); });
    },
    centerOn(x, y) { const p = cellToPx(x, y); camera.x = p.x; camera.y = p.y; },
    stats: () => ({ sprites: 0, drawMs: 0 }),
    destroy() { /* canvas is owned by the page */ },
    frame() {
      const c = getCtx();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = '#26251d';
      g.fillRect(0, 0, canvas.width, canvas.height);
      if (!c) return;
      const sim = c.sim, n = sim.size, z = camera.zoom;
      const fog = c.revealAll ? null : sim.players[c.me].fog;
      g.setTransform(z, 0, 0, z, W() / 2 - camera.x * z, H() / 2 - camera.y * z);
      const dia = (x: number, y: number, s: number) => {
        const a = cellToPx(x, y), b = cellToPx(x + s, y), d = cellToPx(x + s, y + s), e = cellToPx(x, y + s);
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(d.x, d.y); g.lineTo(e.x, e.y); g.closePath();
      };
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const f = fog ? fog[y * n + x] : 2;
        if (!f) continue;
        g.fillStyle = TERR_COL[sim.terrain[y * n + x]];
        g.globalAlpha = f === 1 ? 0.5 : 1;
        dia(x, y, 1); g.fill();
      }
      g.globalAlpha = 1;
      const vis = (e: Ent) => !fog || e.owner === c.me || fog[Math.floor(e.y) * n + Math.floor(e.x)] === 2;
      const sel = new Set(c.selection);
      const all = [...sim.ents.values()].filter(vis).sort((a, b) => a.x + a.y - b.x - b.y);
      for (const e of all) {
        const p = cellToPx(e.x, e.y);
        const col = e.owner >= 0 ? `hsl(${sim.players[e.owner].hue} 60% 48%)` : e.type === 'gold' ? '#e0b030' : e.type === 'stone' ? '#a09c92' : e.type === 'berries' ? '#b8443a' : '#35553a';
        if (e.cls === 'building') {
          dia(e.cx, e.cy, e.size);
          g.fillStyle = col; g.globalAlpha = e.progress < 1 ? 0.45 : 0.9; g.fill(); g.globalAlpha = 1;
          g.strokeStyle = sel.has(e.id) ? '#fff' : '#3d2a1c'; g.lineWidth = sel.has(e.id) ? 2.5 : 1; g.stroke();
          g.fillStyle = '#fbf1d8'; g.font = '11px Georgia'; g.textAlign = 'center'; g.fillText(e.type, p.x, p.y + 4);
        } else {
          if (sel.has(e.id)) { g.beginPath(); g.ellipse(p.x, p.y, 13, 6.5, 0, 0, 7); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
          g.beginPath();
          if (e.cls === 'unit') g.ellipse(p.x, p.y - 9, 6, 10, 0, 0, 7); else g.arc(p.x, p.y - 5, e.type.startsWith('tree') ? 9 : 7, 0, 7);
          g.fillStyle = col; g.fill(); g.strokeStyle = '#3d2a1c'; g.lineWidth = 1; g.stroke();
        }
      }
      if (c.placing) {
        dia(c.placing.cx, c.placing.cy, BUILDINGS[c.placing.type].size);
        g.fillStyle = c.placing.ok ? '#6fbf5f88' : '#d2503c88'; g.fill();
      }
      const now = performance.now();
      for (const m of c.markers) {
        if (m.until < now) continue;
        const p = cellToPx(m.x, m.y);
        g.beginPath(); g.ellipse(p.x, p.y, 12, 6, 0, 0, 7);
        g.strokeStyle = m.kind === 'attack' ? '#e23020' : m.kind === 'gather' ? '#e8c020' : m.kind === 'rally' ? '#2c5cb4' : '#fff'; g.lineWidth = 2; g.stroke();
      }
    },
  };
  return api;
}

// ---------------------------------------------------------------------------------------------- boot
const params = new URLSearchParams(location.search);
const scene = params.get('scene') ?? 'title';
const uiRoot = document.getElementById('ui')!;
const canvas = document.getElementById('game') as HTMLCanvasElement;
let ctx: GameCtx | null = null;
let hud: Hud | null = null;
let controller: { update(dt: number): void; destroy(): void } | null = null;
let menus: { destroy(): void } | null = null;
const renderer = fakeRenderer(canvas, () => ctx);
const fit = () => renderer.resize(window.innerWidth, window.innerHeight);
window.addEventListener('resize', fit);
fit();
let settings = loadSettings();

function startMatch(cfg: MatchConfig): void {
  menus?.destroy(); menus = null;
  controller?.destroy(); hud?.destroy();
  const sim = fakeSim(cfg);
  ctx = { sim, me: 0, selection: [], placing: null, hover: 0, timeScale: 1, lastEvent: null, settings, pings: [], markers: [], revealAll: false };
  renderer.camera.zoom = 1;
  renderer.centerOn(15, 15);
  hud = createHud(uiRoot, ctx, renderer, { onQuit: openMenus, onRematch: () => startMatch(cfg) });
  controller = createController(ctx, renderer, hud, {});
  (window as unknown as Record<string, unknown>).__mf = { ctx, hud, renderer, sim };
}

function openMenus(): void {
  controller?.destroy(); controller = null;
  hud?.destroy(); hud = null;
  ctx = null;
  menus = showMenus(uiRoot, { settings, onSettings: (s) => { settings = s; }, onStart: startMatch });
}

function setupScene(): void {
  if (['title', 'civ', 'howto', 'settings'].includes(scene)) {
    openMenus();
    const labels: Record<string, string> = { civ: 'Play', howto: 'How to play', settings: 'Settings' };
    if (labels[scene]) [...document.querySelectorAll<HTMLButtonElement>('.mf-title-buttons .mf-btn')].find((b) => b.textContent === labels[scene])?.click();
    return;
  }
  startMatch({ seed: 12345, mapSize: 64, players: [{ civ: (params.get('civ') as 'britons') ?? 'britons', kind: 'human', hue: 220 }, { civ: 'aztec', kind: 'ai', difficulty: 'normal', hue: 4 }] });
  const c = ctx!, s = c.sim, p = s.players[0];
  const mine = (type: string) => [...s.ents.values()].filter((e) => e.owner === 0 && e.type === type);
  if (scene === 'villager') {
    p.res = { food: 320, wood: 95, gold: 40, stone: 20 };
    p.age = 2;
    const v = mine('villager')[0];
    v.carryRes = 'wood'; v.carryN = 7;
    c.selection = [v.id];
    hud!.setBuildMenu(params.get('page') === '1' ? 1 : 0);
  } else if (scene === 'barracks') {
    p.res = { food: 310, wood: 40, gold: 20, stone: 150 };
    p.pop = 9;
    const b = mine('barracks')[0];
    b.queue.push({ kind: 'unit', id: 'sword', t: 7, total: 18 }, { kind: 'unit', id: 'spear', t: 0, total: 16 }, { kind: 'unit', id: 'spear', t: 0, total: 16 });
    c.selection = [b.id];
    const th = mine('town')[0];
    th.queue.push({ kind: 'tech', id: 'age2', t: 21, total: 55 });
    c.pings.push({ x: 20, y: 9, until: performance.now() + 600000, kind: 'attack' });
    hud!.toast('Not enough gold');
  } else if (scene === 'town') {
    p.age = 2; p.res.food = 900;
    c.selection = [mine('town')[0].id];
  } else if (scene === 'multi') {
    const us = s.units.filter((u) => u.owner === 0);
    us.forEach((u, i) => { u.hp = u.maxHp * (1 - ((i * 37) % 80) / 100); });
    c.selection = us.map((u) => u.id);
    p.pop = 10; p.popCap = 10;
    s.players[1].wonderLeft = 272;
    c.timeScale = 2;
  } else if (scene === 'market') {
    p.age = 2;
    c.selection = [mine('market')[0].id];
  } else if (scene === 'pause') {
    hud!.togglePause();
  } else if (scene === 'end') {
    p.age = 3;
    Object.assign(p.stats, { unitsTrained: 64, unitsLost: 31, unitsKilled: 58, buildingsBuilt: 23, buildingsLost: 2, buildingsRazed: 14, techs: 9, gathered: { food: 8420, wood: 6110, gold: 3980, stone: 1240 } });
    Object.assign(s.players[1].stats, { unitsTrained: 71, unitsLost: 58, unitsKilled: 31, buildingsBuilt: 19, buildingsLost: 14, buildingsRazed: 2, techs: 6, gathered: { food: 7300, wood: 5480, gold: 2950, stone: 860 } });
    s.tick = 20 * (27 * 60 + 14);
    s.winner = params.get('lose') ? 1 : 0;
    s.events.push({ t: 'gameOver', winner: s.winner, reason: 'conquest' });
  }
}

let last = performance.now();
let acc = 0;
function loop(now: number): void {
  const dt = Math.min(100, now - last);
  last = now;
  if (ctx && hud) {
    acc += (dt / 1000) * ctx.timeScale;
    let n = 0;
    while (acc >= DT && n++ < 40) { ctx.sim.step(); acc -= DT; }
    controller?.update(dt);
    hud?.update(dt);
    renderer.frame(0, dt);
    if (ctx) ctx.sim.events.length = 0;
  } else renderer.frame(0, dt);
  requestAnimationFrame(loop);
}
setupScene();
requestAnimationFrame(loop);
