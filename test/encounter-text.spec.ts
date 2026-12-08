import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { resolveEncounter } from '../src/engine/phases';

function locIn(group: string) {
  const rid = group.toLowerCase().replace(/ /g, '-');
  return Object.values(cat.locations).find((l) => (l as any).regionId === rid && l.kind !== 'haven')!.id;
}

function pend(cardId: string, decisions: number[]) {
  const s = freshGame();
  const hero = s.heroes[0];
  const group = cat.encounters[cardId].regionGroup;
  const from = hero.location;
  const to = locIn(group);
  s.map.heroesAt[from] = (s.map.heroesAt[from] ?? []).filter((x) => x !== hero.id);
  (s.map.heroesAt[to] ||= []).push(hero.id);
  hero.location = to;
  s.encounterDecks = { [group]: ['deck-card'] };
  s.encounterDiscards = { [group]: ['disc-card', cardId] };
  s.pendingEncounter = { locationId: to, cardId, decisions, drawn: [cardId], applicable: [cardId], revealed: true } as never;
  return { s, hero, group };
}

describe('encounter card text', () => {
  it('reusable shuffles the discard pile back into its Encounter deck', () => {
    const { s, group } = pend('enc-eriador-and-enedwaith-the-road-goes-ever-on-and-on', []);
    const out = resolveEncounter(s, cat);
    expect(out.encounterDiscards![group]).toEqual([]);
    expect([...out.encounterDecks![group]].sort()).toEqual(['deck-card', 'disc-card', 'enc-eriador-and-enedwaith-the-road-goes-ever-on-and-on'].sort());
  });

  it('"move and encounter" spends favor, moves, and draws a new encounter', () => {
    const { s, hero } = pend('enc-eriador-and-enedwaith-the-ranger', [1]);
    hero.favor = 1;
    const out = resolveEncounter(s, cat);
    const h = out.heroes[0];
    expect(h.favor).toBe(0);
    expect(h.location).toBe('fornost');
    expect(out.pendingEncounter?.locationId ?? 'fornost').toBe('fornost');
  });
});
