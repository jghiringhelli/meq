// M4: layered encounter-effect interpreter.
//
// Each encounter card compiles (in scripts/build-catalog.py) to an `EffTree`.
// Resolution is *replay-driven*: `planEncounter` walks the tree against the
// CURRENT (pre-resolution) game state, consuming the player's `decisions` in
// order at each choice/optional node. If it reaches a choice with no decision
// yet, it returns that prompt and stops (complete=false). Once every choice is
// decided the walk completes and returns a flat, ordered list of atomic ops,
// which `commitEncounter` applies. Conditions read live state, so evaluating
// them against the pre-resolution snapshot is correct (a card resolves against
// the board as it stands when drawn). This keeps resolution pure + serialisable
// (no stored continuations) and fully deterministic.

import type {
  Catalog, GameState, HeroId, EffTree, Atom, Cond, Metric, EffOption, LocationId, MonsterId,
} from './types';
import { STORY_FINALE } from './types';
import { placeCharacterUnique } from './characters';
import { addShadowPool, clamp, grantTraining, raiseAttribute, bestStatToRaise, clone, defeatHero, gameStage } from './mechanics';
import { dealHeroDamage, heroDefeated, recoverHero, syncLife, handIntoLife } from './heroLife';
import { log } from './log';
import { heroIsHuman } from './control';
import { placementTargets, addCardInfluence, removeInfluenceAt, subRegionInfluenceTotal, influenceAt, isHaven, isPerilous, monsterPlaceable, graphDistance } from './influence';
import { adjacentLocations, reserveMinions } from './sauronPlay';
import { drawMonsterToken, discardMonsterTokens } from './ai';
import { drawPlots, drawShadow, maybeDrawPeril, applyPlotCard } from './sauronmech';
import { plotPlacementOptions } from './plotReqs';
import { peekCorruption, gainCorruptionPick } from './corruption';
import { placeFavorToken } from './economy';
import { nextInt, shuffle } from './rng';
import {
  gainCorruption as gainCorruptionCards,
  discardCorruption as discardCorruptionCards,
  discardCorruptionById,
  discardAllCorruption as discardAllCorruptionCards,
  corruptionStatPenalty, grantFavor,
} from './corruption';

/** Reveal the facedown monster tokens at the given locations to the human hero
 *  player (Board shows the monster face). No-op for locations without tokens. */
export function revealMonsters(s: GameState, locs: LocationId[]): number {
  pruneReveals(s.map);
  const set = new Set(s.map.revealedMonstersAt ?? []);
  let n = 0;
  for (const loc of locs) {
    const hasToken = (s.map.monstersAt[loc]?.length ?? 0) > 0 || (s.map.rumorsAt?.[loc] ?? 0) > 0;
    // Re-reveal (new tokens arrived since) refreshes the snapshot of what is face-up.
    (s.map.revealedTokens ||= {})[loc] = { m: [...(s.map.monstersAt[loc] ?? [])], r: s.map.rumorsAt?.[loc] ?? 0 };
    if (hasToken && !set.has(loc)) { set.add(loc); n++; }
  }
  s.map.revealedMonstersAt = [...set];
  return n;
}

/** Keep each location's reveal snapshot to tokens that are still there (a
 *  token that arrives later never inherits a stale face) and list in
 *  `revealedMonstersAt` only locations where EVERY token has been seen.
 *  Mutates `map`. Partly-seen locations keep their snapshot; see `splitReveal`. */
export function pruneReveals(map: GameState['map']): void {
  if (!map.revealedMonstersAt?.length && !Object.keys(map.revealedTokens ?? {}).length) return;
  const snaps = map.revealedTokens ?? {};
  for (const loc of Object.keys(snaps)) {
    const mons = map.monstersAt[loc] ?? [];
    const rumors = map.rumorsAt?.[loc] ?? 0;
    if (!mons.length && !rumors) { delete snaps[loc]; continue; }
    const seen = intersect(mons, snaps[loc].m);
    snaps[loc] = { m: seen, r: Math.min(rumors, snaps[loc].r) };
  }
  map.revealedMonstersAt = (map.revealedMonstersAt ?? []).filter((loc) => {
    const mons = map.monstersAt[loc] ?? [];
    const rumors = map.rumorsAt?.[loc] ?? 0;
    if (!mons.length && !rumors) return false;
    const snap = snaps[loc];
    if (!snap) return true; // legacy save: keep as revealed
    return snap.m.length === mons.length && snap.r === rumors;
  });
}

function intersect(actual: MonsterId[], snap: MonsterId[]): MonsterId[] {
  const pool = [...snap];
  const out: MonsterId[] = [];
  for (const id of actual) {
    const i = pool.indexOf(id);
    if (i >= 0) { pool.splice(i, 1); out.push(id); }
  }
  return out;
}

/** What a hero may know about the tokens at one location: the faces already
 *  seen, how many false rumors were seen, and how many are still face-down. */
export function splitReveal(map: GameState['map'], loc: LocationId): { seen: MonsterId[]; seenRumors: number; hidden: number } {
  const mons = (map.monstersAt[loc] ?? []) as MonsterId[];
  const rumors = map.rumorsAt?.[loc] ?? 0;
  const snap = map.revealedTokens?.[loc];
  if (map.revealedMonstersAt?.includes(loc) && !snap) return { seen: mons, seenRumors: rumors, hidden: 0 };
  if (!snap) return { seen: [], seenRumors: 0, hidden: mons.length + rumors };
  const seen = intersect(mons, snap.m);
  const seenRumors = Math.min(rumors, snap.r);
  return { seen, seenRumors, hidden: mons.length - seen.length + rumors - seenRumors };
}// ---- metrics & conditions ----------------------------------------------

// "Your region" on an Encounter/Event card means the single color half of the
// board (e.g. "Brown" within the merged Mordor and Brown Lands encounter-deck
// area) the hero is currently standing in — NOT the whole two-color deck-pair
// area. Two colors share one physical Encounter deck for component convenience,
// but the manual treats each color as its own distinct region for any card
// effect scoped "in your region". regionColor strings are globally unique
// across all 10 sub-regions, so it alone is a sufficient region key here.
function heroRegion(s: GameState, cat: Catalog, heroId: HeroId): string {
  const h = s.heroes.find((x) => x.id === heroId);
  return h ? cat.locations[h.location]?.regionColor ?? '' : '';
}

export function statValue(s: GameState, cat: Catalog, heroId: HeroId, stat: 'wisdom' | 'agility' | 'fortitude' | 'strength'): number {  const base = (cat.heroes[heroId] as any)?.[stat] ?? 0;
  const h = s.heroes.find((x) => x.id === heroId);
  const mods = (h?.combatMods ?? []).reduce((n, m) => n + (m.stat === stat ? m.n : 0), 0);
  const corr = h ? corruptionStatPenalty(cat, h, stat) : 0;
  return base + (h?.statBonus?.[stat] ?? 0) + mods + corr;
}

// Lightweight plot ranking used by the Sauron plot-manipulation atoms. Kept
// local (not imported from sauronmech) to avoid an import cycle; higher = more
// dangerous for the heroes, matching sauronmech's staticPlotValue ordering.
function plotValue(cat: Catalog, id: string): number {
  const p = cat.plots.find((x) => x.id === id);
  if (!p) return 0;
  return (p.advance ?? (p as any).track?.length ?? 1) * 10 + ((p as any).track?.length ?? 0);
}

export function evalMetric(s: GameState, cat: Catalog, heroId: HeroId, m: Metric): number {
  if ('num' in m) return m.num;
  if ('stat' in m) return statValue(s, cat, heroId, m.stat);
  const region = heroRegion(s, cat, heroId);
  const hero = s.heroes.find((x) => x.id === heroId);
  switch (m.count) {
    case 'monstersInRegion':
      return Object.entries(s.map.monstersAt).reduce((n, [loc, arr]) =>
        n + (cat.locations[loc]?.regionColor === region ? arr.length : 0), 0);
    case 'influenceInRegion': return subRegionInfluenceTotal(s, cat, region);
    case 'shireControl': {
      // "at least 3 influence OR a minion in The Shire" collapsed into one metric:
      // a minion present forces the value past any threshold (>= 3).
      const minionInShire = (s.map.minionsAt?.['the-shire']?.length ?? 0) > 0;
      return influenceAt(s, 'the-shire') + (minionInShire ? 3 : 0);
    }
    case 'influenceShadowPool': return s.sauron.influence;
    case 'influenceHere': return influenceAt(s, hero?.location ?? '');
    case 'corruptionOnHero': return hero?.corruption ?? 0;
    case 'plotsInPlay': return (s.sauron.activePlots ?? []).length;
    case 'itemsOnHero': return hero?.items.length ?? 0;
    case 'handSize': return hero?.hand.length ?? 0;
    case 'favor': return hero?.favor ?? 0;
    case 'monstersTotal': return Object.values(s.map.monstersAt).reduce((n, a) => n + a.length, 0);
    case 'minionsTotal': return Object.values(s.map.minionsAt ?? {}).reduce((n, a) => n + a.length, 0);
    case 'adjacentInfluencedLocations': {
      const adj = (cat.edges ?? []).reduce<string[]>((acc, e: any) => {
        if (e.a === hero?.location) acc.push(e.b);
        else if (e.b === hero?.location) acc.push(e.a);
        return acc;
      }, []);
      return adj.filter((loc) => influenceAt(s, loc) > 0).length;
    }
    default: return 0;
  }
}

export function evalCond(s: GameState, cat: Catalog, heroId: HeroId, c: Cond): boolean {
  if (c.cmp === 'always') return true;
  if (c.cmp === 'noCorruption') return (s.heroes.find((x) => x.id === heroId)?.corruption ?? 0) === 0;
  if (c.cmp === 'anyHeroCorruptionGeWisdom') {
    return s.heroes.some((h) => h.corruption >= (cat.heroes[h.id].wisdom + (h.statBonus?.wisdom ?? 0)));
  }
  if (c.cmp === 'yellowClosest') {
    const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
    return st.yellow <= st.red && st.yellow <= st.black;
  }
  if (c.cmp === 'firstActiveHero') return s.heroes.find((h) => h.status === 'active')?.id === heroId;
  if (c.cmp === 'plotActive') {
    return (s.sauron.activePlots ?? []).some((p) => p.eventId === c.plot);
  }
  const l = evalMetric(s, cat, heroId, c.left);
  const r = evalMetric(s, cat, heroId, c.right);
  switch (c.cmp) {
    case 'ge': return l >= r;
    case 'gt': return l > r;
    case 'le': return l <= r;
    case 'lt': return l < r;
    case 'eq': return l === r;
    default: return false;
  }
}

// ---- affordability (for disabling illegal choice options) ---------------

function canAfford(s: GameState, _cat: Catalog, heroId: HeroId, cost?: Atom): boolean {
  if (!cost) return true;
  const h = s.heroes.find((x) => x.id === heroId);
  if (!h) return false;
  switch (cost.op) {
    case 'loseFavor': return h.favor >= cost.n;
    case 'discardHand': return h.hand.length >= cost.n;
    case 'discardItem': return h.items.length >= cost.n;
    default: return true;
  }
}

// ---- planning walk ------------------------------------------------------

export interface PlanPending { prompt: string; options: { label: string; enabled: boolean }[]; by?: 'sauron'; }
export interface PlanResult {
  complete: boolean;
  atoms: Atom[];
  pending?: PlanPending;
}

/** Walk `tree`, consuming `decisions` at each choice. Returns the flat op list
 *  when fully decided, or the next pending prompt. Pure (reads state only). */
export function planEncounter(
  s: GameState, cat: Catalog, heroId: HeroId, tree: EffTree, decisions: number[],
): PlanResult {
  const atoms: Atom[] = [];
  let cursor = 0;
  let pending: PlanPending | undefined;

  const optionsToChoice = (node: Extract<EffTree, { k: 'optional' }>): EffOption[] => ([
    { label: node.prompt, cost: node.cost, eff: node.eff },
    { label: 'Decline', eff: { k: 'none' } as EffTree },
  ]);

  /** Ask the player (via the shared decision list) to choose among `labels`.
   *  Returns the chosen index, or null after raising the pending prompt. */
  function pickOne(prompt: string, labels: string[], by?: 'sauron'): number | null {
    const idx = cursor++;
    const d = decisions[idx];
    if (d === undefined || d < 0 || d >= labels.length) {
      pending = { prompt, options: labels.map((label) => ({ label, enabled: true })), by };
      return null;
    }
    return d;
  }

  /** A decision the card gives to Sauron. A human Sauron is asked; otherwise
   *  the automa takes the listed first option (no decision is consumed). */
  const humanSauron = s.humanSide === 'Sauron' && !s.sauronReactsAuto;
  function sauronPick(prompt: string, labels: string[]): number | null {
    return humanSauron ? pickOne(prompt, labels, 'sauron') : 0;
  }

  /** Atoms where the printed card lets the HERO choose what is lost or gained
   *  (which cards/items/corruption to discard, which attribute to raise, which
   *  region token to remove). Returns the concrete atoms, 'pending' while a
   *  choice is owed, or null when there is no real choice (all/none/only one). */
  function planPick(atom: Atom): Atom[] | 'pending' | null {
    const hero = s.heroes.find((x) => x.id === heroId);
    if (!hero) return null;
    const out: Atom[] = [];
    const pickMany = (n: number, pool: string[], what: string, label: (v: string) => string, make: (v: string) => Atom): Atom[] | 'pending' => {
      const sim = [...pool];
      for (let i = 0; i < n; i++) {
        const distinct = [...new Set(sim)];
        const d = pickOne(`Choose ${what} to discard (${n - i} left):`, distinct.map(label));
        if (d === null) return 'pending';
        out.push(make(distinct[d]));
        sim.splice(sim.indexOf(distinct[d]), 1);
      }
      return out;
    };
    switch (atom.op) {
      case 'discardHand': {
        const corr = atom.perCorruption ? hero.corruptionCards.length : 0;
        // Storms of Mordor: the hero CHOOSES the cards that bring him down to the hand size; the
        // Corruption penalty is then taken at random.
        const split = atom.toHand !== undefined && corr > 0;
        let want = atom.n ?? 0;
        if (atom.toHand !== undefined) want += Math.max(0, hero.hand.length - atom.toHand);
        if (atom.perCorruption && !split) want += corr;
        if (want <= 0 || want >= hero.hand.length) return null;
        const power = (id: string) => (cat.combatCards[id]?.attack ?? 0) + (cat.combatCards[id]?.defense ?? 0);
        const picked = pickMany(want, [...hero.hand].sort((a, b) => power(a) - power(b)), 'a card', (id) => cat.combatCards[id]?.name ?? id, (id) => ({ op: 'discardCardId', id }));
        if (picked === 'pending' || !split) return picked;
        return [...picked, { op: 'discardHand', n: corr, random: true }];
      }
      case 'discardItem': {
        if (atom.n <= 0 || atom.n >= hero.items.length) return null;
        return pickMany(atom.n, hero.items, 'an Item', (v) => v, (item) => ({ op: 'discardItemNamed', item }));
      }
      case 'discardCorruption': {
        const held = hero.corruptionCards ?? [];
        if (atom.n <= 0 || atom.n >= held.length) return null;
        return pickMany(atom.n, held, 'a Corruption card', (id) => cat.corruption[id]?.name ?? id, (id) => ({ op: 'discardCorruptionId', id }));
      }
      case 'redeemGrace': {
        const held = hero.corruptionCards ?? [];
        const k = Math.min(hero.favor, hero.corruption);
        if (k <= 0 || k >= held.length) return null;
        const r = pickMany(k, held, 'a Corruption card', (id) => cat.corruption[id]?.name ?? id, (id) => ({ op: 'discardCorruptionId', id }));
        return r === 'pending' ? r : [{ op: 'loseFavor', n: k }, ...r];
      }
      case 'gainStat': {
        if (atom.stat !== 'choice') return null;
        const best = bestStatToRaise(hero);
        const open = (['fortitude', 'strength', 'agility', 'wisdom'] as const)
          .filter((st) => (hero.levels?.[st] ?? 0) < 2)
          .sort((a, b) => Number(b === best) - Number(a === best)); // AI heroes take the first option
        if (open.length === 0) return null;
        const d = pickOne('Raise which attribute?', open.map((st) => `${st[0].toUpperCase()}${st.slice(1)} (level ${hero.levels?.[st] ?? 0}/2)`));
        return d === null ? 'pending' : [{ op: 'gainStat', stat: open[d], n: atom.n }];
      }
      case 'discardMonsterToken': {
        const locs = Object.entries(s.map.monstersAt)
          .filter(([, arr]) => arr.length > 0).map(([loc]) => loc);
        if (locs.length <= 1) return null;
        const d = pickOne('Discard a monster token from which location?', locs.map((l) => cat.locations[l]?.name ?? l));
        return d === null ? 'pending' : [{ op: 'discardMonsterTokenAt', location: locs[d], n: atom.n }];
      }
      case 'plotPeekReorder': {
        const deck = s.sauron.plotDeck ?? [];
        if (deck.length < 2) return null;
        const avg = deck.reduce((n, id) => n + plotValue(cat, id), 0) / deck.length;
        const top = cat.plots.find((p) => p.id === deck[0])?.name ?? deck[0];
        const keep = plotValue(cat, deck[0]) >= avg; // the automa's call is listed first
        const labels = keep ? [`Keep ${top} on top`, `Put ${top} on the bottom`] : [`Put ${top} on the bottom`, `Keep ${top} on top`];
        const d = pickOne('Top plot of the deck:', labels);
        if (d === null) return 'pending';
        return (d === 0) === keep ? [] : [{ op: 'plotBuryTop' }];
      }
      case 'plotFromDiscard': {
        const plotsD = [...new Set(s.sauron.plotDiscard ?? [])].sort((a, b) => plotValue(cat, b) - plotValue(cat, a));
        const shadowD = [...new Set(s.sauron.shadowDiscard ?? [])];
        if (plotsD.length + shadowD.length <= 1) return null;
        const labels = [...plotsD.map((id) => `Plot: ${cat.plots.find((p) => p.id === id)?.name ?? id}`),
          ...shadowD.map((id) => `Shadow: ${cat.shadow[id]?.name ?? id}`)];
        const d = pickOne('Take which Plot or Shadow card from the discard pile?', labels);
        if (d === null) return 'pending';
        return d < plotsD.length ? [{ op: 'plotFromDiscardId', id: plotsD[d] }] : [{ op: 'shadowFromDiscardId', id: shadowD[d - plotsD.length] }];
      }
      case 'plotTutor': {
        if (atom.play !== undefined) return null;
        const have = atom.ids.filter((id) => s.sauron.plotDeck?.includes(id) || s.sauron.plotDiscard?.includes(id));
        if (!have.length) return null;
        let id = have[0];
        if (have.length > 1) {
          const d = pickOne('Search for which Plot?', have.map((x) => cat.plots.find((p) => p.id === x)?.name ?? x));
          if (d === null) return 'pending';
          id = have[d];
        }
        const plot = cat.plots.find((p) => p.id === id);
        const spots = plot && humanSauron && s.sauron.influence >= Number(plot.influenceCost || 0) ? plotPlacementOptions(s, cat, plot) : [];
        if (!spots.length) return have.length > 1 ? [{ op: 'plotTutor', ids: [id], play: false }] : null;
        const d2 = sauronPick('Place the Plot in your hand, or play it immediately?', ['Place it in your hand', 'Play it immediately']);
        if (d2 === null) return 'pending';
        if (d2 === 0) return [{ op: 'plotTutor', ids: [id], play: false }];
        let at = spots[0];
        if (spots.length > 1) {
          const d3 = sauronPick('Place the marker on which location?', spots.map((l) => (l ? cat.locations[l]?.name ?? l : 'No location')));
          if (d3 === null) return 'pending';
          at = spots[d3];
        }
        return [{ op: 'plotTutor', ids: [id], play: true, at }];
      }
      case 'forceSauronDiscard': {
        const hand = s.sauron.plotHand ?? [];
        if (atom.pile !== 'plot' || !humanSauron || hand.length <= 1 || atom.n !== 1) return null;
        const distinct = [...new Set(hand)];
        const d = sauronPick('Choose a Plot card to discard from your hand:', distinct.map((id) => cat.plots.find((p) => p.id === id)?.name ?? id));
        return d === null ? 'pending' : [{ op: 'discardPlotId', id: distinct[d] }];
      }
      case 'foeHammer': {
        const locs = Object.keys(s.sauron.locationInfluence ?? {}).filter((l) => influenceAt(s, l) > 0);
        if (locs.length <= 1) return null;
        const d = pickOne('Place Gandalf in which location containing influence?', locs.map((l) => cat.locations[l]?.name ?? l));
        return d === null ? 'pending' : [{ op: 'foeHammerAt', location: locs[d] }];
      }
      case 'moveMinionTo': {
        const dest = findLocation(cat, atom.location);
        if (!humanSauron || !dest || (s.map.heroesAt[dest]?.length ?? 0) > 0) return null;
        const mins = Object.entries(s.map.minionsAt ?? {}).filter(([l]) => l !== dest).flatMap(([, ids]) => ids);
        if (!mins.length) return [];
        const d = sauronPick(`Move a minion to ${cat.locations[dest]?.name ?? dest}?`, [...mins.map((m) => cat.minions[m]?.name ?? m), 'No minion']);
        if (d === null) return 'pending';
        return d >= mins.length ? [] : [{ op: 'moveMinionToId', location: dest, minion: mins[d] }];
      }
      case 'spawnMonster': {
        if (!atom.scope || atom.scope === 'gothmogAdj' || !humanSauron) return null;
        const pool = spawnTargets(s, cat, hero.location, atom.scope);
        if (pool.length <= 1) return null;
        for (let i = 0; i < atom.n && pool.length; i++) {
          const d = sauronPick(`Place monster token ${i + 1} of ${atom.n} on which location?`, pool.map((l) => cat.locations[l]?.name ?? l));
          if (d === null) return 'pending';
          out.push({ op: 'spawnMonsterAt', location: pool[d] });
          pool.splice(d, 1);
        }
        return out;
      }
      case 'counterPlot': {
        if (atom.eventId) return null;
        const active = s.sauron.activePlots ?? [];
        const pool = atom.scope === 'haven' ? active.filter((m) => !!(m as { location?: string }).location && isHaven(cat, (m as { location?: string }).location as LocationId)) : active;
        const from = [...(pool.length ? pool : active)].sort((a, b) => plotValue(cat, b.eventId) - plotValue(cat, a.eventId));
        if (from.length <= 1) return null;
        const d = pickOne('Remove which active Plot from play?', from.map((m) => cat.plots.find((p) => p.id === m.eventId)?.name ?? m.eventId));
        return d === null ? 'pending' : [{ ...atom, eventId: from[d].eventId }];
      }
      case 'sauronMoveCharacter': {
        if (atom.who || !humanSauron) return null;
        const names = [...new Set(Object.values(s.map.charactersAt ?? {}).flat())];
        if (names.length <= 1) return null;
        const d = sauronPick('Move which Character?', names);
        return d === null ? 'pending' : [{ ...atom, who: names[d] }];
      }
      case 'removeCharacter': {
        if (atom.at || !humanSauron) return null;
        const rgn = findRegion(cat, atom.region) ?? atom.region;
        const spots = Object.entries(s.map.charactersAt ?? {}).filter(([loc, arr]) => cat.locations[loc]?.regionId === rgn && arr.length);
        const opts = spots.flatMap(([loc, arr]) => arr.map((who) => ({ loc, who })));
        if (opts.length <= 1) return null;
        const d = sauronPick('Remove which Character?', opts.map((o) => `${o.who} (${cat.locations[o.loc]?.name ?? o.loc})`));
        return d === null ? 'pending' : [{ ...atom, at: `${opts[d].loc}|${opts[d].who}` }];
      }
      case 'placeInfluenceInRegion': {
        if (atom.at || !humanSauron) return null;
        const pool = regionPlaceable(cat, atom.region);
        if (pool.length <= 1) return null;
        const d = sauronPick(`Place influence on which location in ${atom.region}?`, pool.map((l) => cat.locations[l]?.name ?? l));
        return d === null ? 'pending' : [{ ...atom, at: pool[d] }];
      }
      case 'placeCharacter': {
        if (!/haven/i.test(String(atom.location ?? '')) || findLocation(cat, atom.location)) return null;
        const havens = Object.values(cat.locations).filter((l) => isHaven(cat, l.id)).map((l) => l.id);
        if (havens.length <= 1) return null;
        const d = pickOne(`Place ${atom.who} in which Haven?`, havens.map((l) => cat.locations[l]?.name ?? l));
        return d === null ? 'pending' : [{ ...atom, location: havens[d] }];
      }
      case 'moveCharacterFar': {
        if (atom.to) return null;
        const key = String(atom.who).trim().toLowerCase();
        const from = Object.entries(s.map.charactersAt ?? {}).find(([, arr]) => arr.includes(key))?.[0];
        if (!from) return null;
        const cands = Object.keys(cat.locations)
          .filter((l) => graphDistance(cat, from, l) >= atom.min)
          .sort((a, b) => graphDistance(cat, hero.location, a) - graphDistance(cat, hero.location, b));
        if (cands.length <= 1) return null;
        const d = pickOne(`Move ${atom.who} to which location (${atom.min}+ spaces away)?`, cands.map((l) => cat.locations[l]?.name ?? l));
        return d === null ? 'pending' : [{ ...atom, to: cands[d] }];
      }
      case 'removeTokensInRegion': {
        if (atom.at) return null;
        const locs = Object.values(cat.locations)
          .filter((l) => l.regionColor === atom.region && ((s.map.monstersAt[l.id]?.length ?? 0) + influenceAt(s, l.id)) > 0)
          .map((l) => l.id);
        if (locs.length <= 1) return null;
        const d = pickOne(`Remove up to ${atom.n} tokens from which location in ${atom.region}?`, locs.map((l) => `${cat.locations[l]?.name ?? l} (${s.map.monstersAt[l]?.length ?? 0} monster, ${influenceAt(s, l)} influence)`));
        return d === null ? 'pending' : [{ ...atom, at: locs[d] }];
      }
      case 'damageMinion': {
        if (atom.minion) return null;
        const rgn = findRegion(cat, atom.region) ?? atom.region;
        const ids = Object.entries(s.map.minionsAt ?? {}).filter(([l]) => cat.locations[l]?.regionId === rgn).flatMap(([, a]) => a);
        if (ids.length <= 1) return null;
        const d = pickOne('Deal damage to which minion?', ids.map((m) => cat.minions[m]?.name ?? m));
        return d === null ? 'pending' : [{ ...atom, minion: ids[d] }];
      }
      case 'removeNear': {
        if (atom.monsters === 'all') return null;
        const center = findLocation(cat, atom.location);
        if (!center) return null;
        const scope = [center, ...adjacentLocations(cat, center)];
        const simM: Record<string, number> = {};
        const simI: Record<string, number> = {};
        for (const l of scope) { simM[l] = s.map.monstersAt[l]?.length ?? 0; simI[l] = influenceAt(s, l); }
        const outAtoms: Atom[] = [];
        const take = (n: number, sim: Record<string, number>, what: string, make: (l: string) => Atom): boolean => {
          for (let i = 0; i < n; i++) {
            const c = scope.filter((l) => sim[l] > 0);
            if (!c.length) break;
            let loc = c[0];
            if (c.length > 1) {
              const d = pickOne(`Remove ${what} (${n - i} left) from which location?`, c.map((l) => cat.locations[l]?.name ?? l));
              if (d === null) return false;
              loc = c[d];
            }
            sim[loc]--;
            outAtoms.push(make(loc));
          }
          return true;
        };
        if (!take(atom.monsters ?? 0, simM, 'a monster token', (l) => ({ op: 'discardMonsterTokenAt', location: l, n: 1 }))) return 'pending';
        if (!take(atom.influence ?? 0, simI, 'an influence', (l) => ({ op: 'removeInfluenceLoc', location: l, n: 1 }))) return 'pending';
        return outAtoms.length ? outAtoms : null;
      }
      case 'reviveRelocateMinion': {
        if (atom.minion || !humanSauron) return null;
        const dests = Object.entries(s.sauron.locationInfluence ?? {}).filter(([, n]) => (n ?? 0) > 0).map(([l]) => l);
        const onBoard = new Set(Object.values(s.map.minionsAt ?? {}).flat());
        const stage = gameStage(s);
        const mins = Object.values(cat.minions).filter((m) => (m.stage ?? 1) <= stage
          && (!onBoard.has(m.id) || (s.map.minionHealth?.[m.id] ?? m.health) < m.health));
        if (!dests.length || !mins.length) return null;
        const dm = mins.length > 1 ? sauronPick('Heal and relocate which minion?', mins.map((m) => m.name)) : 0;
        if (dm === null) return 'pending';
        const dd = dests.length > 1 ? sauronPick('Place it on which location containing influence?', dests.map((l) => cat.locations[l]?.name ?? l)) : 0;
        if (dd === null) return 'pending';
        return [{ ...atom, minion: mins[dm].id, to: dests[dd] }];
      }
      case 'redistributeCorruption': {
        if (atom.donor || !humanSauron) return null;
        const donors = s.heroes.filter((o) => o.id !== hero.id && o.status === 'active' && (o.corruptionCards?.length ?? 0) > 0);
        if (donors.length <= 1) return null;
        const d = sauronPick('Take a Corruption card from which hero?', donors.map((o) => cat.heroes[o.id]?.name ?? o.id));
        return d === null ? 'pending' : [{ ...atom, donor: donors[d].id }];
      }
      case 'forceMinion': {
        if (atom.minion || !humanSauron || (s.map.minionsAt?.[hero.location] ?? []).length > 0) return null;
        const defeated = new Set(s.map.minionDefeated ?? []);
        const pool = reserveMinions(s, cat).filter((id) => !defeated.has(id) && !cat.minions[id].finale && !(s.map.minionReturnPending ?? []).includes(id));
        if (pool.length <= 1) return null;
        const d = sauronPick('Which minion must the hero fight?', pool.map((m) => cat.minions[m]?.name ?? m));
        return d === null ? 'pending' : [{ ...atom, minion: pool[d] }];
      }
      case 'commandMinionToHero': {
        if (atom.minion || !humanSauron) return null;
        const all = Object.entries(s.map.minionsAt ?? {}).flatMap(([loc, ids]) => ids.map((id) => ({ id, loc })))
          .sort((a, b) => graphDistance(cat, a.loc, hero.location) - graphDistance(cat, b.loc, hero.location));
        if (all.length <= 1) return null;
        const d = sauronPick('Command which minion to the hero?', all.map((m) => `${cat.minions[m.id]?.name ?? m.id} (${cat.locations[m.loc]?.name ?? m.loc})`));
        return d === null ? 'pending' : [{ ...atom, minion: all[d].id }];
      }
      case 'gainCorruptionPick': {
        if (atom.pick !== undefined || !humanSauron) return null;
        const two = peekCorruption(s, 2);
        if (two.length < 2) return null;
        const d = sauronPick('Choose the Corruption card the hero receives (the other is discarded):', two.map((id) => `${cat.corruption[id]?.name ?? id} — ${cat.corruption[id]?.ability ?? ''} (cost ${cat.corruption[id]?.cost ?? 0} favor)`));
        return d === null ? 'pending' : [{ ...atom, pick: d }];
      }
      case 'addInfluence': {
        if (atom.per !== 'corruptionOnHero' || !humanSauron || hero.corruption <= 0) return null;
        const targets = placementTargets(s, cat);
        const labels = ['Shadow Pool', ...targets.map((l) => `Extension: ${cat.locations[l]?.name ?? l}`)];
        const outAtoms: Atom[] = [];
        for (let i = 0; i < hero.corruption * atom.n; i++) {
          const d = sauronPick(`Place influence (${hero.corruption * atom.n - i} left) in the Shadow Pool or in extension of a Shadow Stronghold:`, labels);
          if (d === null) return 'pending';
          outAtoms.push(d === 0 ? { op: 'addInfluence', n: 1 } : { op: 'placeInfluenceAt', location: targets[d - 1], n: 1 });
        }
        return outAtoms;
      }
      case 'placeInfluence': {
        if (!['region', 'mordor', 'shire'].includes(atom.where) || atom.each || !humanSauron) return null;
        const rgnId = atom.where === 'mordor' ? findRegion(cat, 'mordor') : atom.where === 'shire' ? findRegion(cat, 'shire') : null;
        const color = heroRegion(s, cat, heroId);
        const pool = Object.values(cat.locations)
          .filter((l) => (rgnId ? l.regionId === rgnId : l.regionColor === color) && !isHaven(cat, l.id) && !(atom.excludeHere && l.id === hero.location))
          .map((l) => l.id);
        const count = Math.min(atom.spread ?? 1, pool.length);
        if (pool.length <= 1 || count < 1) return null;
        const left = [...pool];
        const outAtoms: Atom[] = [];
        for (let i = 0; i < count; i++) {
          const d = sauronPick(`Place influence on which location${count > 1 ? ` (${count - i} left)` : ''}?`, left.map((l) => cat.locations[l]?.name ?? l));
          if (d === null) return 'pending';
          outAtoms.push({ op: 'placeInfluenceAt', location: left[d], n: atom.n });
          left.splice(d, 1);
        }
        return outAtoms;
      }
      default: return null;
    }
  }

  function walk(node: EffTree): void {
    if (pending) return;
    switch (node.k) {
      case 'seq':
        for (const st of node.steps) { walk(st); if (pending) return; }
        return;
      case 'if':
        walk(evalCond(s, cat, heroId, node.cond) ? node.then : (node.else ?? { k: 'none' }));
        return;
      case 'op': {
        // "You may then move to an adjacent location" (e.g. A Path Through the
        // Mountains) must let the HERO pick which neighbor — not silently
        // teleport to whichever edge happens to be listed first in the map
        // data. Raise a location-pick choice whenever there's more than one
        // legal destination; a lone neighbor needs no real choice.
        if (node.atom.op === 'moveAdjacent' && !node.atom.to) {
          const hero = s.heroes.find((x) => x.id === heroId)!;
          const dests = adjacentLocations(cat, hero.location);
          if (dests.length > 1) {
            const labels = dests.map((d) => cat.locations[d]?.name ?? d);
            const decision = node.atom.by === 'sauron'
              ? sauronPick('Sauron moves the hero to which adjacent location?', labels)
              : pickOne('Move to which adjacent location?', labels);
            if (decision === null) return;
            atoms.push({ op: 'moveAdjacent', to: dests[decision] });
            return;
          }
        }
        const picked = planPick(node.atom);
        if (picked === 'pending') return;
        if (picked) { atoms.push(...picked); return; }
        atoms.push(node.atom);
        return;
      }
      case 'none':
        return;
      case 'shieldBlock': {
        // Faithful partial damage reduction. The hero's hand cards each bear
        // shield icons equal to their combat DEFENSE. He may discard any number
        // of cards, one at a time, each reducing the incoming damage by that
        // card's shields. Three outcomes: discard nothing → full damage, no
        // reward; discard some but not enough → adjusted (residual) damage, no
        // reward; reduce the damage to 0 → no damage and the printed reward.
        const hero = s.heroes.find((x) => x.id === heroId)!;
        let dmg = node.damage;
        const simHand = [...hero.hand];
        for (;;) {
          if (dmg <= 0) break;
          // Distinct hand cards that would actually reduce damage (defense > 0),
          // in first-seen order; discarding a 0-shield card is never offered.
          const seen = new Set<string>();
          const discardable: { id: string; def: number; name: string }[] = [];
          for (const id of simHand) {
            const def = cat.combatCards[id]?.defense ?? 0;
            if (def > 0 && !seen.has(id)) {
              seen.add(id);
              discardable.push({ id, def, name: cat.combatCards[id]?.name ?? id });
            }
          }
          if (discardable.length === 0) break; // nothing left that can block
          const stopIndex = discardable.length;
          const idx = cursor++;
          const decision = decisions[idx];
          if (decision === undefined || decision < 0 || decision > stopIndex) {
            pending = {
              prompt: `Dealt ${node.damage} damage (${dmg} remaining). Discard a card to block by its shields — reduce it to 0 for the reward.`,
              options: [
                ...discardable.map((d) => ({ label: `Discard ${d.name} (−${d.def} damage)`, enabled: true })),
                { label: `Take the remaining ${dmg} damage`, enabled: true },
              ],
            };
            return;
          }
          if (decision === stopIndex) break; // hero stops discarding
          const chosen = discardable[decision];
          atoms.push({ op: 'discardCardId', id: chosen.id });
          dmg -= chosen.def;
          const k = simHand.indexOf(chosen.id);
          if (k >= 0) simHand.splice(k, 1);
        }
        if (dmg > 0) atoms.push({ op: 'damage', n: dmg });
        else walk(node.reward);
        return;
      }
      case 'optional':
      case 'choice': {
        const options = node.k === 'optional' ? optionsToChoice(node) : node.options;
        const bySauron = node.k === 'choice' && /^sauron chooses/i.test(node.prompt);
        if (bySauron && !humanSauron) { walk(options[0].eff); return; }
        const idx = cursor++;
        const decision = decisions[idx];
        if (decision === undefined || decision < 0 || decision >= options.length) {
          pending = {
            by: bySauron ? 'sauron' : undefined,
            prompt: node.k === 'optional' ? 'You may choose:' : node.prompt,
            // An option whose only effect is spending something the hero lacks
            // (e.g. "spend 1 favor" with 0 favor) is not a real choice.
            options: options.map((o) => ({
              label: o.label,
              enabled: canAfford(s, cat, heroId, o.cost)
                && (o.eff.k !== 'op' || canAfford(s, cat, heroId, o.eff.atom))
                && (o.eff.k !== 'seq' || o.eff.steps[0]?.k !== 'op' || canAfford(s, cat, heroId, o.eff.steps[0].atom)),
            })),
          };
          return;
        }
        const chosen = options[decision];
        if (chosen.cost) {
          const paid = planPick(chosen.cost);
          if (paid === 'pending') return;
          atoms.push(...(paid ?? [chosen.cost]));
        }
        walk(chosen.eff);
        return;
      }
    }
  }

  walk(tree);
  return pending ? { complete: false, atoms, pending } : { complete: true, atoms };
}

// ---- application --------------------------------------------------------

function relocateHero(s: GameState, heroId: HeroId, to: string): void {
  const hero = s.heroes.find((h) => h.id === heroId);
  if (!hero) return;
  const arr = s.map.heroesAt[hero.location];
  if (arr) { const i = arr.indexOf(heroId); if (i >= 0) arr.splice(i, 1); }
  hero.location = to;
  (s.map.heroesAt[to] ||= []).push(heroId);
}

/** Resolve a location name (as printed on a card) to a location id, or null. */
/** Non-Haven locations of a region colour, Shadow Strongholds first (the automa's preference). */
function regionPlaceable(cat: Catalog, color: string): string[] {
  const locs = Object.values(cat.locations).filter((l) => l.regionColor === color && !isHaven(cat, l.id));
  return [...locs.filter((l) => l.kind === 'stronghold'), ...locs.filter((l) => l.kind !== 'stronghold')].map((l) => l.id);
}

function findLocation(cat: Catalog, name: string): string | null {
  const want = name.trim().toLowerCase();
  for (const [id, loc] of Object.entries(cat.locations)) {
    if (loc.name.toLowerCase() === want || id === want) return id;
  }
  return null;
}

function firstAdjacent(cat: Catalog, from: string): string | null {
  const e = cat.edges.find((x) => x.a === from || x.b === from);
  return e ? (e.a === from ? e.b : e.a) : null;
}

/** Resolve a monster name (as printed on a card) to a monster id, or null.
 *  Matches on substring so "a Cave Troll" → mon-cave-troll. */
function findMonsterByName(cat: Catalog, name: string): string | null {
  const want = name.trim().toLowerCase();
  let fallback: string | null = null;
  for (const [id, mon] of Object.entries(cat.monsters)) {
    const mn = mon.name.toLowerCase();
    if (mn === want || id === want) return id;
    if (want.includes(mn) || mn.includes(want)) fallback = id;
  }
  return fallback;
}

/** Resolve a region name (as printed on a card) to a region id, or null.
 *  Falls back to matching a location name and returning that location's region
 *  (so "The Shire"/"Edoras"/"Gothmog" resolve to their containing region). */
function findRegion(cat: Catalog, name: string): string | null {
  const want = name.trim().toLowerCase();
  if (!want) return null;
  for (const loc of Object.values(cat.locations)) {
    const rid = (loc as any).regionId as string | undefined;
    if (rid && (rid.toLowerCase() === want || rid.toLowerCase().includes(want) || want.includes(rid.toLowerCase())))
      return rid;
  }
  for (const [id, loc] of Object.entries(cat.locations)) {
    const rid = (loc as any).regionId as string | undefined;
    const ln = loc.name.toLowerCase();
    if (rid && (ln === want || id === want || want.includes(ln) || ln.includes(want))) return rid;
  }
  return null;
}

function gothmogLocations(s: GameState, cat: Catalog): LocationId[] {
  return Object.entries(s.map.minionsAt ?? {})
    .filter(([, ids]) => ids.some((id) => cat.minions[id]?.effectKey === 'minion-perilous-aura'))
    .map(([l]) => l as LocationId);
}

/** Legal locations for a scoped monster-token placement (never where a hero stands). Stone Figures
 *  may use ANY Rhudaur (Purple) location — influence is not a prerequisite. */
function spawnTargets(s: GameState, cat: Catalog, heroLoc: LocationId, scope: 'heroRegion' | 'normal' | 'rhudaur'): LocationId[] {
  const here = cat.locations[heroLoc]?.regionColor;
  return (Object.keys(cat.locations) as LocationId[]).filter((l) => {
    if (l === heroLoc) return false;
    if (scope === 'rhudaur') return cat.locations[l].regionColor === 'Purple' && !isHaven(cat, l) && (s.map.heroesAt[l]?.length ?? 0) === 0;
    return monsterPlaceable(s, l, cat) && (scope !== 'heroRegion' || cat.locations[l].regionColor === here);
  });
}

/** Apply one atom to the hero / board. Mutates `s`. Returns a short log tag. */
export function applyAtom(s: GameState, cat: Catalog, heroId: HeroId, atom: Atom): string {
  const hero = s.heroes.find((x) => x.id === heroId)!;
  const region = heroRegion(s, cat, heroId);
  switch (atom.op) {
    case 'gainFavor': grantFavor(cat, hero, atom.n); return `+${atom.n} favor`;
    case 'loseFavor': { const n = atom.per === 'corruptionOnHero' ? atom.n * hero.corruption : atom.n; hero.favor = Math.max(0, hero.favor - n); return `-${n} favor`; }
    case 'gainCorruption': return gainCorruptionCards(s, cat, hero.id, atom.n);
    case 'discardCorruption': { const r = discardCorruptionCards(s, cat, hero.id, atom.n); return `-${r} corruption`; }
    case 'redeemGrace': {
      const k = Math.min(hero.favor, hero.corruption);
      if (k <= 0) return 'no favor/corruption to redeem';
      hero.favor -= k;
      const r = discardCorruptionCards(s, cat, hero.id, k);
      return `spent ${k} favor to discard ${r} corruption`;
    }
    case 'bankFavor': {
      const n = Math.min(hero.favor, atom.n);
      if (n <= 0) return 'no favor to bank';
      hero.favor -= n;
      hero.bankedFavor = (hero.bankedFavor ?? 0) + n;
      return `banked ${n} favor`;
    }
    case 'discardAllCorruption': { const r = discardAllCorruptionCards(s, cat, hero.id); return `-${r} corruption (all)`; }
    case 'addInfluence': { const n = atom.per === 'corruptionOnHero' ? atom.n * hero.corruption : atom.n; return `+${addShadowPool(s, n)} shadow influence`; }
    case 'removeInfluence': s.sauron.influence = Math.max(0, s.sauron.influence - atom.n); return `-${atom.n} shadow influence`;
    case 'discardRegionInfluence': {
      // Heroes clearing influence: strip the hero's own location first, then
      // spread the remainder across other influenced locations in the region.
      let left = atom.n;
      left -= removeInfluenceAt(s, hero.location, left);
      if (left > 0) {
        for (const [loc, n] of Object.entries(s.sauron.locationInfluence ?? {})) {
          if (left <= 0) break;
          if (cat.locations[loc]?.regionColor === region && n > 0) left -= removeInfluenceAt(s, loc, left);
        }
      }
      return `-${atom.n - left} region influence`;
    }
    case 'damage': {
      dealHeroDamage(hero, atom.n);
      if (heroDefeated(hero)) defeatHero(s, cat, hero);
      return `${atom.n} damage`;
    }
    case 'damagePer': {
      const per = hero.corruption;
      const dmg = atom.n * per;
      dealHeroDamage(hero, dmg);
      if (heroDefeated(hero)) defeatHero(s, cat, hero);
      return `${dmg} damage (${atom.n}×${per} corruption)`;
    }
    case 'heal': {
      if (atom.scope === 'damage') {
        const n = hero.damagePool.length;
        hero.discard.push(...hero.damagePool.splice(0));
        return `damage pool (${n}) shuffled into rest pool`;
      }
      if (atom.scope === 'rest') {
        const n = hero.discard.length;
        hero.deck.push(...shuffle(s, hero.discard.splice(0)));
        syncLife(hero);
        return `rest pool (${n}) shuffled into life pool`;
      }
      recoverHero(s, hero);
      return 'rest + damage pools shuffled into life pool';
    }
    case 'healPer': {
      const n = statValue(s, cat, heroId, atom.per);
      const k = Math.min(Math.max(0, n), hero.damagePool.length);
      hero.discard.push(...hero.damagePool.splice(0, k));
      if (atom.shuffleRest) {
        hero.deck.push(...shuffle(s, hero.discard.splice(0)));
        syncLife(hero);
      }
      return `${k} card(s) moved from damage to rest pool (${atom.per})${atom.shuffleRest ? ', rest shuffled into life' : ''}`;
    }
    case 'training': grantTraining(s, cat, hero, atom.n); return `+${atom.n} training`;
    case 'gainItem': {
      // One of each Item title at a time (rulebook p.26): skip a duplicate.
      if (hero.items.includes(atom.item)) return `already holds ${atom.item}`;
      hero.items.push(atom.item);
      return `gain item ${atom.item}`;
    }
    case 'discardItemNamed': {
      const i = hero.items.indexOf(atom.item);
      if (i >= 0) hero.items.splice(i, 1);
      return `discard ${atom.item}`;
    }
    case 'discardCorruptionId': {
      const ok = discardCorruptionById(s, hero.id, atom.id);
      return ok ? `-1 corruption (${cat.corruption[atom.id]?.name ?? atom.id})` : '';
    }
    case 'discardMonsterTokenAt': {
      const arr = s.map.monstersAt[atom.location];
      if (arr?.length) discardMonsterTokens(s, cat, atom.location, arr.splice(0, atom.n));
      return `discard ${atom.n} monster token at ${cat.locations[atom.location]?.name ?? atom.location}`;
    }
    case 'discardItem': { for (let i = 0; i < atom.n && hero.items.length; i++) hero.items.pop(); return `discard ${atom.n} item`; }
    case 'gainStat': {
      const stat = atom.stat === 'choice' ? bestStatToRaise(hero) : atom.stat;
      const applied = raiseAttribute(hero, stat, atom.n);
      return applied > 0 ? `+${applied} ${stat} (level ${hero.levels?.[stat] ?? 0}/2)` : `${stat} already at max level`;
    }
    case 'moveAdjacent': { const to = atom.to ?? firstAdjacent(cat, hero.location); if (to) relocateHero(s, heroId, to); return `move to ${cat.locations[to ?? '']?.name ?? to ?? '—'}`; }
    case 'moveToEncounter': { const id = findLocation(cat, atom.location); if (id) relocateHero(s, heroId, id); return `move to ${atom.location}`; }
    case 'placeCharacter': {
      if (atom.ifInPlay) {
        const key = String(atom.who).trim().toLowerCase();
        const inPlay = Object.values(s.map.charactersAt ?? {}).some((arr) => arr.includes(key));
        if (!inPlay) return `${atom.who} not in play`;
      }
      let loc = findLocation(cat, atom.location);
      if (!loc && /haven/i.test(String(atom.location ?? ''))) {
        loc = Object.values(cat.locations).find((l) => isHaven(cat, l.id))?.id ?? null;
      }
      if (!loc) return `place ${atom.who} (location "${atom.location}" unresolved)`;
      placeCharacterUnique(s, String(atom.who), loc);
      return `place ${atom.who} in ${cat.locations[loc]?.name ?? loc}`;
    }
    case 'explore': return `explore ${atom.location}`;
    case 'discardMonsterToken': {
      for (const [loc, arr] of Object.entries(s.map.monstersAt)) {
        if (arr.length) { discardMonsterTokens(s, cat, loc, arr.splice(0, atom.n)); break; }
      }
      return `discard ${atom.n} monster token`;
    }
    case 'forceSauronDiscard': {
      if (atom.pile === 'plot') {
        // Card text: "Sauron must choose 1 Plot card to discard from his hand."
        // Sauron discards in his own favour: the weakest plot (lowest advance).
        const hand = (s.sauron.plotHand ??= []);
        const disc = (s.sauron.plotDiscard ??= []);
        let done = 0;
        for (; done < atom.n && hand.length; done++) {
          const weakest = [...hand].sort((a, b) =>
            ((cat.plots.find((p) => p.id === a)?.advance ?? 1) - (cat.plots.find((p) => p.id === b)?.advance ?? 1)))[0];
          hand.splice(hand.indexOf(weakest), 1);
          disc.push(weakest);
        }
        return `Sauron discards ${done} Plot card(s)`;
      }
      // Force Sauron to discard random Shadow card(s) from his modelled hand.
      let done = 0;
      while (done < atom.n && s.sauron.shadowHand.length) {
        const len = s.sauron.shadowHand.length;
        const idx = nextInt(s, len);
        s.sauron.shadowDiscard.push(s.sauron.shadowHand.splice(idx, 1)[0]);
        done++;
      }
      return `Sauron discards ${done} Shadow card(s)`;
    }
    case 'advanceStory': {
      // "Advance Sauron's yellow marker" (Agents of Saruman) — never the hero clock.
      const st = (s.story.sauron ||= { yellow: 0, red: 0, black: 0 });
      st.yellow = clamp(st.yellow + atom.n, 0, STORY_FINALE);
      return `Sauron's yellow marker advances ${atom.n}`;
    }
    case 'endTurn': hero.actionsRemaining = 0; return 'turn ends';
    case 'reusable': return 'card returns to deck';
    case 'lookSauronHand': {
      const names = (s.sauron.plotHand ?? []).map((id) => cat.plots.find((p) => p.id === id)?.name ?? id);
      return names.length
        ? `look at Sauron's plots: ${names.join(', ')}`
        : "look at Sauron's plots (hand empty)";
    }
    case 'sauronDrawPlot': { drawPlots(s, cat, 1); return 'Sauron draws a plot'; }
    case 'sauronDrawShadow': { for (let i = 0; i < atom.n; i++) drawShadow(s, cat, s.sauron.shadowHand.length + 1); return `Sauron draws ${atom.n} Shadow card(s)`; }
    case 'drawPer': {
      const n = statValue(s, cat, hero.id, 'fortitude');
      const drawn = hero.deck.splice(0, n);
      hero.hand.push(...drawn);
      return `draw ${drawn.length} card(s)`;
    }
    case 'examineTokens': {
      const targets = [hero.location, ...adjacentLocations(cat, hero.location)];
      const n = revealMonsters(s, targets);
      return n ? `examine ${n} monster token(s)` : 'examine monster tokens (none adjacent)';
    }
    case 'discardHand': {
      // Faithful to the printed cards: a base count (`n`), optionally first
      // discarding DOWN TO a hand size (`toHand`, e.g. Storms of Mordor → 5),
      // and optionally 1 per Corruption card on the hero (`perCorruption`, e.g.
      // An Evil Fog / the Storms follow-up). All additive, clamped to the hand.
      let want = atom.n ?? 0;
      if (atom.toHand !== undefined) want += Math.max(0, hero.hand.length - atom.toHand);
      const corr = atom.perCorruption ? hero.corruptionCards.length : 0;
      const split = atom.toHand !== undefined && corr > 0;
      if (atom.perCorruption && !split) want += corr;
      if (atom.random) {
        const bag = shuffle(s, [...hero.hand]);
        const gone = bag.slice(0, Math.min(want, bag.length));
        for (const id of gone) hero.hand.splice(hero.hand.indexOf(id), 1);
        hero.discard.push(...gone);
        return `discard ${gone.length} random card(s)`;
      }
      const n = Math.min(want, hero.hand.length);
      const moved = hero.hand.splice(0, n);
      hero.discard.push(...moved);
      if (split) {
        const bag = shuffle(s, [...hero.hand]);
        const gone = bag.slice(0, Math.min(corr, bag.length));
        for (const id of gone) hero.hand.splice(hero.hand.indexOf(id), 1);
        hero.discard.push(...gone);
        return `discard ${n} chosen + ${gone.length} random card(s)`;
      }
      return `discard ${n} card(s)`;
    }
    case 'discardCardId': {
      // Discard one named card (chosen during shield-block) from hand.
      const i = hero.hand.indexOf(atom.id);
      if (i >= 0) hero.discard.push(hero.hand.splice(i, 1)[0]);
      return `discard ${cat.combatCards[atom.id]?.name ?? atom.id}`;
    }
    case 'forceCombat': {
      const mid = findMonsterByName(cat, atom.monster);
      if (!mid) return '';
      (s.map.monstersAt[hero.location] ||= []).push(mid);
      hero.forcedFoe = mid;
      return `must combat ${cat.monsters[mid].name}`;
    }
    case 'combatReward': {
      (s.map.pendingCombatRewards ||= []).push({ location: hero.location, favor: atom.favor, training: atom.training });
      const bits = [atom.favor ? `${atom.favor} favor` : '', atom.training ? `${atom.training} training` : ''].filter(Boolean);
      return `reward on defeating the foe: ${bits.join(' + ')}`;
    }
    case 'forceMinion': {
      const here = s.map.minionsAt?.[hero.location] ?? [];
      let mid: string | undefined = here[0];
      if (!mid) {
        const defeated = new Set(s.map.minionDefeated ?? []);
        mid = reserveMinions(s, cat).find((id) => (!atom.minion || id === atom.minion) && !defeated.has(id) && !cat.minions[id].finale && !(s.map.minionReturnPending ?? []).includes(id));
        if (mid) (s.map.minionsAt ||= {})[hero.location] = [...here, mid];
      }
      if (!mid) return 'no minion available';
      hero.forcedFoe = mid;
      return `${cat.minions[mid].name} must be fought now`;
    }
    case 'commandMinionToHero': {
      const all = Object.entries(s.map.minionsAt ?? {}).flatMap(([loc, ids]) => ids.map((id) => ({ id, loc })));
      if (!all.length) return 'no minion on the board to command';
      all.sort((a, b) => graphDistance(cat, a.loc, hero.location) - graphDistance(cat, b.loc, hero.location));
      const pick = all.find((m) => m.id === atom.minion) ?? all[0];
      if (pick.loc === hero.location) { hero.forcedFoe = pick.id; hero.keepTurnOnFoeFail = true; return `${cat.minions[pick.id].name} is already here and attacks`; }
      const steps = (cat.minions[pick.id]?.effectKey === 'minion-double-move' || cat.minions[pick.id]?.effectKey === 'minion-return-morgul') ? 2 : 1;
      let loc = pick.loc;
      for (let i = 0; i < steps && loc !== hero.location; i++) {
        loc = adjacentLocations(cat, loc).sort((a, b) => graphDistance(cat, a, hero.location) - graphDistance(cat, b, hero.location))[0] ?? loc;
      }
      const from = s.map.minionsAt![pick.loc];
      from.splice(from.indexOf(pick.id), 1);
      (s.map.minionsAt![loc] ||= []).push(pick.id);
      if (loc === hero.location) { hero.forcedFoe = pick.id; hero.keepTurnOnFoeFail = true; return `${cat.minions[pick.id].name} moves in and attacks`; }
      return `${cat.minions[pick.id].name} advances toward the hero`;
    }
    case 'spawnMonster': {
      if (atom.scope) {
        // Normal placement: a token from the region's pile onto an influenced, hero-free location
        // (or within 1 space of the Black Serpent); nearest to the hero first.
        let placed = 0;
        if (atom.scope === 'gothmogAdj') {
          // Warrior of the Lidless Eye: 1 monster token AND 1 influence in each space adjacent to Gothmog.
          const adj = new Set<LocationId>();
          for (const g of gothmogLocations(s, cat)) for (const nb of adjacentLocations(cat, g)) adj.add(nb);
          let inf = 0;
          for (const loc of adj) {
            if (isHaven(cat, loc)) continue;
            inf += addCardInfluence(s, cat, loc, atom.n);
            if ((s.map.heroesAt[loc]?.length ?? 0) > 0) continue;
            const token = drawMonsterToken(s, cat, cat.locations[loc].regionId);
            if (token === null) continue;
            if (token === 'blank') (s.map.rumorsAt ||= {})[loc] = (s.map.rumorsAt[loc] ?? 0) + 1;
            else (s.map.monstersAt[loc] ||= []).push(token);
            placed++;
          }
          return adj.size ? `place ${placed} face-down monster token(s) and ${inf} influence next to Gothmog` : 'Gothmog is not on the board';
        }
        for (let i = 0; i < atom.n; i++) {
          const targets = spawnTargets(s, cat, hero.location, atom.scope);
          if (!targets.length) break;
          targets.sort((a, b) => graphDistance(cat, a, hero.location) - graphDistance(cat, b, hero.location));
          const loc = targets[0];
          const token = drawMonsterToken(s, cat, cat.locations[loc].regionId);
          if (token === null) break;
          if (token === 'blank') (s.map.rumorsAt ||= {})[loc] = (s.map.rumorsAt[loc] ?? 0) + 1;
          else (s.map.monstersAt[loc] ||= []).push(token);
          placed++;
        }
        return placed ? `place ${placed} face-down monster token(s)` : 'no legal place for a monster token';
      }
      const ids = Object.keys(cat.monsters);
      if (!ids.length) return '';
      let placed = 0;
      for (let i = 0; i < atom.n; i++) {
        const idx = nextInt(s, ids.length);
        (s.map.monstersAt[hero.location] ||= []).push(ids[idx]);
        placed++;
      }
      return `place ${placed} monster token(s)`;
    }
    case 'placeInfluence': {
      if (atom.where === 'shadowPool') return `+${addShadowPool(s, atom.n)} shadow influence`;
      if (atom.where === 'location') {
        const loc = (atom.location && cat.locations[atom.location]) ? atom.location : hero.location;
        const placed = addCardInfluence(s, cat, loc, atom.n);
        return placed > 0 ? `+${placed} influence on ${cat.locations[loc]?.name ?? loc}` : '';
      }
      // Sauron-named regions ("mordor", "shire") reference the whole merged
      // regionId; the generic "your region" fallback (rgnColor) is scoped to
      // the hero's current color sub-region, per the manual.
      const rgnId = atom.where === 'mordor' ? findRegion(cat, 'mordor')
        : atom.where === 'shire' ? findRegion(cat, 'shire')
        : null;
      const rgnColor = rgnId ? null : region;
      if (!rgnId && !rgnColor) return '';
      const eligible = Object.values(cat.locations).filter((l) =>
        (rgnId ? l.regionId === rgnId : l.regionColor === rgnColor) && !isHaven(cat, l.id));
      // "in each location of <region>": place n on every eligible location.
      if (atom.each) {
        let cnt = 0;
        for (const l of eligible) if (addCardInfluence(s, cat, l.id, atom.n) > 0) cnt++;
        return cnt > 0 ? `+${atom.n} influence on ${cnt} location(s)` : '';
      }
      // "on any <spread> locations": spread n across that many distinct locations,
      // preferring the hero's own location, then strongholds, then the rest.
      if (atom.spread && atom.spread > 1) {
        const ordered = [
          ...eligible.filter((l) => l.id === hero.location),
          ...eligible.filter((l) => l.id !== hero.location && l.kind === 'stronghold'),
          ...eligible.filter((l) => l.id !== hero.location && l.kind !== 'stronghold'),
        ];
        let cnt = 0;
        for (const l of ordered.slice(0, atom.spread)) if (addCardInfluence(s, cat, l.id, atom.n) > 0) cnt++;
        return cnt > 0 ? `+${atom.n} influence on ${cnt} location(s)` : '';
      }
      // Single target: prefer the hero's own location, then a Shadow Stronghold,
      // then any non-haven location of that region.
      let loc: string | undefined;
      const hereMatches = rgnId ? cat.locations[hero.location]?.regionId === rgnId : cat.locations[hero.location]?.regionColor === rgnColor;
      if (hereMatches && !isHaven(cat, hero.location) && !atom.excludeHere) loc = hero.location;
      else loc = Object.values(cat.locations).find((l) => (rgnId ? l.regionId === rgnId : l.regionColor === rgnColor) && l.kind === 'stronghold' && !(atom.excludeHere && l.id === hero.location))?.id
        ?? Object.values(cat.locations).find((l) => (rgnId ? l.regionId === rgnId : l.regionColor === rgnColor) && l.kind !== 'haven' && !(atom.excludeHere && l.id === hero.location))?.id;
      if (!loc) return '';
      const placed = addCardInfluence(s, cat, loc, atom.n);
      return placed > 0 ? `+${placed} influence on ${cat.locations[loc]?.name ?? loc}` : '';
    }
    case 'slowNextStory': {
      s.story.greenSlowNext = (s.story.greenSlowNext ?? 0) + atom.n;
      return `green marker advances ${atom.n} fewer space(s) next Story step`;
    }
    case 'advanceMarker': {
      // Cards name a SPECIFIC marker and a whole number of spaces. The track is a
      // direct integer sum that feeds dominance (dominantSide) and the Finale
      // trigger — so we advance the named marker directly, no abstraction.
      if (atom.marker === 'green') {
        // Hero (green) clock toward the Finale (== story length). n may be
        // negative when a shadow card slows the heroes.
        s.story.sauronProgress = clamp(s.story.sauronProgress + atom.n, 0, s.story.length);
        return `${atom.n >= 0 ? '+' : ''}${atom.n} green marker`;
      }
      const st = (s.story.sauron ||= { yellow: 0, red: 0, black: 0 });
      st[atom.marker] = clamp(st[atom.marker] + atom.n, 0, STORY_FINALE);
      return `${atom.n >= 0 ? '+' : ''}${atom.n} ${atom.marker} marker`;
    }
    case 'combatStatMod': {
      const per = atom.per === 'corruptionOnHero' ? hero.corruption : 1;
      const amount = atom.n * per;
      if (amount === 0) return '';
      (hero.combatMods ||= []).push({ stat: atom.stat, n: amount });
      return `${amount >= 0 ? '+' : ''}${amount} ${atom.stat} (combat)`;
    }
    case 'restrictMovement': {
      // Played at the start of the hero's turn (Winter Storm), the cap hits THIS turn's
      // Travel step; resolved from an Encounter at turn end it hits the next turn's.
      if (s.phase === 'HeroActions' && !hero.encounterStepDone && !hero.hasMovedThisTurn && !(hero.travelStepsThisTurn ?? 0)) {
        hero.turnTravelCap = Math.min(hero.turnTravelCap ?? atom.n, atom.n);
      } else hero.moveRestriction = atom.n;
      return `movement capped to ${atom.n}`;
    }
    case 'forcePeril': {
      // "Treated as if perilous until the end of the hero's turn": no influence is
      // placed; the hero's Encounter Step at this location is skipped instead.
      hero.perilousHere = hero.location;
      // It is perilous now, so Sauron draws the Peril cards (unless it already was and Peril has been drawn).
      if (!isPerilous(s, cat, hero.location, statValue(s, cat, heroId, 'wisdom'))) maybeDrawPeril(s, cat, heroId, hero.location, true);
      return 'location treated as perilous until the end of the turn';
    }
    case 'redistributeCorruption': {
      // "Redistribute Corruption cards between two heroes" (net-zero total): the
      // Eye concentrates harm by moving one held Corruption card from another
      // active hero onto this one. The card's actual +1 comes from the seq's
      // second step (gainCorruption). No donor in a solo game -> no-op.
      const donor = s.heroes.find((o) => o.id !== hero.id && o.status === 'active' && (o.corruptionCards?.length ?? 0) > 0 && (!atom.donor || o.id === atom.donor));
      if (!donor) return 'no corruption to redistribute';
      const id = donor.corruptionCards.shift()!;
      donor.corruption = Math.max(0, (donor.corruption ?? 0) - 1);
      (hero.corruptionCards ||= []).push(id);
      hero.corruption = (hero.corruption ?? 0) + 1;
      return `redistributes 1 Corruption from ${donor.id}`;
    }
    case 'skipAmbush': { hero.skipAmbush = true; return 'ambush avoided this turn'; }
    case 'moveAnywhere': { return 'hero may move to any location'; }
    case 'sauronMoveCharacter': {
      const dest = findLocation(cat, atom.location);
      if (!dest) return '';
      // Sauron chooses which Character to banish: prefer one sharing an active
      // hero's location (most disruptive to remove), else any on the board.
      const map = s.map.charactersAt ?? {};
      const onBoard: { name: string; loc: string }[] = [];
      for (const [loc, arr] of Object.entries(map)) for (const name of arr) onBoard.push({ name, loc });
      if (!onBoard.length) return '';
      const heroLocs = new Set(s.heroes.filter((h) => h.status === 'active').map((h) => h.location));
      const pick = onBoard.find((c) => c.name === atom.who) ?? onBoard.find((c) => heroLocs.has(c.loc) && c.loc !== dest) ?? onBoard[0];
      placeCharacterUnique(s, pick.name, dest);
      return `Sauron moves ${pick.name} to ${cat.locations[dest]?.name ?? dest}`;
    }
    case 'clearMonstersAt': {
      const loc = findLocation(cat, atom.location);
      if (!loc) return '';
      const had = s.map.monstersAt[loc]?.length ?? 0;
      if (had) discardMonsterTokens(s, cat, loc, s.map.monstersAt[loc].splice(0));
      return had ? `removed ${had} monster token(s) from ${cat.locations[loc]?.name ?? loc}` : '';
    }
    case 'removeNear': {
      const center = findLocation(cat, atom.location);
      if (!center) return '';
      const scope = [center, ...adjacentLocations(cat, center)];
      let mon = 0, inf = 0;
      let wantMon = atom.monsters === 'all' ? Number.MAX_SAFE_INTEGER : (atom.monsters ?? 0);
      while (wantMon > 0) {
        const loc = scope.filter((l) => (s.map.monstersAt[l]?.length ?? 0) > 0)
          .sort((a, b) => s.map.monstersAt[b].length - s.map.monstersAt[a].length)[0];
        if (!loc) break;
        const take = atom.monsters === 'all' ? s.map.monstersAt[loc].length : 1;
        discardMonsterTokens(s, cat, loc, s.map.monstersAt[loc].splice(0, take));
        mon += take; wantMon -= take;
      }
      let wantInf = atom.influence ?? 0;
      while (wantInf > 0) {
        const loc = scope.filter((l) => influenceAt(s, l) > 0).sort((a, b) => influenceAt(s, b) - influenceAt(s, a))[0];
        if (!loc) break;
        wantInf -= removeInfluenceAt(s, loc, 1); inf++;
      }
      return `removed ${mon} monster token(s) and ${inf} influence within 1 space of ${cat.locations[center]?.name ?? center}`;
    }
    case 'removeInfluenceAdjacent': {
      const center = (atom.location && findLocation(cat, atom.location)) || hero.location;
      let inf = 0;
      for (const loc of adjacentLocations(cat, center)) inf += removeInfluenceAt(s, loc, atom.n);
      return `removed ${inf} influence from the spaces adjacent to ${cat.locations[center]?.name ?? center}`;
    }
    case 'placeInfluenceAdjacent': {
      const center = findLocation(cat, atom.location);
      if (!center) return '';
      let inf = 0;
      for (const loc of adjacentLocations(cat, center)) inf += addCardInfluence(s, cat, loc, atom.n);
      return `+${inf} influence around ${cat.locations[center]?.name ?? center}`;
    }
    case 'foeHammer': {
      const dest = Object.keys(s.sauron.locationInfluence ?? {}).filter((l) => influenceAt(s, l) > 0)
        .sort((a, b) => (s.map.monstersAt[b]?.length ?? 0) - (s.map.monstersAt[a]?.length ?? 0) || influenceAt(s, b) - influenceAt(s, a))[0];
      return dest ? applyAtom(s, cat, heroId, { op: 'foeHammerAt', location: dest }) : 'no location contains influence';
    }
    case 'foeHammerAt': {
      placeCharacterUnique(s, 'gandalf', atom.location);
      const had = s.map.monstersAt[atom.location]?.length ?? 0;
      if (had) discardMonsterTokens(s, cat, atom.location, s.map.monstersAt[atom.location].splice(0));
      return `Gandalf placed in ${cat.locations[atom.location]?.name ?? atom.location}; removed ${had} monster token(s)`;
    }
    case 'moveMinionTo': {
      const dest = findLocation(cat, atom.location);
      if (!dest || (s.map.heroesAt[dest]?.length ?? 0) > 0) return '';
      const cands = Object.entries(s.map.minionsAt ?? {}).filter(([l]) => l !== dest).flatMap(([l, ids]) => ids.map((id) => ({ id, l })))
        .sort((a, b) => graphDistance(cat, a.l, dest) - graphDistance(cat, b.l, dest));
      return cands.length ? applyAtom(s, cat, heroId, { op: 'moveMinionToId', location: dest, minion: cands[0].id }) : 'no minion to move';
    }
    case 'moveMinionToId': {
      for (const [l, ids] of Object.entries(s.map.minionsAt ?? {})) {
        const i = ids.indexOf(atom.minion);
        if (i < 0) continue;
        ids.splice(i, 1);
        if (!ids.length) delete s.map.minionsAt![l];
        (s.map.minionsAt![atom.location] ||= []).push(atom.minion);
        return `${cat.minions[atom.minion]?.name ?? atom.minion} moves to ${cat.locations[atom.location]?.name ?? atom.location}`;
      }
      return '';
    }
    case 'eventTargetHero': {
      (s.eventTreeQueue ||= []).unshift({ cardId: atom.cardId, name: atom.name, tree: atom.tree, heroIds: [atom.heroId], sourceKind: 'event' });
      return `Sauron chooses ${cat.heroes[atom.heroId]?.name ?? atom.heroId}`;
    }
    case 'clearAdjacent': {
      const center = (atom.location && findLocation(cat, atom.location)) || hero.location;
      const scope = [center, ...adjacentLocations(cat, center)];
      let inf = 0, mon = 0;
      for (const loc of scope) {
        inf += removeInfluenceAt(s, loc, Number.MAX_SAFE_INTEGER);
        const had = s.map.monstersAt[loc]?.length ?? 0;
        if (had) { discardMonsterTokens(s, cat, loc, s.map.monstersAt[loc].splice(0)); mon += had; }
      }
      return `cleared ${inf} influence, ${mon} monster token(s) within 1 space`;
    }
    case 'handToLife': {
      const moved = handIntoLife(s, hero);
      return `shuffled ${moved} hand card(s) into life pool`;
    }
    case 'placeFavorToken': {
      const loc = findLocation(cat, atom.location);
      if (!loc) return '';
      placeFavorToken(s, loc, atom.n);
      return `+${atom.n} favor token on ${cat.locations[loc]?.name ?? loc}`;
    }
    case 'removeCharacter': {
      const rgn = findRegion(cat, atom.region) ?? atom.region;
      const [atLoc, atWho] = (atom.at ?? '').split('|');
      for (const [loc, arr] of Object.entries(s.map.charactersAt ?? {})) {
        if (atLoc && (loc !== atLoc || !arr.includes(atWho))) continue;
        if (cat.locations[loc]?.regionId === rgn && arr.length) {
          if (atWho) arr.splice(arr.indexOf(atWho), 1);
          const who = atWho || arr.shift();
          if (!arr.length) delete s.map.charactersAt![loc];
          return `removed character ${who} from ${cat.locations[loc]?.name ?? loc}`;
        }
      }
      return 'no character to remove';
    }
    case 'damageMinion': {
      const rgn = findRegion(cat, atom.region) ?? atom.region;
      for (const [loc, arr] of Object.entries(s.map.minionsAt ?? {})) {
        if (cat.locations[loc]?.regionId !== rgn || !arr.length) continue;
        if (atom.minion && !arr.includes(atom.minion)) continue;
        const mid = atom.minion ?? arr[0];
        const max = cat.minions[mid]?.health ?? 1;
        const cur = (s.map.minionHealth ||= {})[mid] ?? max;
        const nh = cur - atom.n;
        if (nh <= 0) {
          arr.splice(arr.indexOf(mid), 1);
          if (!arr.length) delete s.map.minionsAt![loc];
          delete s.map.minionHealth[mid];
          return `destroyed minion ${cat.minions[mid]?.name ?? mid}`;
        }
        s.map.minionHealth[mid] = nh;
        return `dealt ${atom.n} damage to ${cat.minions[mid]?.name ?? mid}`;
      }
      return 'no minion to damage';
    }
    case 'counterPlot': {
      const active = s.sauron.activePlots ?? [];
      if (!active.length) return 'no active plot to counter';
      const affectsHaven = (m: { location?: string }) => !!m.location && isHaven(cat, m.location as LocationId);
      const pool = atom.scope === 'haven' ? active.filter(affectsHaven) : active;
      const from = pool.length ? pool : active;
      const target = from.find((m) => m.eventId === atom.eventId) ?? [...from].sort((a, b) => plotValue(cat, b.eventId) - plotValue(cat, a.eventId))[0];
      s.sauron.activePlots = active.filter((e) => e !== target);
      return `countered plot ${cat.plots.find((p) => p.id === target.eventId)?.name ?? target.eventId}`;
    }
    case 'reviveRelocateMinion': {
      // "They Are Terrible" (Sauron Shadow, pool 8): choose a minion on the
      // board OR one that has been defeated, remove ALL its damage tokens, and
      // place it on any location that contains influence. Sauron resolves it
      // optimally: bring back the strongest available minion onto its most
      // influenced location. No legal target (no influenced location or no
      // activated minion) → the card fizzles.
      const dest = (atom.to ?? Object.entries(s.sauron.locationInfluence ?? {})
        .filter(([, n]) => (n ?? 0) > 0)
        .sort((a, b) => b[1] - a[1])[0]?.[0]) as LocationId | undefined;
      if (!dest) return '';
      const onBoard = new Map<string, LocationId>();
      for (const [loc, ids] of Object.entries(s.map.minionsAt ?? {}))
        for (const id of ids) onBoard.set(id, loc as LocationId);
      const stage = gameStage(s);
      const activated = Object.values(cat.minions).filter((m) => (m.stage ?? 1) <= stage);
      if (!activated.length) return '';
      const isRevivable = (m: { id: string; health: number }) =>
        !onBoard.has(m.id) || (s.map.minionHealth?.[m.id] ?? m.health) < m.health;
      const useful = activated.filter(isRevivable);
      const pick = activated.find((m) => m.id === atom.minion) ?? (useful.length ? useful : activated).sort((a, b) => {
        const offA = onBoard.has(a.id) ? 0 : 1, offB = onBoard.has(b.id) ? 0 : 1;
        if (offA !== offB) return offB - offA; // prefer a defeated (off-board) minion
        return b.health - a.health;            // then the toughest
      })[0];
      const from = onBoard.get(pick.id);
      if (from) {
        const arr = s.map.minionsAt![from];
        const i = arr.indexOf(pick.id);
        if (i >= 0) arr.splice(i, 1);
      }
      (s.map.minionsAt ||= {});
      (s.map.minionsAt[dest] ||= []).push(pick.id);
      (s.map.minionHealth ||= {})[pick.id] = pick.health; // remove all damage tokens
      if (s.map.minionReturnPending?.length)
        s.map.minionReturnPending = s.map.minionReturnPending.filter((id) => id !== pick.id);
      return `${pick.name} healed and redeployed to ${cat.locations[dest]?.name ?? dest}`;
    }
    case 'lifeToRest': {
      let n = 0;
      for (; n < atom.n && hero.deck.length; n++) hero.discard.push(hero.deck.shift()!);
      syncLife(hero);
      if (heroDefeated(hero)) defeatHero(s, cat, hero);
      return `${n} card(s) moved from the life pool to the rest pool`;
    }
    case 'placeInfluenceInRegion': {
      const loc = atom.at ?? regionPlaceable(cat, atom.region)[0];
      if (!loc) return '';
      const placed = addCardInfluence(s, cat, loc, atom.n);
      return placed > 0 ? `+${placed} influence on ${cat.locations[loc]?.name ?? loc}` : '';
    }
    case 'moveCharacterFar': {
      const key = String(atom.who).trim().toLowerCase();
      const from = Object.entries(s.map.charactersAt ?? {}).find(([, arr]) => arr.includes(key))?.[0];
      if (!from) return `${atom.who} not in play`;
      const to = atom.to ?? Object.keys(cat.locations)
        .filter((l) => graphDistance(cat, from, l) >= atom.min)
        .sort((a, b) => graphDistance(cat, hero.location, a) - graphDistance(cat, hero.location, b))[0];
      if (!to) return '';
      placeCharacterUnique(s, String(atom.who), to);
      return `${atom.who} moves to ${cat.locations[to]?.name ?? to}`;
    }
    case 'removeTokensInRegion': {
      const tokens = (l: string) => (s.map.monstersAt[l]?.length ?? 0) + influenceAt(s, l);
      const loc = atom.at ?? Object.values(cat.locations).filter((l) => l.regionColor === atom.region)
        .sort((a, b) => tokens(b.id) - tokens(a.id))[0]?.id;
      if (!loc) return '';
      let left = atom.n;
      const mons = s.map.monstersAt[loc] ?? [];
      while (left > 0 && mons.length) { discardMonsterTokens(s, cat, loc, mons.splice(0, 1)); left--; }
      if (left > 0) left -= removeInfluenceAt(s, loc, left);
      return `removed ${atom.n - left} token(s) from ${cat.locations[loc]?.name ?? loc}`;
    }
    case 'removeInfluenceLoc': return `-${removeInfluenceAt(s, atom.location, atom.n)} influence at ${cat.locations[atom.location]?.name ?? atom.location}`;
    case 'shadowFromDiscardId': {
      const i = s.sauron.shadowDiscard.indexOf(atom.id);
      if (i < 0) return '';
      s.sauron.shadowDiscard.splice(i, 1);
      s.sauron.shadowHand.push(atom.id);
      return `retrieved ${cat.shadow[atom.id]?.name ?? atom.id} from the Shadow discard`;
    }
    case 'gainCorruptionPick': return gainCorruptionPick(s, cat, hero.id, atom.pick);
    case 'plotBuryTop': {
      const deck = s.sauron.plotDeck ?? [];
      if (deck.length < 2) return '';
      deck.push(deck.shift()!);
      return 'top plot sent to the bottom';
    }
    case 'placeInfluenceAt': {
      const placed = addCardInfluence(s, cat, atom.location, atom.n);
      return placed > 0 ? `+${placed} influence on ${cat.locations[atom.location]?.name ?? atom.location}` : '';
    }
    case 'spawnMonsterAt': {
      const token = drawMonsterToken(s, cat, cat.locations[atom.location].regionId);
      if (token === null) return 'no monster token left';
      if (token === 'blank') (s.map.rumorsAt ||= {})[atom.location] = (s.map.rumorsAt[atom.location] ?? 0) + 1;
      else (s.map.monstersAt[atom.location] ||= []).push(token);
      return 'place a face-down monster token';
    }
    case 'discardPlotId': {
      const hand = s.sauron.plotHand ?? [];
      const i = hand.indexOf(atom.id);
      if (i < 0) return '';
      hand.splice(i, 1);
      (s.sauron.plotDiscard ||= []).push(atom.id);
      return `Sauron discards ${cat.plots.find((p) => p.id === atom.id)?.name ?? atom.id}`;
    }
    case 'plotFromDiscardId': {
      const disc = s.sauron.plotDiscard ?? [];
      const i = disc.indexOf(atom.id);
      if (i < 0) return '';
      disc.splice(i, 1);
      (s.sauron.plotHand ||= []).push(atom.id);
      return `retrieved ${cat.plots.find((p) => p.id === atom.id)?.name ?? atom.id} from the discard`;
    }
    case 'plotPeekReorder': {
      // "Look at the top card of the Plot deck and return it to the top or the
      // bottom." Sauron keeps a strong plot on top (drawn next), else buries a
      // weak one so a better card can surface.
      const deck = s.sauron.plotDeck ?? [];
      if (deck.length < 2) return '';
      const val = (id: string) => plotValue(cat, id);
      const avg = deck.reduce((n, id) => n + val(id), 0) / deck.length;
      if (val(deck[0]) < avg) { deck.push(deck.shift()!); return 'top plot sent to the bottom'; }
      return 'top plot kept on top';
    }
    case 'plotFromDiscard': {
      // "Choose a Plot card in the discard pile and place it in your hand."
      const disc = s.sauron.plotDiscard ?? [];
      if (!disc.length) {
        const sh = s.sauron.shadowDiscard ?? [];
        if (!sh.length) return '';
        const top = [...sh].sort((a, b) => Number(cat.shadow[b]?.poolRequirement ?? 0) - Number(cat.shadow[a]?.poolRequirement ?? 0))[0];
        sh.splice(sh.indexOf(top), 1);
        s.sauron.shadowHand.push(top);
        return `retrieved ${cat.shadow[top]?.name ?? top} from the Shadow discard`;
      }
      let bestI = 0;
      for (let i = 1; i < disc.length; i++) if (plotValue(cat, disc[i]) > plotValue(cat, disc[bestI])) bestI = i;
      const [id] = disc.splice(bestI, 1);
      (s.sauron.plotHand ||= []).push(id);
      return `retrieved ${cat.plots.find((p) => p.id === id)?.name ?? id} from the discard`;
    }
    case 'plotTutor': {
      // "Search the Plot deck or discard pile for <named plot> and place it in
      // your hand." First matching id present in the deck, then the discard.
      for (const want of atom.ids) {
        for (const zone of [s.sauron.plotDeck, s.sauron.plotDiscard]) {
          const i = zone?.indexOf(want) ?? -1;
          if (zone && i >= 0) {
            zone.splice(i, 1);
            (s.sauron.plotHand ||= []).push(want);
            const plot = cat.plots.find((p) => p.id === want);
            if (atom.play && plot) {
              s.sauron.plotHand = s.sauron.plotHand.filter((x) => x !== want);
              applyPlotCard(s, cat, plot, Number(plot.influenceCost || 0), undefined, atom.at as LocationId | undefined);
              return `played ${plot.name} immediately`;
            }
            return `tutored ${cat.plots.find((p) => p.id === want)?.name ?? want} into hand`;
          }
        }
      }
      return '';
    }
    default: return '';
  }
}

export function applyAtoms(s: GameState, cat: Catalog, heroId: HeroId, atoms: Atom[], source: string): void {
  const tags: string[] = [];
  for (const a of atoms) { const t = applyAtom(s, cat, heroId, a); if (t) tags.push(t); }
  const h = s.heroes.find((x) => x.id === heroId);
  const who = cat.heroes[heroId]?.name ?? heroId;
  const held = (h?.corruptionCards ?? []).map((c) => cat.corruption[c]?.name ?? c);
  const after = h ? ` — ${who} now: favor ${h.favor}, life ${h.life}, corruption ${held.length ? held.join(', ') : 'none'}` : '';
  if (tags.length) log(s, 'effect', heroId, `${source}: ${tags.join(', ')}${after}`);
  else log(s, 'effect', heroId, `${source}: (no effect)`);
}

/** How well-off `heroId` is after a trial resolution (higher = better for the
 *  hero) — used to auto-pick the least-harmful option for AI-controlled heroes. */
function heroWellbeing(s: GameState, heroId: HeroId): number {
  const h = s.heroes.find((x) => x.id === heroId);
  if (!h) return 0;
  return h.life * 10 - h.corruption * 6 + h.favor * 2;
}

/** Resolve a whole effect `tree` against `heroId` with NO player interaction.
 *  `side` decides who controls the branches: `'hero'` greedily takes the option
 *  that leaves the hero best off (hero-explored cards); `'sauron'` takes the
 *  option that harms the hero most (peril/shadow — the Eye's own weapons).
 *  Applies the resulting atoms to `s`. */
export function autoResolveTree(
  s: GameState, cat: Catalog, heroId: HeroId, tree: EffTree, source: string,
  side: 'hero' | 'sauron' = 'hero',
): void {
  const decisions: number[] = [];
  for (let guard = 0; guard < 24; guard++) {
    const plan = planEncounter(s, cat, heroId, tree, decisions);
    if (plan.complete) { applyAtoms(s, cat, heroId, plan.atoms, source); return; }
    decisions.push(bestDecision(s, cat, heroId, tree, decisions, plan.pending!.options, side, source));
  }
  const plan = planEncounter(s, cat, heroId, tree, decisions);
  applyAtoms(s, cat, heroId, plan.atoms, source);
}

/** Pick the option a `side`-controlled AI actor would take at a decision node:
 *  the one that (via a trial resolution) leaves the hero best off for `'hero'`
 *  or worst off for `'sauron'`. Shared by the auto-resolver and the interactive
 *  resolver (which uses it for the decisions the AI owns). */
function bestDecision(
  s: GameState, cat: Catalog, heroId: HeroId, tree: EffTree, decisions: number[],
  opts: { label: string; enabled: boolean }[], side: 'hero' | 'sauron', source: string,
): number {
  const better = (a: number, b: number) => (side === 'hero' ? a > b : a < b);
  let best = -1, bestScore = 0;
  for (let i = 0; i < opts.length; i++) {
    if (!opts[i].enabled) continue;
    const trial = planEncounter(s, cat, heroId, tree, [...decisions, i]);
    const c = clone(s);
    applyAtoms(c, cat, heroId, trial.atoms, source);
    const score = heroWellbeing(c, heroId);
    if (best < 0 || better(score, bestScore)) { bestScore = score; best = i; }
  }
  return best >= 0 ? best : Math.max(0, opts.findIndex((o) => o.enabled));
}

/** Best option index for the CURRENT `s.pendingTree` decision, from the deciding
 *  actor's perspective — used by the AI drivers/rollouts to auto-resolve a tree
 *  decision that only paused because a simulation spoofs `humanSide`. */
export function bestTreeOption(s: GameState, cat: Catalog): number {
  const p = s.pendingTree;
  if (!p) return 0;
  return bestDecision(s, cat, p.heroId, p.tree, p.decisions, p.options, p.actor, p.source);
}

/** Kind of card whose internal decisions can be owned by a specific side. */
export type TreeSource = 'encounter' | 'event' | 'peril' | 'shadow';

// Cards whose PRINTED text hands the choice to the side that does not normally
// control that source (the only such exceptions in the current card data).
const TREE_HERO_OVERRIDE = new Set(['shadow-dark-promises', 'shadow-dark-promises-2', 'shadow-storms-of-mordor', 'shadow-storms-of-mordor-2']);
const TREE_SAURON_OVERRIDE = new Set(['peril-nine-for-mortal-men-doomed-to-die']);

/** Who makes the decisions printed on a card: Sauron on the cards he controls
 *  (Shadow), the affected hero otherwise (Encounter/Event/Peril) — honouring the
 *  two printed exceptions where a card hands the choice to the other side. */
export function treeActor(sourceKind: TreeSource, cardId: string): 'hero' | 'sauron' {
  if (TREE_HERO_OVERRIDE.has(cardId)) return 'hero';
  if (TREE_SAURON_OVERRIDE.has(cardId)) return 'sauron';
  return sourceKind === 'shadow' ? 'sauron' : 'hero';
}

/** Is the given decision `actor` currently a HUMAN player (who must be prompted)
 *  rather than an AI (which auto-picks)? Mirrors `sauronAuto` without importing
 *  it (avoids a module cycle): Sauron is human only when the human plays Sauron
 *  and reactions are not auto-resolved; a hero decision is human per the
 *  deciding `heroId` (mixed teams, see `heroIsHuman`). */
export function treeActorIsHuman(s: GameState, actor: 'hero' | 'sauron', heroId?: string): boolean {
  return actor === 'sauron'
    ? (s.humanSide === 'Sauron' && !s.sauronReactsAuto)
    : heroIsHuman(s, heroId);
}

/** Start the next queued "Each hero…" event tree for a human hero. Runs each
 *  hero's tree to completion until one pauses for a decision. */
export function drainEventTreeQueue(s: GameState, cat: Catalog): void {
  const q = s.eventTreeQueue;
  while (q && q.length && !s.pendingTree) {
    const head = q[0];
    const heroId = head.heroIds.shift();
    if (!heroId) { q.shift(); continue; }
    stepResolveTree(s, cat, head.tree, {
      sourceKind: head.sourceKind ?? 'event', cardId: head.cardId, source: `${head.sourceKind ?? 'event'} ${head.name}`, heroId, actor: head.actor ?? 'hero',
    });
  }
  if (q && !q.length) s.eventTreeQueue = undefined;
}

/** Context describing a card `tree` being resolved interactively. */
export interface TreeCtx {
  sourceKind: TreeSource;
  cardId: string;
  source: string;
  heroId: HeroId;
  actor: 'hero' | 'sauron';
  /** Combat-start shadow (e.g. Morgul-Blade) owes a `queuePreparation` once the
   *  internal decision completes — the caller resumes combat when this is set. */
  resumeCombat?: boolean;
}

/** Resolve a card `tree` interactively: auto-pick the decisions the AI owns and
 *  PAUSE (set `s.pendingTree`) at the first decision the human `actor` must make.
 *  Returns true if it paused (the caller must yield to the UI), false if it ran
 *  to completion and applied every atom. `decisions` seeds a resume. */
export function stepResolveTree(
  s: GameState, cat: Catalog, tree: EffTree, ctx: TreeCtx, decisions: number[] = [],
): boolean {
  let dec = decisions;
  for (let guard = 0; guard < 64; guard++) {
    const plan = planEncounter(s, cat, ctx.heroId, tree, dec);
    if (plan.complete) { applyAtoms(s, cat, ctx.heroId, plan.atoms, ctx.source); return false; }
    // A Sauron-may pick inside a hero-owned card (e.g. Undying Regret placements) is Sauron's own.
    const decider = plan.pending!.by === 'sauron' ? 'sauron' : ctx.actor;
    if (treeActorIsHuman(s, decider, ctx.heroId)) {
      s.pendingTree = {
        sourceKind: ctx.sourceKind, cardId: ctx.cardId, source: ctx.source,
        heroId: ctx.heroId, actor: decider, cardActor: ctx.actor, resumeCombat: ctx.resumeCombat,
        tree, decisions: dec, prompt: plan.pending!.prompt,
        options: plan.pending!.options.map((o) => ({ label: o.label, enabled: o.enabled })),
      };
      return true;
    }
    dec = [...dec, bestDecision(s, cat, ctx.heroId, tree, dec, plan.pending!.options, decider, ctx.source)];
  }
  const plan = planEncounter(s, cat, ctx.heroId, tree, dec);
  applyAtoms(s, cat, ctx.heroId, plan.atoms, ctx.source);
  return false;
}
