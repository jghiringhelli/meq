// Regression: the Event Step's reveal tray only showed the card's flavour
// text, never whether the mechanical effect actually did anything. A hero
// with 0 favor resolving "Trust in Friendship" (bankFavor) saw no
// explanation that the card fizzled. runSauronEvents now stamps a
// `resultNote` on pendingReveal summarising the real outcome (or an explicit
// no-op message) so the reveal window itself explains it.
import { describe, it, expect } from 'vitest';
import { freshGame, cat } from './helpers';
import { sauronResolveEvents, resolveTreeDecision } from '../src/engine/game';

describe('Event Step reveal tray shows the resolved effect', () => {
  it('explains a no-op event (hero has no favor to bank)', () => {
    let s = freshGame();
    s.phase = 'SauronEvents';
    s.story.sauron = { yellow: 0, red: 0, black: 0 }; // gameStage() -> 1
    s.sauron.eventStage = 1;
    s.sauron.eventDeck = ['event-t1-trust-in-friendship'];
    s.sauron.eventDiscard = [];
    for (const h of s.heroes) h.favor = 0;

    s = sauronResolveEvents(s, cat);
    expect(s.pendingReveal?.resultNote).toBeTruthy();
    expect(s.pendingReveal!.resultNote).toMatch(/no favor to bank/i);
  });

  it('reports the actual effect when the card does something', () => {
    let s = freshGame();
    s.phase = 'SauronEvents';
    s.story.sauron = { yellow: 0, red: 0, black: 0 };
    s.sauron.eventStage = 1;
    s.sauron.eventDeck = ['event-t1-trust-in-friendship'];
    s.sauron.eventDiscard = [];
    for (const h of s.heroes) h.favor = 3;

    s = sauronResolveEvents(s, cat);
    expect(s.pendingReveal?.resultNote).toBeTruthy();
    expect(s.pendingReveal!.resultNote).toMatch(/banked 1 favor/i);
  });
});

describe('Sauron chooses the hero for "Sauron choose one hero" events', () => {
  const setup = (humanSide: 'Sauron' | 'Hero') => {
    const s = freshGame();
    s.phase = 'SauronEvents';
    s.humanSide = humanSide;
    s.sauronReactsAuto = false;
    s.story.sauron = { yellow: 0, red: 0, black: 0 };
    s.sauron.eventStage = 1;
    s.sauron.eventDeck = ['event-t1-tempted-by-power'];
    s.sauron.eventDiscard = [];
    return s;
  };

  it('a human Sauron picks the hero (pendingTree owned by Sauron)', () => {
    const s = sauronResolveEvents(setup('Sauron'), cat);
    const active = s.heroes.filter((h) => h.status === 'active');
    expect(active.length).toBeGreaterThan(1);
    expect(s.pendingTree?.actor).toBe('sauron');
    expect(s.pendingTree?.options.length).toBe(active.length);
    const next = resolveTreeDecision(s, cat, 1);
    expect(next.pendingTree?.actor).not.toBe('sauron');
  });

  it('the automa picks the most corrupted hero for a human hero to resolve', () => {
    const s0 = setup('Hero');
    const target = s0.heroes[1];
    target.corruptionCards = [Object.keys(cat.corruption)[0]];
    target.corruption = 1;
    const s = sauronResolveEvents(s0, cat);
    expect(s.pendingTree?.heroId).toBe(target.id);
  });
});