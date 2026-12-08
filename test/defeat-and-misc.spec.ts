import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { resolveBout } from '../src/engine/effects';
import { defeatHero } from '../src/engine/mechanics';
import { resolveChoice } from '../src/engine/game';
import { consultWouldCorrupt } from '../src/engine/economy';

describe('Deadly Finesse', () => {
  it("reduces the opponent's printed attack and defense to 1", () => {
    const finesse = cat.combatCards['cmb-beravor-deadly-finesse'];
    const foe = { ...finesse, id: 'plain', attack: 4, defense: 3, effectKey: '' };
    const out = resolveBout(finesse, foe, {}, { attacker: [], defender: [] });
    expect(out.defender.finalAtk).toBe(1);
    expect(out.defender.finalDef).toBe(1);
  });
});

describe('consulting a tainted Character', () => {
  it('only corrupts for the Character named by an active corruption plot', () => {
    const s = freshGame();
    s.sauron.activePlots = [{ eventId: 'saruman-falls-to-corruption', location: 'x' } as never];
    expect(consultWouldCorrupt(s, 'Saruman')).toBe(true);
    expect(consultWouldCorrupt(s, 'gandalf')).toBe(false);
    s.sauron.activePlots = [];
    expect(consultWouldCorrupt(s, 'Saruman')).toBe(false);
  });
});

describe('defeated hero', () => {
  it('ends the turn with no Encounter step, and a human hero picks the tied marker', () => {
    const s = freshGame();
    s.humanSide = 'Hero' as never;
    s.story.sauron = { yellow: 2, black: 2, red: 3 };
    const hero = s.heroes[0];
    defeatHero(s, cat, hero);
    expect(hero.actionsRemaining).toBe(0);
    expect(hero.encounterStepDone).toBe(true);
    expect(s.pendingChoice?.kind).toBe('marker-tie');
    const out = resolveChoice(s, cat, 'black');
    expect(out.story.sauron!.black).toBe(3);
    expect(out.story.sauron!.yellow).toBe(2);
  });
});
