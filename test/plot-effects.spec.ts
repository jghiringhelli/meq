import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { applyPlotCard } from '../src/engine/sauronmech';

describe('plot effects on play', () => {
  it('Smeagol Escapes retrieves a Gollum plot from the discard pile', () => {
    const s = freshGame();
    s.sauron.plotDiscard = ['gollum-is-tortured'];
    s.sauron.plotHand = [];
    applyPlotCard(s, cat, cat.plots.find((p) => p.id === 'smeagol-escapes')!, 0);
    expect(s.sauron.plotHand).toContain('gollum-is-tortured');
    expect(s.sauron.plotDiscard).not.toContain('gollum-is-tortured');
  });

  it('Urgent Summons returns characters at its location', () => {
    const s = freshGame();
    s.map.charactersAt = { 'bree': ['gandalf'] };
    applyPlotCard(s, cat, cat.plots.find((p) => p.id === 'urgent-summons')!, 4, undefined, 'bree' as never);
    expect(s.map.charactersAt?.bree).toBeUndefined();
  });
});
