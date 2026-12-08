// OWNER: integration (shared contract)
// 2:1 isometric projection helpers shared by sim (facing), render, input and UI.
import type { Dir8 } from './sim/types';

export const TILE_W = 64;
export const TILE_H = 32;

/** Cell-space (float) -> unscaled world pixels. Cell (0,0) top corner is at pixel (0,0); +x goes down-right, +y down-left. */
export function cellToPx(x: number, y: number): { x: number; y: number } {
  return { x: (x - y) * (TILE_W / 2), y: (x + y) * (TILE_H / 2) };
}

/** Unscaled world pixels -> cell-space (float). */
export function pxToCell(px: number, py: number): { x: number; y: number } {
  const a = px / (TILE_W / 2);
  const b = py / (TILE_H / 2);
  return { x: (a + b) / 2, y: (b - a) / 2 };
}

/** Depth key: larger draws later (in front). Use feet / footprint-centre position. */
export function depthOf(x: number, y: number): number {
  return x + y;
}

export const DIR_NAMES = ['s', 'sw', 'w', 'nw', 'n', 'ne', 'e', 'se'] as const;

/** Facing for a cell-space movement vector, as a screen-space Dir8 (0=S, clockwise: SW, W, NW, N, NE, E, SE). */
export function dirFromVec(dx: number, dy: number): Dir8 {
  const sx = dx - dy; // screen right
  const sy = (dx + dy) * 0.5; // screen down
  // angle measured clockwise from screen-south
  const ang = Math.atan2(-sx, sy); // 0 = south, +pi/2 = west
  let i = Math.round(ang / (Math.PI / 4));
  i = ((i % 8) + 8) % 8;
  return i as Dir8;
}

/**
 * Art is drawn for 5 facings (s, se, e, ne, n); the other three are mirrors.
 * Returns the art direction key and whether to flip horizontally.
 */
export function artDir(d: Dir8): { key: 's' | 'se' | 'e' | 'ne' | 'n'; flip: boolean } {
  switch (d) {
    case 0: return { key: 's', flip: false };
    case 1: return { key: 'se', flip: true };
    case 2: return { key: 'e', flip: true };
    case 3: return { key: 'ne', flip: true };
    case 4: return { key: 'n', flip: false };
    case 5: return { key: 'ne', flip: false };
    case 6: return { key: 'e', flip: false };
    default: return { key: 'se', flip: false };
  }
}
