// OWNER: sim
// Fog of war: cheap circle stamps from unit / building line of sight. 0 unexplored, 1 explored, 2 visible.
import type { P, World } from './world';

function stamp(fog: Uint8Array, S: number, x: number, y: number, r: number): void {
  const cx = x | 0, cy = y | 0;
  const ri = Math.ceil(r);
  const r2 = (r + 0.5) * (r + 0.5);
  for (let dy = -ri; dy <= ri; dy++) {
    const yy = cy + dy;
    if (yy < 0 || yy >= S) continue;
    const h = Math.floor(Math.sqrt(Math.max(0, r2 - dy * dy)));
    const x0 = cx - h < 0 ? 0 : cx - h;
    const x1 = cx + h >= S ? S - 1 : cx + h;
    if (x1 >= x0) fog.fill(2, yy * S + x0, yy * S + x1 + 1);
  }
}

export function updateFog(w: World, p: P): void {
  if (p.revealed) return;
  const fog = p.fog, S = w.size;
  for (let i = 0; i < fog.length; i++) if (fog[i] === 2) fog[i] = 1;
  const units = w.units;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.owner === p.id) stamp(fog, S, u.x, u.y, p.ust[u.type].los);
  }
  const bs = w.buildings;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (b.owner === p.id) stamp(fog, S, b.x, b.y, b.progress < 1 ? 2 + b.size / 2 : p.bst[b.type].los + b.size / 2 - 0.5);
  }
}
