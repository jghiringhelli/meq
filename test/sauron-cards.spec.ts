import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { applyAtom } from '../src/engine/encounter';
import { monsterPlaceable } from '../src/engine/influence';
import { playSpecificShadow } from '../src/engine/sauronmech';

describe('Sauron card fidelity', () => {
  it('Black Serpent lets tokens land next to him without influence', () => {
    const s = freshGame();
    const loc = Object.keys(cat.locations).find((l) => (s.sauron.locationInfluence?.[l] ?? 0) === 0 && !(s.map.heroesAt[l]?.length))!;
    expect(monsterPlaceable(s, loc, cat)).toBe(false);
    (s.map.minionsAt ||= {})[loc] = ['minion-black-serpent'];
    expect(monsterPlaceable(s, loc, cat)).toBe(true);
  });

  it('Winter Storm played at the start of the turn caps this turn', () => {
    const s = freshGame();
    const h = s.heroes[0];
    s.phase = 'HeroActions' as never;
    h.encounterStepDone = false; h.hasMovedThisTurn = false; h.travelStepsThisTurn = 0;
    applyAtom(s, cat, h.id, { op: 'restrictMovement', n: 1 });
    expect(h.turnTravelCap).toBe(1);
  });

  it('Storms of Mordor hits every active hero', () => {
    const s = freshGame(3);
    s.humanSide = 'Hero' as never;
    for (const h of s.heroes) h.hand = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] as never;
    s.sauron.shadowHand = ['shadow-storms-of-mordor'];
    s.sauron.influence = 10;
    playSpecificShadow(s, cat, 'shadow-storms-of-mordor', s.heroes[0], 'action' as never);
    for (const h of s.heroes.filter((x) => x.status === 'active')) expect(h.hand.length).toBeLessThanOrEqual(5);
  });
});
