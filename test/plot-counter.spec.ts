import { describe, it, expect } from 'vitest';
import { cat, freshGame, toHeroActions } from './helpers';
import { heroDiscardPlot } from '../src/engine/economy';

describe('countering a plot', () => {
  it('pays the favor cost and sends the plot to the Plot discard pile', () => {
    const s = toHeroActions(freshGame());
    const hero = s.heroes[s.activeHeroIndex];
    const plot = cat.plots[0];
    s.sauron.activePlots = [{ eventId: plot.id, location: hero.location } as never];
    s.sauron.plotDiscard = [];
    const cost = plot.favorToCounter ?? 2;
    hero.favor = cost + 1;
    const out = heroDiscardPlot(s, cat, hero.id);
    expect(out.sauron.activePlots).toHaveLength(0);
    expect(out.sauron.plotDiscard).toContain(plot.id);
    expect(out.heroes[s.activeHeroIndex].favor).toBe(1);
  });

  it('refuses when the hero lacks the favor', () => {
    const s = toHeroActions(freshGame());
    const hero = s.heroes[s.activeHeroIndex];
    s.sauron.activePlots = [{ eventId: cat.plots[0].id, location: hero.location } as never];
    hero.favor = 0;
    expect(() => heroDiscardPlot(s, cat, hero.id)).toThrow(/favor/);
  });
});
