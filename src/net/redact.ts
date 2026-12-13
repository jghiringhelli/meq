// Per-viewer redaction of the authoritative GameState for online play.
//
// The host keeps the one true state; every client receives `redactFor(state,
// roles)` instead, so hidden information (hands, decks, Sauron's cards, secret
// missions, the RNG seed, face-down monster tokens) never leaves the host.
// Hidden cards are replaced by the placeholder '?' — array lengths are kept so
// counts still render. The game's own UI already tolerates unknown ids.
import type { GameState, Combatant, HeroState, Choice } from '../engine/types';
import { SAURON_ROLE } from './roles';
import { pruneReveals, splitReveal } from '../engine/encounter';

export const HIDDEN = '?';
const HAND_LINE = / cards: .*$/;
const mask = <T extends string>(a: T[] | undefined): T[] | undefined => a?.map(() => HIDDEN as T);

/** The full state for a viewer holding every role (solo / host-only), or once
 *  the game is over (everything is revealed). */
function seesEverything(state: GameState, roles: string[]): boolean {
  if (state.winner) return true;
  return roles.includes(SAURON_ROLE) && state.heroes.every((h) => roles.includes(h.id));
}

function maskCombatant(c: Combatant, hideHand: boolean): Combatant {
  if (!hideHand) return c;
  return { ...c, hand: mask(c.hand)!, deck: mask(c.deck)!, damagePool: mask(c.damagePool)! };
}

function maskHero(h: HeroState): HeroState {
  return { ...h, hand: mask(h.hand)!, deck: mask(h.deck)!, damagePool: mask(h.damagePool)! };
}

/** Which hero a Choice belongs to (seat = hero seat index) or 'sauron'. */
function choiceOwner(state: GameState, c: Choice): string {
  if (c.seat === 'sauron') return SAURON_ROLE;
  return state.heroes.find((h) => h.seat === c.seat)?.id ?? state.heroes[state.activeHeroIndex]?.id ?? SAURON_ROLE;
}

export function redactFor(state: GameState, roles: string[]): GameState {
  if (seesEverything(state, roles)) return state;
  const isSauron = roles.includes(SAURON_ROLE);
  const mine = new Set(roles.filter((r) => r !== SAURON_ROLE));
  const hasHero = mine.size > 0;

  const out: GameState = { ...state };
  out.seed = 0;
  out.rngCursor = 0;

  out.heroes = state.heroes.map((h) => (mine.has(h.id) ? h : maskHero(h)));

  // The log is public text, except Setup lines that list a hero's dealt hand.
  if (state.log.some((e) => e.type === 'setup' && HAND_LINE.test(e.detail))) {
    out.log = state.log.map((e) => (e.type === 'setup' && HAND_LINE.test(e.detail)
      ? { ...e, detail: e.detail.replace(HAND_LINE, ' cards.') } : e));
  }

  const s = { ...state.sauron };
  if (!isSauron) {
    s.shadowHand = mask(s.shadowHand)!;
    s.plotHand = mask(s.plotHand);
    s.plotDeck = mask(s.plotDeck);
    s.eventDeck = mask(s.eventDeck);
    s.perilDeck = mask(s.perilDeck);
    s.heroIntel = {};
    if (s.monsterBagPiles) {
      s.monsterBagPiles = Object.fromEntries(Object.entries(s.monsterBagPiles).map(([k, v]) => [k, mask(v)!]));
    }
  }
  out.sauron = s;

  // Face-down monster tokens: a hero only learns what is at a location once it
  // is revealed; Sauron always knows.
  if (!isSauron) {
    // Work on a pruned copy: a location only counts as revealed while every token there was seen.
    const map = {
      ...state.map, monstersAt: { ...state.map.monstersAt }, rumorsAt: { ...state.map.rumorsAt },
      revealedMonstersAt: [...(state.map.revealedMonstersAt ?? [])], revealedTokens: { ...state.map.revealedTokens },
    };
    pruneReveals(map);
    // A blank looks exactly like a monster token: fold unseen blanks into the face-down '?' pile.
    // Tokens seen earlier keep their face; only tokens that arrived afterwards stay hidden.
    const rumorsAt: Record<string, number> = {};
    const monstersAt: Record<string, string[]> = {};
    const partial: Record<string, { m: string[]; r: number }> = {};
    for (const loc of new Set([...Object.keys(map.monstersAt), ...Object.keys(map.rumorsAt)])) {
      const sp = splitReveal(map, loc);
      monstersAt[loc] = [...sp.seen, ...Array<string>(sp.hidden).fill(HIDDEN)];
      if (sp.seenRumors) rumorsAt[loc] = sp.seenRumors;
      if (sp.hidden && (sp.seen.length || sp.seenRumors)) partial[loc] = { m: [...sp.seen], r: sp.seenRumors };
    }
    out.map = { ...state.map, monstersAt, rumorsAt, revealedMonstersAt: map.revealedMonstersAt, revealedTokens: partial as never };
  }
  // Secret missions.
  if (!isSauron) out.secretSauronMission = undefined;
  if (!hasHero) out.secretHeroMission = undefined;

  // Shuffled decks nobody may read.
  if (state.encounterDecks) {
    out.encounterDecks = Object.fromEntries(Object.entries(state.encounterDecks).map(([k, v]) => [k, mask(v)!]));
  }
  if (state.skillDeck) out.skillDeck = mask(state.skillDeck);
  if (state.corruptionDeck) out.corruptionDeck = mask(state.corruptionDeck);

  // Pending decisions that expose private cards.
  if (state.sauronPending && !isSauron) {
    const p = { ...state.sauronPending };
    if (p.heldToken) p.heldToken = { ...p.heldToken, token: HIDDEN };
    if (p.drawnPlots) p.drawnPlots = mask(p.drawnPlots);
    out.sauronPending = p;
  }
  if (state.setupHandPending && !isSauron) {
    const p = state.setupHandPending;
    out.setupHandPending = { ...p, shadowOffered: mask(p.shadowOffered)!, plotOffered: mask(p.plotOffered)! };
  }
  if (state.pendingShadowReaction && !isSauron) {
    out.pendingShadowReaction = { ...state.pendingShadowReaction, options: [] };
  }
  if (state.pendingTraining && !mine.has(state.pendingTraining.heroId)) {
    const t = state.pendingTraining;
    out.pendingTraining = { ...t, a: HIDDEN, b: t.b ? HIDDEN : undefined };
  }
  if (state.pendingChoice) {
    const owner = choiceOwner(state, state.pendingChoice);
    const ownIt = owner === SAURON_ROLE ? isSauron : mine.has(owner);
    if (!ownIt) {
      out.pendingChoice = {
        ...state.pendingChoice,
        options: state.pendingChoice.options.map((_o, i) => ({ id: String(i), label: '…', cardId: undefined })),
      };
    }
  }

  const pc = state.pendingCombat;
  if (pc) {
    const heroSide = pc.attacker.kind === 'hero' ? pc.attacker : pc.defender;
    const heroMine = mine.has(String(heroSide.refId));
    out.pendingCombat = {
      ...pc,
      attacker: maskCombatant(pc.attacker, pc.attacker.kind === 'hero' ? !heroMine : !isSauron),
      defender: maskCombatant(pc.defender, pc.defender.kind === 'hero' ? !heroMine : !isSauron),
      heroPick: pc.heroPick && !heroMine ? { card: pc.heroPick.card ? HIDDEN : undefined } : pc.heroPick,
    };
  }

  return out;
}
