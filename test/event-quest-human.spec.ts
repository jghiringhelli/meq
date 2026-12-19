// Event quests ("Explore to ...") must give a HUMAN hero the printed choices — e.g. Cirdan the
// Shipwright: gain a Boat, and MAY move to Belfalas (then encounter it).
import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { heroExplore, resolveTreeDecision, heroRest, newGame, revealEncounter, resolveChoice } from '../src/engine/game';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { moveHero } from '../src/engine/mechanics';

describe('event quest resolved by a human hero', () => {
  it('Cirdan the Shipwright offers the optional move to Belfalas', () => {
    const s = freshGame();
    const hero = s.heroes[0];
    const cirdan = cat.events.find((e) => /CIRDAN/i.test(e.name))!;
    s.sauron.activeEventPlots = [{ eventId: cirdan.id, location: 'grey-havens' } as never];
    moveHero(s, hero.id, 'grey-havens');
    s.phase = 'HeroActions';
    hero.actionsRemaining = 1;
    hero.encounterStepDone = false;
    const s1 = heroExplore(s, cat, hero.id);
    expect(s1.pendingTree?.prompt ?? '').toMatch(/may choose/i);
    expect(s1.pendingTree?.heroId).toBe(hero.id);
    const idx = s1.pendingTree!.tree && 0;
    const s2 = resolveTreeDecision(s1, cat, idx);
    expect(s2.heroes[0].location).toBe('belfalas');
    expect(s2.pendingTree).toBeFalsy();
  });
});

describe('beta feedback 3', () => {
  it('Monsters in the East starts at the Sea of Udun (counterable, shown on the locator)', () => {
    const s = newGame(cat, 7, undefined, 'Hero', false, 's-monsters-in-the-east');
    const p = s.sauron.activePlots?.find((x) => x.eventId === 's-monsters-in-the-east');
    expect(p?.location).toBe('sea-of-udun');
  });

  it('the player cannot override which Encounter card resolves (lowest priority)', () => {
    const s = freshGame();
    const [a, b] = Object.values(cat.encounters).slice(0, 2).map((e) => e.id);
    s.pendingEncounter = { locationId: 'bree', cardId: a, decisions: [], drawn: [a, b], applicable: [a, b], revealed: false };
    expect(revealEncounter(s, cat, b).pendingEncounter?.cardId).toBe(a);
  });

  it('Corruption is cleansed by the Rest step in any legal location, not only a Haven', () => {
    const s = freshGame();
    s.humanSide = 'Sauron' as never;
    const hero = s.heroes[0];
    const cardId = Object.keys(cat.corruption)[0];
    const start = Object.values(cat.locations).find((l) => l.kind !== 'haven' && l.kind !== 'stronghold')!.id;
    moveHero(s, hero.id, start);
    s.map.monstersAt[start] = [];
    s.map.minionsAt = {};
    hero.corruptionCards = [cardId];
    hero.corruption = 1;
    hero.favor = 9;
    s.phase = 'HeroActions';
    hero.actionsRemaining = 2;
    hero.restedThisTurn = false;
    hero.hasMovedThisTurn = false;
    expect(heroRest(s, cat, hero.id).heroes[0].corruptionCards ?? []).toHaveLength(0);
  });

  it('a human hero chooses which Corruption card Rest discards', () => {
    let s = freshGame();
    s.humanSide = 'Hero' as never;
    const hero = s.heroes[0];
    const [a, b] = Object.keys(cat.corruption).filter((id) => (parseInt(cat.corruption[id].cost ?? '0', 10) || 0) > 0).slice(0, 2);
    const start = Object.values(cat.locations).find((l) => l.kind !== 'haven' && l.kind !== 'stronghold')!.id;
    moveHero(s, hero.id, start);
    s.map.monstersAt[start] = [];
    s.map.minionsAt = {};
    hero.corruptionCards = [a, b];
    hero.corruption = 2;
    hero.favor = 9;
    s.phase = 'HeroActions';
    hero.actionsRemaining = 2;
    hero.restedThisTurn = false;
    hero.hasMovedThisTurn = false;
    s = heroRest(s, cat, hero.id);
    expect(s.pendingChoice?.kind).toBe('rest-cleanse');
    expect(s.heroes[0].corruptionCards).toHaveLength(2);
    s = resolveChoice(s, cat, b);
    expect(s.heroes[0].corruptionCards).toEqual([a]);
    expect(s.heroes[0].restedThisTurn).toBe(true);
  });

  it('every Peril/Mission art file shows the card it is mapped to (OCR cache)', () => {
    const ocr: Record<string, string> = JSON.parse(readFileSync(join(__dirname, '..', 'scripts', '.art-ocr-cache.json'), 'utf8'));
    const man = JSON.parse(readFileSync(join(__dirname, '..', 'assets', 'art-manifest.json'), 'utf8'));
    const words = (x: string) => [...new Set((x.toLowerCase().match(/[a-z]{4,}/g) ?? []))];
    const cards: [string, Record<string, string>, { id: string; name: string }[]][] = [
      ['perils', man.perils, Object.values(cat.perils)],
      ['heroMissions', man.heroMissions, Object.values(cat.heroMissions)],
      ['sauronMissions', man.sauronMissions, Object.values(cat.sauronMissions)],
    ];
    for (const [, map, list] of cards) {
      for (const c of list) {
        const file = map[c.id]?.split('/').pop() as string;
        const text = (ocr[file] ?? '').toLowerCase();
        const w = words(c.name);
        const hit = w.filter((x) => text.includes(x)).length;
        expect(hit / Math.max(1, w.length), `${c.name} -> ${file}`).toBeGreaterThanOrEqual(0.5);
      }
    }
  });
});