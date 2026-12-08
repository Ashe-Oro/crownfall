// OWNER: sim
// Grid pathfinding: budgeted A* (8-connected, no corner cutting) with string-pulled waypoints,
// a whole-map distance field for group moves, line-of-walk checks and nearest-free-cell search.
import { T_SHALLOWS } from './types';

const SQ2 = 1.41421356;
const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];

export class Pathfinder {
  readonly n: number;
  private g: Float32Array;
  private par: Int32Array;
  private seen: Uint32Array;
  private closed: Uint32Array;
  private sid = 0;
  private heap: Int32Array;
  private hf: Float32Array;
  private hn = 0;
  private cells: number[] = [];
  private pts: number[] = [];
  /** Distance field of the last field() call. */
  fd: Float32Array;
  /** BFS scratch (public: used by resource searches). */
  q: Int32Array;
  mark: Uint32Array;
  markId = 0;
  /** Node-expansion budget for the current tick. */
  budget = 0;

  constructor(public size: number, public block: Uint8Array, public terrain: Uint8Array) {
    const n = (this.n = size * size);
    this.g = new Float32Array(n);
    this.par = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.heap = new Int32Array(n * 8 + 64);
    this.hf = new Float32Array(n * 8 + 64);
    this.fd = new Float32Array(n);
    this.q = new Int32Array(n);
    this.mark = new Uint32Array(n);
  }

  blockedAt(x: number, y: number): boolean {
    const S = this.size;
    if (x < 0 || y < 0 || x >= S || y >= S) return true;
    return this.block[(y | 0) * S + (x | 0)] !== 0;
  }

  private push(node: number, f: number): void {
    const heap = this.heap, hf = this.hf;
    let i = this.hn++;
    if (i >= heap.length) { this.hn--; return; }
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hf[p] <= f) break;
      heap[i] = heap[p]; hf[i] = hf[p];
      i = p;
    }
    heap[i] = node; hf[i] = f;
  }

  private pop(): number {
    const heap = this.heap, hf = this.hf;
    const top = heap[0];
    const n = --this.hn;
    if (n > 0) {
      const node = heap[n], f = hf[n];
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= f) break;
        heap[i] = heap[c]; hf[i] = hf[c];
        i = c;
      }
      heap[i] = node; hf[i] = f;
    }
    return top;
  }

  /**
   * A* from (sx,sy) to the cell rect [x0..x1]×[y0..y1]. adj=true: goal is any passable cell inside or
   * edge-adjacent to the rect (for buildings/resources); adj=false: goal is inside the rect.
   * Writes smoothed waypoints (x,y pairs) to `out`. Returns 1 reached, 0 partial (closest point), -1 no progress possible.
   */
  find(sx: number, sy: number, x0: number, y0: number, x1: number, y1: number, adj: boolean, out: number[], maxNodes = 6000): number {
    const S = this.size, block = this.block, terrain = this.terrain;
    const g = this.g, par = this.par, seen = this.seen, closed = this.closed;
    out.length = 0;
    let scx = sx | 0, scy = sy | 0;
    if (scx < 0) scx = 0; else if (scx >= S) scx = S - 1;
    if (scy < 0) scy = 0; else if (scy >= S) scy = S - 1;
    const start = scy * S + scx;
    const sid = ++this.sid;
    this.hn = 0;
    const lim = adj ? 1 : 0;
    let ddx = scx < x0 ? x0 - scx : scx > x1 ? scx - x1 : 0;
    let ddy = scy < y0 ? y0 - scy : scy > y1 ? scy - y1 : 0;
    const startH = ddx > ddy ? ddx + 0.4142 * ddy : ddy + 0.4142 * ddx;
    if (ddx + ddy <= lim) return 1;
    g[start] = 0; par[start] = -1; seen[start] = sid;
    this.push(start, startH);
    let best = start, bestH = startH, reached = false, nodes = 0;
    while (this.hn > 0) {
      const cur = this.pop();
      if (closed[cur] === sid) continue;
      closed[cur] = sid;
      nodes++;
      const cx = cur % S, cy = (cur / S) | 0;
      ddx = cx < x0 ? x0 - cx : cx > x1 ? cx - x1 : 0;
      ddy = cy < y0 ? y0 - cy : cy > y1 ? cy - y1 : 0;
      if (ddx + ddy <= lim) { best = cur; reached = true; break; }
      const h = ddx > ddy ? ddx + 0.4142 * ddy : ddy + 0.4142 * ddx;
      if (h < bestH) { bestH = h; best = cur; }
      if (nodes >= maxNodes) break;
      const gc = g[cur];
      for (let k = 0; k < 8; k++) {
        const nx = cx + DX[k], ny = cy + DY[k];
        if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
        const ni = ny * S + nx;
        if (block[ni] !== 0 || closed[ni] === sid) continue;
        let c = 1;
        if (k >= 4) {
          if (block[cy * S + nx] !== 0 || block[ny * S + cx] !== 0) continue;
          c = SQ2;
        }
        if (terrain[ni] === T_SHALLOWS) c *= 1.2;
        const ng = gc + c;
        if (seen[ni] !== sid || ng < g[ni]) {
          seen[ni] = sid; g[ni] = ng; par[ni] = cur;
          const ex = nx < x0 ? x0 - nx : nx > x1 ? nx - x1 : 0;
          const ey = ny < y0 ? y0 - ny : ny > y1 ? ny - y1 : 0;
          this.push(ni, ng + (ex > ey ? ex + 0.4142 * ey : ey + 0.4142 * ex));
        }
      }
    }
    this.budget -= nodes;
    if (!reached && bestH > startH - 0.5) return -1;
    const cells = this.cells;
    cells.length = 0;
    for (let c = best; c !== start && c >= 0; c = par[c]) cells.push(c);
    cells.reverse();
    this.smooth(sx, sy, cells, out);
    return reached ? 1 : 0;
  }

  /** Path to a point; a blocked goal cell is replaced by the nearest free one. Last waypoint is the exact point when reached. */
  findPoint(sx: number, sy: number, gx: number, gy: number, out: number[]): number {
    const S = this.size;
    let cx = gx | 0, cy = gy | 0;
    if (cx < 0) cx = 0; else if (cx >= S) cx = S - 1;
    if (cy < 0) cy = 0; else if (cy >= S) cy = S - 1;
    let exact = true;
    if (this.block[cy * S + cx]) {
      const f = this.nearestFree(cx, cy, 12);
      if (f < 0) { out.length = 0; return -1; }
      cx = f % S; cy = (f / S) | 0;
      exact = false;
      gx = cx + 0.5; gy = cy + 0.5;
    }
    const dx = gx - sx, dy = gy - sy;
    if (dx * dx + dy * dy < 100 && !this.blockedAt(sx, sy) && this.lineClear(sx, sy, gx, gy, true)) {
      out.length = 0;
      out.push(gx, gy);
      return 1;
    }
    const r = this.find(sx, sy, cx, cy, cx, cy, false, out);
    if (r === 1) {
      if (out.length >= 2) { out[out.length - 2] = gx; out[out.length - 1] = gy; }
      else out.push(gx, gy);
    }
    return r === 1 && !exact ? 1 : r;
  }

  private smooth(sx: number, sy: number, cells: number[], out: number[]): void {
    const S = this.size;
    const n = cells.length;
    let ax = sx, ay = sy, ai = -1;
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && j + 1 - ai <= 14) {
        const c = cells[j + 1];
        if (!this.lineClear(ax, ay, (c % S) + 0.5, ((c / S) | 0) + 0.5, true)) break;
        j++;
      }
      const c = cells[j];
      ax = (c % S) + 0.5; ay = ((c / S) | 0) + 0.5; ai = j;
      out.push(ax, ay);
      i = j + 1;
    }
  }

  /** Is the straight segment free of blocked cells? fat = keep ~0.28 cells of clearance on both sides. */
  lineClear(x0: number, y0: number, x1: number, y1: number, fat: boolean): boolean {
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) return !this.blockedAt(x0, y0);
    const n = Math.ceil(len / 0.25);
    const ox = (-dy / len) * 0.28, oy = (dx / len) * 0.28;
    const S = this.size, block = this.block;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const px = x0 + dx * t, py = y0 + dy * t;
      if (px < 0 || py < 0 || px >= S || py >= S || block[(py | 0) * S + (px | 0)]) return false;
      if (fat) {
        if (this.blockedAt(px + ox, py + oy) || this.blockedAt(px - ox, py - oy)) return false;
      }
    }
    return true;
  }

  /** Nearest non-blocked cell index to (cx,cy) within Chebyshev radius maxR, or -1. */
  nearestFree(cx: number, cy: number, maxR: number): number {
    const S = this.size, block = this.block;
    let best = -1, bd = 1e9;
    for (let r = 0; r <= maxR; r++) {
      if (best >= 0 && bd <= r * r) break;
      for (let y = cy - r; y <= cy + r; y++) {
        if (y < 0 || y >= S) continue;
        const edge = y === cy - r || y === cy + r;
        for (let x = cx - r; x <= cx + r; x += edge ? 1 : 2 * r || 1) {
          if (x < 0 || x >= S) continue;
          if (block[y * S + x]) continue;
          const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
          if (d < bd) { bd = d; best = y * S + x; }
        }
      }
    }
    return best;
  }

  /** Dijkstra distance field from goal cell over the whole map (for group moves). */
  field(gx: number, gy: number): void {
    const S = this.size, block = this.block, terrain = this.terrain, fd = this.fd;
    fd.fill(Infinity);
    this.hn = 0;
    const goal = gy * S + gx;
    fd[goal] = 0;
    this.push(goal, 0);
    while (this.hn > 0) {
      const f = this.hf[0];
      const cur = this.pop();
      if (f > fd[cur]) continue;
      const cx = cur % S, cy = (cur / S) | 0;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DX[k], ny = cy + DY[k];
        if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
        const ni = ny * S + nx;
        if (block[ni] !== 0) continue;
        let c = 1;
        if (k >= 4) {
          if (block[cy * S + nx] !== 0 || block[ny * S + cx] !== 0) continue;
          c = SQ2;
        }
        if (terrain[cur] === T_SHALLOWS) c *= 1.2;
        const ng = f + c;
        if (ng < fd[ni]) { fd[ni] = ng; this.push(ni, ng); }
      }
    }
  }

  /** Trace a path through the last field() from (sx,sy) to its goal. False when unreachable. */
  trace(sx: number, sy: number, out: number[]): boolean {
    const S = this.size, block = this.block, fd = this.fd;
    out.length = 0;
    let cx = sx | 0, cy = sy | 0;
    if (cx < 0 || cy < 0 || cx >= S || cy >= S) return false;
    let cur = cy * S + cx;
    if (fd[cur] === Infinity) return false;
    const cells = this.cells;
    cells.length = 0;
    let guard = this.n;
    while (fd[cur] > 0 && guard-- > 0) {
      cx = cur % S; cy = (cur / S) | 0;
      let bi = -1, bv = fd[cur];
      for (let k = 0; k < 8; k++) {
        const nx = cx + DX[k], ny = cy + DY[k];
        if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
        const ni = ny * S + nx;
        if (block[ni] !== 0) continue;
        if (k >= 4 && (block[cy * S + nx] !== 0 || block[ny * S + cx] !== 0)) continue;
        if (fd[ni] < bv) { bv = fd[ni]; bi = ni; }
      }
      if (bi < 0) return false;
      cur = bi;
      cells.push(cur);
    }
    this.smooth(sx, sy, cells, out);
    return true;
  }
}
