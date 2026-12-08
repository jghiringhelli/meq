import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { beginCombat } from '../src/engine/combat';
import { resolveChoice } from '../src/engine/game';

function startFight() {
  const s = freshGame(3);
  s.humanSide = 'Hero' as never;
  const hero = s.heroes[0];
  hero.location = 'edoras' as never;
  s.map.monstersAt['edoras'] = ['mon-orc'] as never;
  let out = beginCombat(s, cat, hero.id, 'mon-orc' as never, 'edoras' as never);
  if (out.pendingChoice?.kind === 'combat-prep') out = resolveChoice(out, cat, 'prep-0');
  expect(out.pendingChoice?.kind).toBe('combat-card');
  return { out, hero };
}

describe('combat decisions', () => {
  it('Heightened Senses asks a human hero to declare a type', () => {
    const { out, hero } = startFight();
    out.pendingCombat!.attacker.hand = ['cmb-skill-heightened-senses', ...out.pendingCombat!.attacker.hand];
    out.pendingCombat!.attacker.strength = 40;
    let next = resolveChoice(out, cat, 'cmb-skill-heightened-senses');
    expect(next.pendingChoice?.kind).toBe('combat-declare');
    next = resolveChoice(next, cat, 'ranged');
    expect(next.pendingCombat?.carry?.attacker.some((m) => m.cancelOppUnlessType === 'ranged')).toBe(true);
    expect(hero.id).toBeTruthy();
  });

  it('Strategize reports the foe hand to the hero', () => {
    const { out } = startFight();
    out.pendingCombat!.attacker.hand = ['cmb-beravor-strategize', ...out.pendingCombat!.attacker.hand];
    out.pendingCombat!.attacker.strength = 40;
    const next = resolveChoice(out, cat, 'cmb-beravor-strategize');
    expect(next.pendingCombat?.intel?.attacker).toMatch(/ranged, \d+ melee/);
  });
});
