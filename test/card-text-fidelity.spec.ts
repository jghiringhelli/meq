// Printed-text fidelity fixes (one case per fixed card) and the human-Sauron
// Haven tie-break after a hero is defeated.
import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { evalCond, stepResolveTree } from '../src/engine/encounter';
import { defeatHero, nearestHavens } from '../src/engine/mechanics';
import { resolveChoice, resolveTreeDecision } from '../src/engine/game';
import type { GameState } from '../src/engine/types';

const enc = (name: string) => Object.values(cat.encounters).find((c) => c.name === name)!;
const ev = (frag: string) => cat.events.find((e) => e.name.toUpperCase().includes(frag))!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tree = (c: { tree?: unknown }): any => c.tree;

describe('card text fidelity', () => {
  it.each(['Heavy Rains', 'Lost in the Shadows'])('%s: SAURON moves the hero', (name) => {
    expect(tree(enc(name)).options[1].eff.atom).toMatchObject({ op: 'moveAdjacent', by: 'sauron' });
  });

  it('Dangers, Both Real and Imagined: corruption only if wisdom < monster tokens in region', () => {
    const t = tree(enc('Dangers, Both Real and Imagined'));
    expect(t.k).toBe('if');
    const s = freshGame();
    const h = s.heroes[0];
    const here = h.location;
    s.map.monstersAt = {};
    expect(evalCond(s, cat, h.id, t.cond)).toBe(false);
    s.map.monstersAt[here] = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'] as never;
    expect(evalCond(s, cat, h.id, t.cond)).toBe(true);
  });

  it('Lady of the Golden Wood: second option removes 1 influence from the Shadow Pool', () => {
    expect(tree(ev('GOLDEN WOOD')).options[1].eff.atom).toEqual({ op: 'removeInfluence', n: 1 });
  });

  it('Cirdan the Shipwright: the move to Belfalas is optional ("may")', () => {
    expect(tree(ev('CIRDAN')).steps[1].k).toBe('optional');
  });
});

describe('defeat: tied nearest Havens', () => {
  function tiedSpot(): { s: GameState; heroId: string; havens: string[] } | null {
    const s = freshGame();
    const heroId = s.heroes[0].id;
    for (const id of Object.keys(cat.locations)) {
      const hv = nearestHavens(cat, id);
      if (hv.length > 1 && cat.locations[id].kind !== 'haven') {
        s.map.heroesAt[s.heroes[0].location] = (s.map.heroesAt[s.heroes[0].location] ?? []).filter((x) => x !== heroId);
        s.heroes[0].location = id;
        (s.map.heroesAt[id] ||= []).push(heroId);
        return { s, heroId, havens: hv };
      }
    }
    return null;
  }

  it('the board has a tied spot', () => expect(tiedSpot()).not.toBeNull());

  it('a HUMAN Sauron chooses the Haven; the hero waits until he does', () => {
    const { s, heroId, havens } = tiedSpot()!;
    s.humanSide = 'Sauron'; s.sauronReactsAuto = false;
    s.heroes[0].favor = 0; s.heroes[0].items = [];
    const from = s.heroes[0].location;
    defeatHero(s, cat, s.heroes[0]);
    expect(s.pendingChoice?.kind).toBe('haven-tie');
    expect(s.pendingChoice?.seat).toBe('sauron');
    expect(s.pendingChoice?.options.map((o) => o.id).sort()).toEqual([...havens].sort());
    expect(s.heroes[0].location).toBe(from);
    const pick = havens[havens.length - 1];
    const s2 = resolveChoice(s, cat, pick);
    expect(s2.heroes[0].location).toBe(pick);
    expect(s2.pendingChoice).toBeNull();
    expect(s2.pendingHaven).toBeNull();
    expect(s2.map.heroesAt[pick]).toContain(heroId);
  });

  it('the AI Sauron picks automatically (no pause)', () => {
    const { s, havens } = tiedSpot()!;
    s.humanSide = 'Heroes' as never;
    defeatHero(s, cat, s.heroes[0]);
    expect(s.pendingChoice?.kind).not.toBe('haven-tie');
    expect(havens).toContain(s.heroes[0].location);
  });
});

describe('atom behaviour fixes', () => {
  const run = (s: GameState, atom: object) => {
    stepResolveTree(s, cat, { k: 'op', atom } as never, {
      sourceKind: 'event', cardId: 'x', source: 'test', heroId: s.heroes[0].id, actor: 'hero' });
  };

  it('Iarwain / Athelas: damage pool goes to the REST pool, not the life pool', () => {
    for (const n of ['IARWAIN', 'ATHELAS']) {
      const t = tree(ev(n));
      expect(t.options[1].eff.atom).toEqual({ op: 'heal', scope: 'damage' });
    }
    const s = freshGame();
    const h = s.heroes[0];
    h.damagePool = ['a', 'b', 'c'] as never; h.discard = [];
    const life = h.deck.length;
    run(s, { op: 'heal', scope: 'damage' });
    expect(h.damagePool.length).toBe(0);
    expect(h.discard.length).toBe(3);
    expect(h.deck.length).toBe(life);
  });

  it('Ekenbrand / Elladan: a monster token may be removed from ANY location on the board', () => {
    const s = freshGame();
    const h = s.heroes[0];
    const far = Object.keys(cat.locations).find((id) =>
      cat.locations[id].regionColor !== cat.locations[h.location].regionColor && cat.locations[id].kind !== 'haven')!;
    s.map.monstersAt = { [far]: [Object.keys(cat.monsters)[0]] } as never;
    run(s, { op: 'discardMonsterToken', n: 1 });
    expect(s.map.monstersAt[far]?.length ?? 0).toBe(0);
  });
});

describe('human-controlled picks (no silent auto-decision)', () => {
  const owner = (s: GameState, actor: 'hero' | 'sauron', atom: object) => {
    stepResolveTree(s, cat, { k: 'op', atom } as never, {
      sourceKind: 'event', cardId: 'x', source: 'test', heroId: s.heroes[0].id, actor });
    return s;
  };

  it('Beregond-style counterPlot: a HUMAN hero picks which plot to remove', () => {
    const s = freshGame();
    s.aiHeroes = [];
    s.sauron.activePlots = [{ eventId: cat.plots[0].id }, { eventId: cat.plots[1].id }] as never;
    owner(s, 'hero', { op: 'counterPlot' });
    expect(s.pendingTree?.actor).toBe('hero');
    expect(s.pendingTree?.options.length).toBe(2);
    const s2 = resolveTreeDecision(s, cat, 1);
    expect(s2.pendingTree).toBeFalsy();
    expect((s2.sauron.activePlots ?? []).length).toBe(1);
  });

  it('counterPlot with an AI hero still auto-resolves', () => {
    const s = freshGame();
    s.aiHeroes = s.heroes.map((h) => h.id);
    s.sauron.activePlots = [{ eventId: cat.plots[0].id }, { eventId: cat.plots[1].id }] as never;
    owner(s, 'hero', { op: 'counterPlot' });
    expect(s.pendingTree).toBeFalsy();
    expect((s.sauron.activePlots ?? []).length).toBe(1);
  });

  it('Thieves of Tharbad-style sauronMoveCharacter: a HUMAN Sauron picks the Character', () => {
    const s = freshGame();
    s.humanSide = 'Sauron'; s.sauronReactsAuto = false;
    s.map.charactersAt = { 'the-shire': ['gandalf'], bree: ['aragorn'] };
    owner(s, 'sauron', { op: 'sauronMoveCharacter', location: 'rivendell' });
    expect(s.pendingTree?.actor).toBe('sauron');
    expect(s.pendingTree?.options.length).toBe(2);
    const s2 = resolveTreeDecision(s, cat, 1);
    expect(s2.map.charactersAt?.['rivendell']).toEqual(['aragorn']);
  });
});
