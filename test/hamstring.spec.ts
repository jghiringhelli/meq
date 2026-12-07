import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { beginCombat } from '../src/engine/combat';
import { resolveChoice } from '../src/engine/game';

describe('Hamstring', () => {
  it("moves the foe's top deck card into his stack and spends its strength", () => {
    let s = freshGame(3);
    s.humanSide = 'Hero';
    const hero = s.heroes[0];
    s = beginCombat(s, cat, hero.id, 'mon-snaga', hero.location);
    if (s.pendingChoice?.kind === 'combat-prep') s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
    const pc = s.pendingCombat!;
    pc.attacker.hand = ['cmb-skill-hamstring', ...pc.attacker.hand.slice(0, 3)];
    pc.attacker.strength = 10;
    pc.defender.life = 50;
    pc.defender.strength = 10;
    pc.defender.hand = ['cmb-monster-zealot-quick-shot']; // 0 defense, 0 cost: Hamstring connects
    const top = 'cmb-monster-zealot-aimed-shot';
    pc.defender.deck = [top, ...pc.defender.deck.filter((c) => c !== top)];
    const deckBefore = pc.defender.deck.length;
    s.pendingChoice!.options[0] = { ...s.pendingChoice!.options[0], id: 'cmb-skill-hamstring' };
    s = resolveChoice(s, cat, 'cmb-skill-hamstring');
    const after = s.pendingCombat!;
    expect(after.report[0].damageToDefender).toBeGreaterThan(0);
    expect(after.defender.deck).toHaveLength(deckBefore - 1);
    expect(after.stack!.defender[0]).toBe(top);
    expect(after.defender.strengthSpent).toBeGreaterThan(0);
  });
});
