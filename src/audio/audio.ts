// OWNER: audio
// Merefold audio: WebAudio only. Four small samples (public/sfx) + procedural "wood and paper" synthesis.
// Everything is a safe no-op until unlock() has created an AudioContext (and forever in headless environments).
import type { AudioApi, Settings } from '../game';
import type { SimEvent } from '../sim/types';
import { TECHS } from '../data/defs';

// ---------------------------------------------------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------------------------------------------------
const MAX_WORLD_VOICES = 10;
const MAX_PRIO_VOICES = 8;
const MAX_EVENTS_PER_CALL = 40;
const MAX_SCAN = 4000; // never look at more than this many events in one call
const SILENT_AT = 1.6; // × viewRadius
const MASTER_TRIM = 0.9; // post-compressor trim (the compressor adds ~+7 dB make-up to quiet material)
const AMBIENT_FADE = 2; // s
const TAIL = 0.015; // s, linear close after every exponential decay
const SAMPLE_NAMES = ['anvil', 'door', 'duck', 'footstep'] as const;
type SampleName = (typeof SAMPLE_NAMES)[number];
const SAMPLE_FILES: Record<SampleName, string> = {
  anvil: 'sfx-anvil-a',
  door: 'sfx-door-open-a',
  duck: 'sfx-duck-quack-a',
  footstep: 'sfx-footstep-grass-a',
};

/** Minimum gap (seconds) between two sounds of the same category. */
const GAP: Record<string, number> = {
  chop: 0.07, mine: 0.07, forage: 0.12, farm: 0.12, hammer: 0.08,
  hitMelee: 0.05, hitRanged: 0.05, hitBuilding: 0.09,
  arrow: 0.045, bolt: 0.07, stone: 0.15, fire: 0.12,
  death: 0.08, collapse: 0.3, fell: 0.15, depleted: 0.2, placed: 0.1,
  trained: 0.35, built: 0.5, researched: 0.4, ageUp: 2, ageUpFar: 2,
  underAttack: 6, error: 0.25, wonder: 1.5, stinger: 3,
  click: 0.03, select: 0.04, command: 0.06, place: 0.06, horn: 1,
};

interface Voice {
  out: GainNode;
  tail: AudioNode;
  end: number;
  level: number;
  prio: boolean;
  srcs: AudioScheduledSourceNode[];
}

interface NoiseOpts { ft?: BiquadFilterType; f: number; f1?: number; q?: number; a?: number; hold?: number }
interface ToneOpts { type?: OscillatorType; f: number; f1?: number; a?: number; hold?: number }
interface HornOpts { a?: number; rel?: number; cut?: number; f2?: number; glideAt?: number }

type Recipe = (v: Voice, t: number, p: number) => void;

const rnd = (a: number, b: number): number => a + Math.random() * (b - a);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function createAudio(settings: Settings): AudioApi {
  let ctx: AudioContext | null = null;
  let bus: GainNode | null = null; // everything sums here → compressor → master → destination
  let master: GainNode | null = null;
  let ambBus: GainNode | null = null;
  let noiseBuf: AudioBuffer | null = null;
  let hasPanner = false;

  let muted = !!settings.muted;
  let volume = clamp(Number.isFinite(settings.volume) ? settings.volume : 0.7, 0, 1);

  const voices: Voice[] = [];
  const lastPlayed: Record<string, number> = {};
  const samples: Partial<Record<SampleName, AudioBuffer>> = {};
  let samplesRequested = false;

  // ambient state
  let wantAmbient = false;
  let ambNodes: AudioNode[] = [];
  let ambSrcs: AudioScheduledSourceNode[] = [];
  let ambGen = 0;
  let birdTimer: ReturnType<typeof setTimeout> | null = null;
  let duckTimer: ReturnType<typeof setTimeout> | null = null;
  let reapTimer: ReturnType<typeof setTimeout> | null = null;

  // listener state (set per handleEvents call)
  let lCamX = 0, lCamY = 0, lRadius = 12;

  // -------------------------------------------------------------------------------------------------------------------
  // Context / master bus
  // -------------------------------------------------------------------------------------------------------------------
  function masterTarget(): number {
    return muted ? 0 : MASTER_TRIM * Math.pow(volume, 1.5);
  }

  function applyMaster(): void {
    if (!ctx || !master) return;
    try {
      const t = ctx.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setTargetAtTime(masterTarget(), t, 0.02);
    } catch { /* ignore */ }
  }

  function unlock(): void {
    try {
      if (!ctx) {
        const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
        const AC = g.AudioContext ?? g.webkitAudioContext;
        if (!AC) return;
        const c = new AC();
        const b = c.createGain();
        const comp = c.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 10;
        comp.ratio.value = 12;
        comp.attack.value = 0.003;
        comp.release.value = 0.25;
        const m = c.createGain();
        m.gain.value = masterTarget();
        b.connect(comp);
        comp.connect(m);
        m.connect(c.destination);
        const amb = c.createGain();
        amb.gain.value = 0;
        amb.connect(b);
        // 2 s of white noise, shared by every noise burst
        const len = Math.floor(c.sampleRate * 2);
        const nb = c.createBuffer(1, len, c.sampleRate);
        const d = nb.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        ctx = c; bus = b; master = m; ambBus = amb; noiseBuf = nb;
        hasPanner = typeof c.createStereoPanner === 'function';
      }
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      if (!samplesRequested) { samplesRequested = true; loadSamples(); }
      if (wantAmbient && ambSrcs.length === 0) buildAmbient();
    } catch {
      /* no audio in this environment */
    }
  }

  function ready(): boolean {
    return !!ctx && !!bus && ctx.state === 'running';
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Samples
  // -------------------------------------------------------------------------------------------------------------------
  function loadSamples(): void {
    if (typeof fetch !== 'function') return;
    let base = './';
    try {
      const env = (import.meta as unknown as { env?: { BASE_URL?: string } }).env;
      if (env && typeof env.BASE_URL === 'string') base = env.BASE_URL;
    } catch { /* ignore */ }
    if (!base.endsWith('/')) base += '/';
    for (const name of SAMPLE_NAMES) {
      void loadOne(name, `${base}sfx/${SAMPLE_FILES[name]}`);
    }
  }

  async function loadOne(name: SampleName, stem: string): Promise<void> {
    for (const ext of ['.ogg', '.wav']) { // wav is the fallback for browsers without Vorbis decoding
      try {
        if (!ctx) return;
        const res = await fetch(stem + ext);
        if (!res.ok) continue;
        const data = await res.arrayBuffer();
        const buf = await ctx.decodeAudioData(data);
        if (buf && buf.length > 0) { samples[name] = buf; return; }
      } catch { /* try next / stay silent */ }
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Voices
  // -------------------------------------------------------------------------------------------------------------------
  function reap(): void {
    if (!ctx) return;
    const now = ctx.currentTime;
    for (let i = voices.length - 1; i >= 0; i--) {
      const v = voices[i];
      if (now > v.end + 0.06) {
        try { v.out.disconnect(); } catch { /* ignore */ }
        if (v.tail !== v.out) { try { v.tail.disconnect(); } catch { /* ignore */ } }
        voices.splice(i, 1);
      }
    }
    if (voices.length > 0 && reapTimer === null) {
      reapTimer = setTimeout(() => { reapTimer = null; reap(); }, 400);
    }
  }

  function kill(v: Voice): void {
    if (!ctx) return;
    const now = ctx.currentTime;
    try {
      v.out.gain.cancelScheduledValues(now);
      v.out.gain.setValueAtTime(v.out.gain.value, now);
      v.out.gain.linearRampToValueAtTime(0, now + 0.03);
      for (const s of v.srcs) { try { s.stop(now + 0.05); } catch { /* ignore */ } }
    } catch { /* ignore */ }
    v.end = Math.min(v.end, now + 0.05);
    v.level = 0;
  }

  /** Make room for a voice of this level. Returns false when the new sound should be dropped instead. */
  function admit(level: number, prio: boolean): boolean {
    if (!ctx) return false;
    const now = ctx.currentTime;
    let count = 0;
    let quietest: Voice | null = null;
    for (const v of voices) {
      if (v.prio !== prio || v.end <= now || v.level <= 0) continue;
      count++;
      if (!quietest || v.level < quietest.level) quietest = v;
    }
    if (count < (prio ? MAX_PRIO_VOICES : MAX_WORLD_VOICES)) return true;
    if (!quietest) return true;
    if (!prio && quietest.level >= level) return false;
    kill(quietest);
    return true;
  }

  function openVoice(level: number, pan: number, prio: boolean, dest: AudioNode): Voice | null {
    if (!ctx) return null;
    const out = ctx.createGain();
    out.gain.value = level;
    let tail: AudioNode = out;
    if (hasPanner && Math.abs(pan) > 0.01) {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      out.connect(p);
      tail = p;
    }
    tail.connect(dest);
    const v: Voice = { out, tail, end: ctx.currentTime, level, prio, srcs: [] };
    voices.push(v);
    return v;
  }

  /** Rate-limit by category. */
  function gate(cat: string): boolean {
    if (!ctx) return false;
    const now = ctx.currentTime;
    const gap = GAP[cat] ?? 0.05;
    const last = lastPlayed[cat];
    if (last !== undefined && now - last < gap) return false;
    lastPlayed[cat] = now;
    return true;
  }

  /** Non-positional, always-admitted sound (UI + player-addressed stingers). */
  function playUi(cat: string, level: number, recipe: Recipe, vary = true): void {
    if (!ready() || !ctx || !bus) return;
    if (!gate(cat)) return;
    try {
      reap();
      admit(level, true);
      const v = openVoice(level * (vary ? rnd(0.9, 1) : 1), 0, true, bus);
      if (!v) return;
      recipe(v, ctx.currentTime + 0.005, vary ? rnd(0.97, 1.03) : 1);
      reap();
    } catch { /* never let audio break the game loop */ }
  }

  /** Positional world sound: distance falloff from the camera centre, pan by screen-x offset. */
  function playWorld(cat: string, x: number, y: number, level: number, recipe: Recipe): void {
    if (!ready() || !ctx || !bus) return;
    const dx = x - lCamX, dy = y - lCamY;
    const maxD = Math.max(1, lRadius * SILENT_AT);
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d >= maxD) return;
    const k = 1 - d / maxD;
    const g = level * k * Math.sqrt(k) * rnd(0.82, 1);
    if (g < 0.006) return;
    if (!gate(cat)) return;
    try {
      reap();
      if (!admit(g, false)) return;
      const pan = clamp((dx - dy) / Math.max(1, lRadius * 2), -1, 1) * 0.6;
      const v = openVoice(g, pan, false, bus);
      if (!v) return;
      recipe(v, ctx.currentTime + 0.005, rnd(0.94, 1.06));
      reap();
    } catch { /* ignore */ }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Synthesis primitives. Every envelope: 0 → linear attack → (hold) → exponential decay (−40 dB at dur) → 15 ms linear close, then stop.
  // -------------------------------------------------------------------------------------------------------------------
  function env(g: AudioParam, t: number, a: number, hold: number, dur: number, peak: number): void {
    const att = Math.max(0.002, a);
    const endT = Math.max(t + att + hold + 0.01, t + dur);
    g.setValueAtTime(0, t);
    g.linearRampToValueAtTime(peak, t + att);
    if (hold > 0) g.setValueAtTime(peak, t + att + hold);
    g.exponentialRampToValueAtTime(Math.max(1e-5, peak * 0.01), endT); // −40 dB at `dur` …
    g.linearRampToValueAtTime(0, endT + TAIL); // … then a click-free close
  }

  function finish(v: Voice, src: AudioScheduledSourceNode, t: number, stopAt: number): void {
    src.start(t);
    src.stop(stopAt);
    v.srcs.push(src);
    if (stopAt > v.end) v.end = stopAt;
  }

  /** Filtered noise burst. `peak` is the approximate output peak (band-limiting loss is compensated). */
  function noise(v: Voice, t: number, dur: number, peak: number, o: NoiseOpts): void {
    if (!ctx || !noiseBuf) return;
    const ft = o.ft ?? 'bandpass';
    const q = o.q ?? 1;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = ft;
    flt.Q.value = ft === 'bandpass' ? q : 0.7;
    flt.frequency.setValueAtTime(o.f, t);
    if (o.f1 !== undefined && o.f1 !== o.f) flt.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + dur);
    const fm = o.f1 !== undefined ? Math.sqrt(o.f * o.f1) : o.f;
    const nyq = ctx.sampleRate / 2;
    const bw = ft === 'lowpass' ? fm : ft === 'highpass' ? Math.max(500, nyq - fm) : fm / Math.max(0.3, q);
    const comp = clamp(1 / (1.73 * Math.sqrt(clamp(bw / nyq, 0.0005, 1))), 1, 5);
    const g = ctx.createGain();
    env(g.gain, t, o.a ?? 0.004, o.hold ?? 0, dur, peak * comp);
    src.connect(flt); flt.connect(g); g.connect(v.out);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + TAIL + 0.02);
    v.srcs.push(src);
    if (t + dur + TAIL + 0.02 > v.end) v.end = t + dur + TAIL + 0.02;
  }

  /** Damped oscillator with optional pitch drop/rise. */
  function tone(v: Voice, t: number, dur: number, peak: number, o: ToneOpts): void {
    if (!ctx) return;
    const osc = ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.f, t);
    if (o.f1 !== undefined && o.f1 !== o.f) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + dur);
    const g = ctx.createGain();
    env(g.gain, t, o.a ?? 0.003, o.hold ?? 0, dur, peak);
    osc.connect(g); g.connect(v.out);
    finish(v, osc, t, t + dur + TAIL + 0.02);
  }

  /** Warm horn note: three detuned saws + a sine through a slowly opening lowpass; linear attack and release. */
  function horn(v: Voice, t: number, dur: number, f: number, peak: number, o: HornOpts = {}): void {
    if (!ctx) return;
    const a = Math.min(o.a ?? 0.08, dur * 0.45);
    const rel = Math.min(o.rel ?? 0.15, dur * 0.45);
    const cut = o.cut ?? 1000;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.Q.value = 0.8;
    flt.frequency.setValueAtTime(cut * 0.45, t);
    flt.frequency.linearRampToValueAtTime(cut, t + a * 1.6);
    flt.frequency.setValueAtTime(cut, t + dur - rel);
    flt.frequency.linearRampToValueAtTime(cut * 0.5, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setValueAtTime(peak, t + dur - rel);
    g.gain.linearRampToValueAtTime(0, t + dur);
    flt.connect(g); g.connect(v.out);
    const parts: [OscillatorType, number, number][] = [['sawtooth', -8, 0.27], ['sawtooth', 0, 0.27], ['sawtooth', 8, 0.27], ['sine', 0, 0.3]];
    for (const [type, det, lvl] of parts) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.detune.value = det;
      osc.frequency.setValueAtTime(f, t);
      if (o.f2 !== undefined && o.glideAt !== undefined) {
        osc.frequency.setValueAtTime(f, t + o.glideAt);
        osc.frequency.exponentialRampToValueAtTime(o.f2, t + o.glideAt + 0.07);
      }
      const og = ctx.createGain();
      og.gain.value = lvl;
      osc.connect(og); og.connect(flt);
      finish(v, osc, t, t + dur + TAIL + 0.02);
    }
  }

  /** One-shot sample with a 3 ms fade-in and a short fade-out. Returns false when the sample isn't loaded. */
  function sample(v: Voice, name: SampleName, t: number, peak: number, rate = 1): boolean {
    const buf = samples[name];
    if (!ctx || !buf) return false;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const dur = buf.duration / rate;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.003);
    g.gain.setValueAtTime(peak, t + Math.max(0.004, dur - 0.02));
    g.gain.linearRampToValueAtTime(0, t + dur);
    src.connect(g); g.connect(v.out);
    finish(v, src, t, t + dur + 0.02);
    return true;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Recipes (internal peaks sum to roughly ≤ 1; the voice gain sets the real level)
  // -------------------------------------------------------------------------------------------------------------------
  function pluck(v: Voice, t: number, f: number, peak: number, dur = 0.3): void {
    tone(v, t, dur, peak, { type: 'triangle', f });
    tone(v, t, dur * 0.4, peak * 0.3, { f: f * 2 });
    noise(v, t, 0.012, peak * 0.25, { f: Math.min(6000, f * 3), q: 1.5, a: 0.002 });
  }

  function knock(v: Voice, t: number, p: number, peak = 0.5): void {
    tone(v, t, 0.07, peak, { f: 320 * p, f1: 200 * p });
    noise(v, t, 0.04, peak * 0.7, { f: 1400 * p, q: 2 });
  }

  function bell(v: Voice, t: number, f: number, peak: number, dur: number, partials: [number, number, number][]): void {
    for (const [ratio, lvl, d] of partials) tone(v, t, dur * d, peak * lvl, { f: f * ratio, a: 0.004 });
  }
  const PING: [number, number, number][] = [[1, 0.45, 1], [2.76, 0.2, 0.6], [5.4, 0.1, 0.35], [8.93, 0.05, 0.2]];
  const DEEP: [number, number, number][] = [[0.5, 0.22, 1], [1, 0.32, 0.9], [1.19, 0.16, 0.7], [1.5, 0.1, 0.55], [2, 0.12, 0.45], [2.74, 0.06, 0.3]];

  const rChop: Recipe = (v, t, p) => {
    tone(v, t, 0.12, 0.5, { f: 180 * p, f1: 90 * p });
    noise(v, t, 0.06, 0.35, { f: 900 * p, q: 1.2 });
    noise(v, t, 0.02, 0.12, { ft: 'highpass', f: 2500, a: 0.002 });
  };
  const rMine = (k: number): Recipe => (v, t, p) => {
    const f = 1900 * p * k;
    tone(v, t, 0.14, 0.3, { f, a: 0.002 });
    tone(v, t, 0.1, 0.2, { f: f * 1.48, a: 0.002 });
    tone(v, t, 0.06, 0.09, { f: f * 2.27, a: 0.002 });
    noise(v, t, 0.025, 0.28, { ft: 'highpass', f: 3000, a: 0.002 });
    tone(v, t, 0.05, 0.2, { f: 220, f1: 140 });
  };
  const rForage: Recipe = (v, t, p) => {
    noise(v, t, 0.22, 0.4, { f: 2400 * p, f1: 1500 * p, q: 0.8, a: 0.03 });
    noise(v, t + 0.09, 0.15, 0.25, { f: 3200 * p, q: 0.9, a: 0.025 });
  };
  const rFarm: Recipe = (v, t, p) => {
    tone(v, t, 0.07, 0.25, { f: 110 * p, f1: 80 * p });
    noise(v, t, 0.2, 0.4, { f: 1600 * p, f1: 1000 * p, q: 0.8, a: 0.03 });
    noise(v, t + 0.1, 0.14, 0.2, { f: 2200 * p, q: 0.9, a: 0.03 });
  };
  const rHammer: Recipe = (v, t, p) => {
    knock(v, t, p, 0.5);
    if (Math.random() < 0.3) sample(v, 'anvil', t, 0.22, p * 1.05);
  };
  const rHitMelee: Recipe = (v, t, p) => {
    tone(v, t, 0.11, 0.5, { f: 140 * p, f1: 60 * p });
    noise(v, t, 0.08, 0.35, { ft: 'lowpass', f: 500 });
    if (Math.random() < 0.55) noise(v, t + 0.01, 0.09, 0.16, { f: 3800 * p, f1: 5200 * p, q: 6, a: 0.01 });
  };
  const rHitRanged: Recipe = (v, t, p) => {
    noise(v, t, 0.04, 0.35, { f: 1800 * p, q: 1.5 });
    tone(v, t, 0.05, 0.3, { f: 240 * p, f1: 150 * p });
  };
  const rHitBuilding: Recipe = (v, t, p) => {
    tone(v, t, 0.14, 0.4, { f: 90 * p, f1: 55 * p });
    noise(v, t, 0.22, 0.4, { ft: 'lowpass', f: 700, f1: 250, a: 0.006 });
    for (let i = 0; i < 3; i++) noise(v, t + rnd(0.03, 0.18), 0.03, 0.18, { f: rnd(1200, 2200), q: 2 });
  };
  const rArrow: Recipe = (v, t, p) => {
    tone(v, t, 0.06, 0.25, { type: 'triangle', f: 520 * p, f1: 260 * p });
    noise(v, t, 0.13, 0.3, { f: 1200 * p, f1: 4200 * p, q: 2, a: 0.03 });
  };
  const rBolt: Recipe = (v, t, p) => {
    noise(v, t, 0.03, 0.3, { f: 900 * p, q: 2 });
    tone(v, t, 0.08, 0.3, { type: 'triangle', f: 380 * p, f1: 170 * p });
    noise(v, t + 0.01, 0.17, 0.3, { f: 800 * p, f1: 3000 * p, q: 1.8, a: 0.035 });
  };
  const rStone: Recipe = (v, t, p) => {
    tone(v, t, 0.3, 0.55, { f: 95 * p, f1: 45 * p, a: 0.015 });
    noise(v, t, 0.25, 0.35, { ft: 'lowpass', f: 300, a: 0.012 });
    tone(v, t, 0.12, 0.07, { type: 'triangle', f: 260 * p, f1: 180 * p, a: 0.01 });
  };
  const rFire: Recipe = (v, t, p) => {
    noise(v, t, 0.35, 0.25, { f: 500 * p, q: 0.7, a: 0.05 });
    for (let i = 0; i < 6; i++) noise(v, t + rnd(0, 0.3), rnd(0.012, 0.03), rnd(0.12, 0.3), { ft: 'highpass', f: rnd(2200, 3500), a: 0.002 });
  };
  const rDeath: Recipe = (v, t, p) => {
    noise(v, t, 0.28, 0.55, { f: 260 * p, f1: 140 * p, q: 3, a: 0.02 });
    tone(v, t, 0.22, 0.25, { f: 130 * p, f1: 75 * p, a: 0.015 });
    tone(v, t + 0.18, 0.1, 0.25, { f: 80, f1: 50 });
    noise(v, t + 0.18, 0.08, 0.15, { ft: 'lowpass', f: 400 });
  };
  const rCollapse: Recipe = (v, t, p) => {
    noise(v, t, 1.3, 0.5, { ft: 'lowpass', f: 500, f1: 120, a: 0.04, hold: 0.2 });
    tone(v, t, 0.9, 0.4, { f: 60 * p, f1: 38, a: 0.02 });
    for (let i = 0; i < 8; i++) noise(v, t + rnd(0.02, 1), 0.05, rnd(0.1, 0.2), { f: rnd(600, 1800), q: 2 });
  };
  const rFell: Recipe = (v, t, p) => { // tree / resource gone: creak-less rustle + soft thump
    noise(v, t, 0.3, 0.35, { f: 2000 * p, f1: 1000 * p, q: 0.8, a: 0.05 });
    tone(v, t + 0.16, 0.12, 0.4, { f: 100 * p, f1: 60 * p });
  };
  const rDepleted: Recipe = (v, t, p) => {
    noise(v, t, 0.14, 0.3, { ft: 'lowpass', f: 900, f1: 400, a: 0.01 });
    noise(v, t + 0.05, 0.03, 0.15, { f: 1600 * p, q: 2 });
  };
  const rPlaced: Recipe = (v, t, p) => {
    tone(v, t, 0.06, 0.4, { f: 160 * p, f1: 100 * p });
    noise(v, t, 0.04, 0.3, { f: 1200 * p, q: 1.5 });
  };
  const rTrained: Recipe = (v, t) => {
    pluck(v, t, 392, 0.45, 0.26);
    pluck(v, t + 0.11, 587.3, 0.45, 0.34);
  };
  const rBuilt: Recipe = (v, t) => {
    knock(v, t, 0.9, 0.5);
    knock(v, t + 0.09, 1.0, 0.4);
    sample(v, 'door', t + 0.02, 0.3);
    pluck(v, t + 0.2, 523.3, 0.36, 0.28);
    pluck(v, t + 0.31, 659.3, 0.36, 0.3);
    pluck(v, t + 0.42, 784, 0.4, 0.45);
  };
  const rResearched: Recipe = (v, t) => {
    noise(v, t, 0.012, 0.15, { ft: 'highpass', f: 4000, a: 0.002 });
    bell(v, t, 880, 1, 1.2, PING);
  };
  const rForged: Recipe = (v, t) => {
    if (!sample(v, 'anvil', t, 0.75)) { rMine(0.8)(v, t, 1); }
    bell(v, t + 0.12, 1174.7, 0.45, 0.9, PING);
  };
  const rAgeUp: Recipe = (v, t) => { // D3 → A3: a rising fifth, 1.5 s
    horn(v, t, 1.5, 146.8, 0.8, { a: 0.2, rel: 0.4, cut: 1100, f2: 220, glideAt: 0.62 });
  };
  const rAgeUpFar: Recipe = (v, t) => {
    horn(v, t, 1.5, 130.8, 0.8, { a: 0.3, rel: 0.5, cut: 520, f2: 196, glideAt: 0.62 });
  };
  const rUnderAttack: Recipe = (v, t) => {
    horn(v, t, 0.24, 146.8, 0.8, { a: 0.03, rel: 0.08, cut: 950 });
    horn(v, t + 0.3, 0.3, 146.8, 0.8, { a: 0.03, rel: 0.12, cut: 950 });
  };
  const rHornCall: Recipe = (v, t) => {
    horn(v, t, 0.9, 146.8, 0.8, { a: 0.12, rel: 0.3, cut: 1000 });
  };
  const rError: Recipe = (v, t) => {
    for (const dt of [0, 0.11]) {
      tone(v, t + dt, 0.07, 0.5, { f: 150, f1: 100 });
      noise(v, t + dt, 0.05, 0.3, { ft: 'lowpass', f: 400 });
    }
  };
  const rClick: Recipe = (v, t, p) => {
    noise(v, t, 0.018, 0.5, { f: 3200 * p, q: 1.2, a: 0.002 });
  };
  const rSelect: Recipe = (v, t, p) => {
    noise(v, t, 0.025, 0.45, { f: 2400 * p, q: 1.2, a: 0.002 });
    tone(v, t, 0.03, 0.12, { f: 900 * p, f1: 700 * p });
  };
  const rCommand: Recipe = (v, t, p) => {
    noise(v, t, 0.03, 0.3, { f: 1800 * p, q: 1.2, a: 0.002 });
    sample(v, 'footstep', t + 0.01, 0.5, p);
  };
  const rPlace: Recipe = (v, t, p) => {
    noise(v, t, 0.03, 0.4, { f: 2000 * p, q: 1.2, a: 0.002 });
    tone(v, t, 0.06, 0.35, { f: 170 * p, f1: 110 * p });
  };
  const rVictory: Recipe = (v, t) => { // G3 C4 E4 → C major chord
    horn(v, t, 0.17, 196, 0.5, { a: 0.02, rel: 0.05, cut: 1400 });
    horn(v, t + 0.17, 0.17, 261.6, 0.5, { a: 0.02, rel: 0.05, cut: 1400 });
    horn(v, t + 0.34, 0.17, 329.6, 0.5, { a: 0.02, rel: 0.05, cut: 1400 });
    horn(v, t + 0.51, 1.1, 261.6, 0.3, { a: 0.03, rel: 0.5, cut: 1500 });
    horn(v, t + 0.51, 1.1, 329.6, 0.24, { a: 0.03, rel: 0.5, cut: 1500 });
    horn(v, t + 0.51, 1.1, 392, 0.26, { a: 0.03, rel: 0.5, cut: 1500 });
    pluck(v, t + 0.51, 523.3, 0.2, 0.8);
  };
  const rDefeat: Recipe = (v, t) => { // A3 F3 D3 → A2, falling D-minor
    horn(v, t, 0.34, 220, 0.5, { a: 0.05, rel: 0.1, cut: 800 });
    horn(v, t + 0.34, 0.34, 174.6, 0.5, { a: 0.05, rel: 0.1, cut: 750 });
    horn(v, t + 0.68, 0.34, 146.8, 0.5, { a: 0.05, rel: 0.1, cut: 700 });
    horn(v, t + 1.02, 1.2, 110, 0.55, { a: 0.08, rel: 0.7, cut: 600 });
  };
  const rWonder = (f: number, tolls: number): Recipe => (v, t) => {
    for (let i = 0; i < tolls; i++) {
      const tt = t + i * 1.1;
      noise(v, tt, 0.05, 0.2, { ft: 'lowpass', f: 800, a: 0.003 });
      bell(v, tt, f, 1, 3.2, DEEP);
    }
  };

  // -------------------------------------------------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------------------------------------------------
  function isAddressed(t: SimEvent['t']): boolean {
    return t === 'error' || t === 'trained' || t === 'built' || t === 'researched' || t === 'ageUp'
      || t === 'underAttack' || t === 'wonder' || t === 'gameOver';
  }

  function addressed(e: SimEvent, me: number): void {
    switch (e.t) {
      case 'error': if (e.owner === me) playUi('error', 0.22, rError); break;
      case 'trained': if (e.owner === me) playUi('trained', 0.2, rTrained, false); break;
      case 'built': if (e.owner === me) playUi('built', 0.24, rBuilt, false); break;
      case 'researched': {
        if (e.owner !== me) break;
        const def = TECHS[e.tech] as { at?: string; setsAge?: number } | undefined;
        if (def && def.setsAge) break; // the ageUp horn covers it
        if (def && def.at === 'smith') playUi('researched', 0.26, rForged, false);
        else playUi('researched', 0.2, rResearched, false);
        break;
      }
      case 'ageUp':
        if (e.owner === me) playUi('ageUp', 0.3, rAgeUp, false);
        else playUi('ageUpFar', 0.1, rAgeUpFar, false);
        break;
      case 'underAttack': if (e.owner === me) playUi('underAttack', 0.26, rUnderAttack, false); break;
      case 'wonder': {
        const own = e.owner === me;
        const f = e.phase === 'destroyed' ? 82.4 : own ? 98 : 87.3;
        playUi('wonder', own ? 0.3 : 0.2, rWonder(f, e.phase === 'finished' ? 2 : 1), false);
        break;
      }
      case 'gameOver': stinger(e.winner === me); break;
      default: break;
    }
  }

  function stinger(won: boolean): void {
    playUi('stinger', 0.3, won ? rVictory : rDefeat, false);
  }

  function visible(x: number, y: number, fog: Uint8Array | null, size: number): boolean {
    if (!fog) return true;
    const cx = Math.floor(x), cy = Math.floor(y);
    if (cx < 0 || cy < 0 || cx >= size || cy >= size) return false;
    return fog[cy * size + cx] === 2;
  }

  function world(e: SimEvent, fog: Uint8Array | null, size: number): void {
    switch (e.t) {
      case 'chop': if (visible(e.x, e.y, fog, size)) playWorld('chop', e.x, e.y, 0.2, rChop); break;
      case 'mine': {
        if (!visible(e.x, e.y, fog, size)) break;
        // The event doesn't say gold vs stone; pick a stable bright/dull ring per deposit location.
        const h = ((Math.floor(e.x) >> 2) * 73856093) ^ ((Math.floor(e.y) >> 2) * 19349663);
        playWorld('mine', e.x, e.y, 0.18, rMine((h & 1) === 0 ? 1.22 : 0.84));
        break;
      }
      case 'forage': if (visible(e.x, e.y, fog, size)) playWorld('forage', e.x, e.y, 0.13, rForage); break;
      case 'farm': if (visible(e.x, e.y, fog, size)) playWorld('farm', e.x, e.y, 0.13, rFarm); break;
      case 'hammer': if (visible(e.x, e.y, fog, size)) playWorld('hammer', e.x, e.y, 0.2, rHammer); break;
      case 'hit':
        if (!visible(e.x, e.y, fog, size)) break;
        if (e.building) playWorld('hitBuilding', e.x, e.y, 0.22, rHitBuilding);
        else if (e.melee) playWorld('hitMelee', e.x, e.y, 0.22, rHitMelee);
        else playWorld('hitRanged', e.x, e.y, 0.14, rHitRanged);
        break;
      case 'shoot':
        if (!visible(e.x, e.y, fog, size)) break;
        if (e.kind === 'arrow') playWorld('arrow', e.x, e.y, 0.2, rArrow);
        else if (e.kind === 'bolt') playWorld('bolt', e.x, e.y, 0.19, rBolt);
        else if (e.kind === 'stone') playWorld('stone', e.x, e.y, 0.26, rStone);
        else playWorld('fire', e.x, e.y, 0.2, rFire);
        break;
      case 'died':
        if (!visible(e.x, e.y, fog, size)) break;
        if (e.cls === 'building') playWorld('collapse', e.x, e.y, 0.24, rCollapse);
        else if (e.cls === 'unit') playWorld('death', e.x, e.y, 0.22, rDeath);
        else playWorld('fell', e.x, e.y, 0.14, rFell);
        break;
      case 'depleted': if (visible(e.x, e.y, fog, size)) playWorld('depleted', e.x, e.y, 0.12, rDepleted); break;
      case 'placed': if (visible(e.x, e.y, fog, size)) playWorld('placed', e.x, e.y, 0.14, rPlaced); break;
      default: break;
    }
  }

  function handleEvents(events: SimEvent[], me: number, camX: number, camY: number, viewRadius: number, fog: Uint8Array | null, size: number): void {
    if (!events || events.length === 0 || !ready()) return;
    try {
      lCamX = camX; lCamY = camY; lRadius = Math.max(2, viewRadius || 12);
      const n = Math.min(events.length, MAX_SCAN);
      let budget = MAX_EVENTS_PER_CALL;
      let worldCount = 0;
      // pass 1: player-addressed events first (cheap type scan)
      for (let i = 0; i < n; i++) {
        const e = events[i];
        if (!isAddressed(e.t)) { worldCount++; continue; }
        if (budget > 0) { budget--; addressed(e, me); }
      }
      if (budget <= 0 || worldCount === 0) return;
      // pass 2: world events, evenly subsampled when there are more than the remaining budget
      const stride = Math.max(1, Math.ceil(worldCount / budget));
      const start = stride > 1 ? Math.floor(Math.random() * stride) : 0;
      let k = 0;
      for (let i = 0; i < n && budget > 0; i++) {
        const e = events[i];
        if (isAddressed(e.t)) continue;
        if ((k++ - start) % stride !== 0) continue;
        budget--;
        world(e, fog, size);
      }
    } catch { /* ignore */ }
  }

  function ui(name: string): void {
    switch (name) {
      case 'click': playUi('click', 0.1, rClick); break;
      case 'select': playUi('select', 0.1, rSelect); break;
      case 'command': playUi('command', 0.11, rCommand); break;
      case 'place': playUi('place', 0.14, rPlace); break;
      case 'error': playUi('error', 0.22, rError); break;
      case 'victory': stinger(true); break;
      case 'defeat': stinger(false); break;
      case 'horn': playUi('horn', 0.26, rHornCall, false); break;
      default: break;
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Ambient bed: wind + water shimmer (continuous) + bird chirp clusters and a very rare far-off duck (scheduled)
  // -------------------------------------------------------------------------------------------------------------------
  function buildAmbient(): void {
    if (!ctx || !ambBus || !noiseBuf) return;
    try {
      const c = ctx;
      const t = c.currentTime;
      const gen = ++ambGen;
      teardownAmbient();
      const mk = (ft: BiquadFilterType, f: number, q: number, level: number, lfoHz: number, lfoF: number, lfoG: number): void => {
        const src = c.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
        const flt = c.createBiquadFilter();
        flt.type = ft;
        flt.frequency.value = f;
        flt.Q.value = q;
        const g = c.createGain();
        g.gain.value = level;
        const lfo = c.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = lfoHz;
        const lf = c.createGain();
        lf.gain.value = lfoF;
        const lg = c.createGain();
        lg.gain.value = lfoG;
        lfo.connect(lf); lf.connect(flt.frequency);
        lfo.connect(lg); lg.connect(g.gain);
        src.connect(flt); flt.connect(g); g.connect(ambBus as GainNode);
        src.start(t, Math.random() * 1.5);
        lfo.start(t);
        ambSrcs.push(src, lfo);
        ambNodes.push(flt, g, lf, lg);
      };
      // wind: ~−32 dBFS rms at the output (measured offline at volume 0.7), breathing slowly
      mk('lowpass', 420, 0.5, 0.15, 0.07, 160, 0.055);
      mk('bandpass', 700, 0.6, 0.025, 0.113, 250, 0.012);
      // water shimmer: well below the wind, faster flutter
      mk('bandpass', 5200, 1.6, 0.014, 0.31, 900, 0.006);
      ambBus.gain.cancelScheduledValues(t);
      ambBus.gain.setValueAtTime(ambBus.gain.value, t);
      ambBus.gain.linearRampToValueAtTime(1, t + AMBIENT_FADE);
      scheduleBirds(gen);
      scheduleDuck(gen);
    } catch { /* ignore */ }
  }

  function teardownAmbient(): void {
    for (const s of ambSrcs) { try { s.stop(); } catch { /* ignore */ } try { s.disconnect(); } catch { /* ignore */ } }
    for (const nd of ambNodes) { try { nd.disconnect(); } catch { /* ignore */ } }
    ambSrcs = [];
    ambNodes = [];
    if (birdTimer !== null) { clearTimeout(birdTimer); birdTimer = null; }
    if (duckTimer !== null) { clearTimeout(duckTimer); duckTimer = null; }
  }

  function ambientAudible(): boolean {
    const hidden = typeof document !== 'undefined' && document.hidden;
    return ready() && wantAmbient && !hidden && !muted;
  }

  function scheduleBirds(gen: number): void {
    birdTimer = setTimeout(() => {
      birdTimer = null;
      if (gen !== ambGen || !wantAmbient) return;
      try {
        if (ambientAudible() && ctx && ambBus) {
          reap();
          const v = openVoice(rnd(0.02, 0.04), rnd(-0.7, 0.7), true, ambBus);
          if (v) {
            let t = ctx.currentTime + 0.02;
            const base = rnd(2600, 4400);
            const up = Math.random() < 0.5;
            const count = 2 + Math.floor(Math.random() * 4);
            for (let i = 0; i < count; i++) {
              const f = base * rnd(0.92, 1.08);
              const d = rnd(0.06, 0.11);
              tone(v, t, d, rnd(0.6, 1), { f: up ? f * 0.8 : f * 1.2, f1: up ? f * 1.15 : f * 0.85, a: 0.012 });
              t += d + rnd(0.03, 0.12);
            }
            reap();
          }
        }
      } catch { /* ignore */ }
      scheduleBirds(gen);
    }, rnd(4000, 12000));
  }

  function scheduleDuck(gen: number): void {
    duckTimer = setTimeout(() => {
      duckTimer = null;
      if (gen !== ambGen || !wantAmbient) return;
      try {
        if (ambientAudible() && ctx && ambBus && samples.duck && Math.random() < 0.5) {
          reap();
          const v = openVoice(0.035, rnd(-0.6, 0.6), true, ambBus);
          if (v) { sample(v, 'duck', ctx.currentTime + 0.02, 1, rnd(0.95, 1.08)); reap(); }
        }
      } catch { /* ignore */ }
      scheduleDuck(gen);
    }, rnd(45000, 100000));
  }

  function startAmbient(): void {
    wantAmbient = true;
    if (!ctx || !ambBus) return; // unlock() will start it
    if (ambSrcs.length > 0) { // already running (possibly fading out): fade back in
      try {
        const t = ctx.currentTime;
        ambGen++;
        const gen = ambGen;
        ambBus.gain.cancelScheduledValues(t);
        ambBus.gain.setValueAtTime(ambBus.gain.value, t);
        ambBus.gain.linearRampToValueAtTime(1, t + AMBIENT_FADE);
        if (birdTimer === null) scheduleBirds(gen);
        if (duckTimer === null) scheduleDuck(gen);
      } catch { /* ignore */ }
      return;
    }
    buildAmbient();
  }

  function stopAmbient(): void {
    wantAmbient = false;
    if (birdTimer !== null) { clearTimeout(birdTimer); birdTimer = null; }
    if (duckTimer !== null) { clearTimeout(duckTimer); duckTimer = null; }
    if (!ctx || !ambBus || ambSrcs.length === 0) return;
    try {
      const t = ctx.currentTime;
      const gen = ++ambGen;
      ambBus.gain.cancelScheduledValues(t);
      ambBus.gain.setValueAtTime(ambBus.gain.value, t);
      ambBus.gain.linearRampToValueAtTime(0, t + AMBIENT_FADE);
      setTimeout(() => { if (gen === ambGen && !wantAmbient) teardownAmbient(); }, AMBIENT_FADE * 1000 + 150);
    } catch { /* ignore */ }
  }

  // -------------------------------------------------------------------------------------------------------------------
  function setMuted(m: boolean): void {
    muted = !!m;
    applyMaster();
  }

  function setVolume(v: number): void {
    volume = clamp(Number.isFinite(v) ? v : 0, 0, 1);
    applyMaster();
  }

  return { unlock, handleEvents, ui, setMuted, setVolume, startAmbient, stopAmbient };
}
