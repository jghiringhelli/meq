import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { beginCombat } from '../src/engine/combat';
import { drawMonsterToken } from '../src/engine/ai';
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

describe('combat resolution discards the monster token', () => {
  it('discards the token to its region discard whether or not the hero wins, and reshuffles when the pile is empty', () => {
    const { out, hero } = startFight();
    let s = out;
    for (let i = 0; i < 400 && s.pendingCombat; i++) {
      const opt = s.pendingChoice?.options[0]?.id;
      if (!opt) break;
      s = resolveChoice(s, cat, opt);
    }
    expect(s.pendingCombat).toBeFalsy();
    expect(s.map.monstersAt['edoras'] ?? []).not.toContain('mon-orc');
    const region = cat.locations['edoras'].regionId;
    expect(s.sauron.monsterBagDiscards?.[region]).toContain('mon-orc');
    s.sauron.monsterBagPiles = { ...(s.sauron.monsterBagPiles ?? {}), [region]: [] };
    s.sauron.monsterBagDiscards = { [region]: ['mon-orc'] };
    expect(drawMonsterToken(s, cat, region)).toBe('mon-orc');
    expect(hero.id).toBeTruthy();
  });
});