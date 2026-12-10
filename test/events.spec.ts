// One test per Event card: data integrity, op validity, and application without
// throwing. Events carry a parsed `ops` list (applied in the Event Step) and,
// where a richer effect was compiled, a `tree`.
import { describe, it, expect } from 'vitest';
import { events, freshGame, cat, label, collectTreeProblems } from './helpers';
import { autoResolveTree, planEncounter, applyAtoms } from '../src/engine/encounter';
import { influenceAt, isHaven } from '../src/engine/influence';
import { adjacentLocations } from '../src/engine/sauronPlay';
import { applyOps } from '../src/engine/noncombat';

const VALID_KIND = new Set(['mechanical', 'flavor', 'empty']);
const KNOWN_OPS = new Set([
  'gainFavor', 'loseFavor', 'gainCorruption', 'removeCorruption',
  'addInfluence', 'removeInfluence', 'damage',
]);

describe('events — data integrity', () => {
  it.each(events.map((e) => [label(`${e.id} (${e.name})`), e] as const))(
    '%s has valid event data', (_n, e) => {
      expect(e.id).toBeTruthy();
      expect(e.name).toBeTruthy();
      expect(VALID_KIND.has(e.effectKind)).toBe(true);
      expect(Array.isArray(e.ops)).toBe(true);
      for (const o of e.ops) {
        expect(KNOWN_OPS.has(o.op), `${e.id}: unknown op '${o.op}'`).toBe(true);
        expect(Number.isInteger(o.n), `${e.id}: op '${o.op}' amount not integer`).toBe(true);
      }
      if (e.effectKind === 'mechanical') expect(e.ops.length, `${e.id}: mechanical but no ops`).toBeGreaterThan(0);
      if (e.effectKind === 'flavor') expect(e.ops.length, `${e.id}: flavor but has ops`).toBe(0);
    });
});

describe('events — ops apply without throwing', () => {
  it.each(events.filter((e) => e.ops.length).map((e) => [label(`${e.id}`), e] as const))(
    '%s applyOps runs', (_n, e) => {
      const s = freshGame();
      const hero = s.heroes[0];
      expect(() => applyOps(s, cat, hero.id, e.ops, `test:${e.id}`)).not.toThrow();
    });
});

describe('events — compiled tree (when present) is consistent and resolves', () => {
  it.each(events.filter((e) => e.tree).map((e) => [label(`${e.id}`), e] as const))(
    '%s tree matches its partial flag and auto-resolves', (_n, e) => {
      const problems = collectTreeProblems(e.tree, e.id);
      if (e.partial) {
        // A flagged-partial card is a known modeling gap: it MUST still contain
        // an unmodeled remainder (else the flag is stale).
        expect(problems.length, `${e.id} flagged partial but is fully modeled — clear the flag`).toBeGreaterThan(0);
      } else {
        expect(problems, `${e.id} has raw remainder but is NOT flagged partial: ${problems.join('; ')}`).toEqual([]);
      }
      const s = freshGame();
      const hero = s.heroes[0];
      expect(() => autoResolveTree(s, cat, hero.id, e.tree, `test:${e.id}`)).not.toThrow();
    });

  // Pin the known-partial backlog so it can only shrink, never silently grow.
  it('has exactly the known set of partially-modeled events', () => {
    const partial = events.filter((e) => e.partial).map((e) => e.id).sort();
    expect(partial.length, `partial events: ${partial.join(', ')}`).toBe(0);
  });
});

describe('events — pre-launch audit fixes', () => {
  const ev = (id: string) => events.find((e) => e.id === id)!;
  const plan = (s: ReturnType<typeof freshGame>, tree: unknown, decisions: number[]) => {
    const hero = s.heroes[0];
    const r = planEncounter(s, cat, hero.id, tree as never, decisions);
    expect(r.complete).toBe(true);
    applyAtoms(s, cat, hero.id, r.atoms, 'test');
  };
  const tokensAt = (s: ReturnType<typeof freshGame>, l: string) => (s.map.monstersAt[l]?.length ?? 0) + (s.map.rumorsAt?.[l] ?? 0);

  it('Stone Figures places 2 tokens in Rhudaur without needing influence', () => {
    const s = freshGame();
    s.sauron.locationInfluence = {};
    const purple = Object.values(cat.locations).filter((l) => l.regionColor === 'Purple').map((l) => l.id);
    const before = purple.reduce((n, l) => n + tokensAt(s, l), 0);
    autoResolveTree(s, cat, s.heroes[0].id, ev('event-t2-stone-figures-in-the-trollshaws').tree, 'test');
    expect(purple.reduce((n, l) => n + tokensAt(s, l), 0)).toBe(before + 2);
  });

  it('Warrior of the Lidless Eye places a token and influence next to Gothmog', () => {
    const s = freshGame();
    s.map.minionsAt = { 'the-shire': ['minion-gothmog'] };
    autoResolveTree(s, cat, s.heroes[0].id, ev('event-t3-warrior-of-the-lidless-eye').tree, 'test');
    const adj = adjacentLocations(cat, 'the-shire').filter((l) => !isHaven(cat, l) && !(s.map.heroesAt[l]?.length));
    expect(adj.length).toBeGreaterThan(0);
    for (const l of adj) { expect(influenceAt(s, l)).toBeGreaterThanOrEqual(1); expect(tokensAt(s, l)).toBeGreaterThanOrEqual(1); }
  });

  it("Boromir's Dream: only heroes without favor gain 1, and the marker advances once", () => {
    const s = freshGame();
    s.story.sauron = { yellow: 0, red: 3, black: 3 };
    s.heroes[0].favor = 0;
    s.heroes[1].favor = 2;
    for (const h of s.heroes.filter((x) => x.status === 'active')) autoResolveTree(s, cat, h.id, ev('event-t3-boromir-s-dream').tree, 'test', 'hero');
    expect(s.heroes[0].favor).toBe(1);
    expect(s.heroes[1].favor).toBe(2);
    expect(s.story.sauron.yellow).toBe(1);
  });

  it('"place 1 favor in X" puts a favor token on the board location', () => {
    const s = freshGame();
    plan(s, ev('event-t1-the-dunadan-guards-the-shire').tree, [1]);
    expect(s.map.favorAt?.['the-shire']).toBe(1);
    plan(s, ev('event-t2-commander-of-edoras').tree, [1]);
    expect(s.map.favorAt?.['edoras']).toBe(1);
  });

  it('Commander of Edoras removes 1 monster and 1 influence within 1 space of Edoras', () => {
    const s = freshGame();
    const nb = adjacentLocations(cat, 'edoras')[0];
    s.map.monstersAt[nb] = [Object.keys(cat.monsters)[0]];
    s.sauron.locationInfluence = { [nb]: 2 };
    plan(s, ev('event-t2-commander-of-edoras').tree, [0]);
    expect(s.map.monstersAt[nb]?.length ?? 0).toBe(0);
    expect(influenceAt(s, nb)).toBe(1);
  });

  it('The Trees of Fangorn clears monsters within 1 space but leaves influence', () => {
    const s = freshGame();
    const nb = adjacentLocations(cat, 'fangorn')[0];
    s.map.monstersAt[nb] = [Object.keys(cat.monsters)[0]];
    s.sauron.locationInfluence = { [nb]: 1 };
    autoResolveTree(s, cat, s.heroes[0].id, ev('event-t3-the-trees-of-fangorn').tree, 'test');
    expect(s.map.monstersAt[nb]?.length ?? 0).toBe(0);
    expect(influenceAt(s, nb)).toBe(1);
  });

  it('Eowyn Sister-Daughter moves Theoden to Edoras and strips adjacent influence', () => {
    const s = freshGame();
    const nb = adjacentLocations(cat, 'edoras')[0];
    s.sauron.locationInfluence = { [nb]: 2 };
    autoResolveTree(s, cat, s.heroes[0].id, ev('event-t3-eowyn-sister-daughter').tree, 'test');
    expect(s.map.charactersAt?.['edoras']).toContain('theoden');
    expect(influenceAt(s, nb)).toBe(1);
  });

  it('The Foe-Hammer places Gandalf on an influenced location and clears its monsters', () => {
    const s = freshGame();
    s.sauron.locationInfluence = { fornost: 1 };
    s.map.monstersAt.fornost = [Object.keys(cat.monsters)[0]];
    autoResolveTree(s, cat, s.heroes[0].id, ev('event-t2-the-foe-hammer').tree, 'test');
    expect(s.map.charactersAt?.fornost).toContain('gandalf');
    expect(s.map.monstersAt.fornost?.length ?? 0).toBe(0);
  });

  it('He Has At Least Heard influences the Shire neighbours and moves a minion in', () => {
    const s = freshGame();
    s.sauron.locationInfluence = {};
    s.map.minionsAt = { bree: ['minion-gothmog'] };
    autoResolveTree(s, cat, s.heroes[0].id, ev('event-t3-he-has-at-least-heard').tree, 'test');
    for (const l of adjacentLocations(cat, 'the-shire').filter((x) => !isHaven(cat, x))) expect(influenceAt(s, l)).toBeGreaterThanOrEqual(1);
    expect(s.map.minionsAt?.['the-shire']).toContain('minion-gothmog');
  });
});