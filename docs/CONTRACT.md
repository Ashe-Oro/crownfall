# Merefold lane contract

Lanes own directories; every source file starts with `// OWNER: <lane>`. Do not edit another lane's files —
if you need a change in a shared file (`src/sim/types.ts`, `src/iso.ts`, `src/data/defs.ts`, `src/game.ts`,
`src/main.ts`, this doc), make the smallest additive change and mention it in your final report.

| Lane | Owns | Notes |
|---|---|---|
| integration (lead) | `src/main.ts`, `src/game.ts`, `src/iso.ts`, `src/sim/types.ts`, `src/data/defs.ts`, `index.html`, configs | glue + design data |
| assets | `tools/pack-assets/**`, `src/assets/**`, `public/assets/**` (generated) | re-runnable pack → atlases + index |
| sim | `src/sim/**` (except types.ts), `tools/simtest.ts` | deterministic, headless, no DOM |
| ai | `src/ai/**` | opponent AI + scripted player bot; talks to sim only through `Sim` |
| render | `src/render/**` | PixiJS v8; implements `RendererApi` |
| ui | `src/ui/**`, `src/input/**`, `src/styles/**` | DOM HUD, menus, minimap, mouse/keyboard controller |
| audio | `src/audio/**`, `public/sfx/**` | WebAudio, consumes `SimEvent`s |
| tests | `tools/probe/**` | Playwright probe; output goes OUTSIDE the repo |

## World
- Map is `size × size` cells (default 64). Cell-space floats `(x, y)`; cell `(cx, cy)` covers `[cx, cx+1) × [cy, cy+1)`.
- Projection (`src/iso.ts`): `px = (x − y)·32`, `py = (x + y)·16`. Tiles are 64×32 diamonds. Light top-left, shadows bottom-right.
- Depth sort key = `x + y` of the feet (units) or footprint centre (buildings).
- Facing is `Dir8` in SCREEN space: 0=S,1=SW,2=W,3=NW,4=N,5=NE,6=E,7=SE. Art exists for s/se/e/ne/n; mirror for the rest (`artDir()`).
- Player 0 is the local human by default (hue 220, cobalt), player 1 the opponent (hue 4, vermilion). Gaia = owner −1.

## Sim (`src/sim/types.ts` is the source of truth)
- `createSim(cfg: MatchConfig): Sim` exported from `src/sim/index.ts`. Fixed 20 Hz tick; `sim.step()` advances one tick.
- ALL mutations go through `sim.cmd(owner, Command)` — human input, AI and bot alike. Sim validates everything.
- `sim.events` collects `SimEvent`s; `src/main.ts` clears the array after render/ui/audio have seen them each frame
  (in fast-forward several steps may accumulate before a clear).
- Game data lives in `src/data/defs.ts` (UNITS, BUILDINGS, TECHS, CIVS, GATHER…). Sim must read numbers from there.
- Fog: `players[i].fog[cy*size+cx]` 0 unexplored / 1 explored / 2 visible.

## Assets (`public/assets/index.json`, typed in `src/assets/index.ts`)
Pack script: `python3 tools/pack-assets/pack.py [--src /workspace/pixellab-burn/rts] [--out public/assets]`
(re-runnable; re-reads `manifest.json`; never touches `b0/`). Output:

```jsonc
{
  "atlases": { "shared": { "file": "shared.png", "w": 2048, "h": 2048, "team": false },
               "br":     { "file": "br.png", ... "team": true } , ... },   // one or more per civ: br, sp, ch, az (+ br2 … if needed)
  "frames":  { "<key>": { "a": "br", "x": 0, "y": 0, "w": 40, "h": 52,   // rect in atlas (trimmed)
                           "ox": 20, "oy": 48 } },                        // pivot inside the trimmed rect, px (feet / footprint centre)
  "anims":   { "u/br/inf/walk/e": ["u/br/inf/walk/e/0", ...] },            // ordered frame keys
  "meta":    { "<key or prefix>": { "scale": 0.55, "verdict": "PASS", "placeholder": false, "fps": 10 } }
}
```

Key scheme (civ prefix `br|sp|ch|az`, generic `x`):
- Units: `u/<civ>/<line>/<anim>/<dir>/<n>` — line ∈ `villager-m villager-f inf spear archer cav monk unique ram mangonel scorpion trebuchet`
  (Aztec `cav` = eagle runner art). anim ∈ `idle walk attack`; dir ∈ `s se e ne n`. **Every line has all three anims in all
  five dirs** — the pack fills holes (idle = still; missing walk/attack → reuse the still, a mirrored good direction, or trimmed frames).
- Buildings: `b/<civ>/<kind>` — kind ∈ `town house barracks range stable smith market monastery castle special tower wonder`
  (Aztec `stable` = eagle lodge). Generic for all civs: `b/x/mill`, `b/x/lumbercamp`, `b/x/minecamp`, `b/x/farm`.
  Optional stage art: `b/<civ>/<kind>/foundation|build50|damaged|rubble`; generic fallbacks `b/x/foundation/<size>` , `b/x/rubble/<size>`.
  Building pivot (`ox,oy`) = centre of the footprint diamond. `meta[key].scale` is the draw scale so the art fits `BUILDINGS[kind].size`.
- Terrain 64×32 diamonds: `t/meadow/<n>`, `t/dirt/<n>`, `t/forest/<n>`, `t/shallows/<n>`, `t/deep/<n>`, `t/shore/<n>`.
- Resources / animals: `r/tree-oak/<n>`, `r/tree-pine/<n>`, `r/berries`, `r/gold`, `r/stone`, `r/fish`, `a/deer/<dir>`, `a/boar/<dir>`, `a/sheep/<dir>`
  (pivot = ground contact).
- UI: `ui/icon/food|wood|gold|stone|hammer|sword|bow|horse|siege|ship`, `ui/bar`, `ui/panel`; plus loose PNGs in `public/assets/ui/`.
- Team colour: atlases with `team: true` contain the cobalt wash; the renderer recolours per player with the HSV hue key
  (hue 228° ±34°, S/V gates as in the art folder's `make_team_mask.py`) into a per-player texture cache.

## Renderer / UI glue (`src/game.ts`)
`GameCtx` (shared mutable state) and `RendererApi` are defined in `src/game.ts`. UI/input read & write `ctx.selection`,
`ctx.placing`, call `renderer.pick()/screenToWorld()`; renderer draws world, selection rings, HP bars, rally flags,
placement ghost, fog. UI draws everything DOM (HUD, minimap canvas, drag box).
