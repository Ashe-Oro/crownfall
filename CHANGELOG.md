# Changelog

## v0.2.0 — 2026-12-08 (polish)

- **Fixed a pathing deadlock**: the AI or bot could place a building across the forest trail and seal its own army in. Site search now refuses any footprint that cuts the route to the enemy.
- **AI**: Normal raids earlier (~9.5 min), keeps adding villagers to 40/50 and sends more waves. Hard attacks earlier, gathers 15% faster and now beats the scripted bot 4/5. All AIs keep more villagers on wood. The AI scout shows up near your base early.
- **Map**: the forest trail and the expansion trails are wider, so armies no longer walk single file.
- **UI**: a "Next:" goal line guides the opening minutes. The attack-alert toast can be clicked to jump to the fight.
- **Readability**: a stronger team rim under units, and team-coloured HP bars on units in combat. The gold pile now reads as gold, not copper.
- **Probe**: new checks for the goal line and the attack-toast jump. `--mediaDir` option.

## v0.1.0 — 2026-12-08 (phase 1)

First playable Merefold: one full match against the AI, start to finish.

- **Peoples**: Britons, Spanish, Chinese, Aztec, each with a unique unit, a unique hall, a wonder and small bonuses. Aztecs have no cavalry (eagle runners) and carried siege.
- **Economy**: villagers gather food (berries, deer, fish, fields), wood, gold and stone and drop off at the town hall or camps. Houses raise the pop cap (max 200). Buildings go through foundation, 25/50/75% and finished stages.
- **Ages**: Hearth → Palisade → Guildhall → Crown. Each costs resources and time at the town hall and unlocks buildings, units and techs (Bow-saw Crews, Ox Yokes, Quarry Wedges, Fletched Shafts and more).
- **Military**: swords, spears, archers, riders or eagles, healers, rams, mangonels, trebuchets, watchtowers and the keep. Counters: spear > cavalry > archer > infantry, and siege > buildings.
- **Map**: "two glades and a river bend", 64×64 with one ford. Fog of war (unexplored, explored with remembered buildings, visible) and a minimap that shows fog.
- **AI opponent**: Easy, Normal and Hard. It builds its economy, advances ages, expands with camps, counters what it sees, sends attack waves and defends.
- **Win/lose**: destroy every enemy production building, or build a wonder and hold it. Victory and defeat screens show stats.
- **Controls**: select, box select, double-click, smart right-click, shift-queue, control groups, build and train hotkeys, attack-move, rally points, edge, WASD or arrow scroll, minimap jump, Space, H, Esc, pause and mute.
- **Presentation**: watercolor-paper UI, real PixelLab art packed from manifest.json, per-player team-colour recolouring, WebAudio SFX and an ambient loop.
- **Tools**: `npm run simtest`, `tools/aimatch.ts` (headless matches and balance matrix), `tools/probe` (Playwright real-input probe, perf, recorded match), and `?autotest` / `?quick` / `?debug` URL modes.

### Fixed in this round
- World clicks never reached the game: the full-screen HUD layer captured pointer events, so only the minimap and buttons worked.
- Command buttons were rebuilt whenever affordability changed, which could swallow a click. They now update in place.
- AI: barracks sat idle when the preferred unit was unaffordable (fallback threshold bug). Hard was retuned and now beats the scripted bot in some matches. Normal attacks more often.
- Empty command panel now shows a hint.
