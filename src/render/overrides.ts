// OWNER: render
// Small per-key fix-ups for the packed asset index (pivot / scale), applied when frames are turned into textures.
// Keep this table tiny: anything systematic belongs in tools/pack-assets (assets lane).

export interface FrameOverride {
  /** added to the packed pivot, px in the trimmed frame */
  dox?: number;
  doy?: number;
  /** multiplied with meta.scale */
  scale?: number;
}

/** Exact key, or a prefix ending in '/' that applies to every frame below it. */
export const OVERRIDES: Record<string, FrameOverride> = {
};

export function overrideFor(key: string): FrameOverride | undefined {
  const o = OVERRIDES[key];
  if (o) return o;
  let k = key;
  for (;;) {
    const i = k.lastIndexOf('/');
    if (i < 0) return undefined;
    k = k.slice(0, i);
    const p = OVERRIDES[k + '/'];
    if (p) return p;
  }
}
