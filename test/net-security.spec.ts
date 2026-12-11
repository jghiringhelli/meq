import { describe, it, expect, vi } from 'vitest';
import { cat, freshGame } from './helpers';
import { bindIdentity } from '../src/net/identity';
import { checkRemoteAction, applyRemoteAction, rejectionMessage } from '../src/net/host';
import { assignRole, emptyRoster, SAURON_ROLE } from '../src/net/roles';
import type { Action } from '../src/engine/actions';

const TOKEN_A = 'a'.repeat(32);
const TOKEN_B = 'b'.repeat(32);

describe('identity tokens', () => {
  it('binds on first hello and accepts a legit reconnect with the same token', () => {
    const tokens = new Map<string, string>();
    expect(bindIdentity(tokens, 'p1', TOKEN_A)).toBe(true);
    expect(bindIdentity(tokens, 'p1', TOKEN_A)).toBe(true);
  });

  it('rejects impersonation (same id, different token) and missing/short tokens', () => {
    const tokens = new Map<string, string>();
    bindIdentity(tokens, 'p1', TOKEN_A);
    expect(bindIdentity(tokens, 'p1', TOKEN_B)).toBe(false);
    expect(bindIdentity(tokens, 'p1', undefined)).toBe(false);
    expect(bindIdentity(tokens, 'p2', 'short')).toBe(false);
    expect(tokens.get('p1')).toBe(TOKEN_A);
    expect(bindIdentity(tokens, 'p2', TOKEN_B)).toBe(true);
  });
});

describe('rejected remote actions', () => {
  const setup = () => {
    const s = freshGame();
    const hero = s.heroes[s.activeHeroIndex].id;
    let r = emptyRoster(s);
    r = assignRole(r, hero, { kind: 'human', playerId: 'p1', name: 'Ann' });
    r = assignRole(r, SAURON_ROLE, { kind: 'human', playerId: 'p2', name: 'Bob' });
    return { s, hero, r };
  };

  it('not-your-role when the sender does not hold the acting hero', () => {
    const { s, hero, r } = setup();
    const res = checkRemoteAction(s, r, cat, 'p2', { t: 'rest', heroId: hero });
    expect(res).toEqual({ ok: false, reason: 'not-your-role' });
    expect(applyRemoteAction(s, r, cat, 'p2', { t: 'rest', heroId: hero })).toBe(s);
  });

  it('invalid for malformed actions and bad payloads', () => {
    const { s, hero, r } = setup();
    expect(checkRemoteAction(s, r, cat, 'p1', null as unknown as Action)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkRemoteAction(s, r, cat, 'p1', { t: 42 } as unknown as Action)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkRemoteAction(s, r, cat, 'p1', { t: 'tradeFavor', heroId: hero, n: -5 } as unknown as Action)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('a thrown engine error is reported (not-your-turn when it mentions the turn, else invalid)', () => {
    const { s, hero, r } = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = checkRemoteAction(s, r, cat, 'p1', { t: 'move', heroId: hero, to: 'nowhere-land', cards: [] });
    warn.mockRestore();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(['invalid', 'not-your-turn']).toContain(res.reason);
  });

  it('formats the message sent to the client', () => {
    expect(rejectionMessage('not-your-turn')).toBe('rejected: not-your-turn');
  });

  it('not-your-turn when a seated hero acts out of turn', () => {
    const { s, r } = setup();
    const other = s.heroes.find((h, i) => i !== s.activeHeroIndex)!.id;
    const r2 = assignRole(r, other, { kind: 'human', playerId: 'p3', name: 'Cy' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = checkRemoteAction(s, r2, cat, 'p3', { t: 'rest', heroId: other });
    warn.mockRestore();
    expect(res).toMatchObject({ ok: false, reason: 'not-your-turn' });
  });
});
