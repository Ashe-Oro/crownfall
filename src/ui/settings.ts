// OWNER: ui
// Settings persistence (localStorage 'merefold.settings').
import { DEFAULT_SETTINGS, type Settings } from '../game';

const KEY = 'merefold.settings';

export function loadSettings(): Settings {
  const s: Settings = { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const o = JSON.parse(raw) as Partial<Settings>;
      if (typeof o.muted === 'boolean') s.muted = o.muted;
      if (typeof o.volume === 'number' && isFinite(o.volume)) s.volume = Math.min(1, Math.max(0, o.volume));
      if (typeof o.edgeScroll === 'boolean') s.edgeScroll = o.edgeScroll;
      if (typeof o.scrollSpeed === 'number' && isFinite(o.scrollSpeed)) s.scrollSpeed = Math.min(2400, Math.max(300, o.scrollSpeed));
      if (typeof o.showFps === 'boolean') s.showFps = o.showFps;
    }
  } catch {
    /* private mode / bad JSON: defaults */
  }
  return s;
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}
