import { describe, it, expect } from 'vitest';
import { cat } from './helpers';
import { newGame } from '../src/engine/setup';

describe('starting plot choice', () => {
  const starting = cat.plots.filter((p) => p.starting);
  it('uses the plot the Sauron player picked', () => {
    for (const p of starting) {
      const s = newGame(cat, 4, undefined, 'Sauron', true, p.id);
      expect(s.sauron.activePlots?.some((a) => a.eventId === p.id)).toBe(true);
    }
  });
});
