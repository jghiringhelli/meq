import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { beginCombat } from '../src/engine/combat';
import { resolveChoice } from '../src/engine/game';

function setup(human: boolean) {
  const s = freshGame(3);
  s.humanSide = human ? 'Sauron' : 'Hero' as never;
  s.sauron.activePlots = [{ eventId: 'rise-of-the-uruk-hai', step: 1 } as never];
  const hero = s.heroes[0];
  hero.location = 'edoras' as never;
  s.map.monstersAt['edoras'] = ['mon-orc'] as never;
  return { s, hero };
}

describe('Rise of the Uruk-hai', () => {
  it('lets a human Sauron treat a Rohan token as an Uruk-hai', () => {
    const { s, hero } = setup(true);
    let out = beginCombat(s, cat, hero.id, 'mon-orc' as never, 'edoras' as never);
    expect(out.pendingChoice?.kind).toBe('uruk-treat');
    out = resolveChoice(out, cat, 'uruk-yes');
    expect(out.pendingCombat!.defender.treatedAs).toBe('mon-uruk-hai');
    expect(out.pendingCombat!.defender.refId).toBe('mon-orc');
    expect(out.pendingCombat!.defender.life).toBe(cat.monsters['mon-uruk-hai'].health);
  });

  it('keeps the token when Sauron declines', () => {
    const { s, hero } = setup(true);
    let out = beginCombat(s, cat, hero.id, 'mon-orc' as never, 'edoras' as never);
    out = resolveChoice(out, cat, 'uruk-no');
    expect(out.pendingCombat!.defender.treatedAs).toBeUndefined();
  });

  it('does nothing without the plot', () => {
    const { s, hero } = setup(true);
    s.sauron.activePlots = [];
    const out = beginCombat(s, cat, hero.id, 'mon-orc' as never, 'edoras' as never);
    expect(out.pendingChoice?.kind).not.toBe('uruk-treat');
  });
});
