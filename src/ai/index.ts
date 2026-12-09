// OWNER: ai
// Brain factory: the AI opponent (kind 'ai', three difficulties) and the scripted player bot (kind 'bot').
import type { Difficulty, Sim } from '../sim/types';
import { Opponent, PROFILES } from './opponent';
import { BOT_PROFILE } from './bot';

export interface Brain {
  /** Called once per sim tick (20 Hz) right after sim.step(). Work is staggered internally. */
  update(): void;
}

export function createBrain(sim: Sim, me: number, kind: 'ai' | 'bot', difficulty: Difficulty): Brain {
  if (kind === 'bot') return new Opponent(sim, me, BOT_PROFILE);
  return new Opponent(sim, me, PROFILES[difficulty] ?? PROFILES.normal);
}

export { PROFILES, BOT_PROFILE };
export type { Profile, BrainInfo } from './opponent';
