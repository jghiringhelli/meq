import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { sauronBeginAction } from '../src/engine/sauronPlay';

describe('Sauron Draw action', () => {
  it('draws 2, 2, then 1 as the Lidless Eye track fills, then refuses', () => {
    let s = freshGame();
    s.phase = 'SauronMinions' as never;
    s.sauronActionsLeft = 5;
    s.sauron.eye = { influence: 0, draw: 0, command: 0 };
    const yields: number[] = [];
    for (let i = 0; i < 4; i++) {
      s.sauronPending = undefined;
      const before = s.sauron.shadowHand.length;
      const out = sauronBeginAction(s, cat, 'draw');
      if (out === s) { yields.push(-1); break; }
      yields.push(out.sauron.shadowHand.length - before);
      s = out;
    }
    expect(yields).toEqual([2, 2, 1, -1]);
  });
});
