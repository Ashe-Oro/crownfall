// OWNER: render
// Fog of war as ONE sprite: the fog grid is eased over time, blurred and written to a small canvas (2 texels per
// cell), then mapped onto the iso diamond with linear filtering — soft edges, no per-cell steps.
import { CanvasSource, Matrix, Sprite, Texture } from 'pixi.js';
import { MARGIN } from './terrain';

const FM = MARGIN + 1; // fog margin cells around the map
const A_EXPLORED = 0.47;

export class Fog {
  sprite: Sprite | null = null;
  private src: CanvasSource | null = null;
  private g: CanvasRenderingContext2D | null = null;
  private img: ImageData | null = null;
  private cur = new Float32Array(0); // eased darkness per padded cell: 0 visible, 1 explored, 2 unexplored
  private blur = new Float32Array(0);
  private tmp = new Float32Array(0);
  private noise = new Float32Array(0); // v0.5.0: static per-texel paper noise for a ragged watercolor bleed
  private N = 0;
  private size = 0;
  private first = true;

  init(size: number): Sprite {
    this.destroy();
    this.size = size;
    const N = (this.N = size + 2 * FM);
    this.cur = new Float32Array(N * N).fill(2);
    this.blur = new Float32Array(N * N);
    this.tmp = new Float32Array(N * N);
    const c = document.createElement('canvas');
    c.width = N * 2;
    c.height = N * 2;
    this.g = c.getContext('2d')!;
    this.img = this.g.createImageData(N * 2, N * 2);
    const N2 = N * 2, nz = (this.noise = new Float32Array(N2 * N2));
    const hsh = (x: number, y: number) => { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); };
    const vn = (x: number, y: number) => {
      const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = hsh(x0, y0), b = hsh(x0 + 1, y0), c = hsh(x0, y0 + 1), d = hsh(x0 + 1, y0 + 1);
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
    for (let v = 0; v < N2; v++) for (let u = 0; u < N2; u++) nz[v * N2 + u] = vn(u / 5, v / 5) * 0.65 + vn(u / 1.7 + 9, v / 1.7 + 3) * 0.35 - 0.5;
    this.src = new CanvasSource({ resource: c, scaleMode: 'linear' });
    const s = (this.sprite = new Sprite(new Texture({ source: this.src })));
    // texel (u,v) -> cell (u/2 - FM, v/2 - FM) -> iso px
    s.setFromMatrix(new Matrix(16, 8, -16, 8, 0, -FM * 32));
    this.first = true;
    return s;
  }

  /** Ease toward the fog array; re-upload only while something is changing. */
  update(fog: Uint8Array, dtMs: number): void {
    const N = this.N, S = this.size, cur = this.cur;
    const k = this.first ? 1 : Math.min(1, dtMs * 0.007);
    let dirty = this.first;
    for (let y = 0; y < N; y++) {
      let my = y - FM;
      if (my < 0) my = 0; else if (my >= S) my = S - 1;
      const row = my * S;
      for (let x = 0; x < N; x++) {
        let mx = x - FM;
        if (mx < 0) mx = 0; else if (mx >= S) mx = S - 1;
        const target = 2 - fog[row + mx];
        const i = y * N + x;
        const c = cur[i];
        if (c !== target) {
          const d = target - c;
          cur[i] = d > -0.02 && d < 0.02 ? target : c + d * k;
          dirty = true;
        }
      }
    }
    if (!dirty) return;
    this.first = false;
    // separable [1 2 1] blur, two passes (v0.5.0: wider, softer edge)
    const tmp = this.tmp, bl = this.blur;
    for (let pass = 0; pass < 2; pass++) {
    const src = pass === 0 ? cur : bl;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = y * N + x;
        const l = x > 0 ? src[i - 1] : src[i], r = x < N - 1 ? src[i + 1] : src[i];
        tmp[i] = (l + 2 * src[i] + r) * 0.25;
      }
    }
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = y * N + x;
        const u = y > 0 ? tmp[i - N] : tmp[i], d = y < N - 1 ? tmp[i + N] : tmp[i];
        bl[i] = (u + 2 * tmp[i] + d) * 0.25;
      }
    }
    }
    // 2x bilinear upsample into the texture
    const data = this.img!.data;
    const N2 = N * 2;
    for (let v = 0; v < N2; v++) {
      const fy = (v + 0.5) / 2 - 0.5;
      let y0 = Math.floor(fy);
      const ty = fy - y0;
      let y1 = y0 + 1;
      if (y0 < 0) y0 = 0;
      if (y1 > N - 1) y1 = N - 1;
      for (let u = 0; u < N2; u++) {
        const fx = (u + 0.5) / 2 - 0.5;
        let x0 = Math.floor(fx);
        const tx = fx - x0;
        let x1 = x0 + 1;
        if (x0 < 0) x0 = 0;
        if (x1 > N - 1) x1 = N - 1;
        const a = bl[y0 * N + x0], b = bl[y0 * N + x1], c = bl[y1 * N + x0], d = bl[y1 * N + x1];
        let s = a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
        // ragged bleed: only inside a transition (fraction of s), never on settled visible/explored/black areas
        const f = s - Math.floor(s);
        if (f > 0.001) s += this.noise[v * N2 + u] * 0.9 * 4 * f * (1 - f);
        if (s < 0) s = 0; else if (s > 2) s = 2;
        let al = s <= 1 ? A_EXPLORED * s : A_EXPLORED + (1 - A_EXPLORED) * (s - 1);
        // fade out at the very rim so the sprite edge never shows against the background
        const e = Math.min(u, v, N2 - 1 - u, N2 - 1 - v);
        if (e < 4) al *= e / 4;
        const o = (v * N2 + u) * 4;
        // explored veil is a cool grey-green, unexplored is ink (#11150f)
        const t = s <= 1 ? 0 : s - 1;
        const tide = s > 1 && s < 2 ? 4 * t * (1 - t) : 0; // pigment pools at the drying edge
        data[o] = 30 - 12 * t;
        data[o + 1] = 32 - 13 * t;
        data[o + 2] = 28 - 14 * t;
        data[o + 3] = Math.min(255, (al + tide * 0.08) * 255);
      }
    }
    this.g!.putImageData(this.img!, 0, 0);
    this.src!.update();
  }

  destroy(): void {
    if (this.sprite) {
      this.sprite.removeFromParent();
      this.sprite.texture.destroy(true);
      this.sprite.destroy();
      this.sprite = null;
      this.src = null;
    }
  }
}
