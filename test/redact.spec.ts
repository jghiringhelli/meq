import { describe, it, expect } from 'vitest';
import { cat, freshGame, toHeroActions } from './helpers';
import { redactFor, HIDDEN } from '../src/net/redact';
import { pruneReveals } from '../src/engine/encounter';
import { actionRole, SAURON_ROLE } from '../src/net/roles';
import { applyRemoteAction } from '../src/net/host';
import { engageableMonsters } from '../src/engine/phases';
import { revealMonsters } from '../src/engine/encounter';
import type { GameState } from '../src/engine/types';

const heroIds = (s: GameState) => s.heroes.map((h) => h.id);
const text = (s: GameState) => JSON.stringify(s);

describe('redactFor — online state redaction', () => {
  it('hero viewers never receive Sauron\'s hands/decks, secret mission, or the RNG seed', () => {
    const s = toHeroActions(freshGame());
    s.secretSauronMission = 'sauron-secret-x';
    const v = redactFor(s, heroIds(s));
    expect(v.sauron.shadowHand.length).toBe(s.sauron.shadowHand.length);
    expect(v.sauron.shadowHand.every((c) => c === HIDDEN)).toBe(true);
    expect((v.sauron.plotHand ?? []).every((c) => c === HIDDEN)).toBe(true);
    expect((v.sauron.plotDeck ?? []).every((c) => c === HIDDEN)).toBe(true);
    expect((v.sauron.eventDeck ?? []).every((c) => c === HIDDEN)).toBe(true);
    expect(v.secretSauronMission).toBeUndefined();
    expect(v.seed).toBe(0);
    expect(v.rngCursor).toBe(0);
    // none of Sauron's actual hand card ids survive anywhere in the payload
    const payload = text(v);
    for (const id of [...s.sauron.shadowHand, ...(s.sauron.plotHand ?? [])]) {
      expect(payload.includes(`"${id}"`)).toBe(false);
    }
    // ...nor their printed names via the log
    const names = [
      ...s.sauron.shadowHand.map((id) => cat.shadow[id]?.name),
      ...(s.sauron.plotHand ?? []).map((id) => cat.plots.find((p) => p.id === id)?.name),
    ].filter((n): n is string => !!n);
    for (const n of names) expect(v.log.some((e) => e.detail.includes(n) && /draw|keep|hand/i.test(e.detail))).toBe(false);
    // hero starting hands are listed in the Setup log: scrubbed for everyone but the full view
    const heroHand = s.heroes[0].hand.map((c) => cat.combatCards[c]?.name).find((n) => !!n)!;
    expect(s.log.some((e) => e.detail.includes(heroHand))).toBe(true);
    expect(v.log.some((e) => e.type === 'setup' && e.detail.includes(heroHand))).toBe(false);
  });

  it('a Sauron viewer sees his own hand but not the heroes\' hands, decks or mission', () => {
    const s = toHeroActions(freshGame());
    s.secretHeroMission = 'hero-secret-y';
    const v = redactFor(s, [SAURON_ROLE]);
    expect(v.sauron.shadowHand).toEqual(s.sauron.shadowHand);
    expect(v.secretHeroMission).toBeUndefined();
    for (const h of v.heroes) {
      expect(h.hand.every((c) => c === HIDDEN)).toBe(true);
      expect(h.deck.every((c) => c === HIDDEN)).toBe(true);
      expect(h.damagePool.every((c) => c === HIDDEN)).toBe(true);
    }
    const real = s.heroes[0];
    expect(v.heroes[0].hand.length).toBe(real.hand.length);
    expect(v.heroes[0].life).toBe(real.life);
  });

  it('a hero viewer keeps his OWN hand but not another hero\'s', () => {
    const s = freshGame();
    const [a, b] = s.heroes;
    const v = redactFor(s, [a.id]);
    expect(v.heroes[0].hand).toEqual(a.hand);
    expect(v.heroes[1].hand.every((c) => c === HIDDEN)).toBe(true);
    expect(b.hand.length).toBe(v.heroes[1].hand.length);
  });

  it('face-down monster tokens are masked for heroes until revealed; Sauron sees them', () => {
    const s = freshGame();
    s.map.monstersAt = { 'the-shire': ['goblin-scout'], bree: ['orc-archer'] } as never;
    s.map.revealedMonstersAt = ['bree'];
    const hero = redactFor(s, heroIds(s));
    expect(hero.map.monstersAt['the-shire']).toEqual([HIDDEN]);
    expect(hero.map.monstersAt['bree']).toEqual(['orc-archer']);
    const sauron = redactFor(s, [SAURON_ROLE]);
    expect(sauron.map.monstersAt['the-shire']).toEqual(['goblin-scout']);
  });

  it('combat: the foe\'s hand is hidden from heroes and the hero\'s hand from Sauron', () => {
    const s = freshGame();
    const hero = s.heroes[0];
    s.pendingCombat = {
      attacker: { kind: 'hero', refId: hero.id, name: hero.id, life: 3, strength: 2, strengthSpent: 0, exhausted: false,
        hand: ['h1', 'h2'], deck: ['h3'], discard: ['h0'], damagePool: ['h4'] },
      defender: { kind: 'monster', refId: 'm', name: 'M', life: 3, strength: 2, strengthSpent: 0, exhausted: false,
        hand: ['m1', 'm2'], deck: ['m3'], discard: [], damagePool: [] },
      locationId: 'the-shire', round: 1, reveal: {}, pendingEffects: [], report: [], resolved: false,
      heroPick: { card: 'h1' },
    } as never;
    const asHero = redactFor(s, [hero.id]).pendingCombat!;
    expect(asHero.attacker.hand).toEqual(['h1', 'h2']);
    expect(asHero.defender.hand).toEqual([HIDDEN, HIDDEN]);
    const asSauron = redactFor(s, [SAURON_ROLE]).pendingCombat!;
    expect(asSauron.attacker.hand).toEqual([HIDDEN, HIDDEN]);
    expect(asSauron.attacker.discard).toEqual(['h0']);
    expect(asSauron.defender.hand).toEqual(['m1', 'm2']);
    expect(asSauron.heroPick).toEqual({ card: HIDDEN });
  });

  it('a pending Training pick is private to its hero', () => {
    const s = freshGame();
    const [a, b] = s.heroes;
    s.pendingTraining = { heroId: a.id, remaining: 0, a: 'skill-1', b: 'skill-2' };
    expect(redactFor(s, [a.id]).pendingTraining).toEqual(s.pendingTraining);
    expect(redactFor(s, [b.id]).pendingTraining).toEqual({ heroId: a.id, remaining: 0, a: HIDDEN, b: HIDDEN });
  });

  it('the full state is returned to a viewer holding every role, and after game over', () => {
    const s = freshGame();
    expect(redactFor(s, [...heroIds(s), SAURON_ROLE])).toBe(s);
    s.winner = 'Hero';
    expect(redactFor(s, [])).toBe(s);
  });

  it('a hero-seat Choice is answered by that hero, not whoever holds the initiative', () => {
    const s = freshGame();
    const [a, b] = s.heroes;
    s.activeSide = 'Hero'; s.activeHeroIndex = 0;
    s.pendingChoice = { id: 'c', seat: b.seat, kind: 'training', prompt: 'p', options: [{ id: 'x', label: 'X' }] };
    expect(actionRole(s, { t: 'choice', optionId: 'x' })).toBe(b.id);
    expect(actionRole(s, { t: 'choice', optionId: 'x' })).not.toBe(a.id);
  });

  it('a client engaging a face-down token ("?") is resolved by the host to a real foe', () => {
    const s = toHeroActions(freshGame());
    const hero = s.heroes[s.activeHeroIndex];
    const realMon = Object.keys(cat.monsters)[0];
    s.map.monstersAt[hero.location] = [realMon] as never;
    s.map.revealedMonstersAt = [];
    const roster = { [hero.id]: { kind: 'human', playerId: 'p1', name: 'P', connected: true } } as never;
    const before = engageableMonsters(s, hero.id);
    expect(before.length).toBeGreaterThan(0);
    const next = applyRemoteAction(s, roster, cat, 'p1', { t: 'engage', heroId: hero.id, monsterId: HIDDEN });
    expect(next.pendingCombat).toBeTruthy();
  });

  it('blanks look like monster tokens to heroes, and a token arriving after a reveal stays face-down (seen ones stay up)', () => {
    const s = toHeroActions(freshGame());
    const [m1, m2] = Object.keys(cat.monsters) as never[];
    const loc = s.heroes[0].location;
    s.map.monstersAt[loc] = [m1];
    s.map.rumorsAt = { [loc]: 1 };
    const hero = redactFor(s, [s.heroes[0].id]);
    expect(hero.map.monstersAt[loc]).toEqual([HIDDEN, HIDDEN]);
    expect(hero.map.rumorsAt?.[loc]).toBeUndefined();
    expect(redactFor(s, [SAURON_ROLE]).map.rumorsAt?.[loc]).toBe(1);
    revealMonsters(s, [loc]);
    expect(redactFor(s, [s.heroes[0].id]).map.monstersAt[loc]).toEqual([m1]);
    s.map.monstersAt[loc] = [m1, m2];
    const later = redactFor(s, [s.heroes[0].id]);
    expect(later.map.monstersAt[loc]).toEqual([m1, HIDDEN]);
    expect(later.map.rumorsAt?.[loc]).toBe(1);
    expect(later.map.revealedMonstersAt).not.toContain(loc);
    // the seen token leaves and tokens arrive later, even with the same face: all unseen
    s.map.monstersAt[loc] = [m2];
    pruneReveals(s.map);
    s.map.monstersAt[loc] = [m2, m1];
    expect(redactFor(s, [s.heroes[0].id]).map.monstersAt[loc]).toEqual([HIDDEN, HIDDEN]);
  });
});
