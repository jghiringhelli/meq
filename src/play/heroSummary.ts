import type { Catalog, GameState } from '../engine/types';
import {
  advanceHeroSide, applyHeroAction,
  type HeroAction, type HeroStrategy, type Rng,
} from '../engine/heroAI';

export type HeroStepMode = 'step' | 'summary';
const KEY = 'meq.heroStepMode.v1';

export function loadHeroStepMode(): HeroStepMode {
  try { return localStorage.getItem(KEY) === 'summary' ? 'summary' : 'step'; } catch { return 'step'; }
}
export function saveHeroStepMode(m: HeroStepMode): void {
  try { localStorage.setItem(KEY, m); } catch { /* storage unavailable: per-session only */ }
}

/** Log lines a human Sauron may see about the heroes' turn (same filter as the step panel). */
export function heroLogLines(s: GameState, from: number): string[] {
  return s.log.slice(Math.max(0, from))
    .filter((e) => e.type !== 'phase' && e.type !== 'setup')
    .map((e) => e.detail);
}

/**
 * Play the AI heroes' whole turn in one go, stopping at the same points as the
 * step-by-step driver (decisions that belong to a human). Returns the new state
 * and the lines describing what happened since log index `from`.
 */
export function playHeroTurnSummary(
  s: GameState, cat: Catalog, strat: HeroStrategy, rng: Rng,
  isAiHero: (id: string) => boolean, from: number, maxActions = 400,
): { state: GameState; lines: string[] } {
  for (let i = 0; i < maxActions; i++) {
    const peek: { heroId?: string; act?: HeroAction } = {};
    s = advanceHeroSide(s, cat, strat, rng, isAiHero, 5000, peek);
    if (!peek.act || !peek.heroId) break;
    s = applyHeroAction(s, cat, peek.heroId, peek.act);
  }
  return { state: s, lines: heroLogLines(s, from) };
}
