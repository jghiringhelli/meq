import { describe, it, expect } from 'vitest';
import { cat, freshGame, toHeroActions } from './helpers';
import { heroRest } from '../src/engine/game';

describe('blocked rest', () => {
  it('does not advance a Sauron marker when a foe prevents resting', () => {
    const s = toHeroActions(freshGame());
    const h = s.heroes.find((x) => x.status === 'active') ?? s.heroes[0];
    const loc = cat.locations[h.location];
    if (loc?.kind === 'haven' || loc?.kind === 'stronghold') return;
    s.map.monstersAt[h.location] = [{ id: 'x', name: 'x' } as any];
    const before = JSON.stringify(s.markers ?? (s as any).sauronMarkers);
    const out = heroRest(s, cat, h.id);
    expect(JSON.stringify(out.markers ?? (out as any).sauronMarkers)).toBe(before);
    expect(out.heroes.find((x) => x.id === h.id)!.restedThisTurn).toBe(true);
  });
});
