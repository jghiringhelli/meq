// Thin game-specific wrapper over the shared boardgame-kit identity module
// (see boardgame-kit/README.md — extracted from near-identical duplication
// across this workspace's boardgame ports).
import { getLocalPlayerId as getLocalPlayerIdShared } from 'boardgame-kit/identity';

export function getLocalPlayerId(): string {
  return getLocalPlayerIdShared('meq');
}

const TOKEN_KEY = 'meq.player-token.v1';

function randomToken(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Secret per-browser token, stored beside the player id and sent only in `hello`. */
export function getLocalPlayerToken(): string {
  try {
    const existing = localStorage.getItem(TOKEN_KEY);
    if (existing) return existing;
    const t = randomToken();
    localStorage.setItem(TOKEN_KEY, t);
    return t;
  } catch {
    return randomToken();
  }
}

export const IDENTITY_MISMATCH = 'identity mismatch';

/** Host: bind `token` to `id` on first sight; later hellos must present the same token. */
export function bindIdentity(tokens: Map<string, string>, id: string, token: unknown): boolean {
  if (typeof token !== 'string' || token.length < 16 || token.length > 128) return false;
  const bound = tokens.get(id);
  if (bound === undefined) { tokens.set(id, token); return true; }
  return bound === token;
}
