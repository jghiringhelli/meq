// Pure host-authoritative reducer helpers, specialized from the shared
// boardgame-kit host module (see boardgame-kit/README.md) to this game's
// state/action/role types and reducer.
import type { Catalog, GameState } from '../engine/types';
import type { Action } from '../engine/actions';
import { applyAction } from '../engine/actions';
import { engageableMonsters } from '../engine/phases';
import { HIDDEN } from './redact';
import {
  claimSeat as claimSeatShared,
  dropPlayer as dropPlayerShared,
} from 'boardgame-kit/host';
import { mayDispatch, allRoles, rolesOf, SAURON_ROLE, type Roster, type RoleId } from './roles';

/**
 * Apply an action a client submitted. Returns the next game state, or the
 * unchanged state if the player does not own the role the action belongs to.
 */
export function applyRemoteAction(
  game: GameState, roster: Roster | null, cat: Catalog, playerId: string, action: Action,
): GameState {
  const r = checkRemoteAction(game, roster, cat, playerId, action);
  return r.ok ? r.state : game;
}

export type RejectReason = 'not-your-role' | 'not-your-turn' | 'invalid';
export type RemoteResult = { ok: true; state: GameState } | { ok: false; reason: RejectReason; detail?: string };

/** Short text sent to the offending client ("rejected: <reason>"). */
export function rejectionMessage(reason: string): string {
  return `rejected: ${reason}`;
}

/** Like applyRemoteAction, but says WHY an action was refused. */
export function checkRemoteAction(
  game: GameState, roster: Roster | null, cat: Catalog, playerId: string, action: Action,
): RemoteResult {
  // A crafted or stale action must never take the host down or replace its state.
  if (!action || typeof action !== 'object' || typeof (action as { t?: unknown }).t !== 'string') return { ok: false, reason: 'invalid' };
  try {
    if (roster && !mayDispatch(roster, playerId, false, game, action, cat)) return { ok: false, reason: 'not-your-role' };
    return applyRemoteChecked(game, cat, action);
  } catch (e) {
    console.warn('Remote action rejected:', action, e);
    const detail = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: /turn|not active|phase/i.test(detail) ? 'not-your-turn' : 'invalid', detail };
  }
}

function applyRemoteChecked(game: GameState, cat: Catalog, action: Action): RemoteResult {
  // Face-down monster tokens reach clients as '?': the hero engages "a token", the
  // host resolves which one (the first engageable foe).
  if (action.t === 'engage' && action.monsterId === HIDDEN) {
    const first = engageableMonsters(game, action.heroId)[0];
    if (!first) return { ok: false, reason: 'invalid' };
    action = { ...action, monsterId: first };
  }
  if (action.t === 'tradeFavor' && !(Number.isInteger(action.n) && action.n > 0 && action.n < 100)) return { ok: false, reason: 'invalid' };
  return { ok: true, state: applyAction(game, cat, action) };
}

/** Claim or release a role, returning the next roster (immutable). */
export function claimRole(
  roster: Roster | null, game: GameState, playerId: string, name: string, role: RoleId, release: boolean,
): Roster {
  // A player is locked to one side: Sauron or heroes, never both (several heroes are fine).
  if (!release && roster && conflictsWithHeldSide(roster, playerId, role)) return roster;
  const roles = allRoles(game);
  if (typeof role !== 'string' || !roles.includes(role)) return roster ?? claimSeatShared(null, roles, playerId, name, role, true);
  const seat = roster?.[role];
  // Only an open seat can be taken, and only its holder can release it.
  if (!release && seat && seat.kind === 'human' && seat.playerId !== playerId) return roster!;
  if (release && seat && !(seat.kind === 'human' && seat.playerId === playerId)) return roster!;
  return claimSeatShared(roster, roles, playerId, name.slice(0, 40), role, release);
}

/** True when claiming `role` would give `playerId` both Sauron and a hero. */
export function conflictsWithHeldSide(roster: Roster, playerId: string, role: RoleId): boolean {
  const mine = rolesOf(roster, playerId);
  return role === SAURON_ROLE ? mine.some((r) => r !== SAURON_ROLE) : mine.includes(SAURON_ROLE);
}

/** Free every role a departing/kicked player held (they revert to open → AI). */
export function dropPlayer(roster: Roster | null, playerId: string): Roster | null {
  return dropPlayerShared(roster, playerId);
}
