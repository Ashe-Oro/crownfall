// OWNER: integration (game design data — tune here; log old→new in agent-work/DECISIONS.md)
// All numbers and names are original to Merefold.
import type { CivId, Cost, Res } from '../sim/types';

export const AGE_NAMES = ['', 'Hearth Age', 'Palisade Age', 'Guildhall Age', 'Crown Age'] as const;

export const START_RES: Record<Res, number> = { food: 250, wood: 250, gold: 100, stone: 150 };
export const POP_CAP_MAX = 200;
export const WONDER_HOLD_SEC = 300;

/** Tags drive counters (bonus damage) and tech targeting. */
export type Tag =
  | 'villager' | 'infantry' | 'spear' | 'archer' | 'cavalry' | 'eagle' | 'monk' | 'siege' | 'unique'
  | 'military' | 'foot' | 'mounted' | 'ranged' | 'building' | 'tower' | 'scout';

export type DamageType = 'melee' | 'pierce' | 'siege';

export interface UnitDef {
  id: string;
  name: string;
  /** Per-civ display name override. */
  civName?: Partial<Record<CivId, string>>;
  desc: string;
  tags: Tag[];
  /** Asset line (see docs/CONTRACT.md): villager | inf | spear | archer | cav | monk | unique | ram | mangonel | scorpion | trebuchet */
  art: string;
  artScale?: number;
  cost: Cost;
  time: number; // seconds to train
  hp: number;
  atk: number;
  atkType: DamageType;
  range: number; // cells; 0 = melee
  minRange?: number;
  reload: number; // seconds between attacks
  armor: [number, number]; // [melee, pierce]
  speed: number; // cells / second
  los: number; // sight radius in cells
  radius: number; // collision radius in cells
  bonus?: Partial<Record<Tag, number>>; // flat extra damage vs tags
  splash?: number; // radius in cells of area damage
  proj?: 'arrow' | 'bolt' | 'stone' | 'fire';
  heal?: number; // hp / second healed on friendly units in range
  age: 1 | 2 | 3 | 4;
  trainedAt: string; // building id
  /** Only these civs get the unit (omit = all). */
  civs?: CivId[];
  /** These civs do NOT get the unit. */
  notCivs?: CivId[];
  hotkey: string;
  /** Icon: 'ui/icon/<name>' key or 'unit' to use the unit's own south still. */
  icon?: string;
}

const U = (d: UnitDef) => d;

export const UNITS: Record<string, UnitDef> = {
  villager: U({
    id: 'villager', name: 'Villager', desc: 'Gathers, builds and repairs.',
    tags: ['villager', 'foot'], art: 'villager', cost: { food: 50 }, time: 20,
    hp: 30, atk: 3, atkType: 'melee', range: 0, reload: 1.6, armor: [0, 0], speed: 1.15, los: 5, radius: 0.22,
    bonus: { building: 2 }, age: 1, trainedAt: 'town', hotkey: 'Q',
  }),
  scout: U({
    id: 'scout', name: 'Outrider', desc: 'Fast, sharp-eyed scout. Weak in a fight.',
    tags: ['cavalry', 'mounted', 'military', 'scout'], art: 'cav', artScale: 0.92, cost: { food: 70 }, time: 22,
    hp: 55, atk: 4, atkType: 'melee', range: 0, reload: 1.6, armor: [0, 2], speed: 2.1, los: 9, radius: 0.28,
    age: 1, trainedAt: 'stable', notCivs: ['aztec'], hotkey: 'W',
  }),
  runner: U({
    id: 'runner', name: 'Eagle Runner', desc: 'Swift scout on foot. Weak in a fight.',
    tags: ['eagle', 'foot', 'military', 'scout'], art: 'cav', artScale: 0.92, cost: { food: 60 }, time: 20,
    hp: 45, atk: 4, atkType: 'melee', range: 0, reload: 1.5, armor: [0, 2], speed: 1.9, los: 9, radius: 0.22,
    age: 1, trainedAt: 'stable', civs: ['aztec'], hotkey: 'W',
  }),
  sword: U({
    id: 'sword', name: 'Swordsman', civName: { aztec: 'Obsidian Blade' }, desc: 'Sturdy line infantry. Beats spearmen, good against buildings.',
    tags: ['infantry', 'foot', 'military'], art: 'inf', cost: { food: 55, gold: 25 }, time: 18,
    hp: 58, atk: 7, atkType: 'melee', range: 0, reload: 1.5, armor: [1, 0], speed: 1.15, los: 6, radius: 0.24,
    bonus: { building: 3, spear: 2, eagle: 3 }, age: 1, trainedAt: 'barracks', hotkey: 'Q',
  }),
  spear: U({
    id: 'spear', name: 'Spearman', desc: 'Cheap. Skewers cavalry; loses to swords and arrows.',
    tags: ['spear', 'infantry', 'foot', 'military'], art: 'spear', cost: { food: 30, wood: 30 }, time: 16,
    hp: 46, atk: 4, atkType: 'melee', range: 0, reload: 1.7, armor: [0, 0], speed: 1.25, los: 6, radius: 0.24,
    bonus: { cavalry: 15, eagle: 2 }, age: 1, trainedAt: 'barracks', hotkey: 'W',
  }),
  archer: U({
    id: 'archer', name: 'Archer', desc: 'Ranged. Shreds infantry and spears; run down by cavalry.',
    tags: ['archer', 'foot', 'military', 'ranged'], art: 'archer', cost: { wood: 30, gold: 40 }, time: 20,
    hp: 32, atk: 6, atkType: 'pierce', range: 5, reload: 1.6, armor: [0, 0], speed: 1.2, los: 7, radius: 0.22,
    bonus: { spear: 2 }, proj: 'arrow', age: 2, trainedAt: 'range', hotkey: 'Q',
  }),
  rider: U({
    id: 'rider', name: 'Rider', civName: { spanish: 'Jinete', chinese: 'Steppe Lancer' }, desc: 'Fast cavalry. Tramples archers and siege; dies to spears.',
    tags: ['cavalry', 'mounted', 'military'], art: 'cav', cost: { food: 70, gold: 65 }, time: 26,
    hp: 115, atk: 9, atkType: 'melee', range: 0, reload: 1.6, armor: [1, 3], speed: 1.9, los: 6, radius: 0.3,
    bonus: { archer: 3, siege: 6 }, age: 2, trainedAt: 'stable', notCivs: ['aztec'], hotkey: 'Q',
  }),
  eagle: U({
    id: 'eagle', name: 'Eagle Warrior', desc: 'Swift foot raider that fills the cavalry role. Shrugs off arrows.',
    tags: ['eagle', 'foot', 'military'], art: 'cav', cost: { food: 40, gold: 55 }, time: 22,
    hp: 72, atk: 8, atkType: 'melee', range: 0, reload: 1.5, armor: [0, 4], speed: 1.65, los: 7, radius: 0.24,
    bonus: { archer: 4, siege: 6, monk: 4 }, age: 2, trainedAt: 'stable', civs: ['aztec'], hotkey: 'Q',
  }),
  monk: U({
    id: 'monk', name: 'Healer', civName: { britons: 'Friar', spanish: 'Padre', chinese: 'Sage', aztec: 'Tlamatini' }, desc: 'Slowly heals nearby wounded units.',
    tags: ['monk', 'foot'], art: 'monk', cost: { gold: 90 }, time: 30,
    hp: 30, atk: 0, atkType: 'melee', range: 4, reload: 1, armor: [0, 0], speed: 0.95, los: 7, radius: 0.22,
    heal: 2.5, age: 3, trainedAt: 'monastery', hotkey: 'Q',
  }),
  ram: U({
    id: 'ram', name: 'Battering Ram', civName: { aztec: 'Carried Log Ram' }, desc: 'Breaks buildings. Arrows barely scratch it; swords and riders wreck it.',
    tags: ['siege', 'military'], art: 'ram', cost: { wood: 130, gold: 60 }, time: 32,
    hp: 280, atk: 3, atkType: 'siege', range: 0, reload: 2.6, armor: [-2, 30], speed: 0.8, los: 4, radius: 0.36,
    bonus: { building: 48 }, age: 3, trainedAt: 'barracks', hotkey: 'E',
  }),
  mangonel: U({
    id: 'mangonel', name: 'Mangonel', civName: { aztec: 'Lashed Sling Frame' }, desc: 'Lobs stones that burst over an area. Deadly to clumped archers.',
    tags: ['siege', 'military', 'ranged'], art: 'mangonel', cost: { wood: 150, gold: 120 }, time: 40,
    hp: 60, atk: 34, atkType: 'siege', range: 6.5, minRange: 2, reload: 5.5, armor: [0, 6], speed: 0.7, los: 8, radius: 0.36,
    bonus: { building: 20 }, splash: 1.1, proj: 'stone', age: 3, trainedAt: 'castle', hotkey: 'Q',
  }),
  trebuchet: U({
    id: 'trebuchet', name: 'Trebuchet', civName: { aztec: 'Tall Pole Sling' }, desc: 'Out-ranges everything. Only good against buildings.',
    tags: ['siege', 'military', 'ranged'], art: 'trebuchet', cost: { wood: 200, gold: 200 }, time: 50,
    hp: 80, atk: 12, atkType: 'siege', range: 11, minRange: 3, reload: 7, armor: [0, 8], speed: 0.55, los: 12, radius: 0.4,
    bonus: { building: 110 }, splash: 0.5, proj: 'stone', age: 4, trainedAt: 'castle', hotkey: 'W',
  }),
  // ---- unique units (trained at each civ's unique building, id 'special') ----
  fenwatch: U({
    id: 'fenwatch', name: 'Fen Watch', desc: 'Britons unique: long-cloaked bowman who out-ranges other archers.',
    tags: ['archer', 'foot', 'military', 'ranged', 'unique'], art: 'unique', cost: { wood: 40, gold: 55 }, time: 22,
    hp: 40, atk: 6, atkType: 'pierce', range: 6, reload: 1.9, armor: [0, 1], speed: 1.15, los: 8, radius: 0.22,
    bonus: { spear: 2 }, proj: 'arrow', age: 3, trainedAt: 'special', civs: ['britons'], hotkey: 'Q',
  }),
  bellguard: U({
    id: 'bellguard', name: 'Bellguard', desc: 'Spanish unique: slow plate-armoured footman that soaks up punishment.',
    tags: ['infantry', 'foot', 'military', 'unique'], art: 'unique', cost: { food: 70, gold: 55 }, time: 24,
    hp: 105, atk: 10, atkType: 'melee', range: 0, reload: 1.7, armor: [3, 3], speed: 1.0, los: 6, radius: 0.25,
    bonus: { building: 4, spear: 2, eagle: 3 }, age: 3, trainedAt: 'special', civs: ['spanish'], hotkey: 'Q',
  }),
  firelance: U({
    id: 'firelance', name: 'Fire-lance Guard', desc: 'Chinese unique: a short gout of flame scorches everything in front of him.',
    tags: ['infantry', 'foot', 'military', 'unique'], art: 'unique', cost: { food: 55, gold: 60 }, time: 24,
    hp: 64, atk: 11, atkType: 'melee', range: 1.6, reload: 2.2, armor: [1, 1], speed: 1.15, los: 6, radius: 0.24,
    bonus: { infantry: 3, building: 3 }, splash: 0.8, proj: 'fire', age: 3, trainedAt: 'special', civs: ['chinese'], hotkey: 'Q',
  }),
  jaguar: U({
    id: 'jaguar', name: 'Jaguar Runner', desc: 'Aztec unique: pounces on enemy infantry.',
    tags: ['infantry', 'foot', 'military', 'unique'], art: 'unique', cost: { food: 60, gold: 45 }, time: 20,
    hp: 78, atk: 9, atkType: 'melee', range: 0, reload: 1.4, armor: [1, 1], speed: 1.45, los: 6, radius: 0.24,
    bonus: { infantry: 8, building: 2 }, age: 3, trainedAt: 'special', civs: ['aztec'], hotkey: 'Q',
  }),
};

export interface BuildingDef {
  id: string;
  name: string;
  civName?: Partial<Record<CivId, string>>;
  desc: string;
  /** Asset kind (see docs/CONTRACT.md). */
  art: string;
  size: number; // footprint cells per side
  cost: Cost;
  time: number; // seconds for ONE builder (n builders: rate = n^0.8)
  hp: number;
  armor: [number, number];
  los: number;
  age: 1 | 2 | 3 | 4;
  pop?: number; // population room provided
  dropoff?: Res[]; // accepts these resources
  /** Ranged attack (towers, town, castle). */
  atk?: number;
  range?: number;
  reload?: number;
  /** Is a "production" building for the conquest victory check. */
  production?: boolean;
  /** Max count per player (wonder: 1). */
  limit?: number;
  /** Walkable by gatherers (farm). */
  walkable?: boolean;
  hotkey: string;
  /** Build-menu page: 0 = economy, 1 = military. */
  page: 0 | 1;
}

const B = (d: BuildingDef) => d;

export const BUILDINGS: Record<string, BuildingDef> = {
  town: B({
    id: 'town', name: 'Town Hall', civName: { britons: 'Moot Hall', spanish: 'Plaza Hall', chinese: 'Yamen', aztec: 'Council House' },
    desc: 'Trains villagers, advances the age, takes any resource. Shoots at raiders.',
    art: 'town', size: 4, cost: { wood: 300, stone: 150 }, time: 150, hp: 2600, armor: [3, 9], los: 9, age: 3,
    pop: 6, dropoff: ['food', 'wood', 'gold', 'stone'], atk: 6, range: 6.5, reload: 2, production: true, hotkey: 'T', page: 0,
  }),
  house: B({
    id: 'house', name: 'House', desc: 'Room for 5 more people.',
    art: 'house', size: 2, cost: { wood: 30 }, time: 22, hp: 600, armor: [1, 8], los: 3, age: 1, pop: 5, hotkey: 'Q', page: 0,
  }),
  mill: B({
    id: 'mill', name: 'Granary', desc: 'Drop-off for food. Build beside berries, deer or farms. Farming upgrades.',
    art: 'mill', size: 2, cost: { wood: 90 }, time: 30, hp: 700, armor: [1, 8], los: 5, age: 1, dropoff: ['food'], hotkey: 'W', page: 0,
  }),
  lumbercamp: B({
    id: 'lumbercamp', name: 'Sawpit', desc: 'Drop-off for wood. Build at the forest edge. Woodcutting upgrades.',
    art: 'lumbercamp', size: 2, cost: { wood: 90 }, time: 30, hp: 700, armor: [1, 8], los: 5, age: 1, dropoff: ['wood'], hotkey: 'E', page: 0,
  }),
  minecamp: B({
    id: 'minecamp', name: 'Delvers\' Hut', desc: 'Drop-off for gold and stone. Mining upgrades.',
    art: 'minecamp', size: 2, cost: { wood: 90 }, time: 30, hp: 700, armor: [1, 8], los: 5, age: 1, dropoff: ['gold', 'stone'], hotkey: 'R', page: 0,
  }),
  farm: B({
    id: 'farm', name: 'Field', desc: 'Endless (slow) food for one villager. Place near a Granary or Town Hall.',
    art: 'farm', size: 2, cost: { wood: 60 }, time: 14, hp: 300, armor: [0, 8], los: 2, age: 1, walkable: true, hotkey: 'A', page: 0,
  }),
  market: B({
    id: 'market', name: 'Market', desc: 'Buy and sell resources for gold.',
    art: 'market', size: 3, cost: { wood: 160 }, time: 45, hp: 1100, armor: [1, 8], los: 6, age: 2, hotkey: 'S', page: 0,
  }),
  smith: B({
    id: 'smith', name: 'Forge', desc: 'Weapon and armour upgrades.',
    art: 'smith', size: 3, cost: { wood: 150 }, time: 40, hp: 1200, armor: [1, 8], los: 6, age: 2, production: false, hotkey: 'D', page: 0,
  }),
  monastery: B({
    id: 'monastery', name: 'Cloister', civName: { chinese: 'Hill Shrine', aztec: 'Calmecac' }, desc: 'Trains healers.',
    art: 'monastery', size: 3, cost: { wood: 180, stone: 40 }, time: 50, hp: 1200, armor: [1, 8], los: 6, age: 3, production: true, hotkey: 'F', page: 0,
  }),
  wonder: B({
    id: 'wonder', name: 'Wonder',
    civName: { britons: 'Abbey of the Long Nave', spanish: 'Court of Bells', chinese: 'Hall of Ten Thousand Lanterns', aztec: 'Stair of the Four Winds' },
    desc: 'Finish it and keep it standing for five minutes to win.',
    art: 'wonder', size: 5, cost: { wood: 1000, stone: 800, gold: 800 }, time: 520, hp: 4200, armor: [3, 10], los: 8, age: 4, limit: 1, hotkey: 'Z', page: 0,
  }),
  barracks: B({
    id: 'barracks', name: 'Barracks', desc: 'Trains swordsmen, spearmen and rams.',
    art: 'barracks', size: 3, cost: { wood: 150 }, time: 42, hp: 1300, armor: [1, 8], los: 6, age: 1, production: true, hotkey: 'Q', page: 1,
  }),
  range: B({
    id: 'range', name: 'Archery Range', civName: { aztec: 'Dart Yard', chinese: 'Archery Court' }, desc: 'Trains archers.',
    art: 'range', size: 3, cost: { wood: 170 }, time: 42, hp: 1200, armor: [1, 8], los: 6, age: 2, production: true, hotkey: 'W', page: 1,
  }),
  stable: B({
    id: 'stable', name: 'Stable', civName: { aztec: 'Eagle Lodge' }, desc: 'Trains scouts and riders.',
    art: 'stable', size: 3, cost: { wood: 170 }, time: 42, hp: 1200, armor: [1, 8], los: 6, age: 1, production: true, hotkey: 'E', page: 1,
  }),
  tower: B({
    id: 'tower', name: 'Watchtower', desc: 'Shoots arrows at enemies in range.',
    art: 'tower', size: 1, cost: { stone: 110, wood: 40 }, time: 45, hp: 900, armor: [2, 9], los: 9, age: 2,
    atk: 7, range: 7, reload: 1.8, hotkey: 'R', page: 1,
  }),
  special: B({
    id: 'special', name: 'Unique Hall',
    civName: { britons: 'Fenwarden Lodge', spanish: 'Bell Court', chinese: 'Lantern Pavilion', aztec: 'Jaguar House' },
    desc: 'Trains your people\'s unique unit.',
    art: 'special', size: 3, cost: { wood: 200, stone: 60 }, time: 55, hp: 1500, armor: [2, 8], los: 6, age: 3, production: true, hotkey: 'A', page: 1,
  }),
  castle: B({
    id: 'castle', name: 'Keep', civName: { spanish: 'Alcazaba', chinese: 'Gate Fort', aztec: 'Stone Precinct' },
    desc: 'Fortress. Rains arrows, builds mangonels and trebuchets.',
    art: 'castle', size: 4, cost: { stone: 520, wood: 120 }, time: 170, hp: 3800, armor: [4, 10], los: 10, age: 3,
    atk: 9, range: 8, reload: 1.2, production: true, hotkey: 'S', page: 1,
  }),
};

export interface TechEffect {
  /** Unit tags the effect applies to ('*' = all units, 'building' = buildings). */
  tags?: (Tag | '*')[];
  stat:
    | 'atk' | 'range' | 'hp' | 'armorMelee' | 'armorPierce' | 'speed' | 'los'
    | 'gather.food' | 'gather.wood' | 'gather.gold' | 'gather.stone' | 'gather.farm'
    | 'carry' | 'buildRate' | 'trainTime';
  add?: number;
  mul?: number;
}

export interface TechDef {
  id: string;
  name: string;
  desc: string;
  cost: Cost;
  time: number;
  age: 1 | 2 | 3 | 4; // age required to START researching
  at: string; // building id
  effects: TechEffect[];
  requires?: string; // tech id
  hotkey: string;
  /** Age-up techs set player.age to this. */
  setsAge?: 2 | 3 | 4;
}

const T = (d: TechDef) => d;

export const TECHS: Record<string, TechDef> = {
  age2: T({ id: 'age2', name: 'Advance to the Palisade Age', desc: 'Unlocks archers, riders, towers, the Forge and Market.', cost: { food: 450 }, time: 55, age: 1, at: 'town', effects: [], setsAge: 2, hotkey: 'Z' }),
  age3: T({ id: 'age3', name: 'Advance to the Guildhall Age', desc: 'Unlocks the Keep, siege, healers and your unique unit.', cost: { food: 750, gold: 250 }, time: 75, age: 2, at: 'town', effects: [], setsAge: 3, hotkey: 'Z' }),
  age4: T({ id: 'age4', name: 'Advance to the Crown Age', desc: 'Unlocks trebuchets, the last upgrades and the Wonder.', cost: { food: 1000, gold: 650 }, time: 95, age: 3, at: 'town', effects: [], setsAge: 4, hotkey: 'Z' }),
  handcarts: T({ id: 'handcarts', name: 'Hand Carts', desc: 'Villagers carry +4 and walk 10% faster.', cost: { food: 150, wood: 50 }, time: 35, age: 2, at: 'town', effects: [{ tags: ['villager'], stat: 'carry', add: 4 }, { tags: ['villager'], stat: 'speed', mul: 1.1 }], hotkey: 'X' }),
  watchbells: T({ id: 'watchbells', name: 'Watch Bells', desc: 'Buildings see +3 further; towers and halls +1 range.', cost: { food: 100, gold: 75 }, time: 30, age: 2, at: 'town', effects: [{ tags: ['building'], stat: 'los', add: 3 }, { tags: ['building'], stat: 'range', add: 1 }], hotkey: 'C' }),
  bowsaw: T({ id: 'bowsaw', name: 'Bow-saw Crews', desc: 'Woodcutters work 20% faster.', cost: { food: 100, wood: 50 }, time: 30, age: 2, at: 'lumbercamp', effects: [{ stat: 'gather.wood', mul: 1.2 }], hotkey: 'Q' }),
  twohandsaw: T({ id: 'twohandsaw', name: 'Pit-saw Teams', desc: 'Woodcutters work a further 20% faster.', cost: { food: 180, wood: 100 }, time: 45, age: 3, at: 'lumbercamp', requires: 'bowsaw', effects: [{ stat: 'gather.wood', mul: 1.2 }], hotkey: 'Q' }),
  oxyokes: T({ id: 'oxyokes', name: 'Ox Yokes', desc: 'Fields yield 25% faster.', cost: { food: 80, wood: 80 }, time: 30, age: 2, at: 'mill', effects: [{ stat: 'gather.farm', mul: 1.25 }], hotkey: 'Q' }),
  threefield: T({ id: 'threefield', name: 'Three-field Rotation', desc: 'Fields yield a further 20% faster.', cost: { food: 160, wood: 140 }, time: 45, age: 3, at: 'mill', requires: 'oxyokes', effects: [{ stat: 'gather.farm', mul: 1.2 }], hotkey: 'Q' }),
  quarrywedges: T({ id: 'quarrywedges', name: 'Quarry Wedges', desc: 'Gold and stone miners work 20% faster.', cost: { food: 100, wood: 80 }, time: 30, age: 2, at: 'minecamp', effects: [{ stat: 'gather.gold', mul: 1.2 }, { stat: 'gather.stone', mul: 1.2 }], hotkey: 'Q' }),
  fletchedshafts: T({ id: 'fletchedshafts', name: 'Fletched Shafts', desc: 'Archers and towers: +1 attack, +1 range.', cost: { food: 100, gold: 60 }, time: 35, age: 2, at: 'smith', effects: [{ tags: ['archer', 'building'], stat: 'atk', add: 1 }, { tags: ['archer'], stat: 'range', add: 1 }], hotkey: 'Q' }),
  needlepoints: T({ id: 'needlepoints', name: 'Needle Points', desc: 'Archers and towers: +2 attack.', cost: { food: 200, gold: 120 }, time: 45, age: 3, at: 'smith', requires: 'fletchedshafts', effects: [{ tags: ['archer', 'building'], stat: 'atk', add: 2 }], hotkey: 'Q' }),
  temperedblades: T({ id: 'temperedblades', name: 'Tempered Blades', desc: 'Infantry, spears and cavalry: +2 attack.', cost: { food: 120, gold: 60 }, time: 35, age: 2, at: 'smith', effects: [{ tags: ['infantry', 'cavalry', 'eagle'], stat: 'atk', add: 2 }], hotkey: 'W' }),
  patternwelding: T({ id: 'patternwelding', name: 'Pattern Welding', desc: 'Infantry, spears and cavalry: +2 attack.', cost: { food: 220, gold: 130 }, time: 45, age: 3, at: 'smith', requires: 'temperedblades', effects: [{ tags: ['infantry', 'cavalry', 'eagle'], stat: 'atk', add: 2 }], hotkey: 'W' }),
  quiltedjacks: T({ id: 'quiltedjacks', name: 'Quilted Jacks', desc: 'All soldiers: +1 melee and +1 pierce armour.', cost: { food: 120, gold: 50 }, time: 35, age: 2, at: 'smith', effects: [{ tags: ['infantry', 'archer', 'cavalry', 'eagle'], stat: 'armorMelee', add: 1 }, { tags: ['infantry', 'archer', 'cavalry', 'eagle'], stat: 'armorPierce', add: 1 }], hotkey: 'E' }),
  mailshirts: T({ id: 'mailshirts', name: 'Mail Shirts', desc: 'All soldiers: +1 melee and +2 pierce armour.', cost: { food: 220, gold: 120 }, time: 45, age: 3, at: 'smith', requires: 'quiltedjacks', effects: [{ tags: ['infantry', 'archer', 'cavalry', 'eagle'], stat: 'armorMelee', add: 1 }, { tags: ['infantry', 'archer', 'cavalry', 'eagle'], stat: 'armorPierce', add: 2 }], hotkey: 'E' }),
  farriers: T({ id: 'farriers', name: 'Farrier\'s Nails', desc: 'Riders, scouts and eagles: +20 HP and 8% faster.', cost: { food: 150, gold: 80 }, time: 40, age: 3, at: 'stable', effects: [{ tags: ['cavalry', 'eagle'], stat: 'hp', add: 20 }, { tags: ['cavalry', 'eagle'], stat: 'speed', mul: 1.08 }], hotkey: 'E' }),
  mastermasons: T({ id: 'mastermasons', name: 'Master Masons', desc: 'Buildings +20% HP; villagers build 20% faster.', cost: { wood: 150, stone: 100 }, time: 45, age: 3, at: 'town', effects: [{ tags: ['building'], stat: 'hp', mul: 1.2 }, { stat: 'buildRate', mul: 1.2 }], hotkey: 'V' }),
};

export interface CivDef {
  id: CivId;
  name: string;
  /** Asset prefix: br | sp | ch | az */
  art: 'br' | 'sp' | 'ch' | 'az';
  blurb: string;
  bonuses: string[]; // display text
  unique: string; // unit id
  /** Always-on effects (same shape as tech effects). */
  effects: TechEffect[];
  /** Extra starting villagers / resource deltas. */
  startVillagers: number;
  startResDelta?: Cost;
}

export const CIVS: Record<CivId, CivDef> = {
  britons: {
    id: 'britons', name: 'Britons', art: 'br',
    blurb: 'Timber halls and long bows from the fen country.',
    bonuses: ['Archers and Fen Watch: +1 range', 'Woodcutters work 10% faster'],
    unique: 'fenwatch', startVillagers: 3,
    effects: [{ tags: ['archer'], stat: 'range', add: 1 }, { stat: 'gather.wood', mul: 1.1 }],
  },
  spanish: {
    id: 'spanish', name: 'Spanish', art: 'sp',
    blurb: 'Limewashed courts, plate harness and patient masons.',
    bonuses: ['Gold miners work 15% faster', 'Villagers build 25% faster'],
    unique: 'bellguard', startVillagers: 3,
    effects: [{ stat: 'gather.gold', mul: 1.15 }, { stat: 'buildRate', mul: 1.25 }],
  },
  chinese: {
    id: 'chinese', name: 'Chinese', art: 'ch',
    blurb: 'Crowded yards, terraced fields and fire in a bamboo tube.',
    bonuses: ['Start with 4 villagers (but 60 less food)', 'Fields yield 15% faster'],
    unique: 'firelance', startVillagers: 4, startResDelta: { food: -60 },
    effects: [{ stat: 'gather.farm', mul: 1.15 }],
  },
  aztec: {
    id: 'aztec', name: 'Aztec', art: 'az',
    blurb: 'No horses, no wheels — eagle runners and carried siege.',
    bonuses: ['Villagers carry +3', 'Foot soldiers train 15% faster', 'Eagle Warriors replace cavalry'],
    unique: 'jaguar', startVillagers: 3,
    effects: [{ tags: ['villager'], stat: 'carry', add: 3 }, { tags: ['foot'], stat: 'trainTime', mul: 0.85 }],
  },
};

/** Base gather rates (resource units per second per villager) and node sizes. */
export const GATHER = {
  carry: 10,
  rate: { berries: 0.42, deer: 0.46, boar: 0.46, fish: 0.38, farm: 0.34, 'tree-oak': 0.4, 'tree-pine': 0.4, gold: 0.37, stone: 0.34 } as Record<string, number>,
  amount: { berries: 160, deer: 140, boar: 300, fish: 320, 'tree-oak': 110, 'tree-pine': 90, gold: 800, stone: 700 } as Record<string, number>,
  yields: { berries: 'food', deer: 'food', boar: 'food', fish: 'food', farm: 'food', 'tree-oak': 'wood', 'tree-pine': 'wood', gold: 'gold', stone: 'stone' } as Record<string, Res>,
};

/** Market: sell 100 → gold, buy 100 ← gold. */
export const MARKET = { sellGets: 65, buyCosts: 140, lot: 100 };

export function unitName(id: string, civ: CivId): string {
  const d = UNITS[id];
  return d?.civName?.[civ] ?? d?.name ?? id;
}
export function buildingName(id: string, civ: CivId): string {
  const d = BUILDINGS[id];
  return d?.civName?.[civ] ?? d?.name ?? id;
}
/** Is unit `id` available to `civ` at all? */
export function civHasUnit(id: string, civ: CivId): boolean {
  const d = UNITS[id];
  if (!d) return false;
  if (d.civs && !d.civs.includes(civ)) return false;
  if (d.notCivs && d.notCivs.includes(civ)) return false;
  return true;
}
