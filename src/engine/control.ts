// Who controls a hero: a human (the engine pauses for their decisions) or the
// AI (the engine auto-resolves them). Kept import-light to avoid module cycles.
import type { GameState, HeroId } from './types';

/** Is this hero's own decision owed by a human? Per hero when the host has set
 *  `aiHeroes` (mixed teams); otherwise the legacy game-wide `humanSide` flag.
 *  Without a `heroId`, true when ANY hero is human. */
export function heroIsHuman(s: GameState, heroId?: HeroId): boolean {
  const ai = s.aiHeroes;
  if (!ai) return s.humanSide === 'Hero';
  if (heroId !== undefined) return !ai.includes(heroId);
  return s.heroes.some((h) => !ai.includes(h.id));
}
