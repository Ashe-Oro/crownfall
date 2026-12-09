// OWNER: sim
// Map generator: "Merefold: two glades and a river bend". Point-symmetric through the map centre so
// both starts are exactly fair. Returns terrain + a spawn list (a JSON loader can replace this later).
import { CIVS, GATHER } from '../data/defs';
import { Rng } from './rng';
import { T_DEEP, T_DIRT, T_FOREST, T_MEADOW, T_SHALLOWS, T_SHORE, type MatchConfig } from './types';

export interface Spawn {
  cls: 'unit' | 'building' | 'resource';
  type: string;
  owner: number;
  /** unit: position (float); building: top-left cell; resource: cell. */
  x: number;
  y: number;
}

export interface MapData {
  size: number;
  terrain: Uint8Array;
  spawns: Spawn[];
  /** Start position (town hall centre) per player. */
  starts: { x: number; y: number }[];
}

const BLOCKING: Record<string, boolean> = { 'tree-oak': true, 'tree-pine': true, gold: true, stone: true, berries: true };
export function resourceBlocks(type: string): boolean {
  return BLOCKING[type] === true;
}

export function generateMap(cfg: MatchConfig, rng: Rng): MapData {
  const S = Math.max(48, cfg.mapSize || 64);
  const K = S / 64;
  const M = S - 1;
  const terrain = new Uint8Array(S * S).fill(T_FOREST);
  const clear = new Uint8Array(S * S); // no tree here
  const used = new Uint8Array(S * S); // resource / reserved
  const spawns: Spawn[] = [];
  const idx = (x: number, y: number) => y * S + x;
  const inb = (x: number, y: number) => x >= 0 && y >= 0 && x < S && y < S;
  /** Apply to a cell and its mirror. */
  const both = (x: number, y: number, fn: (i: number) => void) => {
    if (!inb(x, y)) return;
    fn(idx(x, y));
    fn(idx(M - x, M - y));
  };

  // ---- river along the anti-diagonal with an S-bend (odd function => point symmetric) ----
  const A = (rng.next() < 0.5 ? -1 : 1) * (4 + rng.next() * 1.5) * K;
  const A2 = (rng.next() - 0.5) * 2.4 * K;
  const kf = (2 * Math.PI) / (90 * K);
  const cOf = (t: number) => A * Math.sin(kf * t) + A2 * Math.sin(2.6 * kf * t);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const t = x - y, d = x + y - M;
      if (Math.abs(d - cOf(t)) <= 2.6) {
        terrain[idx(x, y)] = Math.abs(t) <= 3.6 ? T_SHALLOWS : T_DEEP;
        clear[idx(x, y)] = 1;
      }
    }
  }
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = idx(x, y);
      if (terrain[i] === T_DEEP || terrain[i] === T_SHALLOWS) continue;
      let wet = false;
      for (let dy = -1; dy <= 1 && !wet; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!inb(x + dx, y + dy)) continue;
          const tt = terrain[idx(x + dx, y + dy)];
          if (tt === T_DEEP || tt === T_SHALLOWS) { wet = true; break; }
        }
      }
      if (wet) { terrain[i] = T_SHORE; clear[i] = 1; }
    }
  }

  // ---- player 0 glade (mirrored for player 1) ----
  const gc = Math.round(S * 0.75); // town hall centre (float) = (gc, gc); footprint gc-2 .. gc+1
  const ph1 = rng.next() * 6.28, ph2 = rng.next() * 6.28;
  for (let y = 3; y <= S - 4; y++) {
    for (let x = 3; x <= S - 4; x++) {
      const dx = x + 0.5 - gc, dy = y + 0.5 - gc;
      const th = Math.atan2(dy, dx);
      const R = 12 + 1.1 * Math.sin(3 * th + ph1) + 0.7 * Math.sin(5 * th + ph2);
      if (dx * dx + dy * dy <= R * R) {
        both(x, y, (i) => {
          if (terrain[i] === T_FOREST) terrain[i] = T_MEADOW;
          clear[i] = 1;
        });
      }
    }
  }

  const disc = (cx: number, cy: number, r: number, fn: (i: number) => void) => {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if (x < 2 || y < 2 || x > S - 3 || y > S - 3) continue;
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r * r) both(x, y, fn);
      }
    }
  };

  // ---- dirt path glade -> ford, winding ----
  {
    const cx0 = gc, cy0 = gc, cx1 = S / 2, cy1 = S / 2;
    const fx = cx1 - cx0, fy = cy1 - cy0;
    const len = Math.hypot(fx, fy);
    const px = -fy / len, py = fx / len;
    const wig = (rng.next() < 0.5 ? -1 : 1) * 2.2 * K;
    for (let s = 0; s <= 1.0001; s += 0.5 / len) {
      const off = wig * Math.sin(s * Math.PI * 2);
      // v0.2.0: a wider tree-free verge so armies do not walk single file
      disc(cx0 + fx * s + px * off, cy0 + fy * s + py * off, 2.1, (i) => {
        if (terrain[i] === T_FOREST) terrain[i] = T_MEADOW;
        clear[i] = 1;
      });
      disc(cx0 + fx * s + px * off, cy0 + fy * s + py * off, 1.05, (i) => {
        if (terrain[i] === T_FOREST || terrain[i] === T_MEADOW) terrain[i] = T_DIRT;
        clear[i] = 1;
      });
    }
  }

  // ---- secondary clearings (gold / stone to expand to) + thin trails to them ----
  const clearings: { x: number; y: number; r: number; gold: number; stone: number }[] = [
    { x: Math.round(S * 0.87), y: Math.round(S * 0.38), r: 3.2, gold: 4, stone: 3 },
    { x: Math.round(S * 0.38), y: Math.round(S * 0.87), r: 3.2, gold: 4, stone: 3 },
    { x: S - 6.5, y: S - 6.5, r: 2.6, gold: 3, stone: 0 },
  ];
  for (const c of clearings) {
    disc(c.x, c.y, c.r, (i) => {
      if (terrain[i] === T_FOREST) terrain[i] = T_MEADOW;
      clear[i] = 1;
    });
    const dx = gc - c.x, dy = gc - c.y;
    const len = Math.hypot(dx, dy);
    for (let s = 0; s <= 1; s += 0.4 / len) {
      disc(c.x + dx * s, c.y + dy * s, 1.35, (i) => { clear[i] = 1; });
    }
  }
  // a few small treeless pockets in the woods
  for (let n = 0; n < 5; n++) {
    for (let tries = 0; tries < 20; tries++) {
      const x = 5 + rng.int(S - 10), y = 5 + rng.int(S - 10);
      if (x + y - M < 9) continue;
      if (terrain[idx(x, y)] !== T_FOREST) continue;
      disc(x + 0.5, y + 0.5, 1.4 + rng.next() * 1.1, (i) => { clear[i] = 1; });
      break;
    }
  }

  // ---- start resources ----
  const res = (type: string, x: number, y: number) => {
    both(x, y, (i) => { used[i] = 1; clear[i] = 1; });
    spawns.push({ cls: 'resource', type, owner: -1, x, y });
    spawns.push({ cls: 'resource', type, owner: -1, x: M - x, y: M - y });
  };
  const freeMeadow = (x: number, y: number, margin: number) => {
    if (x < 3 || y < 3 || x > S - 4 || y > S - 4) return false;
    const i = idx(x, y);
    if (terrain[i] !== T_MEADOW || used[i]) return false;
    // keep the town hall surroundings open
    if (Math.abs(x + 0.5 - gc) < 2 + margin && Math.abs(y + 0.5 - gc) < 2 + margin) return false;
    return true;
  };
  const blob = (type: string, cx: number, cy: number, n: number, loose = false) => {
    let sx = Math.round(cx), sy = Math.round(cy);
    if (!freeMeadow(sx, sy, 2)) {
      let found = false;
      for (let r = 1; r <= 5 && !found; r++) {
        for (let dy = -r; dy <= r && !found; dy++) {
          for (let dx = -r; dx <= r && !found; dx++) {
            if (freeMeadow(sx + dx, sy + dy, 2)) { sx += dx; sy += dy; found = true; }
          }
        }
      }
      if (!found) return;
    }
    const cells: number[] = [sx, sy];
    res(type, sx, sy);
    let guard = 200;
    while (cells.length / 2 < n && guard-- > 0) {
      const k = rng.int(cells.length / 2) * 2;
      const step = loose ? 2 : 1;
      const d = rng.int(4);
      const nx = cells[k] + (d === 0 ? step : d === 1 ? -step : 0) + (loose ? rng.int(3) - 1 : 0);
      const ny = cells[k + 1] + (d === 2 ? step : d === 3 ? -step : 0) + (loose ? rng.int(3) - 1 : 0);
      if (!freeMeadow(nx, ny, 2)) continue;
      cells.push(nx, ny);
      res(type, nx, ny);
    }
  };
  const a0 = Math.atan2(-1, -1); // direction from player 0's glade to the ford
  const flip = rng.next() < 0.5 ? -1 : 1;
  const at = (deg: number, dist: number): [number, number] => {
    const a = a0 + (flip * deg * Math.PI) / 180;
    return [gc + Math.cos(a) * dist - 0.5, gc + Math.sin(a) * dist - 0.5];
  };
  const place = (type: string, deg: number, dist: number, n: number, loose = false) => {
    const [x, y] = at(deg, dist);
    blob(type, x, y, n, loose);
  };
  place('berries', 100, 6.2, 7);
  place('gold', -75, 6.8, 5);
  place('gold', 178, 10, 4);
  place('stone', -150, 8, 4);
  place('stone', 52, 9.6, 3);
  place('deer', -35, 8.6, 5, true);
  // copses: bring the forest edge within reach, plus a few loose trees
  place(rng.next() < 0.3 ? 'tree-oak' : 'tree-pine', -112, 8.6, 7);
  place('tree-pine', 140, 7.6, 7);
  place('tree-oak', 25, 6.2, 1);
  place('tree-pine', 72, 5, 1);
  place('tree-pine', -108, 5.2, 1);
  place('tree-oak', 168, 5.6, 1);
  // secondary clearing deposits
  const blobAt = (type: string, cx: number, cy: number, n: number) => {
    const sx = Math.round(cx), sy = Math.round(cy);
    if (!inb(sx, sy) || terrain[idx(sx, sy)] !== T_MEADOW || used[idx(sx, sy)]) return;
    const cells: number[] = [sx, sy];
    res(type, sx, sy);
    let guard = 100;
    while (cells.length / 2 < n && guard-- > 0) {
      const k = rng.int(cells.length / 2) * 2;
      const d = rng.int(4);
      const nx = cells[k] + (d === 0 ? 1 : d === 1 ? -1 : 0), ny = cells[k + 1] + (d === 2 ? 1 : d === 3 ? -1 : 0);
      if (!inb(nx, ny) || terrain[idx(nx, ny)] !== T_MEADOW || used[idx(nx, ny)]) continue;
      cells.push(nx, ny);
      res(type, nx, ny);
    }
  };
  for (const c of clearings) {
    // keep the trail side (toward the glade) open: deposits sit on the far side
    const dx = c.x - gc, dy = c.y - gc;
    const len = Math.hypot(dx, dy) || 1;
    const ox = (dx / len) * c.r * 0.45, oy = (dy / len) * c.r * 0.45;
    const qx = (-dy / len) * c.r * 0.45, qy = (dx / len) * c.r * 0.45;
    blobAt('gold', c.x - 0.5 + ox + qx, c.y - 0.5 + oy + qy, c.gold);
    if (c.stone) blobAt('stone', c.x - 0.5 + ox - qx, c.y - 0.5 + oy - qy, c.stone);
  }

  // ---- forest: trees on most forest cells (player-0 half generated, mirrored) ----
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = x + y - M;
      if (d < 0 || (d === 0 && x <= y)) continue;
      const i = idx(x, y);
      if (terrain[i] !== T_FOREST || clear[i] || used[i]) continue;
      const edge = x < 2 || y < 2 || x > S - 3 || y > S - 3;
      const r = rng.next();
      const oak = rng.next() < 0.16;
      if (edge || r < 0.9) res(oak ? 'tree-oak' : 'tree-pine', x, y);
    }
  }

  // ---- fish along the bank on each side ----
  {
    const cand: number[] = [];
    for (let y = 1; y < S - 1; y++) {
      for (let x = 1; x < S - 1; x++) {
        const t = x - y, d = x + y - M;
        if (d - cOf(t) <= 0) continue;
        const i = idx(x, y);
        if (terrain[i] !== T_SHORE || used[i]) continue;
        const deep = terrain[i + 1] === T_DEEP || terrain[i - 1] === T_DEEP || terrain[i + S] === T_DEEP || terrain[i - S] === T_DEEP;
        if (deep) cand.push(x, y);
      }
    }
    for (const tt of [-22 * K, -11 * K, 11 * K, 22 * K]) {
      let bi = -1, bd = 1e9;
      for (let k = 0; k < cand.length; k += 2) {
        if (used[idx(cand[k], cand[k + 1])]) continue;
        const dd = Math.abs(cand[k] - cand[k + 1] - tt);
        if (dd < bd) { bd = dd; bi = k; }
      }
      if (bi >= 0) res('fish', cand[bi], cand[bi + 1]);
    }
  }

  // ---- buildings + units ----
  spawns.push({ cls: 'building', type: 'town', owner: 0, x: gc - 2, y: gc - 2 });
  spawns.push({ cls: 'building', type: 'town', owner: 1, x: S - gc - 2, y: S - gc - 2 });
  const starts = [{ x: gc, y: gc }, { x: S - gc, y: S - gc }];
  const f = Math.SQRT1_2;
  for (let p = 0; p < cfg.players.length && p < 2; p++) {
    const civ = CIVS[cfg.players[p].civ] ?? CIVS.britons;
    const n = civ.startVillagers;
    const pos = (along: number, side: number): [number, number] => {
      // player 0 frame: toward the ford = (-f,-f); side axis = (f,-f)
      const x = gc - f * along + f * side, y = gc - f * along - f * side;
      return p === 0 ? [x, y] : [S - x, S - y];
    };
    for (let i = 0; i < n; i++) {
      const [x, y] = pos(4.0, (i - (n - 1) / 2) * 0.9);
      spawns.push({ cls: 'unit', type: 'villager', owner: p, x, y });
    }
    const [sx, sy] = pos(5.2, 0);
    spawns.push({ cls: 'unit', type: cfg.players[p].civ === 'aztec' ? 'runner' : 'scout', owner: p, x: sx, y: sy });
  }

  // ---- guarantee start <-> start connectivity through the ford ----
  {
    const blocked = new Uint8Array(S * S);
    for (let i = 0; i < S * S; i++) if (terrain[i] === T_DEEP) blocked[i] = 1;
    for (const s of spawns) if (s.cls === 'resource' && resourceBlocks(s.type)) blocked[idx(s.x, s.y)] = 1;
    const a = idx(Math.floor(gc - f * 4), Math.floor(gc - f * 4));
    const b = idx(Math.floor(S - gc + f * 4), Math.floor(S - gc + f * 4));
    const seen = new Uint8Array(S * S);
    const q = [a];
    seen[a] = 1;
    for (let h = 0; h < q.length; h++) {
      const c = q[h], cx = c % S, cy = (c / S) | 0;
      const nb = [cx + 1, cy, cx - 1, cy, cx, cy + 1, cx, cy - 1];
      for (let k = 0; k < 8; k += 2) {
        if (!inb(nb[k], nb[k + 1])) continue;
        const ni = idx(nb[k], nb[k + 1]);
        if (seen[ni] || blocked[ni]) continue;
        seen[ni] = 1;
        q.push(ni);
      }
    }
    if (!seen[b]) {
      // carve a straight corridor
      const carve = new Set<number>();
      for (let s = 0; s <= 1; s += 0.25 / S) {
        const x = gc + (S - gc - gc) * s, y = gc + (S - gc - gc) * s;
        for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
          const cx = Math.floor(x) + dx, cy = Math.floor(y) + dy;
          if (inb(cx, cy)) carve.add(idx(cx, cy));
        }
      }
      for (const i of carve) if (terrain[i] === T_DEEP) terrain[i] = T_SHALLOWS;
      for (let k = spawns.length - 1; k >= 0; k--) {
        const s = spawns[k];
        if (s.cls === 'resource' && carve.has(idx(s.x, s.y))) spawns.splice(k, 1);
      }
    }
  }

  // sanity: resource amounts exist for every spawned type
  for (const s of spawns) if (s.cls === 'resource' && GATHER.amount[s.type] === undefined) throw new Error('mapgen: unknown resource ' + s.type);

  return { size: S, terrain, spawns, starts };
}
