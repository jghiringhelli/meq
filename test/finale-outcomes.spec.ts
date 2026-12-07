// Finale adjudication on hand-built game states (manual pp.33–34): triggers,
// dominance, immediate victory, contested Ringwraith setup, and every secret
// mission met / unmet on both sides.
import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { advance } from '../src/engine/game';
import { applyAction } from '../src/engine/actions';
import { evalMission } from '../src/engine/missions';
import { checkWin } from '../src/engine/phases';
import { STORY_FINALE, SHADOW_FALLS, SAURON_STAGE_III } from '../src/engine/types';
import type { GameState } from '../src/engine/types';

const wraith = Object.values(cat.minions).find((m) => m.finale)!;

interface Setup {
  hero: number;                       // hero story marker (0..length)
  sauron: [number, number, number];   // yellow, red, black
  heroMission: string;
  sauronMission: string;
  heroMet: boolean;
  sauronMet: boolean;
}

const HERO_MISSION = {
  favor: 'mission-hero-isildur-s-secret',
  corruption: 'mission-hero-noble-blood',
  monsters: 'mission-hero-against-the-shadow',
  minions: 'mission-hero-minas-morgul-kept-at-bay',
  quests: 'mission-hero-the-spear-of-the-west',
};
const SAURON_MISSION = {
  plots: 'mission-sauron-his-dark-throne',
  red: 'mission-sauron-in-darkness-bind-them',
  yellow: 'mission-sauron-to-rule-them-all',
  black: 'mission-sauron-where-the-shadows-lie',
  shire: 'mission-sauron-to-find-them-all',
};

/** Make the hero mission met/unmet by editing the board, whichever it is. */
function shapeHeroMission(s: GameState, id: string, met: boolean): void {
  s.map.monstersAt = {}; s.map.minionsAt = {};
  for (const h of s.heroes) { h.favor = 0; h.corruption = 0; h.quests = { ...(h.quests ?? {}), startingDone: false, advancedDone: false } as typeof h.quests; }
  switch (id) {
    case HERO_MISSION.favor: s.heroes[0].favor = met ? 5 : 4; break;
    case HERO_MISSION.corruption: s.heroes[0].corruption = met ? 1 : 2; break;
    case HERO_MISSION.monsters: s.map.monstersAt['rohan' as never] = met ? ['m1', 'm2'] as never : ['m1', 'm2', 'm3'] as never; break;
    case HERO_MISSION.minions: s.map.minionsAt['rohan' as never] = met ? ['x1', 'x2'] as never : ['x1', 'x2', 'x3'] as never; break;
    case HERO_MISSION.quests:
      for (const h of s.heroes) h.quests = { ...(h.quests ?? {}), startingDone: true, advancedDone: met || h !== s.heroes[0] } as typeof h.quests;
      break;
  }
}

function shapeSauronMission(s: GameState, id: string, met: boolean, markers: [number, number, number]): void {
  s.sauron.activePlots = [];
  s.sauron.locationInfluence = {};
  const m = s.story.sauron!;
  [m.yellow, m.red, m.black] = markers;
  switch (id) {
    case SAURON_MISSION.plots:
      s.sauron.activePlots = Array.from({ length: met ? 3 : 2 }, (_, i) => ({ eventId: `p${i}`, step: 0 }));
      break;
    case SAURON_MISSION.shire:
      if (met) s.map.minionsAt['the-shire' as never] = ['minion-ringwraiths'] as never;
      break;
  }
}

/** Build a StoryAdvance-ready state, run the phase, and return the result. */
function run(o: Setup & { human?: boolean }): GameState {
  let s = freshGame(7);
  s.round = 5; s.story.turn = 5;
  s.story.finale = false; s.story.finaleWinner = undefined;
  s.story.sauronProgress = o.hero;
  s.story.sauron = { yellow: o.sauron[0], red: o.sauron[1], black: o.sauron[2] };
  s.secretHeroMission = o.heroMission;
  s.secretSauronMission = o.sauronMission;
  shapeHeroMission(s, o.heroMission, o.heroMet);
  shapeSauronMission(s, o.sauronMission, o.sauronMet, o.sauron);
  s.phase = 'StoryAdvance'; s.activeSide = 'Hero'; s.activeHeroIndex = 0;
  s.humanSide = o.human ? 'Hero' : (null as never);
  s.interactiveFinale = !!o.human;
  s = advance(s, cat);
  return s;
}

describe('Finale step 5 — heroes choose the champion', () => {
  it('a human hero side is asked, then the chosen hero fights', () => {
    const L = freshGame(7).story.length;
    const o = { ...base({ hero: L, sauron: [5, 5, 5], heroMet: false }), human: true };
    let s = run(o);
    expect(s.pendingFinaleChampion?.heroIds.length).toBeGreaterThan(1);
    expect(s.pendingCombat).toBeFalsy();
    const pick = s.pendingFinaleChampion!.heroIds[1];
    s = applyAction(s, cat, { t: 'chooseChampion', heroId: pick });
    expect(s.pendingFinaleChampion).toBeNull();
    expect(s.story.finaleCombat).toBe(true);
    expect(s.pendingCombat?.attacker.refId).toBe(pick);
  });
});

const base = (over: Partial<Setup>): Setup => ({
  hero: 0, sauron: [0, 0, 0],
  heroMission: HERO_MISSION.favor, sauronMission: SAURON_MISSION.plots,
  heroMet: false, sauronMet: false, ...over,
});

describe('Finale triggers', () => {
  it('no marker at the end → no Finale, the next round starts', () => {
    const s = run(base({ hero: 10, sauron: [9, 9, 9] }));
    expect(s.story.finale).toBeFalsy();
    expect(s.phase).toBe('SauronRefresh');
  });
  it('hero marker reaching the Finale triggers it (Hero)', () => {
    const s = run(base({ hero: 18, sauron: [3, 3, 3], heroMet: true }));
    expect(s.story.finale).toBe(true);
    expect(s.story.finaleTrigger).toBe('Hero');
  });
  it('one Sauron marker on 18 triggers it (Sauron)', () => {
    const s = run(base({ hero: 8, sauron: [3, STORY_FINALE, 3], sauronMet: true }));
    expect(s.story.finaleTrigger).toBe('Sauron');
  });
  it('all three Sauron markers at The Shadow Falls trigger it', () => {
    const s = run(base({ hero: 8, sauron: [SHADOW_FALLS, SHADOW_FALLS, SHADOW_FALLS], sauronMet: true }));
    expect(s.story.finale).toBe(true);
  });
  it('two markers at The Shadow Falls are not enough', () => {
    const s = run(base({ hero: 8, sauron: [SHADOW_FALLS, SHADOW_FALLS, SHADOW_FALLS - 1] }));
    expect(s.story.finale).toBeFalsy();
  });
});

describe('Finale step 1 — immediate victory (no combat)', () => {
  const L = () => freshGame(7).story.length;

  it('heroes dominant + mission met → Hero wins outright', () => {
    const s = run(base({ hero: L(), sauron: [5, 5, 5], heroMet: true }));
    expect(s.phase).toBe('GameOver');
    expect(s.winner).toBe('Hero');
    expect(s.pendingCombat).toBeFalsy();
  });
  it('heroes dominant + mission unmet (Sauron mission met is irrelevant) → combat', () => {
    const s = run(base({ hero: L(), sauron: [5, 5, 5], heroMet: false, sauronMet: true }));
    expect(s.phase).not.toBe('GameOver');
    expect(s.story.finaleCombat).toBe(true);
  });
  it('Sauron dominant + his mission met → Sauron wins outright', () => {
    const s = run(base({ hero: 6, sauron: [3, STORY_FINALE, 3], sauronMet: true, heroMet: true }));
    expect(s.winner).toBe('Sauron');
    expect(s.pendingCombat).toBeFalsy();
  });
  it('Sauron dominant + mission unmet → combat even if heroes met theirs', () => {
    const s = run(base({ hero: 6, sauron: [3, STORY_FINALE, 3], sauronMet: false, heroMet: true }));
    expect(s.winner).toBeFalsy();
    expect(s.story.finaleCombat).toBe(true);
  });
  it('neither dominant: only heroes met → Hero wins', () => {
    const s = run(base({ hero: L(), sauron: [3, STORY_FINALE, 3], heroMet: true, sauronMet: false }));
    expect(s.winner).toBe('Hero');
  });
  it('neither dominant: only Sauron met → Sauron wins', () => {
    const s = run(base({ hero: L(), sauron: [3, STORY_FINALE, 3], heroMet: false, sauronMet: true }));
    expect(s.winner).toBe('Sauron');
  });
  it('neither dominant: both met → combat', () => {
    const s = run(base({ hero: L(), sauron: [3, STORY_FINALE, 3], heroMet: true, sauronMet: true }));
    expect(s.winner).toBeFalsy();
    expect(s.story.finaleCombat).toBe(true);
  });
  it('neither dominant: neither met → combat', () => {
    const s = run(base({ hero: L(), sauron: [3, STORY_FINALE, 3] }));
    expect(s.winner).toBeFalsy();
    expect(s.story.finaleCombat).toBe(true);
  });
});

describe('Finale steps 2–4 — Ringwraith difficulty', () => {
  const L = () => freshGame(7).story.length;

  it('Sauron dominant → +(spaces the hero marker is from the Finale)', () => {
    const s = run(base({ hero: L() - 7, sauron: [3, STORY_FINALE, 3] }));
    expect(s.sauron.finaleWraithHealth).toBe(wraith.health + 7);
    expect(s.sauron.finaleWraithFortitude).toBe(wraith.fortitude + 7);
  });
  it('heroes dominant → −min(a,b), here b < a', () => {
    // lead 14 (a=4); others 6,6 → b=8; min=4... use lead 12: a=6, b=8 → −6
    const s = run(base({ hero: L(), sauron: [12, 6, 6] }));
    expect(s.sauron.finaleWraithHealth).toBe(Math.max(1, wraith.health - 6));
  });
  it('heroes dominant → −min(a,b), here b is the smaller', () => {
    // lead 9 (a=9); others 9,9 → b=2 → −2
    const s = run(base({ hero: L(), sauron: [9, 9, 9] }));
    expect(s.sauron.finaleWraithHealth).toBe(Math.max(1, wraith.health - 2));
  });
  it('health and fortitude never drop below 1', () => {
    const s = run(base({ hero: L(), sauron: [0, 0, 0] }));
    expect(s.sauron.finaleWraithHealth).toBeGreaterThanOrEqual(1);
    expect(s.sauron.finaleWraithFortitude).toBeGreaterThanOrEqual(1);
  });
  it('neither dominant → no modifier', () => {
    const s = run(base({ hero: L(), sauron: [3, STORY_FINALE, 3] }));
    expect(s.sauron.finaleWraithHealth).toBe(wraith.health);
    expect(s.sauron.finaleWraithFortitude).toBe(wraith.fortitude);
  });
  it('step 2: both missions met on a tie advances the Sauron markers by 1 (a marker on the Finale stays)', () => {
    const s = run(base({ hero: L(), sauron: [3, STORY_FINALE, 3], heroMet: true, sauronMet: true }));
    expect(s.story.sauron!.red).toBe(STORY_FINALE);
    expect(s.story.sauron!.yellow).toBe(4);
    expect(s.story.sauron!.black).toBe(4);
  });
  it('the Ringwraiths are seated at the champion and only once on the board', () => {
    const s = run(base({ hero: L(), sauron: [5, 5, 5] }));
    const seats = Object.entries(s.map.minionsAt ?? {}).filter(([, a]) => a.includes(wraith.id));
    expect(seats.length).toBe(1);
    expect(seats[0][1].filter((m) => m === wraith.id).length).toBe(1);
    expect(s.pendingCombat).toBeTruthy();
  });
});

describe('Finale combat result (step 7)', () => {
  it('a defeated Ringwraith is a Hero win; anything else a Sauron win', () => {
    for (const [won, side] of [[true, 'Hero'], [false, 'Sauron']] as const) {
      const s = freshGame(7);
      s.story.finale = true;
      s.story.finaleWinner = side;
      s.story.finaleWinnerReason = won ? 'Finale won' : 'Shadow prevails';
      expect(checkWin(s, cat)).toMatchObject({ side });
    }
  });
  it('nothing is decided while the Finale combat is pending', () => {
    const s = freshGame(7);
    s.story.finale = true;
    expect(checkWin(s, cat)).toBeNull();
  });
  it('all heroes defeated → Sauron wins even before the Finale', () => {
    const s = freshGame(7);
    for (const h of s.heroes) h.status = 'defeated';
    expect(checkWin(s, cat)).toMatchObject({ side: 'Sauron' });
  });
});

describe('Hero secret missions: met / unmet', () => {
  const cases: [string, keyof typeof HERO_MISSION][] = [
    ['Isildur\'s Secret (≥5 favor)', 'favor'],
    ['Noble Blood (≤1 corruption)', 'corruption'],
    ['Against the Shadow (≤2 monsters)', 'monsters'],
    ['Minas Morgul Kept at Bay (≤2 minions)', 'minions'],
    ['The Spear of the West (all quests)', 'quests'],
  ];
  for (const [name, key] of cases) {
    it(`${name}: met and unmet`, () => {
      const m = cat.heroMissions[HERO_MISSION[key]];
      for (const met of [true, false]) {
        const s = freshGame(7);
        shapeHeroMission(s, HERO_MISSION[key], met);
        expect(evalMission(m.condition, s, cat), `${name} met=${met}`).toBe(met);
      }
    });
  }
});

describe('Sauron secret missions: met / unmet', () => {
  it('His Dark Throne: 3 active plots', () => {
    const m = cat.sauronMissions[SAURON_MISSION.plots];
    for (const met of [true, false]) {
      const s = freshGame(7);
      shapeSauronMission(s, SAURON_MISSION.plots, met, [0, 0, 0]);
      expect(evalMission(m.condition, s, cat)).toBe(met);
    }
  });
  for (const key of ['red', 'yellow', 'black'] as const) {
    it(`${key} marker at stage III`, () => {
      const m = cat.sauronMissions[SAURON_MISSION[key]];
      const idx = { yellow: 0, red: 1, black: 2 }[key];
      for (const met of [true, false]) {
        const s = freshGame(7);
        const markers: [number, number, number] = [0, 0, 0];
        markers[idx] = met ? SAURON_STAGE_III : SAURON_STAGE_III - 1;
        shapeSauronMission(s, SAURON_MISSION[key], met, markers);
        expect(evalMission(m.condition, s, cat)).toBe(met);
      }
    });
  }
  it('To Find Them All: Ringwraiths in The Shire (not elsewhere) or 6 influence there', () => {
    const m = cat.sauronMissions[SAURON_MISSION.shire];
    const s = freshGame(7);
    s.map.minionsAt = {};
    s.sauron.locationInfluence = {};
    expect(evalMission(m.condition, s, cat)).toBe(false);
    s.map.minionsAt['rohan' as never] = ['minion-ringwraiths'] as never;
    expect(evalMission(m.condition, s, cat)).toBe(false);
    s.map.minionsAt['the-shire' as never] = ['minion-ringwraiths'] as never;
    expect(evalMission(m.condition, s, cat)).toBe(true);
    s.map.minionsAt = {};
    s.sauron.locationInfluence['the-shire' as never] = 5;
    expect(evalMission(m.condition, s, cat)).toBe(false);
    s.sauron.locationInfluence['the-shire' as never] = 6;
    expect(evalMission(m.condition, s, cat)).toBe(true);
  });
});
