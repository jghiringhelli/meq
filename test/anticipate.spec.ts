import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { beginCombat } from '../src/engine/combat';
import { resolveChoice } from '../src/engine/game';
import type { GameState } from '../src/engine/types';

function start(humanSauron: boolean): GameState {
  let s = freshGame();
  s.humanSide = humanSauron ? 'Sauron' : 'Hero';
  const hero = s.heroes[0];
  s = beginCombat(s, cat, hero.id, 'mon-snaga', hero.location);
  s.pendingCombat!.carry = { attacker: [{ oppRevealFirst: true }], defender: [] };
  return s;
}

describe('Anticipate', () => {
  it('a human Sauron plays the foe card before the hero chooses', () => {
    let s = start(true);
    if (s.pendingChoice?.kind === 'combat-prep') s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
    expect(s.pendingChoice?.kind).toBe('combat-defender');
    const pick = s.pendingChoice!.options[0].id;
    s = resolveChoice(s, cat, pick);
    expect(s.pendingChoice?.kind).toBe('combat-card');
    expect(s.pendingChoice!.prompt).toContain('faceup (Anticipate)');
    expect(s.pendingCombat!.preDefender?.card).toBe(pick);
  });

  it('the automa foe commits first and the hero sees its card', () => {
    let s = start(false);
    if (s.pendingChoice?.kind === 'combat-prep') s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
    expect(s.pendingChoice?.kind).toBe('combat-card');
    expect(s.pendingChoice!.prompt).toContain('faceup (Anticipate)');
  });
  it('when the foe plays Anticipate, the hero plays first and Sauron sees that card faceup', () => {
    let s = freshGame();
    s.humanSide = 'Sauron';
    const hero = s.heroes[0];
    s = beginCombat(s, cat, hero.id, 'mon-snaga', hero.location);
    if (s.pendingChoice?.kind === 'combat-prep') s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
    expect(s.pendingChoice?.kind).toBe('combat-card');
    s.pendingCombat!.carry = { attacker: [], defender: [{ oppRevealFirst: true }] };
    s = resolveChoice(s, cat, s.pendingChoice!.options[0].id);
    expect(s.pendingChoice?.kind).toBe('combat-defender');
    expect(s.pendingChoice!.prompt).toContain('faceup (Anticipate)');
  });
});