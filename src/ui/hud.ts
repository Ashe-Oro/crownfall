// OWNER: ui
// In-game HUD: top bar, minimap, selection panel, command grid, toasts, pause + end overlays. Pure DOM.
import '../styles/base.css';
import '../styles/hud.css';
import { AGE_NAMES, BUILDINGS, CIVS, MARKET, TECHS, UNITS, buildingName, unitName } from '../data/defs';
import type { AudioApi, GameCtx, RendererApi } from '../game';
import { RES, type CivId, type Command, type Cost, type Ent, type ProductionOption, type Res, type SimEvent } from '../sim/types';
import { clear, ensureSvgDefs, fmtTime, h, setText } from './dom';
import { RESOURCE_NAMES, buildingIcon, entIcon, glyphIcon, resIcon, svgGlyph, techIcon, unitIcon } from './icons';
import { createMinimap } from './minimap';
import { buildHowTo, buildSettings, titledSheet } from './panels';
import { saveSettings } from './settings';

export interface Hud {
  update(dtMs: number): void;
  destroy(): void;
  /** true if the viewport point is over HUD chrome (so world clicks are ignored) */
  isOverUi(x: number, y: number): boolean;
  /** called by the controller */
  setBuildMenu(page: 0 | 1 | null): void;
  toast(msg: string): void;
  el: HTMLElement;
  // ---- additions used by the controller ----
  /** Villager build page currently shown in the command grid (null = closed). */
  readonly buildMenu: 0 | 1 | null;
  /** Pending click mode. The controller reads it (attack-move on next left-click) and resets it. */
  mode: 'none' | 'attackMove';
  /** True while the pause menu or the end screen is up (controller ignores world input). */
  readonly menuOpen: boolean;
  /** Press a command-grid hotkey ('Q', 'B', 'DELETE'…). Returns true when a button consumed it. */
  hotkey(key: string, shift: boolean): boolean;
  togglePause(): void;
  toggleMute(): void;
  /** Select + centre the next idle villager / idle soldier. */
  nextIdle(kind: 'villager' | 'military'): void;
}

export interface HudOpts {
  audio?: AudioApi;
  onQuit(): void;
  onRematch(): void;
}

interface Btn {
  key: string;
  slot: number;
  icon: () => HTMLElement;
  hotkey: string; // matching key ('' = none)
  hotLabel?: string;
  name: string;
  desc: string;
  cost?: Cost;
  time?: number;
  enabled: boolean;
  affordable: boolean;
  reason?: string;
  active?: boolean;
  act: (shift: boolean) => void;
}

const RES_LABEL: Record<Res, string> = { food: 'Food', wood: 'Wood', gold: 'Gold', stone: 'Stone' };
const SLOTS = 15;

export function createHud(root: HTMLElement, ctx: GameCtx, renderer: RendererApi, opts: HudOpts): Hud {
  ensureSvgDefs();
  const audio = opts.audio;
  const sim = () => ctx.sim;
  const me = () => sim().players[ctx.me];
  const myCiv = (): CivId => me()?.civ ?? 'britons';
  const civOf = (owner: number): CivId => sim().players[owner]?.civ ?? myCiv();

  const el = h('div', 'mf mf-hud');
  root.appendChild(el);
  let destroyed = false;
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => { timers.delete(id); if (!destroyed) fn(); }, ms);
    timers.add(id);
  };

  // ------------------------------------------------------------------ top bar
  const top = h('div', 'mf-top');
  const resEls = {} as Record<Res, { chip: HTMLElement; val: HTMLElement; last: number }>;
  const topLeft = h('div', 'mf-top-left');
  for (const r of RES) {
    const val = h('span', 'mf-chip-val', '0');
    const chip = h('div', 'mf-chip', resIcon(r), val);
    chip.title = RES_LABEL[r];
    resEls[r] = { chip, val, last: -1 };
    topLeft.append(chip);
  }
  const popVal = h('span', 'mf-chip-val', '0/0');
  const popChip = h('div', 'mf-chip mf-chip-pop', svgGlyph('idle'), popVal);
  popChip.title = 'Population / housing';
  topLeft.append(popChip);

  const ageName = h('span', 'mf-age-name', '');
  const ageFill = h('div', 'mf-bar-fill');
  const ageBar = h('div', 'mf-bar mf-age-bar', ageFill);
  const ageNext = h('span', 'mf-age-next', '');
  const topMid = h('div', 'mf-top-mid', ageName, ageBar, ageNext);

  const speedEl = h('span', 'mf-speed', '');
  const clockEl = h('span', 'mf-clock', '0:00');
  const idleCount = h('span', 'mf-idle-n', '0');
  const idleBtn = h('button', 'mf-tbtn mf-idle', svgGlyph('idle'), idleCount);
  idleBtn.type = 'button';
  idleBtn.title = 'Idle villagers ( . )';
  const muteBtn = h('button', 'mf-tbtn');
  muteBtn.type = 'button';
  muteBtn.title = 'Mute (M)';
  const menuBtn = h('button', 'mf-tbtn', svgGlyph('menu'), h('span', null, 'Menu'));
  menuBtn.type = 'button';
  menuBtn.title = 'Menu (P / F10)';
  const topRight = h('div', 'mf-top-right', speedEl, clockEl, idleBtn, muteBtn, menuBtn);
  top.append(topLeft, topMid, topRight);

  // ------------------------------------------------------------------ bottom panels
  const minimap = createMinimap(ctx, renderer, () => audio?.ui('command'));
  const miniPanel = h('div', 'mf-panel mf-mini', minimap.el);
  const selPanel = h('div', 'mf-panel mf-sel');
  const grid = h('div', 'mf-grid');
  const cmdPanel = h('div', 'mf-panel mf-cmd', grid);
  const tip = h('div', 'mf-panel mf-tip');
  tip.hidden = true;

  // ------------------------------------------------------------------ floating bits
  const toasts = h('div', 'mf-toasts');
  const wonderEl = h('div', 'mf-wonder');
  const fpsEl = h('div', 'mf-fps');
  fpsEl.hidden = true;
  const goalEl = h('div', 'mf-goal');
  goalEl.hidden = true;
  const modeHint = h('div', 'mf-modehint');
  modeHint.hidden = true;
  const overlay = h('div', 'mf-overlay');
  overlay.hidden = true;

  el.append(top, wonderEl, toasts, goalEl, modeHint, miniPanel, selPanel, cmdPanel, tip, fpsEl, overlay);

  // ------------------------------------------------------------------ state
  let buildMenu: 0 | 1 | null = null;
  let mode: 'none' | 'attackMove' = 'none';
  let paused = false;
  let ended = false;
  let prevScale = 1;
  let gridDirty = true;
  let gridLayout = '';
  let gridSig = '';
  let buttons: Btn[] = [];
  let tipKey: string | null = null;
  let selSig = '\u0000';
  let lastIdle: Record<string, number> = { villager: 0, military: 0 };
  let lastAttackToast = -1e9;
  let lastAttackPing = -1e9;
  const seen = new WeakSet<object>();

  // ------------------------------------------------------------------ helpers
  const ownSel = (): Ent[] => {
    const out: Ent[] = [];
    const s = sim();
    for (const id of ctx.selection) {
      const e = s.get(id);
      if (e && !e.dead && e.owner === ctx.me) out.push(e);
    }
    return out;
  };
  const isVillager = (e: Ent) => e.cls === 'unit' && !!UNITS[e.type]?.tags.includes('villager');
  const entName = (e: Ent): string =>
    e.cls === 'unit' ? unitName(e.type, civOf(e.owner)) : e.cls === 'building' ? buildingName(e.type, civOf(e.owner)) : RESOURCE_NAMES[e.type] ?? e.type;

  function toast(msg: string, kind: 'info' | 'warn' | 'good' | 'alarm' = 'info', at?: { x: number; y: number }): void {
    // v0.4.0: merge with ANY live toast of the same text (shown as "×N"), refresh its timer, cap the stack at 3
    for (const k of Array.from(toasts.children) as HTMLElement[]) {
      if (k.dataset.msg !== msg || k.classList.contains('is-out')) continue;
      const n = Number(k.dataset.n || '1') + 1;
      k.dataset.n = String(n);
      k.textContent = `${msg} ×${n}`;
      k.classList.remove('is-bump');
      void k.offsetWidth;
      k.classList.add('is-bump');
      const gen = String(Number(k.dataset.gen || '0') + 1);
      k.dataset.gen = gen;
      const life = k.classList.contains('mf-toast-alarm') ? 8000 : 4200;
      later(() => { if (k.dataset.gen === gen) k.classList.add('is-out'); }, life);
      later(() => { if (k.dataset.gen === gen) k.remove(); }, life + 600);
      toasts.append(k); // newest at the bottom
      return;
    }
    const t = h('div', 'mf-toast mf-toast-' + kind, msg);
    t.dataset.msg = msg;
    if (at) {
      t.classList.add('is-link');
      t.title = 'Click (or press Space) to look';
      t.addEventListener('pointerdown', (e) => { e.stopPropagation(); renderer.centerOn(at.x, at.y); });
    }
    toasts.append(t);
    // v0.5.0: evict the oldest non-alarm toast first; alarms stay pinned for 8 s
    while (toasts.children.length > 3) {
      const kids = Array.from(toasts.children) as HTMLElement[];
      (kids.find((k) => !k.classList.contains('mf-toast-alarm')) ?? kids[0]).remove();
    }
    t.dataset.gen = '0';
    const life = kind === 'alarm' ? 8000 : 4200;
    later(() => { if (t.dataset.gen === '0') t.classList.add('is-out'); }, life);
    later(() => { if (t.dataset.gen === '0') t.remove(); }, life + 600);
  }

  function flashRes(r: Res): void {
    const c = resEls[r].chip;
    c.classList.remove('is-short');
    void c.offsetWidth;
    c.classList.add('is-short');
  }

  function missing(cost: Cost): Res[] {
    const p = me();
    const out: Res[] = [];
    if (!p) return out;
    for (const r of RES) if ((cost[r] ?? 0) > p.res[r]) out.push(r);
    return out;
  }

  function cmd(c: Command): void {
    sim().cmd(ctx.me, c);
  }

  // ------------------------------------------------------------------ command grid model
  function optionBtn(o: ProductionOption, slot: number, act: (shift: boolean) => void): Btn {
    const civ = myCiv();
    return {
      key: o.kind + ':' + o.id,
      slot,
      icon: () => (o.kind === 'unit' ? unitIcon(o.id, civ) : o.kind === 'tech' ? techIcon(o.id) : buildingIcon(o.id, civ)),
      hotkey: (o.hotkey || '').toUpperCase(),
      name: o.name,
      desc: o.desc,
      cost: o.cost,
      time: o.time,
      enabled: o.enabled,
      affordable: o.affordable,
      reason: o.reason,
      active: o.kind === 'building' && ctx.placing?.type === o.id,
      act,
    };
  }

  function pickProducer(first: Ent, own: Ent[]): Ent {
    let best = first;
    for (const e of own) {
      if (e.cls === 'building' && e.type === first.type && e.progress >= 1 && e.queue.length < best.queue.length) best = e;
    }
    return best;
  }

  function computeButtons(): Btn[] {
    const own = ownSel();
    const out: Btn[] = [];
    const units = own.filter((e) => e.cls === 'unit');
    const hasVill = units.some(isVillager);
    if (buildMenu !== null && !hasVill) buildMenu = null;
    if (ctx.placing && !hasVill) ctx.placing = null;
    if (mode === 'attackMove' && !units.length) mode = 'none';
    if (!own.length) return out;

    const ids = () => ownSel().filter((e) => e.cls === 'unit').map((e) => e.id);
    const del: Btn = {
      key: 'delete', slot: SLOTS - 1, icon: () => glyphIcon('del', undefined, 'red'), hotkey: 'DELETE', hotLabel: 'Del',
      name: own[0].cls === 'building' && own[0].progress < 1 ? 'Cancel construction' : 'Destroy', desc: 'Remove the selection for good.',
      enabled: true, affordable: true,
      act: () => { cmd({ c: 'delete', ids: ownSel().map((e) => e.id) }); },
    };
    const stop: Btn = {
      key: 'stop', slot: 0, icon: () => glyphIcon('stop', undefined, 'stone'), hotkey: 'S', name: 'Stop', desc: 'Drop every order and stand still.',
      enabled: true, affordable: true, act: () => { cmd({ c: 'stop', ids: ids() }); audio?.ui('command'); },
    };

    if (units.length) {
      if (hasVill && buildMenu !== null) {
        let list: ProductionOption[] = [];
        try { list = sim().buildOptions(ctx.me); } catch { list = []; }
        let slot = 0;
        for (const o of list) {
          if ((BUILDINGS[o.id]?.page ?? 0) !== buildMenu || slot >= SLOTS - 2) continue;
          out.push(optionBtn(o, slot++, () => {
            const miss = missing(o.cost);
            if (miss.length) {
              miss.forEach(flashRes);
              toast('Not enough ' + miss.join(' or '), 'warn');
              audio?.ui('error');
              return;
            }
            mode = 'none';
            ctx.placing = { type: o.id, cx: 0, cy: 0, ok: false };
            gridDirty = true;
          }));
        }
        const other: 0 | 1 = buildMenu === 0 ? 1 : 0;
        out.push({
          key: 'page' + other, slot: SLOTS - 2,
          icon: () => (other === 0 ? glyphIcon('hammer', 'hammer', 'wood') : glyphIcon('tower', 'sword', 'red')),
          hotkey: other === 0 ? 'B' : 'V', name: other === 0 ? 'Economy buildings' : 'Military buildings', desc: 'Switch to the other build page.',
          enabled: true, affordable: true, act: () => setBuildMenu(other),
        });
        out.push({
          key: 'back', slot: SLOTS - 1, icon: () => glyphIcon('back', undefined, 'stone'), hotkey: '', hotLabel: 'Esc', name: 'Back', desc: 'Close the build menu.',
          enabled: true, affordable: true, act: () => { ctx.placing = null; setBuildMenu(null); },
        });
        return out;
      }
      let slot = 0;
      if (hasVill) {
        out.push({
          key: 'page0', slot: slot++, icon: () => glyphIcon('hammer', 'hammer', 'wood'), hotkey: 'B', name: 'Build — economy', desc: 'Houses, drop-off camps, fields, market, forge…',
          enabled: true, affordable: true, act: () => setBuildMenu(0),
        });
        out.push({
          key: 'page1', slot: slot++, icon: () => glyphIcon('tower', 'sword', 'red'), hotkey: 'V', name: 'Build — military', desc: 'Barracks, archery, stables, towers, the keep…',
          enabled: true, affordable: true, act: () => setBuildMenu(1),
        });
        slot = 5;
      }
      if (units.some((e) => !isVillager(e))) {
        out.push({
          key: 'amove', slot: slot++, icon: () => glyphIcon('swords', undefined, 'red'), hotkey: 'A', name: 'Attack-move', desc: 'Then left-click: march there, fighting anything met on the way.',
          enabled: true, affordable: true, active: mode === 'attackMove',
          act: () => { mode = mode === 'attackMove' ? 'none' : 'attackMove'; ctx.placing = null; gridDirty = true; },
        });
      }
      stop.slot = slot++;
      out.push(stop, del);
      return out;
    }

    // ---- own building(s)
    const first = own[0];
    if (first.cls !== 'building') return out;
    if (first.progress < 1) { out.push(del); return out; }
    let list: ProductionOption[] = [];
    try { list = sim().options(first.id); } catch { list = []; }
    let slot = 0;
    for (const o of list) {
      if (slot >= SLOTS - 1) break;
      out.push(optionBtn(o, slot++, (shift) => {
        const n = shift && o.kind === 'unit' ? 5 : 1;
        for (let i = 0; i < n; i++) {
          const b = pickProducer(first, ownSel());
          if (o.kind === 'unit') cmd({ c: 'train', building: b.id, unit: o.id });
          else cmd({ c: 'research', building: b.id, tech: o.id });
        }
        audio?.ui('click');
      }));
    }
    if (first.type === 'market') {
      slot = Math.max(slot, slot > 0 ? Math.ceil(slot / 5) * 5 : 0);
      const tradeRes: Res[] = ['food', 'wood', 'stone'];
      const p = me();
      for (const buy of [true, false]) {
        for (const r of tradeRes) {
          if (slot >= SLOTS - 1) break;
          const can = !p ? false : buy ? p.res.gold >= MARKET.buyCosts : p.res[r] >= MARKET.lot;
          out.push({
            key: (buy ? 'buy:' : 'sell:') + r, slot: slot++,
            icon: () => {
              const ic = h('div', 'mf-icon mf-icon-trade ' + (buy ? 'mf-tone-green' : 'mf-tone-gold'), resIcon(r), svgGlyph(buy ? 'buy' : 'sell'));
              return ic;
            },
            hotkey: '', name: `${buy ? 'Buy' : 'Sell'} ${MARKET.lot} ${r}`,
            desc: buy ? `Pay ${MARKET.buyCosts} gold for ${MARKET.lot} ${r}.` : `Trade ${MARKET.lot} ${r} for ${MARKET.sellGets} gold.`,
            cost: buy ? { gold: MARKET.buyCosts } : ({ [r]: MARKET.lot } as Cost),
            enabled: true, affordable: can,
            act: () => { cmd({ c: 'trade', owner: ctx.me, res: r, buy }); audio?.ui('click'); },
          });
        }
        slot = Math.ceil(slot / 5) * 5;
      }
    }
    out.push(del);
    return out;
  }

  function press(b: Btn, shift: boolean): void {
    if (!b.enabled) {
      toast(b.reason || 'Not available yet', 'warn');
      audio?.ui('error');
      return;
    }
    audio?.ui('click');
    b.act(shift);
    gridDirty = true;
  }

  function renderGrid(): void {
    clear(grid);
    grid.classList.toggle('is-empty', !buttons.length);
    if (!buttons.length) {
      grid.append(h('div', 'mf-grid-hint', 'Select a villager or building.', h('br'), h('span', 'mf-key', 'H'), ' town hall', h('br'), h('span', 'mf-key', '.'), ' idle villager  ', h('span', 'mf-key', ','), ' idle soldier'));
      return;
    }
    const bySlot: (Btn | undefined)[] = new Array(SLOTS).fill(undefined);
    // v0.5.0: only as many rows as the buttons need; the corner controls (Del / Back / page) move up with them
    let rows = 1;
    for (const b of buttons) if (b.slot >= 0 && b.slot < SLOTS - 2) rows = Math.max(rows, Math.floor(b.slot / 5) + 1);
    const n = () => rows * 5;
    const corner = (b: Btn) => b.slot >= SLOTS - 2 && b.slot < SLOTS;
    for (;;) {
      const used = new Set(buttons.filter((b) => !corner(b) && b.slot >= 0).map((b) => b.slot));
      if (buttons.filter(corner).every((b) => !used.has(n() - (SLOTS - b.slot))) || rows >= 3) break;
      rows++;
    }
    grid.style.gridTemplateRows = `repeat(${rows}, 46px)`;
    for (const b of buttons) {
      const sl = corner(b) ? n() - (SLOTS - b.slot) : b.slot;
      if (sl >= 0 && sl < n() && !bySlot[sl]) bySlot[sl] = b;
    }
    for (let i = 0; i < n(); i++) {
      const b = bySlot[i];
      if (!b) { grid.append(h('div', 'mf-cslot')); continue; }
      const btn = h('button', 'mf-cbtn');
      btn.type = 'button';
      btn.dataset.key = b.key;
      if (!b.enabled) btn.classList.add('is-disabled');
      else if (!b.affordable) btn.classList.add('is-poor');
      if (b.active) btn.classList.add('is-active');
      btn.append(b.icon());
      const hot = b.hotLabel ?? b.hotkey;
      if (hot) btn.append(h('span', 'mf-hot', hot));
      // v0.4.0: cost on the face of the button (largest two resources), red when short
      if (b.cost && b.enabled) {
        const parts = RES.filter((r) => (b.cost![r] ?? 0) > 0).sort((x, y) => (b.cost![y] ?? 0) - (b.cost![x] ?? 0)).slice(0, 2);
        if (parts.length) {
          const short = missing(b.cost);
          const lab = h('span', 'mf-bcost');
          for (const r of parts) lab.append(h('span', 'mf-bcost-' + r + (short.includes(r) ? ' is-short' : ''), fmtCost(b.cost[r] ?? 0)));
          btn.append(lab);
        }
      }
      grid.append(btn);
    }
    if (tipKey) {
      const b = buttons.find((x) => x.key === tipKey);
      if (b) showTip(b); else hideTip();
    }
  }

  function fmtCost(n: number): string { return n >= 1000 ? (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + 'k' : String(n); }
  function costRow(cost: Cost): HTMLElement {
    const row = h('div', 'mf-cost');
    const p = me();
    for (const r of RES) {
      const n = cost[r];
      if (!n) continue;
      const short = !!p && p.res[r] < n;
      row.append(h('span', 'mf-cost-item' + (short ? ' is-short' : ''), resIcon(r), String(n)));
    }
    return row;
  }

  function showTip(b: Btn): void {
    tipKey = b.key;
    clear(tip);
    const hot = b.hotLabel ?? b.hotkey;
    tip.append(h('div', 'mf-tip-name', b.name, hot ? h('span', 'mf-key mf-tip-key', hot === 'DELETE' ? 'Del' : hot) : null));
    if (b.cost || b.time) {
      const row = b.cost ? costRow(b.cost) : h('div', 'mf-cost');
      if (b.time) row.append(h('span', 'mf-cost-time', Math.round(b.time) + ' s'));
      tip.append(row);
    }
    if (b.desc) tip.append(h('div', 'mf-tip-desc', b.desc));
    if (!b.enabled && b.reason) tip.append(h('div', 'mf-tip-reason', b.reason));
    tip.hidden = false;
  }
  function hideTip(): void {
    tipKey = null;
    tip.hidden = true;
  }

  const btnFromEvent = (e: Event): Btn | undefined => {
    const t = (e.target as Element | null)?.closest?.('.mf-cbtn') as HTMLElement | null;
    return t ? buttons.find((b) => b.key === t.dataset.key) : undefined;
  };
  grid.addEventListener('click', (e) => {
    const b = btnFromEvent(e);
    if (b) press(b, (e as MouseEvent).shiftKey);
  });
  grid.addEventListener('mouseover', (e) => {
    const b = btnFromEvent(e);
    if (b) { if (tipKey !== b.key) showTip(b); } else hideTip();
  });
  grid.addEventListener('mouseleave', hideTip);

  function refreshGrid(): void {
    buttons = computeButtons();
    let sig = (buildMenu ?? 'n') + '/' + mode + '/' + (ctx.placing?.type ?? '');
    for (const b of buttons) sig += `|${b.key}@${b.slot}${b.enabled ? 'e' : 'd'}${b.affordable ? 'a' : 'p'}${b.active ? '*' : ''}${b.reason ?? ''}`;
    if (sig !== gridSig) {
      gridSig = sig;
      // Same buttons in the same slots: update state classes in place so a click in progress is never lost
      // to a DOM rebuild (affordability flips constantly while gathering).
      let layout = (buildMenu ?? 'n') + '/' + mode;
      for (const b of buttons) layout += `|${b.key}@${b.slot}`;
      if (layout === gridLayout) {
        for (const el of grid.querySelectorAll<HTMLElement>('.mf-cbtn')) {
          const b = buttons.find((x) => x.key === el.dataset.key);
          if (!b) continue;
          el.classList.toggle('is-disabled', !b.enabled);
          el.classList.toggle('is-poor', b.enabled && !b.affordable);
          el.classList.toggle('is-active', !!b.active);
        }
        if (tipKey) { const b = buttons.find((x) => x.key === tipKey); if (b) showTip(b); }
      } else {
        gridLayout = layout;
        renderGrid();
      }
    }
    const hint = ctx.placing
      ? `Placing ${buildingName(ctx.placing.type, myCiv())} — left-click to build (Shift for more), right-click or Esc to cancel`
      : mode === 'attackMove' ? 'Attack-move — left-click the destination, Esc to cancel' : '';
    if (hint) setText(modeHint, hint);
    modeHint.hidden = !hint;
  }

  function setBuildMenu(page: 0 | 1 | null): void {
    if (buildMenu === page) return;
    buildMenu = page;
    gridDirty = true;
  }

  // ------------------------------------------------------------------ selection panel
  interface SingleRefs {
    id: number;
    hpFill: HTMLElement; hpText: HTMLElement; stats: HTMLElement; extra: HTMLElement; queue: HTMLElement;
    prog: HTMLElement; progFill: HTMLElement; statSig: string; queueSig: string; qFill: HTMLElement | null;
  }
  let single: SingleRefs | null = null;
  let multi: Map<number, HTMLElement> | null = null;

  function hpClass(f: number): string {
    return f > 0.6 ? 'mf-bar-fill' : f > 0.3 ? 'mf-bar-fill is-mid' : 'mf-bar-fill is-low';
  }

  function stat(glyph: string, label: string, value: string): HTMLElement {
    const s = h('span', 'mf-stat', svgGlyph(glyph), h('b', null, value));
    s.title = label;
    return s;
  }

  function rebuildSelection(): void {
    clear(selPanel);
    single = null;
    multi = null;
    const s = sim();
    const ents = ctx.selection.map((id) => s.get(id)).filter((e): e is Ent => !!e);
    selPanel.classList.toggle('is-empty', ents.length === 0);
    if (!ents.length) return;
    if (ents.length === 1) {
      const e = ents[0];
      const civ = civOf(e.owner);
      const icon = entIcon(e.cls, e.type, civ, e.variant);
      icon.classList.add('mf-sel-icon');
      const hpFill = h('div', 'mf-bar-fill');
      const hpText = h('span', 'mf-hp-text', '');
      const owner = s.players[e.owner];
      const sub = e.cls === 'resource' ? 'The wild' : owner ? `${CIVS[owner.civ]?.name ?? ''}${e.owner === ctx.me ? '' : ' — rival'}` : 'The wild';
      const subEl = h('div', 'mf-sel-sub', sub);
      if (owner && e.cls !== 'resource') subEl.style.setProperty('--team', `hsl(${owner.hue} 70% 45%)`);
      if (owner && e.cls !== 'resource') subEl.classList.add('has-team');
      const stats = h('div', 'mf-stats');
      const extra = h('div', 'mf-sel-extra');
      const progFill = h('div', 'mf-bar-fill is-build');
      const prog = h('div', 'mf-bar mf-sel-prog', progFill);
      prog.hidden = true;
      const queue = h('div', 'mf-queue');
      queue.addEventListener('click', (ev) => {
        const t = (ev.target as Element).closest('.mf-q') as HTMLElement | null;
        if (!t || e.owner !== ctx.me) return;
        cmd({ c: 'cancelQueue', building: e.id, index: Number(t.dataset.i) });
        audio?.ui('click');
      });
      const left = h('div', 'mf-sel-left', icon, e.cls === 'resource' ? null : h('div', 'mf-bar mf-hp', hpFill), e.cls === 'resource' ? null : hpText);
      const right = h('div', 'mf-sel-right', h('div', 'mf-sel-name', entName(e)), subEl, stats, extra, prog, queue);
      selPanel.append(h('div', 'mf-single', left, right));
      single = { id: e.id, hpFill, hpText, stats, extra, queue, prog, progFill, statSig: '', queueSig: '\u0000', qFill: null };
      return;
    }
    // multi
    const counts = new Map<string, number>();
    for (const e of ents) counts.set(entName(e), (counts.get(entName(e)) ?? 0) + 1);
    const summary = [...counts].map(([n, c]) => `${c} ${n}`).join(' · ');
    const head = h('div', 'mf-multi-head', h('b', null, `${ents.length} selected`), h('span', null, summary));
    const cells = h('div', 'mf-multi-grid');
    if (ents.length > 26) cells.classList.add('is-dense');
    multi = new Map();
    const cap = ents.length > 26 ? 51 : 26;
    ents.slice(0, cap).forEach((e) => {
      const ic = entIcon(e.cls, e.type, civOf(e.owner), e.variant);
      const fill = h('div', 'mf-bar-fill');
      const cell = h('button', 'mf-mcell', ic, h('div', 'mf-bar mf-mhp', fill));
      cell.type = 'button';
      cell.title = entName(e);
      cell.dataset.id = String(e.id);
      cells.append(cell);
      multi!.set(e.id, fill);
    });
    if (ents.length > cap) cells.append(h('div', 'mf-mmore', '+' + (ents.length - cap)));
    cells.addEventListener('click', (ev) => {
      const t = (ev.target as Element).closest('.mf-mcell') as HTMLElement | null;
      if (!t) return;
      const id = Number(t.dataset.id);
      ctx.selection = (ev as MouseEvent).shiftKey ? ctx.selection.filter((x) => x !== id) : [id];
      audio?.ui('select');
    });
    selPanel.append(head, cells);
  }

  function updateSelection(): void {
    const s = sim();
    if (single) {
      const e = s.get(single.id);
      if (!e) return;
      const f = e.maxHp > 0 ? Math.max(0, Math.min(1, e.hp / e.maxHp)) : 0;
      single.hpFill.style.width = (f * 100).toFixed(1) + '%';
      const cls = hpClass(f);
      if (single.hpFill.className !== cls) single.hpFill.className = cls;
      setText(single.hpText, `${Math.max(0, Math.ceil(e.hp))} / ${Math.round(e.maxHp)}`);

      // stats
      let atk = 0, range = 0, am = 0, ap = 0, show = false;
      if (e.cls === 'unit') {
        try {
          const st = s.unitStats(e.owner, e.type);
          atk = st.atk; range = st.range; am = st.armor[0]; ap = st.armor[1]; show = true;
        } catch {
          const d = UNITS[e.type];
          if (d) { atk = d.atk; range = d.range; am = d.armor[0]; ap = d.armor[1]; show = true; }
        }
      } else if (e.cls === 'building') {
        const d = BUILDINGS[e.type];
        if (d) { atk = d.atk ?? 0; range = d.range ?? 0; am = d.armor[0]; ap = d.armor[1]; show = true; }
      }
      const statSig = show ? `${atk}|${range}|${am}|${ap}` : '';
      if (statSig !== single.statSig) {
        single.statSig = statSig;
        clear(single.stats);
        if (show) {
          const heals = e.cls === 'unit' && UNITS[e.type]?.heal;
          if (atk > 0) single.stats.append(stat('swords', 'Attack', String(Math.round(atk * 10) / 10)));
          single.stats.append(stat('shield', 'Armour: melee / pierce', `${am}/${ap}`));
          if (range > 0) single.stats.append(stat('arrow', heals ? 'Healing range' : 'Range', String(Math.round(range * 10) / 10)));
        }
      }

      // extra line + progress
      let extra = '';
      let prog = -1;
      if (e.cls === 'resource') {
        extra = `${e.resType ? RES_LABEL[e.resType] : 'Resource'}: ${Math.max(0, Math.ceil(e.amount))} left`;
      } else if (e.cls === 'unit') {
        if (e.carryRes && e.carryN > 0) extra = `Carrying ${Math.floor(e.carryN)} ${e.carryRes}`;
        else if (e.owner === ctx.me && isVillager(e) && !e.order) extra = 'Idle';
      } else if (e.cls === 'building') {
        if (e.progress < 1) {
          prog = e.progress;
          extra = `Under construction — ${Math.floor(e.progress * 100)}%`;
        } else if (e.type === 'wonder') {
          const left = s.players[e.owner]?.wonderLeft ?? -1;
          if (left >= 0) extra = `Stands ${fmtTime(left)} more to win`;
        } else if (e.owner === ctx.me && e.queue.length) {
          const q = e.queue[0];
          const nm = q.kind === 'unit' ? unitName(q.id, myCiv()) : TECHS[q.id]?.name ?? q.id;
          extra = `${q.kind === 'unit' ? 'Training' : 'Researching'} ${nm} — ${Math.floor((q.total > 0 ? q.t / q.total : 0) * 100)}%`;
        } else if (e.owner === ctx.me && buttons.some((b) => b.key.startsWith('unit:'))) {
          extra = 'Right-click the ground to set the rally point';
        }
      }
      setText(single.extra, extra);
      single.prog.hidden = prog < 0;
      if (prog >= 0) single.progFill.style.width = (prog * 100).toFixed(1) + '%';

      // queue
      if (e.cls === 'building' && e.owner === ctx.me) {
        const qs = e.queue.map((q) => q.kind + q.id).join(',');
        if (qs !== single.queueSig) {
          single.queueSig = qs;
          clear(single.queue);
          single.qFill = null;
          e.queue.slice(0, 9).forEach((q, i) => {
            const ic = q.kind === 'unit' ? unitIcon(q.id, myCiv()) : techIcon(q.id);
            const cell = h('button', 'mf-q' + (i === 0 ? ' is-first' : ''), ic);
            cell.type = 'button';
            cell.dataset.i = String(i);
            cell.title = 'Click to cancel';
            if (i === 0) {
              single!.qFill = h('div', 'mf-bar-fill is-build');
              cell.append(h('div', 'mf-bar mf-qbar', single!.qFill));
            }
            single!.queue.append(cell);
          });
          if (e.queue.length > 9) single.queue.append(h('span', 'mf-mmore', '+' + (e.queue.length - 9)));
        }
        const q0 = e.queue[0];
        if (q0 && single.qFill) single.qFill.style.width = ((q0.total > 0 ? Math.min(1, q0.t / q0.total) : 0) * 100).toFixed(1) + '%';
      }
    } else if (multi) {
      for (const [id, fill] of multi) {
        const e = s.get(id);
        if (!e) continue;
        const f = e.maxHp > 0 ? Math.max(0, Math.min(1, e.hp / e.maxHp)) : 0;
        const w = (f * 100).toFixed(0) + '%';
        if (fill.style.width !== w) fill.style.width = w;
        const cls = hpClass(f);
        if (fill.className !== cls) fill.className = cls;
      }
    }
  }

  // ------------------------------------------------------------------ top bar updates
  let muteSig = '';
  // v0.2.0: a single "next step" line for the opening minutes (critic: the first 3 minutes felt aimless)
  function updateGoal(): void {
    const s = sim(), p = me();
    let g = '';
    if (p && p.kind === 'human' && s.time < 900 && s.winner < 0) {
      let vills = 0, idle = 0, houseUp = false, barracks = false, mil = 0;
      for (const u of s.units) {
        if (u.owner !== ctx.me || u.dead) continue;
        if (isVillager(u)) { vills++; if (!u.order) idle++; } else if (!UNITS[u.type]?.tags.includes('scout')) mil++;
      }
      for (const b of s.buildings) {
        if (b.owner !== ctx.me || b.dead) continue;
        if (b.type === 'house' && b.progress < 1) houseUp = true;
        if (b.type === 'barracks') barracks = true;
      }
      const nowP = performance.now();
      if (ctx.pings.some((pg) => pg.kind === 'attack' && pg.until > nowP)) g = 'You are under attack: select soldiers and right-click the raiders (Space to look)';
      else if (idle >= 2) g = `${idle} villagers are idle: select them and right-click a tree, mine or berry bush`;
      else if (p.pop >= p.popCap - 1 && !houseUp) g = 'Population is capped: select a villager and build a House';
      else if (vills < 10) g = `Select the Town Hall (H) and keep training villagers (${vills}/10)`;
      else if (p.age === 1 && vills < 16) g = `Spread villagers over food and wood, then keep training (${vills}/16)`;
      else if (p.age === 1) g = `Advance to the ${AGE_NAMES[2] ?? 'next age'} at the Town Hall`;
      else if (!barracks) g = 'Build a Barracks so you can raise an army';
      else if (mil < 8) g = `Train soldiers and set a rally point; the rival will attack soon (${mil}/8)`;
    }
    setText(goalEl, g ? 'Next: ' + g : '');
    goalEl.hidden = !g;
  }

  function updateTop(): void {
    const p = me();
    if (!p) return;
    updateGoal();
    for (const r of RES) {
      const v = Math.floor(p.res[r]);
      const ref = resEls[r];
      if (ref.last !== v) { ref.last = v; ref.val.textContent = String(v); }
    }
    setText(popVal, `${p.pop}/${p.popCap}`);
    popChip.classList.toggle('is-capped', p.pop >= p.popCap);
    setText(ageName, AGE_NAMES[p.age] ?? '');
    let ageQ: { t: number; total: number; id: string } | null = null;
    for (const b of sim().buildings) {
      if (b.owner !== ctx.me || b.dead) continue;
      for (const q of b.queue) if (q.kind === 'tech' && TECHS[q.id]?.setsAge) { ageQ = q; break; }
      if (ageQ) break;
    }
    ageBar.hidden = !ageQ;
    ageNext.hidden = !ageQ;
    if (ageQ) {
      // only the front of a queue advances, but show whatever progress it has
      ageFill.style.width = ((ageQ.total > 0 ? Math.min(1, ageQ.t / ageQ.total) : 0) * 100).toFixed(1) + '%';
      setText(ageNext, '→ ' + (AGE_NAMES[TECHS[ageQ.id].setsAge!] ?? ''));
    }
    setText(clockEl, fmtTime(sim().time));
    const ts = ctx.timeScale;
    const sp = ts !== 1 && ts !== 0 ? '×' + (Math.round(ts * 100) / 100) : '';
    setText(speedEl, sp);
    speedEl.hidden = !sp;
    let idle = 0;
    for (const u of sim().units) if (u.owner === ctx.me && !u.dead && !u.order && isVillager(u)) idle++;
    setText(idleCount, String(idle));
    idleBtn.classList.toggle('has-idle', idle > 0);
    const ms = ctx.settings.muted ? 'mute' : 'sound';
    if (ms !== muteSig) {
      muteSig = ms;
      clear(muteBtn);
      muteBtn.append(svgGlyph(ms));
      muteBtn.classList.toggle('is-off', ctx.settings.muted);
    }
    fpsEl.hidden = !ctx.settings.showFps;

    // wonder banner
    let wsig = '';
    const rows: [string, boolean][] = [];
    for (const pl of sim().players) {
      if (pl.wonderLeft >= 0) {
        const mine = pl.id === ctx.me;
        rows.push([`${mine ? 'Your' : 'The rival'} ${buildingName('wonder', pl.civ)} stands — ${fmtTime(pl.wonderLeft)}`, mine]);
      }
    }
    wsig = rows.map((r) => r[0]).join('|');
    if (wonderEl.dataset.sig !== wsig) {
      wonderEl.dataset.sig = wsig;
      clear(wonderEl);
      for (const [txt, mine] of rows) wonderEl.append(h('div', 'mf-wonder-row ' + (mine ? 'is-mine' : 'is-foe'), txt));
    }
  }

  function toggleMute(): void {
    ctx.settings.muted = !ctx.settings.muted;
    audio?.setMuted(ctx.settings.muted);
    saveSettings(ctx.settings);
  }

  function nextIdle(kind: 'villager' | 'military'): void {
    const list = sim().units
      .filter((u) => u.owner === ctx.me && !u.dead && !u.order && (kind === 'villager' ? isVillager(u) : !!UNITS[u.type]?.tags.includes('military')))
      .sort((a, b) => a.id - b.id);
    if (!list.length) {
      toast(kind === 'villager' ? 'No idle villagers' : 'No idle soldiers');
      return;
    }
    const next = list.find((u) => u.id > lastIdle[kind]) ?? list[0];
    lastIdle[kind] = next.id;
    ctx.selection = [next.id];
    renderer.centerOn(next.x, next.y);
    audio?.ui('select');
  }

  idleBtn.addEventListener('click', () => nextIdle('villager'));
  muteBtn.addEventListener('click', () => { audio?.unlock(); toggleMute(); });
  menuBtn.addEventListener('click', () => togglePause());

  // ------------------------------------------------------------------ pause + end overlays
  function pbtn(label: string, cls: string, fn: () => void): HTMLButtonElement {
    const b = h('button', 'mf-btn mf-btn-big ' + cls, label);
    b.type = 'button';
    b.addEventListener('click', () => { audio?.ui('click'); fn(); });
    return b;
  }

  function renderPause(view: 'main' | 'settings' | 'howto' | 'resign'): void {
    clear(overlay);
    overlay.className = 'mf-overlay';
    if (view === 'settings') {
      const sheet = titledSheet('Settings', buildSettings(ctx.settings, (s) => saveSettings(s), audio), () => renderPause('main'));
      sheet.classList.add('mf-sheet-narrow');
      overlay.append(sheet);
    } else if (view === 'howto') {
      overlay.append(titledSheet('How to play', buildHowTo(), () => renderPause('main')));
    } else if (view === 'resign') {
      overlay.append(h('div', 'mf-panel mf-pause',
        h('h2', 'mf-h2', 'Strike your banners?'),
        h('p', 'mf-pause-note', 'Resigning hands the field to your rival.'),
        pbtn('Yes, resign', 'mf-btn-danger', () => { closePause(); cmd({ c: 'resign', owner: ctx.me }); }),
        pbtn('Keep fighting', 'mf-btn-primary', () => renderPause('main')),
      ));
    } else {
      overlay.append(h('div', 'mf-panel mf-pause',
        h('h2', 'mf-h2', 'Paused'),
        h('div', 'mf-pause-rule'),
        pbtn('Resume', 'mf-btn-primary', closePause),
        pbtn('Settings', '', () => renderPause('settings')),
        pbtn('How to play', '', () => renderPause('howto')),
        pbtn('Resign', 'mf-btn-danger', () => renderPause('resign')),
        pbtn('Quit to title', '', () => opts.onQuit()),
      ));
    }
  }

  function openPause(): void {
    if (paused || ended) return;
    paused = true;
    prevScale = ctx.timeScale > 0 ? ctx.timeScale : 1;
    ctx.timeScale = 0;
    overlay.hidden = false;
    hideTip();
    renderPause('main');
  }
  function closePause(): void {
    if (!paused) return;
    paused = false;
    ctx.timeScale = prevScale;
    overlay.hidden = true;
    clear(overlay);
  }
  function togglePause(): void {
    if (ended) return;
    if (paused) closePause(); else openPause();
  }

  function showEnd(winner: number, reason: string): void {
    if (ended) return;
    if (paused) closePause();
    ended = true;
    el.classList.add('is-ended');
    ctx.revealAll = true;
    ctx.placing = null;
    mode = 'none';
    const won = winner === ctx.me;
    const s = sim();
    overlay.hidden = false;
    overlay.className = 'mf-overlay mf-overlay-end';
    clear(overlay);
    const why = reason === 'wonder' ? (won ? 'Your Wonder outlasted them.' : 'Their Wonder outlasted you.')
      : reason === 'resign' ? (won ? 'Your rival struck their banners.' : 'You struck your banners.')
      : won ? 'Every rival hall lies in ash.' : 'Your last hall has fallen.';
    const ribbon = h('div', 'mf-ribbon ' + (won ? 'is-win' : 'is-loss'), h('span', 'mf-ribbon-text', won ? 'Victory' : 'Defeat'));
    const table = h('table', 'mf-stats-table');
    const players = s.players.slice(0, 2);
    const head = h('tr', null, h('th', null, ''));
    for (const p of players) {
      const th = h('th', null, h('span', 'mf-team-dot'), p.id === ctx.me ? 'You' : 'Rival', h('small', null, CIVS[p.civ]?.name ?? ''));
      th.style.setProperty('--team', `hsl(${p.hue} 70% 45%)`);
      head.append(th);
    }
    table.append(h('thead', null, head));
    const body = h('tbody');
    const row = (label: string, f: (i: number) => string | number) => {
      const tr = h('tr', null, h('td', null, label));
      for (const p of players) tr.append(h('td', null, String(f(p.id))));
      body.append(tr);
    };
    const st = (i: number) => s.players[i].stats;
    row('Final age', (i) => AGE_NAMES[s.players[i].age] ?? '');
    row('Units trained', (i) => st(i).unitsTrained);
    row('Units lost', (i) => st(i).unitsLost);
    row('Units slain', (i) => st(i).unitsKilled);
    row('Buildings raised', (i) => st(i).buildingsBuilt);
    row('Buildings razed', (i) => st(i).buildingsRazed);
    row('Food gathered', (i) => Math.floor(st(i).gathered.food));
    row('Wood gathered', (i) => Math.floor(st(i).gathered.wood));
    row('Gold gathered', (i) => Math.floor(st(i).gathered.gold));
    row('Stone gathered', (i) => Math.floor(st(i).gathered.stone));
    row('Techs researched', (i) => st(i).techs);
    table.append(body);
    overlay.append(h('div', 'mf-panel mf-end',
      ribbon,
      h('div', 'mf-end-why', why, h('span', 'mf-end-time', 'Game time ' + fmtTime(s.time))),
      table,
      h('div', 'mf-end-btns', pbtn('Rematch', 'mf-btn-primary', () => opts.onRematch()), pbtn('Back to title', '', () => opts.onQuit())),
    ));
  }

  // ------------------------------------------------------------------ events
  function handleEvent(ev: SimEvent): void {
    const mine = 'owner' in ev && ev.owner === ctx.me;
    switch (ev.t) {
      case 'error':
        if (!mine) break;
        toast(ev.msg, 'warn');
        for (const r of RES) if (ev.msg.toLowerCase().includes(r)) flashRes(r);
        if (/house|population/i.test(ev.msg)) { popChip.classList.remove('is-short'); void popChip.offsetWidth; popChip.classList.add('is-short'); }
        break;
      case 'ageUp':
        if (mine) toast(`Advanced to the ${AGE_NAMES[ev.age] ?? 'next age'}`, 'good');
        else toast(`Your rival has reached the ${AGE_NAMES[ev.age] ?? 'next age'}`, 'info');
        break;
      case 'underAttack': {
        if (!mine) break;
        const now = performance.now();
        ctx.lastEvent = { x: ev.x, y: ev.y };
        if (now - lastAttackPing > 1500) {
          lastAttackPing = now;
          ctx.pings.push({ x: ev.x, y: ev.y, until: now + 4000, kind: 'attack' });
        }
        if (now - lastAttackToast > 7000) {
          lastAttackToast = now;
          toast(ev.building ? 'Your town is under attack! (Space to look)' : 'Your people are under attack! (Space to look)', 'alarm', { x: ev.x, y: ev.y });
        }
        break;
      }
      case 'built':
        if (!mine) break;
        // v0.5.0: fields and houses are routine; no toast (critic: "Field complete ×15" noise)
        if (ev.type !== 'farm' && ev.type !== 'house') toast(`${buildingName(ev.type, myCiv())} complete`, 'good');
        ctx.lastEvent = { x: ev.x, y: ev.y };
        break;
      case 'researched':
        if (mine && !TECHS[ev.tech]?.setsAge) toast(`${TECHS[ev.tech]?.name ?? ev.tech} researched`, 'good');
        break;
      case 'wonder': {
        const civ = civOf(ev.owner);
        const nm = buildingName('wonder', civ);
        if (ev.phase === 'started') toast(mine ? `You have begun the ${nm}` : `Your rival is raising a Wonder — the ${nm}!`, mine ? 'good' : 'alarm');
        else if (ev.phase === 'finished') toast(mine ? `The ${nm} stands! Hold it to win` : `The rival ${nm} stands — raze it or lose!`, mine ? 'good' : 'alarm');
        else toast(mine ? `Your ${nm} has been destroyed` : `The rival ${nm} has fallen`, mine ? 'alarm' : 'good');
        break;
      }
      case 'gameOver':
        showEnd(ev.winner, ev.reason);
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ frame update
  let slowT = 1e9;
  let gridT = 1e9;
  let fpsT = 0;
  let fpsN = 0;

  function update(dtMs: number): void {
    if (destroyed) return;
    const s = sim();
    const evs = s.events;
    for (let i = 0; i < evs.length; i++) {
      const ev = evs[i];
      if (seen.has(ev)) continue;
      seen.add(ev);
      handleEvent(ev);
    }
    if (!ended && s.winner >= 0) showEnd(s.winner, 'conquest');

    const sig = ctx.selection.join(',');
    if (sig !== selSig) {
      selSig = sig;
      gridDirty = true;
      rebuildSelection();
      slowT = 1e9;
    }

    gridT += dtMs;
    if (gridDirty || gridT >= 150) {
      gridT = 0;
      gridDirty = false;
      refreshGrid();
    }

    slowT += dtMs;
    if (slowT >= 100) {
      slowT = 0;
      updateTop();
      updateSelection();
    }

    minimap.update(dtMs);

    fpsT += dtMs;
    fpsN++;
    if (fpsT >= 500) {
      if (ctx.settings.showFps) setText(fpsEl, Math.round((fpsN * 1000) / fpsT) + ' fps');
      fpsT = 0;
      fpsN = 0;
    }

    if (ctx.pings.length > 24) {
      const now = performance.now();
      ctx.pings = ctx.pings.filter((p) => p.until > now);
    }
  }

  const hud: Hud = {
    el,
    update,
    destroy() {
      destroyed = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      minimap.destroy();
      if (paused) ctx.timeScale = prevScale;
      el.remove();
    },
    isOverUi(x: number, y: number): boolean {
      if (!overlay.hidden) return true;
      const t = document.elementFromPoint(x, y);
      return !!t && el.contains(t);
    },
    setBuildMenu,
    toast: (msg: string) => toast(msg, 'warn'),
    get buildMenu() { return buildMenu; },
    get mode() { return mode; },
    set mode(m: 'none' | 'attackMove') { if (mode !== m) { mode = m; gridDirty = true; } },
    get menuOpen() { return paused || ended; },
    hotkey(key: string, shift: boolean): boolean {
      if (paused || ended) return false;
      const k = key.toUpperCase();
      // make sure the model is fresh (selection may have changed this frame)
      if (gridDirty || ctx.selection.join(',') !== selSig) buttons = computeButtons();
      const b = buttons.find((x) => x.hotkey === k);
      if (!b) return false;
      press(b, shift);
      return true;
    },
    togglePause,
    toggleMute,
    nextIdle,
  };
  return hud;
}
