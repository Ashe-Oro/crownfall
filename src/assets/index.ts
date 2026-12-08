// OWNER: assets
// Typed access to public/assets/index.json (written by tools/pack-assets/pack.py). No Pixi imports here:
// the render lane turns FrameDefs into textures (and recolours `team` atlases per player).

export type CivArt = 'br' | 'sp' | 'ch' | 'az';
export type ArtDir = 's' | 'se' | 'e' | 'ne' | 'n';
export type UnitAnim = 'idle' | 'walk' | 'attack';

export interface AtlasDef {
  /** file name relative to the assets base */
  file: string;
  w: number;
  h: number;
  /** true: contains the cobalt team wash -> recolour per player */
  team: boolean;
  /** which civ needs this page: 'br' | 'sp' | 'ch' | 'az', or 'x' for generic pages (shared, gen) */
  civ?: CivArt | 'x';
  bytes?: number;
}

export interface FrameDef {
  /** atlas name (key of AssetIndex.atlases) */
  a: string;
  /** trimmed rect in the atlas, px */
  x: number;
  y: number;
  w: number;
  h: number;
  /** pivot inside the trimmed rect, px: feet (units/animals), footprint centre (buildings),
   *  trunk base (trees), diamond centre (terrain tiles, always 32,16) */
  ox: number;
  oy: number;
}

export interface AssetMeta {
  /** draw scale (buildings: fits BUILDINGS[kind].size; units/resources: 1) */
  scale?: number;
  /** manifest review verdict of the source art (PASS / FAIL-KEPT / ...) */
  verdict?: string;
  /** true = painted stand-in, not PixelLab/Sol art */
  placeholder?: boolean;
  /** suggested playback rate for an anim prefix */
  fps?: number;
  /** anim prefix has a single frame per direction (a still): renderer may add a code bob */
  static?: boolean;
  /** number of directions of this anim that fell back to the still */
  staticDirs?: number;
  /** footprint cells per side (buildings, generic stages) */
  size?: number;
  /** unit height in px (south still) - handy for HP bars / selection */
  h?: number;
  /** number of variants (`<key>/<n>`, n = 0..variants-1) for terrain and trees */
  variants?: number;
  /** average tile colour '#RRGGBB' (terrain) - minimap */
  color?: string;
  /** where the art came from */
  src?: string;
  asset?: string;
  fix?: string;
  dirFallback?: Record<string, string>;
}

export interface AssetIndex {
  atlases: Record<string, AtlasDef>;
  frames: Record<string, FrameDef>;
  anims: Record<string, string[]>;
  meta: Record<string, AssetMeta>;
}

let cached: AssetIndex | null = null;
let pending: Promise<AssetIndex> | null = null;
let baseUrl = 'assets/';

function withSlash(base: string): string {
  return base === '' || base.endsWith('/') ? base : base + '/';
}

/** Fetch + cache index.json. Subsequent calls return the same promise/result. */
export function loadAssetIndex(base = 'assets/'): Promise<AssetIndex> {
  if (cached) return Promise.resolve(cached);
  if (pending) return pending;
  baseUrl = withSlash(base);
  pending = fetch(baseUrl + 'index.json')
    .then((r) => {
      if (!r.ok) throw new Error(`assets: ${baseUrl}index.json -> HTTP ${r.status}`);
      return r.json() as Promise<AssetIndex>;
    })
    .then((idx) => {
      cached = idx;
      return idx;
    })
    .catch((e) => {
      pending = null;
      throw e;
    });
  return pending;
}

/** Inject an already-parsed index (tests, headless tools). */
export function setAssetIndex(idx: AssetIndex, base = 'assets/'): void {
  cached = idx;
  baseUrl = withSlash(base);
}

/** The loaded index, or null before loadAssetIndex() resolved. */
export function assetIndex(): AssetIndex | null {
  return cached;
}

export function assetBase(): string {
  return baseUrl;
}

/** Frame by exact key, or undefined. */
export function frame(key: string): FrameDef | undefined {
  return cached?.frames[key];
}

const NO_FRAMES: readonly string[] = [];

/** Ordered frame keys of an anim prefix (e.g. 'u/br/inf/walk/e'); a plain frame key yields [key]. */
export function anim(prefix: string): readonly string[] {
  if (!cached) return NO_FRAMES;
  const a = cached.anims[prefix];
  if (a) return a;
  return cached.frames[prefix] ? [prefix] : NO_FRAMES;
}

/** Meta for a key: exact match first, then the longest '/'-separated prefix that has meta. */
export function metaFor(key: string): AssetMeta {
  if (!cached) return {};
  let k = key;
  for (;;) {
    const m = cached.meta[k];
    if (m) return m;
    const i = k.lastIndexOf('/');
    if (i < 0) return {};
    k = k.slice(0, i);
  }
}

/** URL of an atlas page image. */
export function atlasUrl(name: string): string {
  const a = cached?.atlases[name];
  return baseUrl + (a ? a.file : name + '.png');
}

/** Loose 64x64 command-button icon: a unit line ('inf', 'ram', ...) or building kind ('house', ...).
 *  Generic buildings live under 'x' (mill, lumbercamp, minecamp, farm). */
export function uiIconUrl(civArt: CivArt | 'x', name: string): string {
  return `${baseUrl}ui/icons/${civArt}/${name}.png`;
}

/** Loose trimmed UI art: food, wood, gold, stone, hammer, sword, bow, horse, siege, ship, bar, panel. */
export function uiUrl(name: string): string {
  return `${baseUrl}ui/${name}.png`;
}

/** Atlas pages needed to draw a civ's units/buildings: its own team pages (br, br2, ...) plus the
 *  generic team page(s) (mill / camps). civAtlases('x') = generic team pages only. */
export function civAtlases(civArt: CivArt | 'x'): string[] {
  if (!cached) return [];
  const out: string[] = [];
  const names = Object.keys(cached.atlases).sort();
  for (const n of names) {
    const a = cached.atlases[n];
    if (!a.team) continue;
    const owner = a.civ ?? (/^(br|sp|ch|az)\d*$/.test(n) ? (n.slice(0, 2) as CivArt) : 'x');
    if (owner === civArt || owner === 'x') out.push(n);
  }
  return out;
}

/** Non-team pages (terrain, resources, animals, UI, generic stage sprites, farm). */
export function sharedAtlases(): string[] {
  if (!cached) return [];
  return Object.keys(cached.atlases).filter((n) => !cached!.atlases[n].team).sort();
}

/** Convenience: key of a unit anim, e.g. unitAnimKey('br', 'inf', 'walk', 'e') -> 'u/br/inf/walk/e'. */
export function unitAnimKey(civArt: CivArt, line: string, a: UnitAnim, dir: ArtDir): string {
  return `u/${civArt}/${line}/${a}/${dir}`;
}
