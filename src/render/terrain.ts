// OWNER: render
// Ground bake: once per match the terrain grid is painted per pixel into 512 px canvas chunks
// (soft noise-warped type boundaries, two overlapping tilings to hide the tile grid, foam rim, paper grain,
// dark forest margin with baked trees beyond the map edge). At runtime it is just a handful of big sprites.
import { CanvasSource, Container, Sprite, Texture } from 'pixi.js';
import type { Atlases } from './atlas';

export const MARGIN = 8; // cells of painted forest beyond the map edge
const CH = 512;
const BG = [29, 35, 28]; // #1d231c
const T_FOREST = 2, T_SHORE = 3, T_SHALLOWS = 4, T_DEEP = 5;
const TYPE_KEYS = ['meadow', 'dirt', 'forest', 'shore', 'shallows', 'deep'];

function hash2(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed), c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function sstep(e0: number, e1: number, x: number): number {
  const t = x <= e0 ? 0 : x >= e1 ? 1 : (x - e0) / (e1 - e0);
  return t * t * (3 - 2 * t);
}

const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

interface Chunk { spr: Sprite; x: number; y: number }

export class Terrain {
  readonly layer = new Container();
  private chunks: Chunk[] = [];
  /** average colour per terrain code (for anything that wants to match the ground) */
  mean: number[][] = [];

  async bake(size: number, terrain: Uint8Array, atlases: Atlases, seed: number): Promise<void> {
    this.clear();
    const S = size, M = MARGIN, P = M + 2, PW = S + 2 * P;
    // ---- padded type grid (outside = forest) + "uniform 3x3" flags
    const tt = new Uint8Array(PW * PW).fill(T_FOREST);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) tt[(y + P) * PW + x + P] = terrain[y * S + x];
    const uni = new Uint8Array(PW * PW);
    for (let y = 1; y < PW - 1; y++) {
      for (let x = 1; x < PW - 1; x++) {
        const t = tt[y * PW + x];
        let same = 1;
        for (let dy = -1; dy <= 1 && same; dy++) for (let dx = -1; dx <= 1; dx++) if (tt[(y + dy) * PW + x + dx] !== t) { same = 0; break; }
        uni[y * PW + x] = same;
      }
    }
    // ---- atlas pixels
    const idx = atlases.index;
    const img = atlases.image('shared');
    if (!img) throw new Error('render: shared atlas not loaded');
    const ac = document.createElement('canvas');
    ac.width = img.naturalWidth;
    ac.height = img.naturalHeight;
    const ag = ac.getContext('2d', { willReadFrequently: true })!;
    ag.drawImage(img, 0, 0);
    const AW = ac.width;
    const A = ag.getImageData(0, 0, ac.width, ac.height).data;
    const NV = 8;
    const tileOff = new Int32Array(6 * NV); // byte offset of each variant's top-left pixel
    const nVar = new Int32Array(6);
    const mean: number[][] = [];
    for (let t = 0; t < 6; t++) {
      let n = 0;
      let mr = 0, mg = 0, mb = 0, mc = 0;
      for (let v = 0; v < NV; v++) {
        const f = idx.frames[`t/${TYPE_KEYS[t]}/${v}`];
        if (!f) break;
        tileOff[t * NV + n++] = (f.y * AW + f.x) * 4;
        for (let y = 4; y < 28; y += 2) for (let x = 20; x < 44; x += 2) {
          const o = ((f.y + y) * AW + f.x + x) * 4;
          if (A[o + 3] > 250) { mr += A[o]; mg += A[o + 1]; mb += A[o + 2]; mc++; }
        }
      }
      nVar[t] = n;
      mean.push(mc ? [mr / mc, mg / mc, mb / mc] : [90, 96, 60]);
    }
    // forest floor: push the olive-brown toward the dark pine green of the reference board
    const tintR = [1, 1, 0.74, 1, 1, 0.96], tintG = [1, 1, 0.9, 1, 1, 0.98], tintB = [1, 1, 0.86, 1, 1, 0.98];
    this.mean = mean;

    // ---- sampling one terrain type at a cell-space point (two overlapping tilings + mean fill)
    const out3 = [0, 0, 0];
    const tap = (t: number, cx: number, cy: number, u: number, v: number, salt: number): number => {
      // returns alpha 0..1, colour in out3
      const n = nVar[t];
      if (!n) { out3[0] = mean[t][0]; out3[1] = mean[t][1]; out3[2] = mean[t][2]; return 1; }
      const vi = (hash2(cx, cy, salt + t * 7) * n) | 0;
      let lx = ((u - v) * 32 + 32) | 0, ly = ((u + v) * 16) | 0;
      if (lx > 63) lx = 63;
      if (ly > 31) ly = 31;
      const o = tileOff[t * NV + vi] + (ly * AW + lx) * 4;
      out3[0] = A[o]; out3[1] = A[o + 1]; out3[2] = A[o + 2];
      return A[o + 3] / 255;
    };
    const col = [0, 0, 0];
    const sample = (t: number, x: number, y: number): void => {
      const cx = Math.floor(x), cy = Math.floor(y);
      const u = x - cx, v = y - cy;
      const da = Math.min(u, 1 - u, v, 1 - v);
      const m = mean[t];
      let f = sstep(0.02, 0.24, da);
      let r = 0, g = 0, b = 0;
      if (f > 0) {
        const a = tap(t, cx, cy, u, v, seed + 11);
        f *= a;
        r = out3[0] * f; g = out3[1] * f; b = out3[2] * f;
      }
      let rest = 1 - f;
      if (rest > 0.004) {
        const x2 = x + 0.5, y2 = y + 0.5;
        const cx2 = Math.floor(x2), cy2 = Math.floor(y2);
        const u2 = x2 - cx2, v2 = y2 - cy2;
        const db = Math.min(u2, 1 - u2, v2, 1 - v2);
        let gB = sstep(0.02, 0.24, db);
        if (gB > 0) {
          gB *= tap(t, cx2, cy2, u2, v2, seed + 977) * rest;
          r += out3[0] * gB; g += out3[1] * gB; b += out3[2] * gB;
          rest -= gB;
        }
        r += m[0] * rest; g += m[1] * rest; b += m[2] * rest;
      }
      col[0] = r * tintR[t]; col[1] = g * tintG[t]; col[2] = b * tintB[t];
    };

    // ---- margin trees (baked, darkened with distance)
    const treeKeys: string[] = [];
    for (let v = 0; v < 4; v++) treeKeys.push(`r/tree-pine/${v}`);
    for (let v = 0; v < 4; v++) treeKeys.push(`r/tree-oak/${v}`);
    const LEVELS = [0.7, 0.5, 0.33, 0.2];
    const sheets: HTMLCanvasElement[] = [];
    const SW = 80, SH = 90;
    for (const lv of LEVELS) {
      const c = document.createElement('canvas');
      c.width = SW * treeKeys.length;
      c.height = SH;
      const g = c.getContext('2d')!;
      treeKeys.forEach((k, i) => {
        const f = idx.frames[k];
        if (f) g.drawImage(img, f.x, f.y, f.w, f.h, i * SW, 0, f.w, f.h);
      });
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = `rgba(${BG[0] - 6},${BG[1] - 4},${BG[2] - 6},${1 - lv})`;
      g.fillRect(0, 0, c.width, c.height);
      sheets.push(c);
    }
    interface BT { px: number; py: number; k: number; lv: number }
    const baked: BT[] = [];
    for (let cy = -M; cy < S + M; cy++) {
      for (let cx = -M; cx < S + M; cx++) {
        if (cx >= 0 && cy >= 0 && cx < S && cy < S) continue;
        const dOut = Math.max(-cx - 1, -cy - 1, cx - S, cy - S) + 0.5;
        const front = cx >= S || cy >= S;
        if (front && dOut < 1.4) continue;
        if (dOut > M - 1.5) continue;
        if (hash2(cx, cy, seed + 5) > 0.62) continue;
        const jx = cx + 0.2 + hash2(cx, cy, seed + 6) * 0.6, jy = cy + 0.2 + hash2(cx, cy, seed + 7) * 0.6;
        const kk = hash2(cx, cy, seed + 8);
        const k = kk < 0.82 ? (kk * 100) & 3 : 4 + ((kk * 100) & 3);
        const lv = Math.min(LEVELS.length - 1, Math.floor((dOut - 0.3) / 1.4));
        baked.push({ px: (jx - jy) * 32, py: (jx + jy) * 16, k, lv });
      }
    }
    baked.sort((a, b) => a.py - b.py);

    // ---- chunks
    const X0 = -(S + 2 * M) * 32, Y0 = -M * 32;
    const NX = Math.ceil(((S + 2 * M) * 64) / CH), NY = Math.ceil(((S + 2 * M) * 32) / CH);
    const W = new Float32Array(6);
    let tWork = performance.now();
    for (let j = 0; j < NY; j++) {
      for (let i = 0; i < NX; i++) {
        const ox = X0 + i * CH, oy = Y0 + j * CH;
        // skip chunks completely outside the painted diamond
        let mnx = 1e9, mxx = -1e9, mny = 1e9, mxy = -1e9;
        for (let c = 0; c < 4; c++) {
          const wx = ox + (c & 1) * CH, wy = oy + (c >> 1) * CH;
          const x = (wx / 32 + wy / 16) / 2, y = (wy / 16 - wx / 32) / 2;
          if (x < mnx) mnx = x; if (x > mxx) mxx = x; if (y < mny) mny = y; if (y > mxy) mxy = y;
        }
        if (mxx < -M || mnx > S + M || mxy < -M || mny > S + M) continue;
        const cv = document.createElement('canvas');
        cv.width = CH;
        cv.height = CH;
        const g = cv.getContext('2d')!;
        const id = g.createImageData(CH, CH);
        const d = id.data;
        for (let py = 0; py < CH; py++) {
          const wy = oy + py + 0.5;
          for (let px = 0; px < CH; px++) {
            const wx = ox + px + 0.5;
            const x = (wx / 32 + wy / 16) / 2, y = (wy / 16 - wx / 32) / 2;
            const o = (py * CH + px) * 4;
            const dOut = Math.max(-x, -y, x - S, y - S);
            if (dOut > M) { d[o] = BG[0]; d[o + 1] = BG[1]; d[o + 2] = BG[2]; d[o + 3] = 255; continue; }
            const cx = Math.floor(x), cy = Math.floor(y);
            const ci = (cy + P) * PW + cx + P;
            let r: number, gg: number, b: number;
            if (uni[ci]) {
              sample(tt[ci], x, y);
              r = col[0]; gg = col[1]; b = col[2];
            } else {
              // noise-warped, sharpened bilinear blend of the four nearest cell types
              const w1x = vnoise(wx / 46, wy / 30, seed + 1) - 0.5, w1y = vnoise(wx / 46, wy / 30, seed + 2) - 0.5;
              const w2x = vnoise(wx / 13, wy / 9, seed + 3) - 0.5, w2y = vnoise(wx / 13, wy / 9, seed + 4) - 0.5;
              const xw = x + w1x * 0.62 + w2x * 0.2, yw = y + w1y * 0.62 + w2y * 0.2;
              const fx = xw - 0.5, fy = yw - 0.5;
              const i0 = Math.floor(fx), j0 = Math.floor(fy);
              const tx = sstep(0.3, 0.7, fx - i0), ty = sstep(0.3, 0.7, fy - j0);
              const bi = (j0 + P) * PW + i0 + P;
              W[0] = W[1] = W[2] = W[3] = W[4] = W[5] = 0;
              W[tt[bi]] += (1 - tx) * (1 - ty);
              W[tt[bi + 1]] += tx * (1 - ty);
              W[tt[bi + PW]] += (1 - tx) * ty;
              W[tt[bi + PW + 1]] += tx * ty;
              r = gg = b = 0;
              for (let t = 0; t < 6; t++) {
                const w = W[t];
                if (w < 0.004) continue;
                sample(t, x, y);
                r += col[0] * w; gg += col[1] * w; b += col[2] * w;
              }
              // pale foam / wet rim where water meets land
              const wWater = W[T_SHALLOWS] + W[T_DEEP];
              if (wWater > 0.03 && wWater < 0.97) {
                let f = 1 - Math.abs(wWater - 0.45) / 0.3;
                if (f > 0) {
                  f = f * f * (0.3 + 0.5 * vnoise(wx / 9, wy / 6, seed + 9));
                  r += (228 - r) * f; gg += (231 - gg) * f; b += (212 - b) * f;
                }
              }
              // a slightly darker, greener seam where forest floor meets open ground
              const wF = W[T_FOREST];
              if (wF > 0.05 && wF < 0.95) {
                const f = 1 - 0.1 * (1 - Math.abs(wF - 0.5) * 2);
                r *= f; gg *= f; b *= f;
              }
            }
            // large-scale wash variation + faint paper grain
            const n1 = vnoise(wx / 310, wy / 200, seed + 20);
            const n2 = vnoise(wx / 74, wy / 48, seed + 21);
            const grain = hash2(ox + px, oy + py, seed + 22);
            let m = 0.925 + n1 * 0.13 + (n2 - 0.5) * 0.07 + (grain - 0.5) * 0.035;
            const warm = (vnoise(wx / 420, wy / 290, seed + 23) - 0.5) * 0.07;
            if (dOut > 0) m *= 1 - 0.3 * Math.min(1, dOut * 0.8);
            r *= m * (1 + warm); gg *= m; b *= m * (1 - warm);
            if (dOut > 0.8) {
              const k = sstep(0.8, M - 0.4, dOut + (n2 - 0.5) * 1.2);
              r += (BG[0] - r) * k; gg += (BG[1] - gg) * k; b += (BG[2] - b) * k;
            }
            d[o] = r; d[o + 1] = gg; d[o + 2] = b; d[o + 3] = 255;
          }
        }
        g.putImageData(id, 0, 0);
        for (let k = 0; k < baked.length; k++) {
          const t = baked[k];
          const f = idx.frames[treeKeys[t.k]];
          if (!f) continue;
          const dx = Math.round(t.px - f.ox) - ox, dy = Math.round(t.py - f.oy) - oy;
          if (dx > CH || dy > CH || dx + f.w < 0 || dy + f.h < 0) continue;
          g.drawImage(sheets[t.lv], t.k * SW, 0, f.w, f.h, dx, dy, f.w, f.h);
        }
        const src = new CanvasSource({ resource: cv, scaleMode: 'linear', autoGenerateMipmaps: !location.search.includes('nomip') });
        const spr = new Sprite(new Texture({ source: src }));
        spr.position.set(ox, oy);
        spr.visible = false;
        this.layer.addChild(spr);
        this.chunks.push({ spr, x: ox, y: oy });
        if (performance.now() - tWork > 30) {
          await yieldFrame();
          tWork = performance.now();
        }
      }
    }
  }

  /** Show only chunks intersecting the world-px view rect. Returns the number visible. */
  cull(x0: number, y0: number, x1: number, y1: number): number {
    let n = 0;
    const cs = this.chunks;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      const v = c.x < x1 && c.x + CH > x0 && c.y < y1 && c.y + CH > y0;
      if (c.spr.visible !== v) c.spr.visible = v;
      if (v) n++;
    }
    return n;
  }

  clear(): void {
    for (const c of this.chunks) {
      c.spr.removeFromParent();
      c.spr.texture.destroy(true);
      c.spr.destroy();
    }
    this.chunks.length = 0;
  }
}
