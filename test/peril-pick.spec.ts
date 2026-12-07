import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { maybeDrawPeril, choosePeril } from '../src/engine/sauronmech';
import { applyAction } from '../src/engine/actions';
import { planEncounter } from '../src/engine/encounter';

const anyLocation = Object.values(cat.perils).filter((p) => !p.location || p.location.trim().toLowerCase() === 'any location').map((p) => p.id);

function perilousSetup(human: boolean) {
  const s = freshGame(3);
  s.humanSide = human ? 'Sauron' : 'Hero';
  const h = s.heroes[0];
  const loc = Object.values(cat.locations).find((l) => l.kind !== 'haven')!.id;
  s.sauron.locationInfluence = { ...(s.sauron.locationInfluence ?? {}), [loc]: 9 };
  s.sauron.perilDeck = anyLocation.slice(0, 3);
  s.sauron.perilDiscard = [];
  return { s, h, loc };
}

describe('human Sauron plot choices', () => {
  const op = (atom: any) => ({ k: 'op', atom } as any);
  it('offers keep/bury for the top plot and buries on request', () => {
    const s = freshGame(2);
    s.sauron.plotDeck = ['a', 'b', 'c'];
    const p = planEncounter(s, cat, s.heroes[0].id, op({ op: 'plotPeekReorder' }), []);
    expect(p.complete).toBe(false);
    expect(p.pending!.options).toHaveLength(2);
    const both = [0, 1].map((d) => planEncounter(s, cat, s.heroes[0].id, op({ op: 'plotPeekReorder' }), [d]).atoms.length);
    expect(both.sort()).toEqual([0, 1]); // one choice keeps, the other buries
  });
  it('lets Sauron pick which plot to take from the discard', () => {
    const s = freshGame(2);
    const ids = cat.plots.slice(0, 2).map((x) => x.id);
    s.sauron.plotDiscard = [...ids];
    const p = planEncounter(s, cat, s.heroes[0].id, op({ op: 'plotFromDiscard' }), []);
    expect(p.pending!.options).toHaveLength(2);
    const done = planEncounter(s, cat, s.heroes[0].id, op({ op: 'plotFromDiscard' }), [1]);
    expect((done.atoms[0] as any).id).toBeTruthy();
  });
});

describe('human Sauron chooses the Peril', () => {
  it('pauses with the applicable Perils and blocks other actions', () => {
    const { s, h, loc } = perilousSetup(true);
    maybeDrawPeril(s, cat, h.id, loc);
    expect(s.pendingPerilPick?.applicable.length).toBe(3);
    expect(s.pendingReveal).toBeFalsy();
    expect(() => applyAction(s, cat, { t: 'advance' })).toThrow();
  });

  it('resolves exactly the chosen Peril and clears the pause', () => {
    const { s, h, loc } = perilousSetup(true);
    maybeDrawPeril(s, cat, h.id, loc);
    const pick = s.pendingPerilPick!.applicable[1];
    const s2 = choosePeril(s, cat, pick);
    expect(s2.pendingPerilPick).toBeNull();
    expect(s2.pendingReveal?.chosen ?? s2.pendingTree?.cardId).toBe(pick);
  });

  it('the automa still picks without pausing', () => {
    const { s, h, loc } = perilousSetup(false);
    maybeDrawPeril(s, cat, h.id, loc);
    expect(s.pendingPerilPick).toBeFalsy();
  });
});
