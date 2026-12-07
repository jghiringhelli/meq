import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { planEncounter, applyAtoms } from '../src/engine/encounter';
import type { EffTree } from '../src/engine/types';

const op = (atom: any): EffTree => ({ k: 'op', atom } as any);

describe('hero choices are not auto-resolved', () => {
  it('asks which Item to discard and discards that one', () => {
    const s = freshGame(2);
    const h = s.heroes[0];
    h.items = ['Horse', 'Elven Cloak'];
    const tree = op({ op: 'discardItem', n: 1 });
    const p = planEncounter(s, cat, h.id, tree, []);
    expect(p.complete).toBe(false);
    expect(p.pending!.options.map((o) => o.label)).toEqual(['Horse', 'Elven Cloak']);
    const done = planEncounter(s, cat, h.id, tree, [1]);
    applyAtoms(s, cat, h.id, done.atoms, 't');
    expect(h.items).toEqual(['Horse']);
  });

  it('asks which cards to discard from hand, one at a time', () => {
    const s = freshGame(2);
    const h = s.heroes[0];
    const hand = [...h.hand];
    const tree = op({ op: 'discardHand', n: 2 });
    expect(hand.length).toBeGreaterThan(2);
    let p = planEncounter(s, cat, h.id, tree, []);
    expect(p.complete).toBe(false);
    p = planEncounter(s, cat, h.id, tree, [0]);
    expect(p.complete).toBe(false); // second pick owed
    p = planEncounter(s, cat, h.id, tree, [0, 0]);
    expect(p.complete).toBe(true);
    expect(p.atoms).toHaveLength(2);
  });

  it('lets the hero choose which attribute a "choose" level raises', () => {
    const s = freshGame(2);
    const h = s.heroes[0];
    const tree = op({ op: 'gainStat', stat: 'choice', n: 1 });
    expect(planEncounter(s, cat, h.id, tree, []).complete).toBe(false);
    const done = planEncounter(s, cat, h.id, tree, [3]);
    expect(done.atoms).toHaveLength(1);
    expect((done.atoms[0] as any).stat).toBeTruthy();
  });

  it('does not ask when there is no real choice', () => {
    const s = freshGame(2);
    const h = s.heroes[0];
    h.items = ['Horse'];
    expect(planEncounter(s, cat, h.id, op({ op: 'discardItem', n: 1 }), []).complete).toBe(true);
  });
});
