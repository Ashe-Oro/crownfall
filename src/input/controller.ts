// OWNER: ui
// Mouse + keyboard controller: selection, orders, placement, hotkeys, camera.
import '../styles/base.css';
import '../styles/hud.css';
import { BUILDINGS, UNITS } from '../data/defs';
import type { AudioApi, GameCtx, RendererApi } from '../game';
import { cellToPx } from '../iso';
import type { Command, Ent } from '../sim/types';
import type { Hud } from '../ui/hud';

type MarkerKind = GameCtx['markers'][number]['kind'];

const DRAG_PX = 5;
const DBL_MS = 350;
const EDGE_PX = 12;
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 1.6;

export function createController(
  ctx: GameCtx,
  renderer: RendererApi,
  hud: Hud,
  opts: { audio?: AudioApi },
): { update(dtMs: number): void; destroy(): void } {
  const audio = opts.audio;
  const canvas = renderer.canvas;
  const debug = /[?&]debug\b/.test(location.search);

  let mx = window.innerWidth / 2;
  let my = window.innerHeight / 2;
  let inWindow = false;
  const keys = new Set<string>();
  let drag: { x: number; y: number; shift: boolean; boxing: boolean } | null = null;
  let pan: { x: number; y: number } | null = null;
  let lastClick = { t: 0, type: '', x: 0, y: 0 };
  let lastHoverT = 0;
  const groups = new Map<number, number[]>();
  let lastGroup = { n: -1, t: 0 };
  let cursor = '';

  const box = document.createElement('div');
  box.className = 'mf-dragbox';
  box.style.display = 'none';
  document.body.appendChild(box);

  const sim = () => ctx.sim;
  const live = (id: number): Ent | undefined => {
    const e = sim().get(id);
    return e && !e.dead ? e : undefined;
  };
  const ownUnits = (): Ent[] => ctx.selection.map(live).filter((e): e is Ent => !!e && e.owner === ctx.me && e.cls === 'unit');
  const ownBuildings = (): Ent[] => ctx.selection.map(live).filter((e): e is Ent => !!e && e.owner === ctx.me && e.cls === 'building');
  const isVillager = (e: Ent) => !!UNITS[e.type]?.tags.includes('villager');
  const viewW = () => canvas.clientWidth || window.innerWidth;
  const viewH = () => canvas.clientHeight || window.innerHeight;

  function marker(x: number, y: number, kind: MarkerKind): void {
    ctx.markers.push({ x, y, until: performance.now() + 700, kind });
    if (ctx.markers.length > 32) ctx.markers.splice(0, ctx.markers.length - 32);
  }

  function clampCamera(): void {
    const n = sim().size;
    const cam = renderer.camera;
    const l = cellToPx(0, n).x, r = cellToPx(n, 0).x, t = cellToPx(0, 0).y, b = cellToPx(n, n).y;
    cam.x = Math.min(r, Math.max(l, cam.x));
    cam.y = Math.min(b, Math.max(t, cam.y));
  }

  function zoomAt(factor: number, sx: number, sy: number): void {
    const cam = renderer.camera;
    const z0 = cam.zoom || 1;
    const z1 = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z0 * factor));
    if (z1 === z0) return;
    const ox = sx - viewW() / 2, oy = sy - viewH() / 2;
    // keep the world pixel under the cursor fixed
    cam.x += ox / z0 - ox / z1;
    cam.y += oy / z0 - oy / z1;
    cam.zoom = z1;
    clampCamera();
  }

  // ------------------------------------------------------------------ selection
  function select(ids: number[]): void {
    ctx.selection = ids;
    if (ids.length) audio?.ui('select');
  }

  function clickSelect(sx: number, sy: number, shift: boolean, ctrl: boolean): void {
    const now = performance.now();
    const e = renderer.pick(sx, sy, !shift && !ctrl && now - lastClick.t > DBL_MS && Math.hypot(sx - lastClick.x, sy - lastClick.y) < 8);
    if (!e) {
      if (!shift) ctx.selection = [];
      lastClick.t = 0;
      return;
    }
    const mine = e.owner === ctx.me && e.cls !== 'resource';
    const dbl = now - lastClick.t < DBL_MS && lastClick.type === e.cls + ':' + e.type && Math.hypot(sx - lastClick.x, sy - lastClick.y) < 12;
    lastClick = { t: now, type: e.cls + ':' + e.type, x: sx, y: sy };
    if (mine && (dbl || ctrl)) {
      const same = renderer.visibleEnts().filter((v) => !v.dead && v.owner === ctx.me && v.cls === e.cls && v.type === e.type).map((v) => v.id);
      if (!same.includes(e.id)) same.unshift(e.id);
      if (shift) {
        const set = new Set(ctx.selection);
        for (const id of same) set.add(id);
        select([...set]);
      } else select(same);
      lastClick.t = 0;
      return;
    }
    if (shift && mine && ctx.selection.length) {
      const first = live(ctx.selection[0]);
      if (first && first.owner === ctx.me && first.cls === e.cls) {
        if (ctx.selection.includes(e.id)) ctx.selection = ctx.selection.filter((id) => id !== e.id);
        else select([...ctx.selection, e.id]);
        return;
      }
    }
    select([e.id]);
  }

  function boxSelect(x0: number, y0: number, x1: number, y1: number, shift: boolean): void {
    const found = renderer
      .pickRect(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1))
      .filter((e) => !e.dead && e.owner === ctx.me && e.cls === 'unit')
      .map((e) => e.id);
    if (shift) {
      const keep = ownUnits().map((e) => e.id);
      const set = new Set([...keep, ...found]);
      if (set.size) select([...set]);
    } else if (found.length) select(found);
    else ctx.selection = [];
  }

  // ------------------------------------------------------------------ orders
  function rightClick(sx: number, sy: number, shift: boolean): void {
    const w = renderer.screenToWorld(sx, sy);
    const target = renderer.pick(sx, sy);
    const units = ownUnits();
    if (units.length) {
      const cmd = sim().smartCommand(ctx.me, units.map((u) => u.id), w.x, w.y, target?.id ?? 0, shift);
      if (!cmd) return;
      sim().cmd(ctx.me, cmd);
      const kind: MarkerKind =
        cmd.c === 'attack' ? 'attack' : cmd.c === 'move' ? (cmd.attackMove ? 'attack' : 'move') : cmd.c === 'gather' || cmd.c === 'build' || cmd.c === 'repair' || cmd.c === 'heal' ? 'gather' : 'move';
      const at = target && cmd.c !== 'move' ? target : w;
      marker(at.x, at.y, kind);
      audio?.ui('command');
      return;
    }
    const blds = ownBuildings().filter((b) => b.progress >= 1);
    if (blds.length) {
      for (const b of blds) {
        const cmd: Command = { c: 'rally', building: b.id, x: w.x, y: w.y };
        if (target && target.id !== b.id) cmd.target = target.id;
        sim().cmd(ctx.me, cmd);
      }
      marker(w.x, w.y, 'rally');
      audio?.ui('command');
    }
  }

  function attackMoveClick(sx: number, sy: number, shift: boolean): void {
    const ids = ownUnits().map((u) => u.id);
    if (ids.length) {
      const w = renderer.screenToWorld(sx, sy);
      const t = renderer.pick(sx, sy);
      if (t && t.cls !== 'resource' && t.owner >= 0 && t.owner !== ctx.me) {
        sim().cmd(ctx.me, { c: 'attack', ids, target: t.id, queue: shift });
        marker(t.x, t.y, 'attack');
      } else {
        sim().cmd(ctx.me, { c: 'move', ids, x: w.x, y: w.y, queue: shift, attackMove: true });
        marker(w.x, w.y, 'attack');
      }
      audio?.ui('command');
    }
    if (!shift) hud.mode = 'none';
  }

  // ------------------------------------------------------------------ placement
  function updatePlacing(): void {
    const p = ctx.placing;
    if (!p) return;
    const size = BUILDINGS[p.type]?.size ?? 1;
    const w = renderer.screenToWorld(mx, my);
    p.cx = Math.round(w.x - size / 2);
    p.cy = Math.round(w.y - size / 2);
    let ok = false;
    try { ok = sim().canPlace(ctx.me, p.type, p.cx, p.cy); } catch { ok = false; }
    p.ok = ok;
  }

  function placeClick(shift: boolean): void {
    const p = ctx.placing;
    if (!p) return;
    updatePlacing();
    const ids = ownUnits().filter(isVillager).map((u) => u.id);
    if (!ids.length) { ctx.placing = null; return; }
    if (!p.ok) {
      hud.toast("Can't build there");
      audio?.ui('error');
      return;
    }
    sim().cmd(ctx.me, { c: 'build', ids, type: p.type, cx: p.cx, cy: p.cy, queue: shift });
    audio?.ui('place');
    if (!shift) {
      ctx.placing = null;
      hud.setBuildMenu(null);
    }
  }

  // ------------------------------------------------------------------ mouse
  const onMouseDown = (e: MouseEvent) => {
    audio?.unlock();
    if (hud.menuOpen) return;
    mx = e.clientX; my = e.clientY;
    if (e.button === 1) {
      e.preventDefault();
      pan = { x: e.clientX, y: e.clientY };
      return;
    }
    if (hud.isOverUi(e.clientX, e.clientY)) return;
    if (e.button === 2) {
      e.preventDefault();
      if (ctx.placing) { ctx.placing = null; return; }
      if (hud.mode === 'attackMove') { hud.mode = 'none'; return; }
      rightClick(e.clientX, e.clientY, e.shiftKey);
      return;
    }
    if (e.button !== 0) return;
    if (ctx.placing) { placeClick(e.shiftKey); return; }
    if (hud.mode === 'attackMove') { attackMoveClick(e.clientX, e.clientY, e.shiftKey); return; }
    drag = { x: e.clientX, y: e.clientY, shift: e.shiftKey, boxing: false };
  };

  const onMouseMove = (e: MouseEvent) => {
    const dx = e.clientX - mx, dy = e.clientY - my;
    mx = e.clientX; my = e.clientY;
    inWindow = true;
    if (pan) {
      const z = renderer.camera.zoom || 1;
      renderer.camera.x -= dx / z;
      renderer.camera.y -= dy / z;
      clampCamera();
      return;
    }
    if (drag) {
      if (!drag.boxing && Math.hypot(mx - drag.x, my - drag.y) > DRAG_PX) {
        drag.boxing = true;
        box.style.display = 'block';
      }
      if (drag.boxing) {
        box.style.left = Math.min(mx, drag.x) + 'px';
        box.style.top = Math.min(my, drag.y) + 'px';
        box.style.width = Math.abs(mx - drag.x) + 'px';
        box.style.height = Math.abs(my - drag.y) + 'px';
      }
      return;
    }
    const now = performance.now();
    if (now - lastHoverT > 60) {
      lastHoverT = now;
      ctx.hover = hud.menuOpen || e.target !== canvas ? 0 : renderer.pick(mx, my)?.id ?? 0;
    }
  };

  const onMouseUp = (e: MouseEvent) => {
    if (e.button === 1) { pan = null; return; }
    if (e.button !== 0 || !drag) return;
    const d = drag;
    drag = null;
    box.style.display = 'none';
    if (hud.menuOpen) return;
    if (d.boxing) boxSelect(d.x, d.y, e.clientX, e.clientY, d.shift || e.shiftKey);
    else clickSelect(d.x, d.y, d.shift || e.shiftKey, e.ctrlKey || e.metaKey);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (hud.menuOpen) return;
    zoomAt(Math.exp(-Math.sign(e.deltaY) * 0.1), e.clientX, e.clientY);
  };
  const onContext = (e: Event) => e.preventDefault();
  const onLeave = () => { inWindow = false; };
  const onEnter = () => { inWindow = true; };
  const onBlur = () => { keys.clear(); inWindow = false; pan = null; if (drag) { drag = null; box.style.display = 'none'; } };

  // ------------------------------------------------------------------ keyboard
  function centreOnSelection(): boolean {
    const es = ctx.selection.map(live).filter((e): e is Ent => !!e);
    if (!es.length) return false;
    let x = 0, y = 0;
    for (const e of es) { x += e.x; y += e.y; }
    renderer.centerOn(x / es.length, y / es.length);
    return true;
  }

  function escape(): void {
    if (ctx.placing) { ctx.placing = null; return; }
    if (hud.mode !== 'none') { hud.mode = 'none'; return; }
    if (hud.buildMenu !== null) { hud.setBuildMenu(null); return; }
    ctx.selection = [];
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const tgt = e.target as HTMLElement | null;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA')) {
      if (e.key === 'Escape') tgt.blur();
      return;
    }
    const k = e.key;
    const up = k.length === 1 ? k.toUpperCase() : k;
    if (k === 'F10' || (up === 'P' && !e.ctrlKey && !e.metaKey)) {
      e.preventDefault();
      hud.togglePause();
      return;
    }
    if (hud.menuOpen) {
      if (k === 'Escape') hud.togglePause();
      return;
    }
    if (k.startsWith('Arrow')) { keys.add(k); e.preventDefault(); return; }
    if (e.altKey || e.metaKey) return;

    // control groups (use e.code so Shift/Ctrl + digit still works)
    const dm = /^Digit([1-9])$/.exec(e.code);
    if (dm) {
      const n = Number(dm[1]);
      e.preventDefault();
      if (e.ctrlKey) {
        const ids = [...ownUnits(), ...ownBuildings()].map((x) => x.id);
        if (ids.length) { groups.set(n, ids); audio?.ui('click'); }
      } else {
        const ids = (groups.get(n) ?? []).filter((id) => !!live(id));
        if (ids.length) {
          const now = performance.now();
          if (e.shiftKey) select([...new Set([...ctx.selection, ...ids])]);
          else select(ids);
          if (lastGroup.n === n && now - lastGroup.t < 400) centreOnSelection();
          lastGroup = { n, t: now };
        }
      }
      return;
    }
    if (e.ctrlKey) return;

    if (k === 'Escape') { escape(); return; }
    if (k === 'Delete') { if (hud.hotkey('DELETE', false)) e.preventDefault(); return; }
    if (k === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (ctx.lastEvent) renderer.centerOn(ctx.lastEvent.x, ctx.lastEvent.y);
      else centreOnSelection();
      return;
    }
    if (k === '.') { hud.nextIdle('villager'); return; }
    if (k === ',') { hud.nextIdle('military'); return; }
    if (k === '+' || k === '=') { zoomAt(1.12, viewW() / 2, viewH() / 2); return; }
    if (k === '-' || k === '_') { zoomAt(1 / 1.12, viewW() / 2, viewH() / 2); return; }
    if (k === '[' || k === ']') {
      if (debug) {
        const cur = ctx.timeScale > 0 ? ctx.timeScale : 1;
        ctx.timeScale = Math.min(32, Math.max(0.25, k === ']' ? cur * 2 : cur / 2));
      }
      return;
    }
    if (/^[A-Z]$/.test(up)) {
      if (e.repeat && 'WASD'.includes(up) && !ctx.selection.length) return;
      // command grid first (B/V build pages, option letters, A/S)
      if (ctx.selection.length && hud.hotkey(up, e.shiftKey)) { e.preventDefault(); return; }
      if (up === 'H') {
        const th = sim().buildings.find((b) => b.owner === ctx.me && !b.dead && b.type === 'town');
        if (th) { select([th.id]); renderer.centerOn(th.x, th.y); }
        return;
      }
      if (up === 'M') { hud.toggleMute(); return; }
      if (!ctx.selection.length && 'WASD'.includes(up)) keys.add(up);
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.key);
    if (e.key.length === 1) keys.delete(e.key.toUpperCase());
  };

  canvas.addEventListener('mousedown', onMouseDown);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  document.documentElement.addEventListener('mouseleave', onLeave);
  document.documentElement.addEventListener('mouseenter', onEnter);

  // ------------------------------------------------------------------ per-frame
  function update(dtMs: number): void {
    // prune dead / removed ids
    const sel = ctx.selection;
    let dirty = false;
    for (let i = 0; i < sel.length; i++) if (!live(sel[i])) { dirty = true; break; }
    if (dirty) ctx.selection = sel.filter((id) => !!live(id));
    for (const [n, ids] of groups) {
      if (ids.some((id) => !live(id))) {
        const keep = ids.filter((id) => !!live(id));
        if (keep.length) groups.set(n, keep); else groups.delete(n);
      }
    }
    if (ctx.markers.length) {
      const now = performance.now();
      if (ctx.markers[0].until < now) ctx.markers = ctx.markers.filter((m) => m.until >= now);
    }

    if (!hud.menuOpen) {
      // camera scroll
      let dx = 0, dy = 0;
      if (keys.has('ArrowLeft')) dx -= 1;
      if (keys.has('ArrowRight')) dx += 1;
      if (keys.has('ArrowUp')) dy -= 1;
      if (keys.has('ArrowDown')) dy += 1;
      if (!ctx.selection.length) {
        if (keys.has('A')) dx -= 1;
        if (keys.has('D')) dx += 1;
        if (keys.has('W')) dy -= 1;
        if (keys.has('S')) dy += 1;
      } else if (keys.size) {
        keys.delete('W'); keys.delete('A'); keys.delete('S'); keys.delete('D');
      }
      if (ctx.settings.edgeScroll && inWindow && !pan && !drag?.boxing && document.hasFocus()) {
        const w = window.innerWidth, hgt = window.innerHeight;
        if (mx <= EDGE_PX) dx -= 1; else if (mx >= w - EDGE_PX) dx += 1;
        if (my <= EDGE_PX) dy -= 1; else if (my >= hgt - EDGE_PX) dy += 1;
      }
      if (dx || dy) {
        const cam = renderer.camera;
        const len = Math.hypot(dx, dy) || 1;
        const v = (ctx.settings.scrollSpeed / (cam.zoom || 1)) * (Math.min(dtMs, 100) / 1000);
        cam.x += (dx / len) * v;
        cam.y += (dy / len) * v;
        clampCamera();
      }
      updatePlacing();
    }

    const c = hud.menuOpen ? '' : ctx.placing ? 'cell' : hud.mode === 'attackMove' ? 'crosshair' : pan ? 'grabbing' : '';
    if (c !== cursor) { cursor = c; canvas.style.cursor = c; }
  }

  return {
    update,
    destroy() {
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.documentElement.removeEventListener('mouseleave', onLeave);
      document.documentElement.removeEventListener('mouseenter', onEnter);
      box.remove();
      canvas.style.cursor = '';
    },
  };
}
