import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { beginCombat } from '../src/engine/combat';
import { resolveChoice } from '../src/engine/game';
import { raiseShadowReaction } from '../src/engine/sauronmech';
import { moveHero } from '../src/engine/mechanics';
import { solveCombatOption } from '../src/engine/combatSolver';
import { mulberry32, missionAware } from '../src/engine/heroAI';

const wild = () => Object.values(cat.locations).find((l) => l.kind !== 'haven' && l.kind !== 'stronghold')!.id;

describe('beta feedback 4', () => {
  it('His Arm Has Grown Long is not offered where the location is already perilous', () => {
    const s = freshGame();
    s.humanSide = 'Sauron' as never;
    const hero = s.heroes.find((h) => h.id !== 'thalin')!;
    const loc = wild();
    moveHero(s, hero.id, loc);
    s.sauron.shadowHand = ['shadow-his-arm-has-grown-long'];
    s.sauron.influence = 9;
    s.shadowPlayedThisHeroTurn = false;
    s.sauron.locationInfluence = {};
    expect(raiseShadowReaction(s, cat, 'enter-nonhaven', { heroId: hero.id })).toBe(true);
    s.pendingShadowReaction = null;
    s.sauron.locationInfluence = { [loc]: 99 };
    expect(raiseShadowReaction(s, cat, 'enter-nonhaven', { heroId: hero.id })).toBe(false);
  });

  it('a minion commanded by Nine for Mortal Men does not end the turn when it is not defeated', () => {
    const run = (keep: boolean) => {
      let s = freshGame();
      s.humanSide = 'Hero' as never;
      const hero = s.heroes.find((h) => h.id !== 'thalin')!;
      s.activeHeroIndex = s.heroes.indexOf(hero);
      hero.hasMovedThisTurn = true;
      hero.actionsRemaining = 2;
      hero.keepTurnOnFoeFail = keep;
      s = beginCombat(s, cat, hero.id, 'mon-snaga', hero.location);
      if (s.pendingChoice?.kind === 'combat-prep') s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
      s.pendingCombat!.defender.exhausted = true;
      s.pendingCombat!.defender.hand = [];
      s = resolveChoice(s, cat, s.pendingChoice!.options.at(-1)!.id);
      return s.heroes.find((h) => h.id === hero.id)!.actionsRemaining;
    };
    expect(run(false)).toBe(0);
    expect(run(true)).toBeGreaterThan(0);
  });

  it('a hero with an empty hand uses Preparation to draw cards, not to gain strength', () => {
    let s = freshGame();
    s.humanSide = 'Sauron' as never;
    const hero = s.heroes.find((h) => h.id !== 'thalin')!;
    hero.hand = [];
    s = beginCombat(s, cat, hero.id, 'mon-snaga', hero.location);
    if (s.pendingChoice?.kind !== 'combat-prep') return;
    s.pendingCombat!.attacker.hand = [];
    const pick = solveCombatOption(s, cat, s.pendingChoice.options, mulberry32(1));
    expect(pick).toBe(s.pendingChoice.options.at(-1)!.id);
  });

  it('the hero AI consults a Character at its location even with no plot race', () => {
    const s = freshGame();
    s.humanSide = 'Sauron' as never;
    const hero = s.heroes[0];
    s.sauron.activePlots = [];
    s.map.charactersAt = { [hero.location]: ['Gandalf'] };
    s.phase = 'HeroActions';
    hero.actionsRemaining = 2;
    hero.favor = 9;
    const a = missionAware.heroAction(s, cat, hero.id, mulberry32(3));
    expect(a.kind).toBe('consult');
  });
});