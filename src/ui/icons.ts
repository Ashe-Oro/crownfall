// OWNER: ui
// Icon plates: PNG art when it exists, otherwise an inked letter / inline-SVG glyph.
import { BUILDINGS, CIVS, TECHS, UNITS, buildingName, unitName } from '../data/defs';
import type { CivId, Res } from '../sim/types';
import { h } from './dom';

const GENERIC_BUILDINGS = new Set(['mill', 'lumbercamp', 'minecamp', 'farm']);
const broken = new Set<string>();

/** `assets/ui/icons/<civArt>/<name>.png` (relative to the page, works with Vite base './'). */
export function iconUrl(civArt: string, name: string): string {
  return `assets/ui/icons/${civArt}/${name}.png`;
}
export function uiPngUrl(name: string): string {
  return `assets/ui/${name}.png`;
}

function withImg(plate: HTMLElement, url: string | null, fallback: () => Node): HTMLElement {
  if (!url || broken.has(url)) {
    plate.append(fallback());
    return plate;
  }
  const img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  img.decoding = 'async';
  img.onerror = () => {
    broken.add(url);
    img.remove();
    plate.prepend(fallback());
  };
  img.src = url;
  plate.append(img);
  return plate;
}

function letter(name: string, tone: string): HTMLElement {
  const words = name.split(/[\s-]+/).filter(Boolean);
  const txt = words.length > 1 ? words[0][0] + words[1][0].toLowerCase() : name.slice(0, 2);
  return h('span', 'mf-glyph-letter mf-tone-' + tone, txt);
}

const P: Record<string, string> = {
  age: '<path d="M5 13l7-7 7 7M5 20l7-7 7 7"/>',
  saw: '<path d="M3 8h18v4l-2.2 2.2L16.6 12l-2.3 2.2L12 12l-2.3 2.2L7.4 12l-2.2 2.2L3 12z"/><path d="M3 8l2-3h3l1 3"/>',
  wheat: '<path d="M12 21V8M12 12c-3 0-4-2-4-4 3 0 4 2 4 4zM12 12c3 0 4-2 4-4-3 0-4 2-4 4zM12 17c-3 0-4-2-4-4 3 0 4 2 4 4zM12 17c3 0 4-2 4-4-3 0-4 2-4 4zM12 8c-1.5-1.5-1.5-3.5 0-5 1.5 1.5 1.5 3.5 0 5z"/>',
  pick: '<path d="M4 10c5-5 11-5 16 0M12 6.5V21"/>',
  arrow: '<path d="M5 19L19 5M19 5h-6M19 5v6M5 19l.8-4.2M5 19l4.2-.8"/>',
  blade: '<path d="M7 17L18 6l2-2-2 2L7 17zM18.5 5.5l-3 .5L6 15.5l2.5 2.5L18 8.5zM4.5 14l5.5 5.5M3.5 20.5l3-3"/>',
  shield: '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM12 3v18M4 11h16"/>',
  shoe: '<path d="M6.5 20v-8a5.5 5.5 0 0111 0v8h-3.5v-8a2 2 0 00-4 0v8z"/>',
  cart: '<path d="M3 7h13v7H3zM16 9.5l5-2.5"/><circle cx="9.5" cy="17" r="3"/>',
  bell: '<path d="M5.5 17h13l-2-3v-4.5a4.5 4.5 0 00-9 0V14zM10.5 20h3M12 3v2.5"/>',
  bricks: '<path d="M3 6h18v4H3zM3 10h9v4H3zM12 10h9v4h-9zM3 14h18v4H3zM8 6v4M16 6v4M8 14v4M16 14v4"/>',
  stop: '<path d="M7 7h10v10H7z"/>',
  del: '<path d="M6 6l12 12M18 6L6 18"/>',
  back: '<path d="M19 12H6M11 6l-6 6 6 6"/>',
  swords: '<path d="M5 5l11 11M19 5L8 16M5 19l3.5-3.5M19 19l-3.5-3.5M6 14l4 4M18 14l-4 4"/>',
  hammer: '<path d="M5 20l8-8M10.5 5l8.5 8.5-3 3L7.5 8z"/>',
  tower: '<path d="M7 21V9H5V4h3v2h2.5V4h3v2H16V4h3v5h-2v12zM11 21v-5h2v5"/>',
  flag: '<path d="M6 21V4M6 5c4-2 6 2 11 0v8c-5 2-7-2-11 0"/>',
  buy: '<path d="M12 4v13M6.5 11.5L12 17l5.5-5.5M5 20.5h14"/>',
  sell: '<path d="M12 17V4M6.5 9.5L12 4l5.5 5.5M5 20.5h14"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2"/>',
  sound: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9c1.5 1.5 1.5 4.5 0 6M18 6.5c3 3 3 8 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9.5l5 5M20.5 9.5l-5 5"/>',
  menu: '<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>',
  idle: '<circle cx="12" cy="6.5" r="2.8"/><path d="M6.5 21c0-6 2-9 5.5-9s5.5 3 5.5 9M17 4.5h4l-4 4h4"/>',
};

export type GlyphName = keyof typeof P;

export function svgGlyph(name: string): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="mf-svg-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${(P[name] ?? P.stop)}</svg>`;
  return t.content.firstChild as SVGSVGElement;
}

const TECH_GLYPH: Record<string, [string, string]> = {
  age2: ['age', 'cobalt'], age3: ['age', 'cobalt'], age4: ['age', 'cobalt'],
  handcarts: ['cart', 'wood'], watchbells: ['bell', 'gold'], mastermasons: ['bricks', 'stone'],
  bowsaw: ['saw', 'wood'], twohandsaw: ['saw', 'wood'],
  oxyokes: ['wheat', 'green'], threefield: ['wheat', 'green'],
  quarrywedges: ['pick', 'stone'],
  fletchedshafts: ['arrow', 'green'], needlepoints: ['arrow', 'green'],
  temperedblades: ['blade', 'red'], patternwelding: ['blade', 'red'],
  quiltedjacks: ['shield', 'cobalt'], mailshirts: ['shield', 'cobalt'],
  farriers: ['shoe', 'wood'],
};

/** A square icon plate for a unit type. */
export function unitIcon(type: string, civ: CivId, variant = 0): HTMLElement {
  const d = UNITS[type];
  const plate = h('div', 'mf-icon mf-icon-unit');
  let art = d?.art ?? type;
  if (art === 'villager') art = variant === 1 ? 'villager-f' : 'villager-m';
  const civArt = CIVS[civ]?.art ?? 'br';
  return withImg(plate, d ? iconUrl(civArt, art) : null, () => letter(unitName(type, civ), d?.tags.includes('military') ? 'red' : 'green'));
}

export function buildingIcon(type: string, civ: CivId): HTMLElement {
  const d = BUILDINGS[type];
  const plate = h('div', 'mf-icon mf-icon-building');
  const art = d?.art ?? type;
  const civArt = GENERIC_BUILDINGS.has(art) ? 'x' : CIVS[civ]?.art ?? 'br';
  return withImg(plate, d ? iconUrl(civArt, art) : null, () => letter(buildingName(type, civ), d?.page === 1 ? 'red' : 'wood'));
}

export function techIcon(id: string): HTMLElement {
  const g = TECH_GLYPH[id] ?? ['gear', 'wood'];
  const plate = h('div', 'mf-icon mf-icon-tech mf-tone-' + g[1]);
  plate.append(svgGlyph(g[0]));
  const d = TECHS[id];
  if (d?.setsAge) plate.append(h('span', 'mf-icon-tier', ['', '', 'II', 'III', 'IV'][d.setsAge]));
  else if (d?.requires) plate.append(h('span', 'mf-icon-tier', 'II'));
  return plate;
}

/** Plate with a UI PNG (hammer, sword…) falling back to an SVG glyph. */
export function glyphIcon(glyph: string, png?: string, tone = 'wood'): HTMLElement {
  const plate = h('div', 'mf-icon mf-icon-glyph mf-tone-' + tone);
  return withImg(plate, png ? uiPngUrl(png) : null, () => svgGlyph(glyph));
}

const RES_YIELD: Record<string, Res> = { 'tree-oak': 'wood', 'tree-pine': 'wood', berries: 'food', deer: 'food', boar: 'food', fish: 'food', sheep: 'food', gold: 'gold', stone: 'stone' };
export const RESOURCE_NAMES: Record<string, string> = {
  'tree-oak': 'Oak', 'tree-pine': 'Pine', berries: 'Berry Bushes', deer: 'Deer', boar: 'Wild Boar', fish: 'Fish Shoal', sheep: 'Sheep', gold: 'Gold Seam', stone: 'Stone Outcrop',
};

export function resourceNodeIcon(type: string): HTMLElement {
  const res = RES_YIELD[type] ?? 'food';
  const plate = h('div', 'mf-icon mf-icon-res');
  return withImg(plate, uiPngUrl(res), () => h('span', 'mf-resdot mf-resdot-big mf-res-' + res));
}

/** Small inline resource icon (top bar, costs). */
export function resIcon(res: Res): HTMLElement {
  const s = h('span', 'mf-resico');
  s.title = res;
  return withImg(s, uiPngUrl(res), () => h('span', 'mf-resdot mf-res-' + res));
}

export function entIcon(cls: string, type: string, civ: CivId, variant = 0): HTMLElement {
  if (cls === 'unit') return unitIcon(type, civ, variant);
  if (cls === 'building') return buildingIcon(type, civ);
  return resourceNodeIcon(type);
}
