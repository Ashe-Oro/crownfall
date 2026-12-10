// OWNER: integration (shared contract)
// Glue types between render, ui/input, audio and main. See docs/CONTRACT.md.
import type { Ent, Sim } from './sim/types';

export interface Settings {
  muted: boolean;
  volume: number; // 0..1
  edgeScroll: boolean;
  scrollSpeed: number; // px / s at zoom 1
  showFps: boolean;
}

export const DEFAULT_SETTINGS: Settings = { muted: false, volume: 0.7, edgeScroll: true, scrollSpeed: 900, showFps: false };

export interface Placing {
  type: string; // building id being placed
  cx: number; // top-left cell under cursor
  cy: number;
  ok: boolean; // sim.canPlace result
}

/** Shared mutable match state. Created by main.ts when a match starts. */
export interface GameCtx {
  sim: Sim;
  /** Local player id (whose fog/HUD is shown). */
  me: number;
  /** Selected entity ids (own units/buildings, or a single foreign/resource entity for inspection). */
  selection: number[];
  /** Building placement in progress (ghost follows cursor), or null. */
  placing: Placing | null;
  /** Entity id under the cursor (0 none) — renderer may highlight. */
  hover: number;
  /** Sim speed multiplier (1 normal; autotest uses up to 20+). 0 = paused. */
  timeScale: number;
  /** Location of the last notable event (Space jumps there). */
  lastEvent: { x: number; y: number } | null;
  settings: Settings;
  /** Transient pings for the minimap + world (attack warnings etc.). `until` = performance.now() ms. */
  pings: { x: number; y: number; until: number; kind: 'attack' | 'info' }[];
  /** Short-lived command markers drawn by the renderer (move/attack click feedback). */
  markers: { x: number; y: number; until: number; kind: 'move' | 'attack' | 'gather' | 'rally' }[];
  /** True when the whole map should be drawn without fog (debug / end of game). */
  revealAll: boolean;
}

export interface Camera {
  /** Unscaled world-pixel coordinate (see iso.cellToPx) at the centre of the viewport. */
  x: number;
  y: number;
  zoom: number; // 0.5 .. 2, default 1
}

export interface RendererApi {
  readonly canvas: HTMLCanvasElement;
  camera: Camera;
  /** Load atlases, build per-player recoloured textures, bake terrain for ctx.sim. Call once per match. */
  setMatch(ctx: GameCtx): Promise<void>;
  /** Draw one frame. alpha = interpolation 0..1 between previous and current sim tick. */
  frame(alpha: number, dtMs: number): void;
  resize(w: number, h: number): void;
  /** Viewport pixel -> cell-space. */
  screenToWorld(sx: number, sy: number): { x: number; y: number };
  /** Cell-space -> viewport pixel. */
  worldToScreen(x: number, y: number): { x: number; y: number };
  /** Topmost selectable entity under the viewport pixel (sprite bounds first, then footprint), fog-respecting. */
  /** cycle: when the front unit under the cursor is already the sole selection, return the next stacked one */
  pick(sx: number, sy: number, cycle?: boolean): Ent | null;
  /** Own (ctx.me) live units whose feet/body fall inside the viewport rectangle. */
  pickRect(x0: number, y0: number, x1: number, y1: number): Ent[];
  /** Entities currently on screen (for double-click "select same type"). */
  visibleEnts(): Ent[];
  centerOn(x: number, y: number): void;
  /** Number of sprites drawn last frame (probe). */
  stats(): { sprites: number; drawMs: number; scale?: number };
  destroy(): void;
}

/** Implemented by src/audio/audio.ts. All methods are safe to call before the AudioContext is unlocked. */
export interface AudioApi {
  /** Call from a user gesture (first click) to create/resume the AudioContext. */
  unlock(): void;
  /** Feed sim events each frame; positional volume relative to the camera (cell-space centre + view radius in cells). */
  handleEvents(events: import('./sim/types').SimEvent[], me: number, camX: number, camY: number, viewRadius: number, fog: Uint8Array | null, size: number): void;
  /** UI one-shots: 'click' | 'error' | 'select' | 'command' | 'place' | 'victory' | 'defeat' | 'horn' */
  ui(name: string): void;
  setMuted(m: boolean): void;
  setVolume(v: number): void;
  startAmbient(): void;
  stopAmbient(): void;
}
