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
  if (roster && !mayDispatch(roster, playerId, false, game, action)) return game;
  // Face-down monster tokens reach clients as '?': the hero engages "a token", the
  // host resolves which one (the first engageable foe).
  if (action.t === 'engage' && action.monsterId === HIDDEN) {
    const first = engageableMonsters(game, action.heroId)[0];
    if (!first) return game;
    action = { ...action, monsterId: first };
  }
  return applyAction(game, cat, action);
}

/** Claim or release a role, returning the next roster (immutable). */
export function claimRole(
  roster: Roster | null, game: GameState, playerId: string, name: string, role: RoleId, release: boolean,
): Roster {
  // A player is locked to one side: Sauron or heroes, never both (several heroes are fine).
  if (!release && roster && conflictsWithHeldSide(roster, playerId, role)) return roster;
  return claimSeatShared(roster, allRoles(game), playerId, name, role, release);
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
