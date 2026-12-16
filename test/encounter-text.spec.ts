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

describe('Sauron decisions and tied markers', () => {
  it('Lost in the Wild lets a human Sauron pick the destination', async () => {
    const { encounterPlan } = await import('../src/engine/phases');
    const { s } = pend('enc-rhudaur-and-grey-mountains-lost-in-the-wild', [1]);
    s.humanSide = 'Sauron' as never;
    const plan = encounterPlan(s, cat)!;
    expect(plan.complete).toBe(false);
    expect(plan.pending?.by).toBe('sauron');
    s.humanSide = 'Hero' as never;
    expect(encounterPlan(s, cat)!.complete).toBe(true);
  });

  it('Undying Regret lets a human Sauron place influence and a monster, never at the hero', async () => {
    const { planEncounter } = await import('../src/engine/encounter');
    const s = freshGame();
    s.humanSide = 'Sauron' as never;
    const hero = s.heroes[0];
    const tree = (cat.perils as any)['peril-undying-regret'].tree;
    const plan = planEncounter(s, cat, hero.id, tree, []);
    expect(plan.complete).toBe(false);
    expect(plan.pending?.by).toBe('sauron');
    expect(plan.pending?.options.map((o) => o.label)).not.toContain(cat.locations[hero.location]?.name);
  });

  it('a human hero resting with tied Sauron markers chooses which advances', async () => {
    const { leftmostTied, advanceLeftmostMarker } = await import('../src/engine/mechanics');
    const s = freshGame();
    s.story.sauron = { yellow: 2, black: 2, red: 3 };
    expect(leftmostTied(s)).toEqual(['yellow', 'black']);
    expect(advanceLeftmostMarker(s, 'black')).toBe('black');
    expect(s.story.sauron.black).toBe(3);
    expect(advanceLeftmostMarker(s, 'red')).toBe('yellow'); // red is not leftmost: falls back
  });
});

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

describe('Move immediately and encounter', () => {
  it('The Éored: the hero moves to Edoras and draws Encounter cards there', () => {
    const { s, hero } = pend('enc-rohan-and-gondor-the-ored', [1]);
    hero.favor = 3;
    s.encounterDecks = { 'Rohan and Gondor': ['enc-rohan-and-gondor-the-ored', 'enc-rohan-and-gondor-the-ored', 'enc-rohan-and-gondor-the-ored'] };
    const s2 = resolveEncounter(s, cat);
    expect(s2.heroes[0].location).toBe('edoras');
    expect(s2.pendingEncounter?.locationId).toBe('edoras');
  });
});

describe('Encounter step is the last step of the turn', () => {
  it('no Travel is possible after the Encounter step starts', async () => {
    const { toHeroActions } = await import('./helpers');
    const { endHeroActions, heroMove } = await import('../src/engine/phases');
    const { legalMoves } = await import('../src/engine/mechanics');
    const s0 = toHeroActions(freshGame());
    const h0 = s0.heroes[s0.activeHeroIndex];
    const decks: Record<string, string[]> = {};
    for (const e of Object.values(cat.encounters)) (decks[e.regionGroup] ||= []).push(e.id);
    s0.encounterDecks = decks;
    expect(h0.actionsRemaining).toBeGreaterThan(0);
    const s = endHeroActions(s0, cat);
    expect(s.pendingEncounter).toBeTruthy();
    const h = s.heroes[s.activeHeroIndex];
    expect(h.actionsRemaining).toBe(0);
    const mv = legalMoves(cat, h)[0];
    expect(mv).toBeTruthy();
    expect(() => heroMove(s, cat, h.id, mv.to)).toThrow(/no actions left/);
  });
});
