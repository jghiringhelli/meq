import { describe, it, expect } from 'vitest';
import { cat, freshGame, toHeroActions } from './helpers';
import { missionAware, mulberry32 } from '../src/engine/heroAI';
import { playHeroTurnSummary, heroLogLines } from '../src/play/heroSummary';

describe('AI hero turn summary', () => {
  it('plays the heroes\' whole turn in one go and lists what happened', () => {
    let s = toHeroActions(freshGame());
    s.humanSide = 'Sauron';
    expect(s.activeSide).toBe('Hero');
    const from = s.log.length;
    const r = playHeroTurnSummary(s, cat, missionAware, mulberry32(1), () => true, from);
    expect(r.state.log.length).toBeGreaterThan(from);
    expect(r.lines).toEqual(heroLogLines(r.state, from));
    expect(r.lines.length).toBeGreaterThan(0);
    // The turn stopped only because control returned to Sauron, the game ended, or a Sauron decision is pending.
    const r2 = r.state;
    expect(r2.activeSide !== 'Hero' || !!r2.winner || !!r2.pendingCombatOrPeril || !!r2.pendingPerilPick || !!r2.pendingReveal
      || !!r2.pendingCombat || !!r2.pendingTree || !!r2.sauronCombatInfluence || !!r2.pendingShadowReaction || !!r2.pendingChoice
      || !!r2.pendingFinaleChampion).toBe(true);
  });

  it('heroLogLines drops phase and setup entries', () => {
    const s = freshGame();
    s.log.push({ type: 'phase', detail: 'P', side: 'Hero' } as never, { type: 'move', detail: 'M', side: 'Hero' } as never);
    expect(heroLogLines(s, s.log.length - 2)).toEqual(['M']);
  });
});

