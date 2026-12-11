// Regression test: after a combat resolves, App.tsx needs a dismissible
// "what happened" summary (the user reported winning vs Crebain but the game
// went straight back to the map with no recap). pendingCombat still nulls
// immediately (so bots/self-play are unaffected — see other combat tests),
// but a separate `lastCombatSummary` field now survives until the player
// explicitly dismisses it via `dismissCombatSummary`.
import { describe, it, expect } from 'vitest';
import { cat, toHeroActions } from './helpers';
import { newGame } from '../src/engine/game';
import { registerQuestCombat, locByName } from '../src/engine/quests';
import { heroExplore, heroEngage, resolveChoice, dismissCombatSummary, advance } from '../src/engine/game';

describe('post-combat summary', () => {
  it('survives past pendingCombat clearing, and dismissCombatSummary clears it', () => {
    let s = newGame(cat, 7, ['beravor', 'thalin']);
    s = toHeroActions(s);
    let hero = s.heroes.find((h) => h.id === 'beravor')!;
    const quest = cat.quests['quest-beravor-spies-in-mithlond'];
    const loc = locByName(cat, 'The Grey Havens')!;
    hero.quests = { startingDone: false, advancedDone: false, startingQuestId: quest.id };
    registerQuestCombat(cat, hero, quest, loc);
    const fromLoc = s.map.heroesAt[hero.location];
    if (fromLoc) fromLoc.splice(fromLoc.indexOf(hero.id), 1);
    hero.location = loc;
    (s.map.heroesAt[loc] ||= []).push(hero.id);

    s = heroExplore(s, cat, 'beravor');
    s = heroEngage(s, cat, 'beravor', 'mon-crebain');
    expect(s.lastCombatSummary).toBeFalsy(); // not yet resolved

    let guard = 0;
    while (s.pendingCombat && !s.pendingCombat.resolved && guard++ < 50) {
      s = resolveChoice(s, cat, s.pendingChoice!.options[0].id);
    }

    // Combat is over (pendingCombat cleared, unaffected for bots), but the
    // human-facing recap survives independently.
    expect(s.pendingCombat).toBeNull();
    expect(s.lastCombatSummary).toBeTruthy();
    expect(s.lastCombatSummary!.result).toBe('attacker');
    expect(s.lastCombatSummary!.foeName).toMatch(/Crebain/i);

    // A pending training choice (also raised by the reward) is untouched.
    expect(s.pendingChoice?.kind).toBe('training');

    s = dismissCombatSummary(s);
    expect(s.lastCombatSummary).toBeFalsy();
    // Dismissing the summary does not itself resolve the training choice.
    expect(s.pendingChoice?.kind).toBe('training');
  });

  it('keeps a persistent combatHistory (with the round-by-round report) after the summary is dismissed', () => {
    let s = newGame(cat, 7, ['beravor', 'thalin']);
    s = toHeroActions(s);
    let hero = s.heroes.find((h) => h.id === 'beravor')!;
    const quest = cat.quests['quest-beravor-spies-in-mithlond'];
    const loc = locByName(cat, 'The Grey Havens')!;
    hero.quests = { startingDone: false, advancedDone: false, startingQuestId: quest.id };
    registerQuestCombat(cat, hero, quest, loc);
    const fromLoc = s.map.heroesAt[hero.location];
    if (fromLoc) fromLoc.splice(fromLoc.indexOf(hero.id), 1);
    hero.location = loc;
    (s.map.heroesAt[loc] ||= []).push(hero.id);

    s = heroExplore(s, cat, 'beravor');
    s = heroEngage(s, cat, 'beravor', 'mon-crebain');
    let guard = 0;
    while (s.pendingCombat && !s.pendingCombat.resolved && guard++ < 50) {
      s = resolveChoice(s, cat, s.pendingChoice!.options[0].id);
    }
    expect(s.combatHistory?.length).toBe(1);
    expect(s.combatHistory![0].report.length).toBeGreaterThan(0);
    expect(s.combatHistory![0]).toBe(s.lastCombatSummary);

    s = dismissCombatSummary(s);
    // The recap is gone, but the history entry survives for later review.
    expect(s.lastCombatSummary).toBeFalsy();
    expect(s.combatHistory?.length).toBe(1);
    expect(s.combatHistory![0].foeName).toMatch(/Crebain/i);
  });
});


describe('simultaneous 0 life (tie)', () => {
  const best = Object.values(cat.combatCards).filter((c) => c.strengthCost === 0 && c.type === 'melee').sort((x, y) => y.attack - x.attack)[0].id;
  function tieFight(foeId: string, minion: boolean) {
    let s = newGame(cat, 7, ['beravor', 'thalin']);
    s = toHeroActions(s);
    const hero = s.heroes.find((h) => h.id === 'beravor')!;
    const loc = locByName(cat, 'Bree')!;
    const from = s.map.heroesAt[hero.location];
    if (from) from.splice(from.indexOf(hero.id), 1);
    hero.location = loc;
    (s.map.heroesAt[loc] ||= []).push(hero.id);
    if (minion) { s.map.minionsAt = { [loc]: [foeId] }; s.map.minionHealth = {}; }
    else { s.map.monstersAt[loc] = [foeId as never]; }
    s = heroEngage(s, cat, 'beravor', foeId as never);
    let guard = 0;
    while (s.pendingChoice && s.pendingChoice.kind !== 'combat-card' && guard++ < 10) s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
    const pc = s.pendingCombat!;
    pc.attacker.deck = [best]; pc.attacker.hand = [best]; pc.attacker.life = 1; pc.attacker.strength = 99;
    pc.defender.hand = [best]; pc.defender.deck = []; pc.defender.life = 1; pc.defender.strength = 99;
    s.pendingChoice = { ...s.pendingChoice!, options: [{ id: best, label: 'x' }] };
    s = resolveChoice(s, cat, best);
    guard = 0;
    while (s.pendingChoice && !['training', 'haven-tie'].includes(s.pendingChoice.kind) && guard++ < 10) s = resolveChoice(s, cat, s.pendingChoice.options[0].id);
    return { s, hero, loc };
  }
  it('a monster token foe is discarded AND the hero is defeated (moved to a Haven)', () => {
    const { s, loc } = tieFight('mon-crebain', false);
    const hero = s.heroes.find((h) => h.id === 'beravor')!;
    expect(s.lastCombatSummary?.result).toBe('attacker');
    expect(s.map.monstersAt[loc] ?? []).not.toContain('mon-crebain');
    expect(cat.locations[hero.location].kind).toBe('haven');
    expect(s.log.some((e) => /defeated → Sauron/.test(e.detail))).toBe(true);
  });
  it('a minion foe is defeated (removed, counted defeated) AND the hero is defeated', () => {
    const mid = Object.keys(cat.minions).find((m) => cat.minions[m].effectKey !== 'minion-return-morgul' && !cat.minions[m].finale)!;
    const { s, loc } = tieFight(mid, true);
    const hero = s.heroes.find((h) => h.id === 'beravor')!;
    expect(s.map.minionsAt?.[loc] ?? []).not.toContain(mid);
    expect(s.map.minionDefeated).toContain(mid);
    expect(cat.locations[hero.location].kind).toBe('haven');
  });
});
