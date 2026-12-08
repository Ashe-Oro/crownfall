// OWNER: ui
// Content panels shared by the title menus and the in-game pause overlay: How to play + Settings.
import type { AudioApi, Settings } from '../game';
import { h } from './dom';
import { svgGlyph } from './icons';

const CONTROLS: [string, string][] = [
  ['Left-click / drag', 'Select a unit or building / box-select units'],
  ['Shift-click', 'Add to or remove from the selection'],
  ['Double-click', 'Select every unit of that kind on screen'],
  ['Right-click', 'Move, gather, build, attack — or set a rally point'],
  ['B / V', 'Villager build pages: economy / military, then the letter on the button'],
  ['Letters on buttons', 'Train or research (Shift = five at once)'],
  ['A then click', 'Attack-move'],
  ['S · Delete', 'Stop · Destroy the selection'],
  ['H', 'Jump to your Town Hall'],
  ['.  ·  ,', 'Next idle villager · next idle soldier'],
  ['Ctrl+1…9 · 1…9', 'Set a control group · recall it (tap twice to centre)'],
  ['Space', 'Jump to the last alert'],
  ['Arrows / screen edge', 'Scroll the map (middle-drag also pans)'],
  ['Wheel or + / −', 'Zoom'],
  ['Esc', 'Cancel placing, orders, menus, then the selection'],
  ['P or F10 · M', 'Pause menu · mute'],
];

const TIPS: string[] = [
  'Keep your Town Hall training villagers — idle halls lose games.',
  'Build Houses before you hit the population cap.',
  'Put a Granary by berries, a Sawpit at the forest edge, a Delvers’ Hut by gold and stone.',
  'Fields beside a Granary give slow but endless food.',
  'Advance the age at the Town Hall to unlock stronger troops and upgrades.',
  'Win by razing every hall and troop-yard, or by holding a Wonder for five minutes.',
];

function counterDiagram(): HTMLElement {
  const wrap = h('div', 'mf-counter');
  wrap.innerHTML = `
<svg viewBox="0 0 300 190" class="mf-counter-svg" aria-label="Counter triangle">
  <defs><marker id="mf-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#60402D"/></marker></defs>
  <g fill="none" stroke="#60402D" stroke-width="2.2" stroke-linecap="round" marker-end="url(#mf-arr)" filter="url(#mf-rough-sm)">
    <path d="M118 44 Q88 70 70 108"/>
    <path d="M98 140 Q150 156 200 141"/>
    <path d="M232 108 Q214 70 184 44"/>
  </g>
  <g font-family="Georgia, 'Palatino Linotype', serif" text-anchor="middle">
    <g><ellipse cx="150" cy="30" rx="46" ry="19" fill="#C9B57A" stroke="#795936" stroke-width="2"/><text x="150" y="35" font-size="15" fill="#3d2a1c">Spears</text></g>
    <g><ellipse cx="58" cy="132" rx="46" ry="19" fill="#C98A6A" stroke="#795936" stroke-width="2"/><text x="58" y="137" font-size="15" fill="#3d2a1c">Cavalry</text></g>
    <g><ellipse cx="244" cy="132" rx="46" ry="19" fill="#9DAE74" stroke="#795936" stroke-width="2"/><text x="244" y="137" font-size="15" fill="#3d2a1c">Archers</text></g>
    <text x="68" y="66" font-size="11.5" fill="#60402D" font-style="italic">skewer</text>
    <text x="150" y="172" font-size="11.5" fill="#60402D" font-style="italic">run down</text>
    <text x="236" y="66" font-size="11.5" fill="#60402D" font-style="italic">shoot</text>
  </g>
</svg>`;
  wrap.append(
    h('ul', 'mf-counter-notes',
      h('li', null, h('b', null, 'Spears'), ' beat cavalry.'),
      h('li', null, h('b', null, 'Cavalry'), ' beat archers and siege.'),
      h('li', null, h('b', null, 'Archers'), ' beat swordsmen and spears.'),
      h('li', null, h('b', null, 'Swordsmen'), ' beat spears and tear at walls.'),
      h('li', null, h('b', null, 'Siege'), ' beats buildings — guard it.'),
    ),
  );
  return wrap;
}

export function buildHowTo(): HTMLElement {
  const root = h('div', 'mf-howto');
  const left = h('div', 'mf-howto-col');
  left.append(h('h3', 'mf-h3', 'Controls'));
  const dl = h('div', 'mf-keys');
  for (const [k, v] of CONTROLS) dl.append(h('span', 'mf-key', k), h('span', 'mf-keydesc', v));
  left.append(dl);
  const right = h('div', 'mf-howto-col');
  right.append(h('h3', 'mf-h3', 'Who beats whom'), counterDiagram(), h('h3', 'mf-h3', 'Hearth & harvest'));
  const ul = h('ul', 'mf-tips');
  for (const t of TIPS) ul.append(h('li', null, t));
  right.append(ul);
  root.append(left, right);
  return root;
}

function toggleRow(label: string, value: boolean, on: (v: boolean) => void): HTMLElement {
  const input = h('input', 'mf-check');
  input.type = 'checkbox';
  input.checked = value;
  input.addEventListener('change', () => on(input.checked));
  const row = h('label', 'mf-setrow', h('span', 'mf-setlabel', label), input, h('span', 'mf-switch'));
  return row;
}

function rangeRow(label: string, value: number, min: number, max: number, step: number, fmt: (v: number) => string, on: (v: number) => void): HTMLElement {
  const input = h('input', 'mf-range');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const out = h('span', 'mf-setval', fmt(value));
  input.addEventListener('input', () => {
    const v = Number(input.value);
    out.textContent = fmt(v);
    on(v);
  });
  return h('label', 'mf-setrow', h('span', 'mf-setlabel', label), input, out);
}

/** Mutates `s` in place and calls onChange(s) after every edit. */
export function buildSettings(s: Settings, onChange: (s: Settings) => void, audio?: AudioApi): HTMLElement {
  const root = h('div', 'mf-settings');
  root.append(
    toggleRow('Mute all sound', s.muted, (v) => { s.muted = v; audio?.setMuted(v); onChange(s); }),
    rangeRow('Volume', Math.round(s.volume * 100), 0, 100, 5, (v) => v + '%', (v) => { s.volume = v / 100; audio?.setVolume(s.volume); onChange(s); }),
    toggleRow('Scroll at the screen edge', s.edgeScroll, (v) => { s.edgeScroll = v; onChange(s); }),
    rangeRow('Scroll speed', s.scrollSpeed, 300, 1800, 100, (v) => String(v), (v) => { s.scrollSpeed = v; onChange(s); }),
    toggleRow('Show frames per second', s.showFps, (v) => { s.showFps = v; onChange(s); }),
  );
  return root;
}

export function titledSheet(title: string, body: HTMLElement, onBack: () => void, backLabel = 'Back'): HTMLElement {
  const back = h('button', 'mf-btn', svgGlyph('back'), backLabel);
  back.type = 'button';
  back.addEventListener('click', onBack);
  return h('div', 'mf-panel mf-sheet', h('div', 'mf-sheet-head', h('h2', 'mf-h2', title), back), body);
}
