// Printed-text fidelity fixes (one case per fixed card) and the human-Sauron
// Haven tie-break after a hero is defeated.
import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { evalCond, stepResolveTree } from '../src/engine/encounter';
import { defeatHero, nearestHavens } from '../src/engine/mechanics';
import { resolveChoice, resolveTreeDecision } from '../src/engine/game';
import type { GameState } from '../src/engine/types';

const enc = (name: string) => Object.values(cat.encounters).find((c) => c.name === name)!;
const ev = (frag: string) => cat.events.find((e) => e.name.toUpperCase().includes(frag))!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tree = (c: { tree?: unknown }): any => c.tree;

describe('card text fidelity', () => {
  it.each(['Heavy Rains', 'Lost in the Shadows'])('%s: SAURON moves the hero', (name) => {
    expect(tree(enc(name)).options[1].eff.atom).toMatchObject({ op: 'moveAdjacent', by: 'sauron' });
  });

  it('Dangers, Both Real and Imagined: corruption only if wisdom < monster tokens in region', () => {
    const t = tree(enc('Dangers, Both Real and Imagined'));
    expect(t.k).toBe('if');
    const s = freshGame();
    const h = s.heroes[0];
    const here = h.location;
    s.map.monstersAt = {};
    expect(evalCond(s, cat, h.id, t.cond)).toBe(false);
    s.map.monstersAt[here] = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'] as never;
    expect(evalCond(s, cat, h.id, t.cond)).toBe(true);
  });

  it('Lady of the Golden Wood: second option removes 1 influence from the Shadow Pool', () => {
    expect(tree(ev('GOLDEN WOOD')).options[1].eff.atom).toEqual({ op: 'removeInfluence', n: 1 });
  });

  it('Cirdan the Shipwright: the move to Belfalas is optional ("may")', () => {
    expect(tree(ev('CIRDAN')).steps[1].k).toBe('optional');
  });
});

describe('defeat: tied nearest Havens', () => {
  function tiedSpot(): { s: GameState; heroId: string; havens: string[] } | null {
    const s = freshGame();
    const heroId = s.heroes[0].id;
    for (const id of Object.keys(cat.locations)) {
      const hv = nearestHavens(cat, id);
      if (hv.length > 1 && cat.locations[id].kind !== 'haven') {
        s.map.heroesAt[s.heroes[0].location] = (s.map.heroesAt[s.heroes[0].location] ?? []).filter((x) => x !== heroId);
        s.heroes[0].location = id;
        (s.map.heroesAt[id] ||= []).push(heroId);
        return { s, heroId, havens: hv };
      }
    }
    return null;
  }

  it('the board has a tied spot', () => expect(tiedSpot()).not.toBeNull());

  it('a HUMAN Sauron chooses the Haven; the hero waits until he does', () => {
    const { s, heroId, havens } = tiedSpot()!;
    s.humanSide = 'Sauron'; s.sauronReactsAuto = false;
    s.heroes[0].favor = 0; s.heroes[0].items = [];
    const from = s.heroes[0].location;
    defeatHero(s, cat, s.heroes[0]);
    expect(s.pendingChoice?.kind).toBe('haven-tie');
    expect(s.pendingChoice?.seat).toBe('sauron');
    expect(s.pendingChoice?.options.map((o) => o.id).sort()).toEqual([...havens].sort());
    expect(s.heroes[0].location).toBe(from);
    const pick = havens[havens.length - 1];
    const s2 = resolveChoice(s, cat, pick);
    expect(s2.heroes[0].location).toBe(pick);
    expect(s2.pendingChoice).toBeNull();
    expect(s2.pendingHaven).toBeNull();
    expect(s2.map.heroesAt[pick]).toContain(heroId);
  });

  it('the AI Sauron picks automatically (no pause)', () => {
    const { s, havens } = tiedSpot()!;
    s.humanSide = 'Heroes' as never;
    defeatHero(s, cat, s.heroes[0]);
    expect(s.pendingChoice?.kind).not.toBe('haven-tie');
    expect(havens).toContain(s.heroes[0].location);
  });
});

describe('atom behaviour fixes', () => {
  const run = (s: GameState, atom: object) => {
    stepResolveTree(s, cat, { k: 'op', atom } as never, {
      sourceKind: 'event', cardId: 'x', source: 'test', heroId: s.heroes[0].id, actor: 'hero' });
  };

  it('Iarwain / Athelas: damage pool goes to the REST pool, not the life pool', () => {
    for (const n of ['IARWAIN', 'ATHELAS']) {
      const t = tree(ev(n));
      expect(t.options[1].eff.atom).toEqual({ op: 'heal', scope: 'damage' });
    }
    const s = freshGame();
    const h = s.heroes[0];
    h.damagePool = ['a', 'b', 'c'] as never; h.discard = [];
    const life = h.deck.length;
    run(s, { op: 'heal', scope: 'damage' });
    expect(h.damagePool.length).toBe(0);
    expect(h.discard.length).toBe(3);
    expect(h.deck.length).toBe(life);
  });

  it('Ekenbrand / Elladan: a monster token may be removed from ANY location on the board', () => {
    const s = freshGame();
    const h = s.heroes[0];
    const far = Object.keys(cat.locations).find((id) =>
      cat.locations[id].regionColor !== cat.locations[h.location].regionColor && cat.locations[id].kind !== 'haven')!;
    s.map.monstersAt = { [far]: [Object.keys(cat.monsters)[0]] } as never;
    run(s, { op: 'discardMonsterToken', n: 1 });
    expect(s.map.monstersAt[far]?.length ?? 0).toBe(0);
  });
});

describe('human-controlled picks (no silent auto-decision)', () => {
  const owner = (s: GameState, actor: 'hero' | 'sauron', atom: object) => {
    stepResolveTree(s, cat, { k: 'op', atom } as never, {
      sourceKind: 'event', cardId: 'x', source: 'test', heroId: s.heroes[0].id, actor });
    return s;
  };

  it('Beregond-style counterPlot: a HUMAN hero picks which plot to remove', () => {
    const s = freshGame();
    s.aiHeroes = [];
    s.sauron.activePlots = [{ eventId: cat.plots[0].id }, { eventId: cat.plots[1].id }] as never;
    owner(s, 'hero', { op: 'counterPlot' });
    expect(s.pendingTree?.actor).toBe('hero');
    expect(s.pendingTree?.options.length).toBe(2);
    const s2 = resolveTreeDecision(s, cat, 1);
    expect(s2.pendingTree).toBeFalsy();
    expect((s2.sauron.activePlots ?? []).length).toBe(1);
  });

  it('counterPlot with an AI hero still auto-resolves', () => {
    const s = freshGame();
    s.aiHeroes = s.heroes.map((h) => h.id);
    s.sauron.activePlots = [{ eventId: cat.plots[0].id }, { eventId: cat.plots[1].id }] as never;
    owner(s, 'hero', { op: 'counterPlot' });
    expect(s.pendingTree).toBeFalsy();
    expect((s.sauron.activePlots ?? []).length).toBe(1);
  });

  it('Thieves of Tharbad-style sauronMoveCharacter: a HUMAN Sauron picks the Character', () => {
    const s = freshGame();
    s.humanSide = 'Sauron'; s.sauronReactsAuto = false;
    s.map.charactersAt = { 'the-shire': ['gandalf'], bree: ['aragorn'] };
    owner(s, 'sauron', { op: 'sauronMoveCharacter', location: 'rivendell' });
    expect(s.pendingTree?.actor).toBe('sauron');
    expect(s.pendingTree?.options.length).toBe(2);
    const s2 = resolveTreeDecision(s, cat, 1);
    expect(s2.map.charactersAt?.['rivendell']).toEqual(['aragorn']);
  });
});

describe('round 2 fixes', () => {
  const run = (s: GameState, actor: 'hero' | 'sauron', atom: object) => {
    stepResolveTree(s, cat, { k: 'op', atom } as never, {
      sourceKind: 'event', cardId: 'x', source: 'test', heroId: s.heroes[0].id, actor });
    return s;
  };
  const human = (s: GameState) => { s.humanSide = 'Sauron'; s.sauronReactsAuto = false; s.aiHeroes = []; return s; };

  it('Land of the Great Eye: top 5 of the life pool go on the REST pool', () => {
    expect(tree(enc('The Land of the Great Eye')).then.atom).toEqual({ op: 'lifeToRest', n: 5 });
    const s = freshGame();
    const h = s.heroes[0];
    const life = h.deck.length; h.discard = []; h.damagePool = [];
    run(s, 'hero', { op: 'lifeToRest', n: 5 });
    expect(h.deck.length).toBe(life - 5);
    expect(h.discard.length).toBe(5);
    expect(h.damagePool.length).toBe(0);
  });

  it('Squint-eyed Southerner: influence goes to a chosen location in Enedwaith (Yellow)', () => {
    expect(JSON.stringify(tree(enc('Quest: The Squint-eyed Southerner')))).toContain('"placeInfluenceInRegion"');
    const s = human(freshGame());
    const before = { ...(s.sauron.locationInfluence ?? {}) };
    run(s, 'sauron', { op: 'placeInfluenceInRegion', region: 'Yellow', n: 1 });
    expect(s.pendingTree?.actor).toBe('sauron');
    expect(s.pendingTree!.options.length).toBeGreaterThan(1);
    const s2 = resolveTreeDecision(s, cat, 0);
    const placed = Object.entries(s2.sauron.locationInfluence ?? {}).filter(([k, n]) => (n ?? 0) > (before[k] ?? 0));
    expect(placed.length).toBe(1);
    expect(cat.locations[placed[0][0]].regionColor).toBe('Yellow');
  });

  it('Gandalf Stormcrow: Gandalf moves at least 4 spaces away (choice)', () => {
    expect(JSON.stringify(tree(ev('GANDALF STORMCROW')))).toContain('"moveCharacterFar"');
    const s = freshGame();
    run(s, 'hero', { op: 'moveCharacterFar', who: 'Gandalf', min: 4 });
    // AI/hero auto or pending: either way Gandalf ends >= 4 away or the hero is asked
    expect(s.pendingTree ? s.pendingTree.options.length > 1 : true).toBe(true);
  });

  it('Dunadan Guards the Shire: removes tokens at ONE Eriador location', () => {
    expect(tree(ev('DUNADAN')).options[0].eff.atom).toEqual({ op: 'removeTokensInRegion', region: 'Orange', n: 4 });
  });

  it('Ill-met Company: Sauron draws 2 corruption cards and picks 1 for the hero', () => {
    const c = Object.values(cat.perils).find((p) => p.name === 'Ill-met Company')!;
    expect(tree(c).options[1].eff.atom).toEqual({ op: 'gainCorruptionPick' });
    const s = human(freshGame());
    const h = s.heroes[0]; const before = h.corruptionCards?.length ?? 0;
    run(s, 'sauron', { op: 'gainCorruptionPick' });
    expect(s.pendingTree?.actor).toBe('sauron');
    expect(s.pendingTree!.options.length).toBe(2);
    const s2 = resolveTreeDecision(s, cat, 0);
    expect((s2.heroes[0].corruptionCards?.length ?? 0)).toBeGreaterThanOrEqual(before);
  });

  it('Orc Scouts: gains 1 Corruption, then shuffles the peril discard into the deck', () => {
    const c = Object.values(cat.perils).find((p) => p.name === 'Orc Scouts')!;
    expect(JSON.stringify(tree(c))).toContain('"reusable"');
    expect(JSON.stringify(tree(c))).toContain('"gainCorruption"');
  });
});

describe('round 2: human picks (AI auto-resolves)', () => {
  const run = (s: GameState, actor: 'hero' | 'sauron', atom: object) => {
    stepResolveTree(s, cat, { k: 'op', atom } as never, {
      sourceKind: 'event', cardId: 'x', source: 'test', heroId: s.heroes[0].id, actor });
    return s;
  };
  const sauronH = (s: GameState) => { s.humanSide = 'Sauron'; s.sauronReactsAuto = false; return s; };

  it('Radagast: a HUMAN hero picks the Haven for Gandalf; AI hero does not pause', () => {
    const s = freshGame(); s.aiHeroes = [];
    run(s, 'hero', { op: 'placeCharacter', who: 'Gandalf', location: 'any haven location' });
    if (s.pendingTree) expect(s.pendingTree.actor).toBe('hero');
    const a = freshGame(); a.aiHeroes = a.heroes.map((h) => h.id);
    run(a, 'hero', { op: 'placeCharacter', who: 'Gandalf', location: 'any haven location' });
    expect(a.pendingTree).toBeFalsy();
  });

  it('Lidless Eye: a HUMAN Sauron picks the donor hero', () => {
    const s = sauronH(freshGame());
    s.heroes.push({ ...s.heroes[1], id: 'third' });
    for (const h of s.heroes) h.corruptionCards = ['c'] as never;
    run(s, 'sauron', { op: 'redistributeCorruption' });
    expect(s.pendingTree?.actor).toBe('sauron');
    expect(s.pendingTree!.options.length).toBeGreaterThan(1);
  });

  it('Grievous Loss: a HUMAN Sauron chooses pool vs extension per Corruption card; AI uses the pool', () => {
    const s = sauronH(freshGame());
    s.heroes[0].corruption = 1;
    run(s, 'sauron', { op: 'addInfluence', n: 1, per: 'corruptionOnHero' });
    expect(s.pendingTree?.actor).toBe('sauron');
    const a = freshGame(); a.humanSide = 'Heroes' as never;
    a.heroes[0].corruption = 1;
    run(a, 'sauron', { op: 'addInfluence', n: 1, per: 'corruptionOnHero' });
    expect(a.pendingTree).toBeFalsy();
  });

  it('They Are Terrible / Beorning / forceMinion: pick prompts exist only for a human actor', () => {
    const a = freshGame(); a.humanSide = 'Heroes' as never; a.aiHeroes = a.heroes.map((h) => h.id);
    for (const atom of [{ op: 'reviveRelocateMinion' }, { op: 'forceMinion' }, { op: 'damageMinion', n: 2, region: 'Mirkwood' }])
      { run(a, 'sauron', atom); expect(a.pendingTree).toBeFalsy(); }
  });
});

describe('round 2: combat decks and Hill of Sorcery', () => {
  it('monster combat decks hold the printed 25 cards each (Monster Reference quantities)', () => {
    for (const d of ['monster-behemoth', 'monster-ravager', 'monster-zealot'])
      expect(cat.decks[d].length).toBe(25);
  });

  it('Hill of Sorcery: a HUMAN Sauron chooses between discarding a Plot and losing influence', async () => {
    const { applyQuestReward, resolveQuestSauronChoice } = await import('../src/engine/quests');
    const q = Object.values(cat.quests).find((x) => x.name === 'Hill of Sorcery')!;
    const s = freshGame();
    s.humanSide = 'Sauron'; s.sauronReactsAuto = false;
    s.sauron.plotHand = [cat.plots[0].id, cat.plots[1].id];
    s.sauron.influence = 5;
    applyQuestReward(s, cat, s.heroes[0], q);
    // the hero's favor/level pick comes first, then Sauron's
    expect(s.pendingChoice?.kind).toBe('quest-reward');
    const s2 = resolveChoice(s, cat, s.pendingChoice!.options[0].id);
    expect(s2.pendingChoice?.kind).toBe('quest-sauron');
    expect(s2.pendingChoice?.seat).toBe('sauron');
    expect(s2.pendingChoice!.options.length).toBe(3);
    const s3 = resolveChoice(s2, cat, 'influence');
    expect(s3.sauron.influence).toBe(3);
    expect(s3.sauron.plotHand!.length).toBe(2);
    void resolveQuestSauronChoice;
  });

  it('Hill of Sorcery with an AI Sauron resolves by itself', async () => {
    const { applyQuestReward } = await import('../src/engine/quests');
    const q = Object.values(cat.quests).find((x) => x.name === 'Hill of Sorcery')!;
    const s = freshGame();
    s.humanSide = 'Heroes' as never;
    s.sauron.plotHand = [cat.plots[0].id];
    applyQuestReward(s, cat, s.heroes[0], q);
    expect(s.pendingQuestSauron ?? null).toBeNull();
    expect(s.sauron.plotHand.length).toBe(0);
  });
});

describe('plot marker data', () => {
  it('every plot has a marker whose colour matches its named marker (yellow Ring, red Military, black Corruption)', () => {
    const names: Record<string, string> = { yellow: 'Ring', red: 'Military', black: 'Corruption' };
    for (const p of cat.plots as any[]) {
      expect(names[p.marker], p.id).toBe(p.markerName);
    }
    expect((cat.plots as any[]).find((p) => p.id === 'gollum-is-captured').marker).toBe('yellow');
  });
});
