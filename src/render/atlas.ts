// OWNER: render
// Atlas images -> Pixi texture sources, per-player team recolour (HSV hue key), frame texture cache.
import { CanvasSource, ImageSource, Rectangle, Texture, type TextureSource } from 'pixi.js';
import { assetIndex, atlasUrl, civAtlases, loadAssetIndex, metaFor, sharedAtlases, type AssetIndex, type FrameDef } from '../assets';
import { overrideFor } from './overrides';

export interface FrameTex {
  tex: Texture;
  /** anchor (0..1) = pivot inside the trimmed frame */
  ax: number;
  ay: number;
  w: number;
  h: number;
  ox: number;
  oy: number;
  /** draw scale (meta.scale x override) */
  scale: number;
}

const TEAM_HUE = 228;

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  const c = v * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) { r = c; g = x; } else if (hp < 2) { r = x; g = c; } else if (hp < 3) { g = c; b = x; } else if (hp < 4) { g = x; b = c; } else if (hp < 5) { r = x; b = c; } else { r = c; b = x; }
  const m = v - c;
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export function hueColor(h: number, s = 0.72, v = 0.9): number {
  const [r, g, b] = hsvToRgb(h, s, v);
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
}

function smooth(e0: number, e1: number, x: number): number {
  const t = x <= e0 ? 0 : x >= e1 ? 1 : (x - e0) / (e1 - e0);
  return t * t * (3 - 2 * t);
}

const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('render: failed to load ' + url));
    img.src = url;
  });
}

/** Recolour the cobalt team wash of `img` to `hue` on a fresh canvas. Yields every ~35 ms of work. */
async function recolour(img: HTMLImageElement, hue: number): Promise<HTMLCanvasElement> {
  const cv = document.createElement('canvas');
  cv.width = img.naturalWidth;
  cv.height = img.naturalHeight;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const W = cv.width, H = cv.height;
  const STRIP = 128;
  // readability: non-blue hues get a small saturation lift (cobalt reads darker than its S suggests)
  const dh = Math.abs(((hue - TEAM_HUE + 540) % 360) - 180);
  const lift = dh > 40 ? 1.12 : 1;
  let t0 = performance.now();
  for (let y0 = 0; y0 < H; y0 += STRIP) {
    const h = Math.min(STRIP, H - y0);
    const id = g.getImageData(0, y0, W, h);
    const d = id.data;
    for (let i = 0, n = d.length; i < n; i += 4) {
      const b = d[i + 2];
      const r = d[i], gg = d[i + 1];
      // hue 194..262 means blue is the max channel: cheap reject for everything else
      if (b <= r || b <= gg || d[i + 3] === 0) continue;
      const mx = b;
      const mn = r < gg ? r : gg;
      const c = mx - mn;
      const v = mx / 255;
      const s = c / mx;
      const hh = 240 + (60 * (r - gg)) / c;
      const dHue = Math.abs(hh - TEAM_HUE);
      if (dHue >= 34) continue;
      const wh = dHue <= 15 ? 1 : 1 - smooth(15, 34, dHue);
      const w = wh * smooth(0.16, 0.5, s) * smooth(0.07, 0.24, v);
      if (w <= 0.003) continue;
      const s2 = Math.min(1, s * lift);
      const rgb = hsvToRgb(hue, s2, v);
      d[i] = r + (rgb[0] - r) * w;
      d[i + 1] = gg + (rgb[1] - gg) * w;
      d[i + 2] = b + (rgb[2] - b) * w;
    }
    g.putImageData(id, 0, y0);
    if (performance.now() - t0 > 35) {
      await yieldFrame();
      t0 = performance.now();
    }
  }
  return cv;
}

export class Atlases {
  index!: AssetIndex;
  private images = new Map<string, HTMLImageElement>();
  private sources = new Map<string, TextureSource>();
  private pending = new Map<string, Promise<void>>();
  private texCache = new Map<string, FrameTex | null>();
  /** hue per player id for the current match */
  hues: number[] = [];

  async init(): Promise<void> {
    this.index = await loadAssetIndex();
  }

  image(name: string): HTMLImageElement | undefined {
    return this.images.get(name);
  }

  private async loadImg(name: string): Promise<HTMLImageElement> {
    let img = this.images.get(name);
    if (!img) {
      img = await loadImage(atlasUrl(name));
      this.images.set(name, img);
    }
    return img;
  }

  private srcKey(atlas: string, hue: number): string {
    const def = this.index.atlases[atlas];
    if (!def || !def.team) return atlas + '@o';
    const dh = Math.abs(((hue - TEAM_HUE + 540) % 360) - 180);
    return dh < 10 ? atlas + '@o' : atlas + '@' + Math.round(hue);
  }

  private ensureSource(atlas: string, hue: number): Promise<void> {
    const key = this.srcKey(atlas, hue);
    if (this.sources.has(key)) return Promise.resolve();
    let p = this.pending.get(key);
    if (!p) {
      p = (async () => {
        const img = await this.loadImg(atlas);
        let src: TextureSource;
        const opts = { scaleMode: 'linear' as const, autoGenerateMipmaps: !location.search.includes('nomip'), mipmapFilter: 'nearest' as const, alphaMode: 'premultiply-alpha-on-upload' as const };
        if (key.endsWith('@o')) src = new ImageSource({ resource: img, ...opts });
        else src = new CanvasSource({ resource: await recolour(img, hue), ...opts });
        this.sources.set(key, src);
        this.pending.delete(key);
      })();
      this.pending.set(key, p);
    }
    return p;
  }

  /** Load shared pages + the team pages of every civ in the match, recoloured per player hue. */
  async prepare(players: { civArt: string; hue: number }[]): Promise<void> {
    this.hues = players.map((p) => p.hue);
    this.texCache.clear();
    for (const a of sharedAtlases()) await this.ensureSource(a, 0);
    for (const p of players) {
      for (const a of civAtlases(p.civArt as never)) {
        await this.ensureSource(a, p.hue);
        await yieldFrame();
      }
    }
  }

  has(key: string): boolean {
    return this.index.frames[key] !== undefined;
  }

  def(key: string): FrameDef | undefined {
    return this.index.frames[key];
  }

  /** Texture for a frame key as seen by `player` (-1 / gaia: original colours). Null if missing. */
  frame(key: string, player: number): FrameTex | null {
    const hue = player >= 0 && player < this.hues.length ? this.hues[player] : TEAM_HUE;
    const f = this.index.frames[key];
    if (!f) return null;
    const sk = this.srcKey(f.a, hue);
    const ck = sk + '|' + key;
    const c = this.texCache.get(ck);
    if (c !== undefined) return c;
    const src = this.sources.get(sk) ?? this.sources.get(f.a + '@o');
    let out: FrameTex | null = null;
    if (src) {
      const ov = overrideFor(key);
      const ox = f.ox + (ov?.dox ?? 0);
      const oy = f.oy + (ov?.doy ?? 0);
      const tex = new Texture({ source: src, frame: new Rectangle(f.x, f.y, f.w, f.h) });
      out = { tex, ax: ox / f.w, ay: oy / f.h, w: f.w, h: f.h, ox, oy, scale: (metaFor(key).scale ?? 1) * (ov?.scale ?? 1) };
    }
    this.texCache.set(ck, out);
    return out;
  }

  /** Sub-rectangle of a frame (rows y0..h of the trimmed rect) — used for the bottom-up construction reveal. */
  frameCrop(key: string, player: number, y0: number): FrameTex | null {
    const base = this.frame(key, player);
    if (!base) return null;
    y0 = Math.max(0, Math.min(base.h - 1, Math.round(y0)));
    if (y0 === 0) return base;
    const hue = player >= 0 && player < this.hues.length ? this.hues[player] : TEAM_HUE;
    const f = this.index.frames[key];
    const ck = this.srcKey(f.a, hue) + '|' + key + '#' + y0;
    const c = this.texCache.get(ck);
    if (c) return c;
    const h = base.h - y0;
    const tex = new Texture({ source: base.tex.source, frame: new Rectangle(f.x, f.y + y0, f.w, h) });
    const out: FrameTex = { tex, ax: base.ox / f.w, ay: (base.oy - y0) / h, w: f.w, h, ox: base.ox, oy: base.oy - y0, scale: base.scale };
    this.texCache.set(ck, out);
    return out;
  }

  destroy(): void {
    for (const t of this.texCache.values()) t?.tex.destroy(false);
    this.texCache.clear();
    for (const s of this.sources.values()) s.destroy();
    this.sources.clear();
  }
}

export { assetIndex, metaFor };
