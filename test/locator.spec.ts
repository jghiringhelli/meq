import { describe, it, expect } from 'vitest';
import { cat } from './helpers';
import { newGame } from '../src/engine/setup';
import { buildFavorRows, buildTokenRows } from '../src/play/locator';

describe('locator token rows', () => {
  const base = newGame(cat, 3, ['thalin']);
  const loc = Object.keys(cat.locations).find((l) => !(base.map.heroesAt[l]?.length))!;
  const monster = Object.keys(cat.monsters)[0]!;
  const s = {
    ...base,
    map: { ...base.map, monstersAt: { [loc]: [monster, monster] }, rumorsAt: { [loc]: 1 }, minionsAt: {}, revealedMonstersAt: [] },
  };

  it('masks monsters and false rumors as face-down tokens for heroes', () => {
    const rows = buildTokenRows(s, cat, false);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.items).toEqual(['face-down token ×3']);
  });

  it('shows real names to Sauron and on revealed locations', () => {
    const real = [`${cat.monsters[monster]!.name} ×2`, 'False rumor'];
    expect(buildTokenRows(s, cat, true)[0]!.items).toEqual(real);
    const rev = { ...s, map: { ...s.map, revealedMonstersAt: [loc] } };
    expect(buildTokenRows(rev, cat, false)[0]!.items).toEqual(real);
  });
});

describe('locator favor rows', () => {
  it('lists locations holding favor tokens', () => {
    const base = newGame(cat, 3, ['thalin']);
    const loc = Object.keys(cat.locations)[0]!;
    const s = { ...base, map: { ...base.map, favorAt: { [loc]: 2 } } };
    expect(buildFavorRows(s, cat)).toEqual([{ loc, locName: cat.locations[loc]!.name, items: ['Favor ×2'] }]);
    expect(buildFavorRows({ ...s, map: { ...s.map, favorAt: {} } }, cat)).toEqual([]);
  });
});
