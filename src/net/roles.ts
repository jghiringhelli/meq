// Role / controller model for multiplayer, specialized from the shared
// boardgame-kit roles module (see boardgame-kit/README.md) to this game's
// role type (a hero id or the string 'Sauron') and action shape.
import type { Catalog, GameState } from '../engine/types';
import { encounterPlan } from '../engine/phases';
import type { Action } from '../engine/actions';
import {
  mayDispatch as mayDispatchShared, seatsOf as seatsOfShared, aiSeats as aiSeatsShared,
  assignSeat as assignSeatShared, releasePlayer as releasePlayerShared,
  markDisconnected as markDisconnectedShared, markReconnected as markReconnectedShared,
  type Roster as RosterShared, type Controller,
} from 'boardgame-kit/roles';

export const SAURON_ROLE = 'Sauron';
export type RoleId = string; // a heroId, or SAURON_ROLE
export type { Controller };
export type Roster = RosterShared<RoleId>;

/** Every claimable role in the current game: one per hero, plus Sauron. */
export function allRoles(state: GameState): RoleId[] {
  return [...state.heroes.map((h) => h.id), SAURON_ROLE];
}

/** A fresh roster with every role open. */
export function emptyRoster(state: GameState): Roster {
  const r: Roster = {};
  for (const role of allRoles(state)) r[role] = { kind: 'open' };
  return r;
}

/** The role that currently holds the initiative (for flow/shared actions). */
export function activeRole(state: GameState): RoleId {
  if (state.activeSide === 'Sauron') return SAURON_ROLE;
  const hero = state.heroes[state.activeHeroIndex];
  return hero ? hero.id : SAURON_ROLE;
}

/** Which role an Action belongs to. Hero actions map to their hero; shared
 *  flow (choices, encounters, reveals) maps to whoever holds initiative;
 *  phase advancement is game-flow, reserved to the host. */
export function actionRole(state: GameState, action: Action, cat?: Catalog): RoleId | 'flow' {
  switch (action.t) {
    case 'advance':
      return 'flow';
    case 'endHeroActions':
      // Ending YOUR hero's turn is a per-hero decision, not shared game flow —
      // the active hero's own controller may end it themselves (a remote
      // hero-role player must be able to finish their turn without asking the
      // host to do it for them). Only actually-shared phase transitions
      // ('advance') stay host-only.
      return activeRole(state);
    case 'move':
    case 'rest':
    case 'engage':
    case 'explore':
    case 'darkPath':
    case 'retrieveFavor':
    case 'consult':
    case 'completeQuest':
    case 'discardPlot':
    case 'cleanse':
    case 'tradeFavor':
    case 'tradeItem':
    case 'tradeQuest':
    case 'survey':
      return action.heroId;
    case 'chooseChampion': {
      // The heroes' team decision: the active hero's controller (else the first eligible hero).
      const ids: string[] = state.pendingFinaleChampion?.heroIds ?? [];
      const active = activeRole(state);
      if (state.aiHeroes && ids.length) {
        // Mixed team: a human hero decides for the team, not an AI-held active hero.
        const human = ids.filter((id) => !state.aiHeroes!.includes(id));
        if (human.length) return human.includes(active) ? active : human[0];
      }
      return ids.length && !ids.includes(active) ? ids[0] : active;
    }
    case 'combatOrPeril':
    case 'choosePeril':
      return SAURON_ROLE;
    case 'shadowReaction':
      return SAURON_ROLE;
    case 'sauronStoryStep':
    case 'sauronPlayPlot':
    case 'sauronDiscardPlot':
    case 'sauronResolveEvents':
    case 'sauronBeginAction':
    case 'sauronPlaceInfluence':
    case 'sauronExtractInfluence':
    case 'sauronConfirmInfluence':
    case 'sauronBankInfluence':
    case 'setupPlaceInfluence':
    case 'sauronKeepDrawnPlot':
    case 'setupExtractInfluence':
    case 'setupConfirmInfluence':
    case 'sauronCombatInfluence':
    case 'sauronFinishCommand':
    case 'sauronKeepStartingHand':
    case 'sauronSpawnMonster':
    case 'sauronDrawMonsterToken':
    case 'sauronMoveFigure':
    case 'sauronHealMinion':
    case 'sauronPlayShadow':
    case 'sauronEndActionStep':
      return SAURON_ROLE;
    case 'treeDecision':
      // The player who owns the paused card decision: Sauron for his own cards,
      // otherwise the affected hero.
      return state.pendingTree?.actor === 'hero'
        ? (state.pendingTree.heroId as RoleId)
        : SAURON_ROLE;
    case 'choice': {
      const c = state.pendingChoice;
      if (!c) return activeRole(state);
      if (c.seat === 'sauron') return SAURON_ROLE;
      // A hero-seat choice (e.g. Training picked during Sauron's turn) belongs to
      // THAT hero's controller, not whoever happens to hold the initiative.
      return state.heroes.find((h) => h.seat === c.seat)?.id ?? activeRole(state);
    }
    case 'chooseEncounter':
      // A decision the card hands to Sauron (e.g. moving the hero) is his, not the hero's.
      if (cat && state.pendingEncounter && encounterPlan(state, cat)?.pending?.by === 'sauron') return SAURON_ROLE;
      return activeRole(state);
    case 'revealEncounter':
    case 'dismissReveal':
    case 'dismissCombatSummary':
    case 'resolveEncounter':
      return activeRole(state);
    default: {
      const _exhaustive: never = action;
      throw new Error(`Unknown action ${JSON.stringify((_exhaustive as { t?: unknown })?.t)}`);
    }
  }
}

/** May this player perform this action? The host may do anything (it is the
 *  referee); otherwise the player must own the role the action belongs to. */
export function mayDispatch(
  roster: Roster, playerId: string, isHost: boolean,   state: GameState, action: Action, cat?: Catalog,
): boolean {
    return mayDispatchShared(roster, playerId, isHost, actionRole(state, action, cat));
}

/** Roles a given player controls right now. */
export function rolesOf(roster: Roster, playerId: string): RoleId[] {
  return seatsOfShared(roster, playerId);
}

/** Is this hero AI-run? Only a hero held by a human claim is human; a human who
 *  dropped within the reconnection grace keeps the seat (the game waits for them,
 *  exactly like Sauron) and it becomes AI only once the seat is released. */
export function isAiHeroRole(roster: Roster | null, heroId: string): boolean {
  if (!roster) return true;
  return roster[heroId]?.kind !== 'human';
}

/** The `GameState.aiHeroes` list implied by a roster (host keeps it in sync). */
export function aiHeroesFromRoster(state: GameState, roster: Roster): string[] {
  return state.heroes.filter((h) => isAiHeroRole(roster, h.id)).map((h) => h.id);
}

/** Roles that no human holds → the AI must run them. */
export function aiRoles(roster: Roster): RoleId[] {
  return aiSeatsShared(roster);
}

/** Assign a role to a controller, returning a new roster (immutable). */
export function assignRole(roster: Roster, role: RoleId, controller: Controller): Roster {
  return assignSeatShared(roster, role, controller);
}

/** Release every role held by a player (e.g. a kick, or a reconnection grace
 *  period expiring) back to open. Use markDisconnected for a network drop
 *  that should still give the same player (by persistent id) a chance to
 *  seamlessly resume — this is the hard, permanent release. */
export function releasePlayer(roster: Roster, playerId: string): Roster {
  return releasePlayerShared(roster, playerId);
}

/** A player's connection dropped: keep their role(s) reserved (nobody else can
 *  claim them, no immediate AI takeover) but flag them as offline so the UI
 *  can show it. Pair with a host-side grace-period timer that calls
 *  releasePlayer if they never come back. */
export function markDisconnected(roster: Roster, playerId: string): Roster {
  return markDisconnectedShared(roster, playerId);
}

/** The same persistent playerId reconnected before the grace period elapsed —
 *  seamlessly restore their role(s) to connected, no re-claim needed. */
export function markReconnected(roster: Roster, playerId: string): Roster {
  return markReconnectedShared(roster, playerId);
}
