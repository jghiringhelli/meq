// Mixed human/AI hero teams (online): control is decided PER HERO via
// GameState.aiHeroes, so an AI hero's decisions auto-resolve while a human
// hero's pause with pending state — independent of the game-wide humanSide.
import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { heroIsHuman } from '../src/engine/control';
import { treeActorIsHuman } from '../src/engine/encounter';
import { defeatHero } from '../src/engine/mechanics';
import { maybeDrawPeril, choosePeril } from '../src/engine/sauronmech';
import type { GameState } from '../src/engine/types';
import {
  emptyRoster, assignRole, markDisconnected, releasePlayer, actionRole, mayDispatch,
  isAiHeroRole, aiHeroesFromRoster, SAURON_ROLE,
} from '../src/net/roles';

const ILL_MET = 'peril-ill-met-company';

/** Hero 0 is human, hero 1 is AI; `humanSide` describes Sauron only. */
function mixed(humanSide: 'Hero' | 'Sauron'): { s: GameState; human: string; ai: string } {
  const s = freshGame();
  s.humanSide = humanSide;
  s.sauronReactsAuto = false;
  const [human, ai] = [s.heroes[0].id, s.heroes[1].id];
  s.aiHeroes = s.heroes.slice(1).map((h) => h.id);
  return { s, human, ai };
}

function perilAt(s: GameState, heroId: string): void {
  const loc = Object.keys(cat.locations).find((l) => cat.locations[l].kind !== 'haven')!;
  s.sauron.locationInfluence = { [loc]: 99 };
  s.sauron.perilDeck = [ILL_MET, ILL_MET, ILL_MET];
  s.sauron.perilDiscard = [];
  maybeDrawPeril(s, cat, heroId, loc);
  // A human Sauron picks which of the identical applicable Perils resolves.
  if (s.pendingPerilPick) Object.assign(s, choosePeril(s, cat, s.pendingPerilPick.applicable[0]));
}

describe('heroIsHuman', () => {
  it('falls back to humanSide when aiHeroes is undefined (solo / legacy)', () => {
    const s = freshGame();
    s.humanSide = 'Hero';
    expect(heroIsHuman(s, s.heroes[0].id)).toBe(true);
    s.humanSide = 'Sauron';
    expect(heroIsHuman(s, s.heroes[0].id)).toBe(false);
    expect(heroIsHuman(s)).toBe(false);
  });

  it('is decided per hero once aiHeroes is set, whatever humanSide says', () => {
    for (const side of ['Hero', 'Sauron'] as const) {
      const { s, human, ai } = mixed(side);
      expect(heroIsHuman(s, human)).toBe(true);
      expect(heroIsHuman(s, ai)).toBe(false);
      expect(treeActorIsHuman(s, 'hero', human)).toBe(true);
      expect(treeActorIsHuman(s, 'hero', ai)).toBe(false);
      expect(heroIsHuman(s)).toBe(true);
    }
    const { s } = mixed('Hero');
    s.aiHeroes = s.heroes.map((h) => h.id);
    expect(heroIsHuman(s)).toBe(false);
  });

  it('never changes who decides for Sauron', () => {
    const a = mixed('Sauron').s;
    expect(treeActorIsHuman(a, 'sauron')).toBe(true);
    const b = mixed('Hero').s;
    expect(treeActorIsHuman(b, 'sauron')).toBe(false);
  });
});

describe('mixed team engine pauses', () => {
  for (const side of ['Hero', 'Sauron'] as const) {
    it(`Peril choice: the human hero pauses, the AI hero auto-resolves (humanSide ${side})`, () => {
      const m = mixed(side);
      perilAt(m.s, m.ai);
      // The AI hero never pauses for himself; only a human Sauron's own pick (the Corruption card) can.
      expect(m.s.pendingTree?.actor).not.toBe('hero');
      if (side === 'Hero') expect(m.s.pendingTree).toBeFalsy();
      const m2 = mixed(side);
      perilAt(m2.s, m2.human);
      expect(m2.s.pendingTree?.actor).toBe('hero');
      expect(m2.s.pendingTree?.heroId).toBe(m2.human);
    });
  }

  it('Defeat marker tie: the human hero is asked, the AI hero advances automatically', () => {
    const tie = (s: GameState) => { s.story.sauron = { yellow: 2, black: 2, red: 3 }; };
    const h = mixed('Sauron');
    tie(h.s);
    defeatHero(h.s, cat, h.s.heroes.find((x) => x.id === h.human)!);
    expect(h.s.pendingChoice?.kind).toBe('marker-tie');
    expect(h.s.pendingChoice?.seat).toBe(h.s.heroes[0].seat);

    const a = mixed('Sauron');
    tie(a.s);
    defeatHero(a.s, cat, a.s.heroes.find((x) => x.id === a.ai)!);
    expect(a.s.pendingChoice).toBeFalsy();
    const st = a.s.story.sauron!;
    expect(st.yellow + st.black + st.red).toBeGreaterThan(7);
  });
});

describe('roster -> per-hero control', () => {
  it('a hero is human iff a human claims it; a disconnected claimant keeps the seat until released', () => {
    const s = freshGame();
    let r = emptyRoster(s);
    const [a, b] = [s.heroes[0].id, s.heroes[1].id];
    r = assignRole(r, a, { kind: 'human', playerId: 'p1', name: 'P1', connected: true });
    r = assignRole(r, b, { kind: 'ai' });
    expect(isAiHeroRole(r, a)).toBe(false);
    expect(isAiHeroRole(r, b)).toBe(true);
    expect(aiHeroesFromRoster(s, r)).toEqual(s.heroes.slice(1).map((h) => h.id));
    r = markDisconnected(r, 'p1');
    expect(isAiHeroRole(r, a)).toBe(false);
    r = releasePlayer(r, 'p1');
    expect(isAiHeroRole(r, a)).toBe(true);
    expect(isAiHeroRole(null, a)).toBe(true);
  });
});

describe('mixed team role routing', () => {
  it('a human hero owns its own pending tree and a human (not the AI active hero) picks the finale champion', () => {
    const { s, human, ai } = mixed('Sauron');
    perilAt(s, human);
    expect(actionRole(s, { t: 'treeDecision', optionIndex: 0 })).toBe(human);

    const s2 = mixed('Hero').s;
    s2.activeSide = 'Hero';
    s2.activeHeroIndex = 1; // the AI-controlled hero holds the initiative
    s2.pendingFinaleChampion = { wraithId: 'w', heroIds: s2.heroes.map((h) => h.id), note: '' };
    expect(actionRole(s2, { t: 'chooseChampion', heroId: ai })).toBe(s2.heroes[0].id);
    const roster = assignRole(emptyRoster(s2), s2.heroes[0].id, { kind: 'human', playerId: 'p1', name: 'P1', connected: true });
    expect(mayDispatch(roster, 'p1', false, s2, { t: 'chooseChampion', heroId: ai })).toBe(true);
    expect(mayDispatch(roster, 'p2', false, s2, { t: 'chooseChampion', heroId: ai })).toBe(false);
    expect(mayDispatch(roster, 'p1', false, s2, { t: 'combatOrPeril', choice: 'combat' })).toBe(false);
    expect(actionRole(s2, { t: 'combatOrPeril', choice: 'combat' })).toBe(SAURON_ROLE);
  });

  it('keeps the legacy champion routing when aiHeroes is undefined', () => {
    const s = freshGame();
    s.activeSide = 'Hero';
    s.activeHeroIndex = 1;
    s.pendingFinaleChampion = { wraithId: 'w', heroIds: s.heroes.map((h) => h.id), note: '' };
    expect(actionRole(s, { t: 'chooseChampion', heroId: s.heroes[0].id })).toBe(s.heroes[1].id);
  });
});
