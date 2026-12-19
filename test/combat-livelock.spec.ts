import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { beginCombat } from '../src/engine/combat';
import { resolveChoice } from '../src/engine/game';

describe('combat livelock guard', () => {
  it('a stalled fight ends as a standoff after the round limit', () => {
    let s = freshGame();
    s.humanSide = 'Hero' as never;
    const hero = s.heroes[0];
    s = beginCombat(s, cat, hero.id, 'mon-snaga', hero.location);
    if (s.pendingChoice?.kind === 'combat-prep') s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
    expect(s.pendingChoice?.kind).toBe('combat-card');
    s.pendingCombat!.round = 151;
    s = resolveChoice(s, cat, s.pendingChoice!.options[0].id);
    expect(s.pendingCombat).toBeFalsy();
  });
});
