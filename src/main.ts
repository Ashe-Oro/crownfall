// OWNER: integration
// Boot, menus → match lifecycle, fixed-step main loop, debug/autotest hooks.
import { createSim } from './sim';
import { TICK_HZ } from './sim/types';
import type { CivId, Difficulty, MatchConfig, Sim } from './sim/types';
import type { AudioApi, GameCtx, RendererApi, Settings } from './game';
import { DEFAULT_SETTINGS } from './game';
import { createRenderer } from './render';
import { createAudio } from './audio/audio';
import { showMenus } from './ui/menus';
import { createHud } from './ui/hud';
import type { Hud } from './ui/hud';
import { createController } from './input/controller';
import { createBrain } from './ai';
import type { Brain } from './ai';
import { pxToCell } from './iso';

const STEP_MS = 1000 / TICK_HZ;
const params = new URLSearchParams(location.search);
const AUTOTEST = params.has('autotest');
const DEBUG = params.has('debug') || AUTOTEST;

const worldEl = document.getElementById('world')!;
const uiEl = document.getElementById('ui')!;
const bootEl = document.getElementById('boot');

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem('merefold.settings');
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return { ...DEFAULT_SETTINGS };
}
function saveSettings(s: Settings) {
  try { localStorage.setItem('merefold.settings', JSON.stringify(s)); } catch { /* ignore */ }
}

interface Match {
  ctx: GameCtx;
  sim: Sim;
  hud: Hud;
  controller: { update(dtMs: number): void; destroy(): void };
  brains: Brain[];
  cfg: MatchConfig;
  over: boolean;
}

let settings = loadSettings();
let renderer: RendererApi;
let audio: AudioApi;
let match: Match | null = null;
let menus: { destroy(): void } | null = null;
let acc = 0;
let last = performance.now();
const frameTimes: number[] = []; // ms, ring of recent frames (probe)
const cpuTimes: number[] = []; // ms of JS work per frame (probe: separates CPU spikes from GPU/compositor stalls)
let simStepsThisSecond = 0;

const CIV_IDS: CivId[] = ['britons', 'spanish', 'chinese', 'aztec'];
function civParam(name: string, fallback: CivId): CivId {
  const v = params.get(name) as CivId | null;
  return v && CIV_IDS.includes(v) ? v : fallback;
}

function openMenus() {
  menus?.destroy();
  menus = showMenus(uiEl, {
    settings,
    audio,
    onSettings(s) { settings = s; saveSettings(s); audio.setMuted(s.muted); audio.setVolume(s.volume); },
    onStart(cfg) { void startMatch(cfg); },
  });
}

async function startMatch(cfg: MatchConfig) {
  endMatch();
  menus?.destroy();
  menus = null;
  if (bootEl) { bootEl.style.display = 'flex'; bootEl.textContent = 'Painting the map…'; }
  const sim = createSim(cfg);
  const me = Math.max(0, cfg.players.findIndex((p) => p.kind !== 'ai'));
  const ctx: GameCtx = {
    sim, me, selection: [], placing: null, hover: 0,
    timeScale: Number(params.get('speed') ?? 1) || 1,
    lastEvent: null, settings, pings: [], markers: [], revealAll: params.has('reveal'),
  };
  await renderer.setMatch(ctx);
  const hud = createHud(uiEl, ctx, renderer, {
    audio,
    onQuit() { endMatch(); openMenus(); },
    onRematch() { void startMatch({ ...cfg, seed: (cfg.seed * 1664525 + 1013904223) >>> 0 }); },
  });
  const controller = createController(ctx, renderer, hud, { audio });
  const brains: Brain[] = [];
  cfg.players.forEach((p, i) => {
    if (p.kind === 'ai' || p.kind === 'bot') brains.push(createBrain(sim, i, p.kind, p.difficulty ?? 'normal'));
  });
  match = { ctx, sim, hud, controller, brains, cfg, over: false };
  // start centred on own town hall
  const th = sim.buildings.find((b) => b.owner === me && b.type === 'town');
  if (th) renderer.centerOn(th.x, th.y);
  audio.startAmbient();
  acc = 0;
  last = performance.now();
  if (bootEl) bootEl.style.display = 'none';
  expose();
}

function endMatch() {
  if (!match) return;
  match.controller.destroy();
  match.hud.destroy();
  audio.stopAmbient();
  match = null;
}

function expose() {
  (window as any).__merefold = {
    get ctx() { return match?.ctx; },
    get sim() { return match?.sim; },
    get match() { return match; },
    renderer,
    frameTimes,
    cpuTimes,
    startMatch,
    settings,
    get stepsPerSec() { return simStepsThisSecond; },
  };
}

let stepCounter = 0;
let stepCounterT = performance.now();

function loop(now: number) {
  const dt = Math.min(250, now - last);
  last = now;
  frameTimes.push(dt);
  if (frameTimes.length > 3600) frameTimes.splice(0, frameTimes.length - 3600);
  const m = match;
  if (m) {
    const { sim, ctx } = m;
    if (!m.over && ctx.timeScale > 0) {
      acc += dt * ctx.timeScale;
      const budget = ctx.timeScale > 1 ? 14 : 10; // ms of sim per frame
      const t0 = performance.now();
      let steps = 0;
      while (acc >= STEP_MS) {
        sim.step();
        for (const b of m.brains) b.update();
        acc -= STEP_MS;
        steps++;
        stepCounter++;
        if (sim.winner >= 0) { m.over = true; acc = 0; break; }
        if (performance.now() - t0 > budget) { if (acc > STEP_MS) acc = STEP_MS * 0.5; break; }
      }
    }
    if (now - stepCounterT >= 1000) { simStepsThisSecond = stepCounter; stepCounter = 0; stepCounterT = now; }
    const alpha = m.over || ctx.timeScale === 0 ? 1 : Math.min(1, acc / STEP_MS);
    m.controller.update(dt);
    renderer.frame(alpha, dt);
    m.hud.update(dt);
    const cam = renderer.camera;
    const c = pxToCell(cam.x, cam.y);
    const viewR = renderer.canvas.clientWidth / 64 / Math.max(0.3, cam.zoom);
    audio.handleEvents(sim.events, ctx.me, c.x, c.y, viewR, ctx.revealAll ? null : sim.players[ctx.me].fog, sim.size);
    sim.events.length = 0;
    const tnow = performance.now();
    if (ctx.pings.length) ctx.pings = ctx.pings.filter((p) => p.until > tnow);
    if (ctx.markers.length) ctx.markers = ctx.markers.filter((p) => p.until > tnow);
  }
  cpuTimes.push(performance.now() - now);
  if (cpuTimes.length > 3600) cpuTimes.splice(0, cpuTimes.length - 3600);
  requestAnimationFrame(loop);
}

async function boot() {
  audio = createAudio(settings);
  const unlock = () => { audio.unlock(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  renderer = await createRenderer(worldEl);
  const onResize = () => renderer.resize(worldEl.clientWidth, worldEl.clientHeight);
  window.addEventListener('resize', onResize);
  onResize();
  expose();
  if (AUTOTEST || params.has('quick')) {
    // ?autotest : scripted bot (player 0) vs AI, no menus.   ?quick : human vs AI, no menus.
    const cfg: MatchConfig = {
      seed: Number(params.get('seed') ?? 1234) >>> 0,
      mapSize: Number(params.get('size') ?? 64) || 64,
      players: [
        { civ: civParam('civ', 'britons'), kind: AUTOTEST && !params.has('human') ? 'bot' : 'human', hue: 220 },
        { civ: civParam('aiCiv', 'spanish'), kind: 'ai', difficulty: (params.get('diff') as Difficulty) ?? 'normal', hue: 4 },
      ],
      reveal: params.has('reveal') ? [0] : undefined,
    };
    await startMatch(cfg);
  } else {
    if (bootEl) bootEl.style.display = 'none';
    openMenus();
  }
  requestAnimationFrame(loop);
}

void DEBUG;
boot().catch((e) => {
  console.error(e);
  if (bootEl) { bootEl.style.display = 'flex'; bootEl.textContent = 'Failed to start: ' + (e?.message ?? e); }
});
