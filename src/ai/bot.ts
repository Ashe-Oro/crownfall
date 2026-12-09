// OWNER: ai
// The scripted "player bot" (kind 'bot'): stands in for a decent human in the headless autotest.
// It reuses the opponent engine with its own profile: a solid, straightforward build order
// (villagers -> houses -> sawpit/granary -> barracks -> age 2 by ~6 min -> range + stable + forge
// upgrades -> age 3 -> rams), it defends its base, then commits to one big, well-timed mixed push
// with rams around minute 14-20 and keeps reinforcing until the enemy has no production buildings.
// Economy sits between Normal and Hard; unlike the AI it does not harass early and does not read
// the enemy composition (no counters) — which is what lets Hard out-play it.
import type { Profile } from './opponent';

export const BOT_PROFILE: Profile = {
  name: 'bot', raid: 0, armyFloor: 0, think: 10, villTarget: [22, 40, 54, 60], allocEvery: 4, allocEff: 1, idleWaste: 0.5,
  ageClick: [240, 600, 1500], ageVills: [16, 32, 44], barracksAt: 250,
  firstAttack: 900, waveInterval: 150, waveSize: 22, waveGrowth: 4, waveMax: 40, maxArmy: [4, 18, 40, 50],
  counters: false, ecoTechs: true, forgeTechs: true, siege: true, castle: false, market: false, towers: [1, 1],
  mob: true, retreatAt: 0.22, extraProd: 1, strongEarly: 0.9, cautious: 0, rams: 4, lateMil: false, allIn: true,
};
