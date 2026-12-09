// OWNER: ui
// Title screen, civ select, how-to and settings. Pure DOM.
import '../styles/base.css';
import '../styles/menus.css';
import { CIVS, buildingName, unitName } from '../data/defs';
import type { AudioApi, Settings } from '../game';
import type { CivId, Difficulty, MatchConfig } from '../sim/types';
import { clear, ensureSvgDefs, h } from './dom';
import { buildingIcon, unitIcon } from './icons';
import { buildHowTo, buildSettings, titledSheet } from './panels';
import { saveSettings } from './settings';

declare const __APP_VERSION__: string;
export const VERSION = 'v' + __APP_VERSION__;
export const MAP_LABEL = 'Merefold — two glades and a river bend';

type Screen = 'title' | 'civ' | 'howto' | 'settings';
type Pick = CivId | 'random';
const CIV_ORDER: CivId[] = ['britons', 'spanish', 'chinese', 'aztec'];

export interface MenuOpts {
  settings: Settings;
  onSettings(s: Settings): void;
  onStart(cfg: MatchConfig): void;
  audio?: AudioApi;
}

export function showMenus(root: HTMLElement, opts: MenuOpts): { destroy(): void } {
  ensureSvgDefs();
  const settings: Settings = { ...opts.settings };
  const el = h('div', 'mf mf-menus');
  const backdrop = h('div', 'mf-backdrop');
  // poster.png may be missing: the gradient layers underneath still paint.
  backdrop.style.backgroundImage =
    "url('poster.png'), radial-gradient(60% 50% at 22% 30%, #b9c9a0 0%, transparent 70%), radial-gradient(50% 45% at 78% 62%, #8fb3b8 0%, transparent 70%), radial-gradient(45% 40% at 60% 18%, #e9cf9a 0%, transparent 70%), linear-gradient(160deg, #d9c59a, #b7b98f 55%, #93aaa0)";
  const veil = h('div', 'mf-veil');
  const stage = h('div', 'mf-stage');
  const version = h('div', 'mf-version', VERSION);
  el.append(backdrop, veil, stage, version);
  root.appendChild(el);

  let mine: Pick = 'britons';
  let foe: Pick = 'random';
  let difficulty: Difficulty = 'normal';
  let screen: Screen = 'title';
  let destroyed = false;

  const click = () => { opts.audio?.unlock(); opts.audio?.ui('click'); };

  function btn(label: string, cls: string, fn: () => void): HTMLButtonElement {
    const b = h('button', 'mf-btn ' + cls, label);
    b.type = 'button';
    b.addEventListener('click', () => { click(); fn(); });
    return b;
  }

  function go(s: Screen): void {
    screen = s;
    render();
  }

  function renderTitle(): void {
    const logo = h('div', 'mf-logo',
      h('div', 'mf-logo-wash'),
      h('div', 'mf-logo-over', 'an isometric realm in four ages'),
      h('h1', 'mf-logo-word', 'MEREFOLD'),
      h('div', 'mf-logo-rule'),
      h('div', 'mf-logo-tag', 'Raise a hearth. Hold the river bend.'),
    );
    const col = h('div', 'mf-title-buttons',
      btn('Play', 'mf-btn-primary mf-btn-big', () => go('civ')),
      btn('How to play', 'mf-btn-big', () => go('howto')),
      btn('Settings', 'mf-btn-big', () => go('settings')),
    );
    stage.append(h('div', 'mf-title', logo, col));
  }

  function civCard(id: CivId): HTMLElement {
    const c = CIVS[id];
    const card = h('button', 'mf-panel mf-civ');
    card.type = 'button';
    if (mine === id) card.classList.add('is-mine');
    if (foe === id) card.classList.add('is-foe');
    const hall = buildingIcon('town', id);
    hall.classList.add('mf-civ-hall');
    hall.title = buildingName('town', id);
    const uniq = unitIcon(c.unique, id);
    uniq.classList.add('mf-civ-uniq');
    const bonuses = h('ul', 'mf-civ-bonuses');
    for (const b of c.bonuses) bonuses.append(h('li', null, b));
    card.append(
      h('div', 'mf-civ-top', hall, h('div', 'mf-civ-names', h('div', 'mf-civ-name', c.name), h('div', 'mf-civ-hallname', buildingName('town', id)))),
      h('p', 'mf-civ-blurb', c.blurb),
      bonuses,
      h('div', 'mf-civ-unique', uniq, h('div', null, h('div', 'mf-civ-ulabel', 'Unique unit'), h('div', 'mf-civ-uname', unitName(c.unique, id)), h('div', 'mf-civ-uhall', 'from the ' + buildingName('special', id)))),
      h('div', 'mf-civ-tags', mine === id && h('span', 'mf-tag mf-tag-me', 'You'), foe === id && h('span', 'mf-tag mf-tag-foe', 'Rival')),
    );
    card.addEventListener('click', () => { click(); mine = id; render(); });
    return card;
  }

  function pills<T extends string>(items: [T, string][], cur: T, cls: string, on: (v: T) => void): HTMLElement {
    const row = h('div', 'mf-pills ' + cls);
    for (const [v, label] of items) {
      const b = h('button', 'mf-pill' + (v === cur ? ' is-on' : ''), label);
      b.type = 'button';
      b.addEventListener('click', () => { click(); on(v); render(); });
      row.append(b);
    }
    return row;
  }

  function resolve(p: Pick): CivId {
    return p === 'random' ? CIV_ORDER[Math.floor(Math.random() * CIV_ORDER.length)] : p;
  }

  function start(): void {
    const seed = (Math.floor(Math.random() * 0x100000000) >>> 0) || 1;
    const cfg: MatchConfig = {
      seed,
      mapSize: 64,
      players: [
        { civ: resolve(mine), kind: 'human', hue: 220 },
        { civ: resolve(foe), kind: 'ai', difficulty, hue: 4 },
      ],
    };
    opts.onStart(cfg);
  }

  function renderCiv(): void {
    const civItems: [Pick, string][] = [['random', 'Random'], ...CIV_ORDER.map((c): [Pick, string] => [c, CIVS[c].name])];
    const cards = h('div', 'mf-civ-cards');
    for (const id of CIV_ORDER) cards.append(civCard(id));
    const foot = h('div', 'mf-panel mf-civ-foot',
      h('div', 'mf-civ-opts',
        h('div', 'mf-optrow', h('span', 'mf-optlabel', 'Your people'), pills(civItems, mine, 'mf-pills-me', (v) => { mine = v; })),
        h('div', 'mf-optrow', h('span', 'mf-optlabel', 'Rival'), pills(civItems, foe, 'mf-pills-foe', (v) => { foe = v; })),
        h('div', 'mf-optrow', h('span', 'mf-optlabel', 'Difficulty'),
          pills<Difficulty>([['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], difficulty, '', (v) => { difficulty = v; }),
          h('span', 'mf-maplabel', h('span', 'mf-optlabel', 'Map'), MAP_LABEL)),
      ),
      h('div', 'mf-civ-go', btn('Start', 'mf-btn-primary mf-btn-big', start), btn('Back', '', () => go('title'))),
    );
    stage.append(h('div', 'mf-civscreen', h('h2', 'mf-h2 mf-screen-title', 'Choose your people'), cards, foot));
  }

  function render(): void {
    if (destroyed) return;
    clear(stage);
    el.dataset.screen = screen;
    if (screen === 'title') renderTitle();
    else if (screen === 'civ') renderCiv();
    else if (screen === 'howto') stage.append(titledSheet('How to play', buildHowTo(), () => { click(); go('title'); }));
    else {
      const body = buildSettings(settings, (s) => { saveSettings(s); opts.onSettings({ ...s }); }, opts.audio);
      const sheet = titledSheet('Settings', body, () => { click(); go('title'); });
      sheet.classList.add('mf-sheet-narrow');
      stage.append(sheet);
    }
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && screen !== 'title') go('title');
    else if (e.key === 'Enter' && screen === 'civ') start();
  };
  window.addEventListener('keydown', onKey);
  render();

  return {
    destroy() {
      destroyed = true;
      window.removeEventListener('keydown', onKey);
      el.remove();
    },
  };
}
