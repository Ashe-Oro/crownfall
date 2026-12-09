# Merefold

An original watercolor isometric real-time strategy game for the browser (TypeScript + Vite + PixiJS).
You raise a hearth in a forest glade, gather food, wood, gold and stone, advance through four ages
(Hearth → Palisade → Guildhall → Crown), train a mixed army and burn the rival's halls, or build a Wonder and hold it.

Four peoples: **Britons**, **Spanish**, **Chinese**, **Aztec**. Each has a unique unit, a unique hall, a wonder and small bonuses.
The AI opponent plays at three difficulties: Easy, Normal and Hard.

## Run

```bash
npm i
npm run dev        # http://localhost:5173
npm run build      # static build in dist/ (tsc + vite)
npm run preview    # serve dist/
```

URL modes (dev and test):

| URL | What it does |
|---|---|
| `?quick` | skip the menus: you (Britons) vs Normal AI (Spanish) |
| `?autotest` | scripted player bot vs the AI, no menus |
| `&seed=7` `&diff=easy\|normal\|hard` `&civ=` `&aiCiv=` | fixed seed, difficulty, civs (`britons`, `spanish`, `chinese`, `aztec`) |
| `&speed=20` | time scale (fast-forward) |
| `&reveal` | no fog |
| `&scale=1` | pin the render resolution (default: adaptive; drops to 0.75×/0.5× when frames run slow, e.g. software GL) |
| `?debug` | `[` / `]` change the game speed |

## Controls

| Input | Action |
|---|---|
| Left-click / drag | select / box-select own units |
| Double-click | select all visible units of that type |
| Right-click | smart order: move, gather, attack, build, repair, drop off. With a building selected, it sets the rally point |
| Shift + order | queue the order |
| A, then click | attack-move |
| S | stop |
| Ctrl+1…9 / 1…9 | set / recall a control group (press twice to centre on it) |
| B / V (villager selected) | economy / military build menu, then the letter shown on the button |
| Q W E R … | train / research buttons on the selected building (hotkeys are shown on the buttons) |
| H | select and centre the town hall |
| Space | jump to the last event (attack warning, building done) |
| . / , | next idle villager / next idle soldier |
| Esc | cancel placement or mode, then deselect |
| Arrows / WASD (nothing selected) / screen edge | scroll |
| Mouse wheel, + / − | zoom |
| Minimap click | jump the camera |
| P / F10 | pause menu |
| M | mute |

Counters: spears beat riders, riders beat archers, archers beat swords and spears, rams and siege beat buildings.

## Tools

```bash
npm run simtest                       # headless sim unit tests
npx tsx tools/aimatch.ts --p0 bot --p1 normal --seed 7   # one headless match (bot vs AI)
npx tsx tools/aimatch.ts --matrix --jobs 4                # balance matrix
npm run probe -- --media              # Playwright probe (see below)
npm run pack-assets                   # re-pack art from the art folder's manifest.json into public/
```

**Probe** (`tools/probe/probe.mjs`): builds if needed, serves `dist/` on port 5310 and drives headless chromium
(software GL) with real mouse and keyboard input on a fixed seed. It does three things:
1. Runs the menus and a set of input checks (select, box select, control groups, gather, build, rally point, minimap, scroll).
2. Measures fps (average and 1% low) and sim tick time in staged battles of about 120 and 200 units.
3. Plays a full recorded bot vs AI match and reports AI milestones and stuck units.

Options: `--seed N --diff normal --civ britons --aiCiv spanish --speed 24 --url http://… --no-perf --no-match --media`.
Output goes to `/workspace/rts-game/agent-work/rounds/probe-<stamp>/` (report.md, report.json, screenshots, video).
`--media` copies the key screenshots and an mp4 clip to `/workspace/rts-game/media/`.

Art: `tools/pack-assets` re-reads the art folder's `manifest.json` and writes atlases + an index into `public/` (private repo).
