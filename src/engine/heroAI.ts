// Hero AI + self-play driver for endless simulation. The heroes are normally
// human-driven in the UI (the Lidless Eye is the Sauron AI); this module gives
// the heroes a pluggable brain so we can run automated playouts, compare
// strategies, and mine what works. Strategies range from a pure random walk to
// heuristic play. Everything is deterministic per seed (a strategy's own PRNG is
// seeded separately so it never perturbs the game rng).
import type { Catalog, GameState, HeroId, HeroState, LocationId, SauronDoctrine, Terrain } from './types';
import { STAGE_SIZE, SHADOW_FALLS, STORY_FINALE } from './types';
import { newGame } from './setup';
import {
  advance, heroMove, heroRest, heroExplore, endHeroActions, heroEngage,
  engageableMonsters, canExplore, encounterPlan, resolveChoice, resolveEncounter,
  chooseEncounter, legalMoves, heroDiscardPlot, heroRetrieveFavor, favorHere, targetablePlot,
  heroSurvey, canSurvey, autoResolvePendingTree, heroTradeFavor, otherHeroesHere,
  heroConsultCharacter, charactersHere, consultWouldCorrupt,
} from './game';
import { ambushPending, forcedFoePresent, clone, neighbors, otherEnd, terrainsInHand, hasItem, havenLockedByPlot } from './mechanics';
import { isPerilous } from './influence';
import { corruptionBlocksSocial, corruptionFavorGainCap, corruptionStatPenalty } from './corruption';
import { solveCombatOption } from './combatSolver';

// ---- local PRNG (independent of the game rng) --------------------------
export type Rng = () => number;
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(rng: Rng, arr: readonly T[]): T => arr[Math.floor(rng() * arr.length) % arr.length];

// ---- strategy interface ------------------------------------------------
/** A hero brain: it answers each decision point the driver reaches. All methods
 *  are pure w.r.t. the strategy (may consult `rng`); they never mutate state. */
export interface HeroStrategy {
  name: string;
  /** choose one of the pending combat-card option ids. */
  combatOption(s: GameState, cat: Catalog, options: { id: string }[], rng: Rng): string;
  /** choose the index of an enabled encounter option. */
  encounterOption(s: GameState, options: { enabled: boolean }[], rng: Rng): number;
  /** choose a hero action for the active hero. */
  heroAction(s: GameState, cat: Catalog, heroId: HeroId, rng: Rng): HeroAction;
}
export type HeroAction =
  | { kind: 'engage'; monsterId: string }
  | { kind: 'explore' }
  | { kind: 'move'; to: LocationId; plan?: { key: string; targets: string[] }; soften?: LocationId }
  | { kind: 'rest' }
  | { kind: 'counter-plot' }
  | { kind: 'retrieve-favor' }
  | { kind: 'consult'; character: string; choice: 'favor' | 'ability' }
  | { kind: 'survey' }
  | { kind: 'trade-favor'; fromId: HeroId; toId: HeroId; n: number }
  | { kind: 'end'; idle?: boolean };

// ---- shared helpers ----------------------------------------------------
function firstEnabled(options: { enabled: boolean }[]): number {
  const i = options.findIndex((o) => o.enabled);
  return i >= 0 ? i : 0;
}
/** BFS first step from `from` toward the nearest location in `targets`. */
function bfsFirstStep(cat: Catalog, from: LocationId, targets: Set<LocationId>): LocationId | null {
  if (targets.has(from)) return null;
  const seen = new Set<LocationId>([from]);
  let frontier: { id: LocationId; first: LocationId | null }[] = [{ id: from, first: null }];
  while (frontier.length) {
    const next: typeof frontier = [];
    for (const node of frontier) {
      if (targets.has(node.id) && node.first) return node.first;
      for (const e of cat.edges) {
        const nb = e.a === node.id ? e.b : e.b === node.id ? e.a : null;
        if (nb && !seen.has(nb)) { seen.add(nb); next.push({ id: nb, first: node.first ?? nb }); }
      }
    }
    frontier = next;
  }
  return null;
}
/** Legal moves minus any location the hero already left with nothing done in between (no pointless loops). */
function aiMoves(cat: Catalog, hero: HeroState) {
  const path = hero.travelPath ?? [];
  return legalMoves(cat, hero).filter((m) => !path.includes(m.to));
}

/** A Haven where the hero can actually rest and heal (not locked by A Broken Line of Kings). */
function canUseHaven(s: GameState, cat: Catalog, hero: HeroState): boolean {
  return cat.locations[hero.location].kind === 'haven' && !havenLockedByPlot(s, hero.location);
}

function nearestHavens(cat: Catalog, s?: GameState): Set<LocationId> {
  return new Set(Object.values(cat.locations)
    .filter((l) => l.kind === 'haven' && !(s && havenLockedByPlot(s, l.id))).map((l) => l.id));
}

/** A hero's effective wisdom (base + persistent stat bonuses) — the attribute a
 *  location's influence is compared against to decide perilousness. */
function heroWisdom(cat: Catalog, h: HeroState): number {
  return (cat.heroes[h.id]?.wisdom ?? 0) + (h.statBonus?.wisdom ?? 0) + corruptionStatPenalty(cat, h, 'wisdom');
}

/** A hero's effective value of any attribute (base + persistent stat bonuses). */
function heroStat(cat: Catalog, h: HeroState, stat: 'fortitude' | 'strength' | 'agility' | 'wisdom'): number {
  return ((cat.heroes[h.id] as any)?.[stat] ?? 0) + (h.statBonus?.[stat] ?? 0);
}

/** Whether the Finale (the single champion-vs-Ringwraiths last stand) is close
 *  enough that pre-Finale Training (Dain II) or a combat attribute (Boromir's
 *  Strength) is worth banking now rather than favor for the ongoing plot race. */
function finaleLooming(s: GameState): boolean {
  const heroSpaces = Math.max(0, s.story.length - s.story.sauronProgress);
  const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
  const leadMarker = Math.max(st.yellow, st.red, st.black);
  return heroSpaces <= 4 || leadMarker >= STORY_FINALE - 4 || s.story.turn >= 7;
}

/** A fight worth preparing for is close: a minion within a few hops. */
function importantFightSoon(s: GameState, cat: Catalog, hero: HeroState): boolean {
  const minionLocs = Object.entries(s.map.minionsAt ?? {}).filter(([, m]) => (m?.length ?? 0) > 0).map(([l]) => l as LocationId);
  if (!minionLocs.length) return false;
  const f = hopField(cat, [hero.location]);
  return minionLocs.some((l) => (f.get(l) ?? 99) <= 3);
}

/** Consult choice: 2 favor (fungible, funds plot-breaking) vs. the Character's one-shot
 *  ability. Each ability is given a value on the same scale as the favor and taken only
 *  when it beats it, with a little noise so marginal cases vary:
 *   - Horse (Théoden) is a large, permanent saving on every hop: taken unless he has one.
 *   - Wisdom (Gandalf) matters most to Thálin; Agility (Aragorn) most to Beravor; both are
 *     capped at two raises, so a maxed stat is worth nothing.
 *   - Strength (Boromir) is the least useful attribute.
 *   - Training (Dain) pays off before an important fight (a minion near, the Finale).
 *   - Draining the Shadow Pool (Thranduil) only when it actually delays a plot: the pool
 *     now affords a plot whose cost it would no longer reach after the drain.
 *   - Saruman's random discard and Denethor's story push are not worth the favor. */
function pickConsultChoice(s: GameState, cat: Catalog, hero: HeroState, character: string, rng: Rng): 'favor' | 'ability' {
  const name = character.trim().toLowerCase();
  const room = (stat: 'fortitude' | 'strength' | 'agility' | 'wisdom') => (hero.levels?.[stat] ?? 0) < 2;
  // Favor is worth more the poorer the hero is, less once he can already break a plot.
  const favorValue = (hero.favor < 3 ? 130 : hero.favor < 6 ? 100 : 60) + (finaleLooming(s) ? -20 : 0);
  let ability = 0;
  switch (name) {
    case 'théoden':
    case 'theoden':
      ability = hasItem(hero, 'item-horse', 'Horse') ? 0 : 140;
      break;
    case 'gandalf':
      ability = room('wisdom') ? (hero.id === 'thalin' ? 130 : 70) : 0;
      break;
    case 'aragorn':
      ability = room('agility') ? (hero.id === 'beravor' ? 130 : 60) : 0;
      break;
    case 'boromir':
      ability = room('strength') ? 20 + (finaleLooming(s) ? 25 : 0) : 0;
      break;
    case 'dain ii':
    case 'dain':
      ability = 20 + (finaleLooming(s) ? 90 : 0) + (importantFightSoon(s, cat, hero) ? 70 : 0);
      break;
    case 'thranduil': {
      const pool = s.sauron.influence;
      const delays = cat.plots.some((p) => {
        const c = Number(p.influenceCost);
        return Number.isFinite(c) && !p.starting && c <= pool && c > pool - 2;
      });
      ability = delays ? 120 : 0;
      break;
    }
    case 'saruman':
      ability = 4;
      break;
    default:
      ability = 0;
  }
  return ability * (0.85 + 0.3 * rng()) > favorValue ? 'ability' : 'favor';
}
// Routing weights (all in "extra safe-steps" units, so they trade off against
// real distance): a human detours several safe hops rather than eat a peril,
// dodges monster-held nodes, and prefers matching-terrain moves (1 card) over
// burning any cards. Peril dominates because that is the corridor grind that
// grounds a lone hero down.
const PERIL_W = 3;   // entering a perilous node
const MONSTER_W = 2; // entering a node a monster/minion sits on (heroes gain nothing fighting)
const MISMATCH_W = 0.75; // a move with no matching-terrain card (must burn any card[s])
const CARD_COST_W = 1.5; // each extra card beyond the first on one move: cards are the heroes' only resource
// When several plots are affordable, a skilled hero does not blindly chase the
// single most-dangerous one: he weighs how EXPOSED the route to it is (peril and
// monster-held nodes accumulated along the weighted path) and will break a
// slightly-less-urgent plot reachable by a safe road instead of running a peril
// gauntlet. This scales that path-exposure against a plot's danger score.
const EXPOSURE_W = 25;

/** Rough life-pool cost of fighting whatever stands on `loc`, given the hero's hand and
 *  stats: how many bouts his best attack cards need to wear the foe down, times the hit
 *  the foe lands per bout (its strength, eased by the hero's agility). An unrevealed
 *  token is priced as an average monster. Only used to RANK routes and decide whether
 *  the hero is fit to make the trip — never to resolve a combat. */
function foeLoss(s: GameState, cat: Catalog, hero: HeroState, loc: LocationId): number {
  const foes: { health: number; strength: number }[] = [];
  const known = (s.map.revealedMonstersAt ?? []).includes(loc);
  // A face-down token is priced as an average monster: its identity (or whether it is a blank) is hidden from the hero.
  const tokens = (s.map.monstersAt[loc]?.length ?? 0) + (s.map.rumorsAt?.[loc] ?? 0);
  if (!known) for (let i = 0; i < tokens; i++) foes.push({ health: 3, strength: 4 });
  else for (const id of s.map.monstersAt[loc] ?? []) {
    const m = cat.monsters[id];
    if (m) foes.push({ health: m.health, strength: m.strength });
  }
  for (const id of s.map.minionsAt?.[loc] ?? []) {
    const m = cat.minions[id];
    if (m) foes.push({ health: s.map.minionHealth?.[id] ?? m.health, strength: m.strength });
  }
  if (!foes.length) return 0;
  // Preparation (rulebook): agility is spent on drawing cards OR kept as extra strength,
  // so it both widens the pool of attack cards and raises the spending budget; it is
  // also what lets a hero leave a minor fight with MORE cards than he entered with.
  const agi = heroStat(cat, hero, 'agility');
  const budget = heroStat(cat, hero, 'strength') + agi / 2;
  const cards: { atk: number; cost: number }[] = [];
  for (const cid of hero.hand) {
    const c = cat.combatCards[cid];
    if (c && c.attack > 0) cards.push({ atk: c.attack, cost: Math.max(1, c.strengthCost) });
  }
  cards.sort((a, b) => b.atk / b.cost - a.atk / a.cost);
  let spent = 0, total = 0, n = 0;
  for (const c of cards) {
    if (spent + c.cost > budget) continue;
    spent += c.cost; total += c.atk; n++;
  }
  const avgAtk = n ? Math.max(1, total / n) : 1;
  const ease = Math.max(0.45, 1 - 0.14 * agi);
  let loss = 0;
  for (const f of foes) {
    const bouts = Math.min(6, Math.ceil(f.health / avgAtk));
    loss += bouts * Math.max(1, Math.round(f.strength / 3)) * ease;
  }
  return loss;
}

/** Cards a Rest would actually give back: the rest pool is recycled anywhere; real
 *  damage heals only in a Haven (Beravor heals anywhere). Resting also pushes Sauron's
 *  laggard marker one space, so it must be worth it. */
function restGain(_cat: Catalog, hero: HeroState, atHaven: boolean): number {
  return hero.discard.length + (atHaven || hero.id === 'beravor' ? hero.damagePool.length : 0);
}
const MIN_REST_GAIN = 3;

function nodePenalty(s: GameState, cat: Catalog, loc: LocationId, hero: HeroState): number {
  let p = 0;
  if (isPerilous(s, cat, loc, heroWisdom(cat, hero))) p += PERIL_W;
  // A real monster is a genuine obstacle. An unrevealed blank ("false rumor") is
  // indistinguishable from a monster to a hero, so it deters routing just the same
  // (the bluff) — but a blank the hero has SEEN (Argalad's Scout or a reveal
  // card) is known to be empty and no longer deters him.
  const mons = s.map.monstersAt[loc] ?? [];
  const realMon = mons.length > 0;
  const known = (s.map.revealedMonstersAt ?? []).includes(loc);
  const bluff = (s.map.rumorsAt?.[loc] ?? 0) > 0 && !known;
  if (realMon || bluff) p += MONSTER_W * Math.max(0.5, Math.min(4, foeLoss(s, cat, hero, loc) / 2));
  // A minion is a far deadlier fight than a monster token: always detour around it
  // (a longer safe road beats a fight), and all the more with a thin life pool.
  if ((s.map.minionsAt?.[loc]?.length ?? 0) > 0) p += hero.life <= 6 ? 6 * MONSTER_W : 3 * MONSTER_W;
  // Any fight on a hurt hero is a likely defeat (which also feeds Sauron's marker).
  if ((realMon || bluff) && hero.life <= 6) p += 2 * MONSTER_W;
  return p;
}

/** Whether Sauron is close enough to a win that the heroes must press their plot
 *  race now, rather than pausing to bank cards: a leader marker near the Finale,
 *  or the laggard about to complete the "all three at the Shadow Falls" loss. */
function sauronThreatUrgent(s: GameState): boolean {
  const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
  const max = Math.max(st.yellow, st.red, st.black);
  const min = Math.min(st.yellow, st.red, st.black);
  return max >= STORY_FINALE - 4 || min >= SHADOW_FALLS - 1;
}

/** Peril/monster-weighted distance from every node to the nearest target, via a
 *  Dijkstra expanding backward from `targets`. Entering a node costs 1 plus its
 *  peril/monster penalty; the target itself is never "entered" (dist 0). This is
 *  what lets the hero prefer a slightly longer SAFE route over the direct
 *  perilous corridor — the core human tactic. */
function weightedDistField(s: GameState, cat: Catalog, targets: Set<LocationId>, hero: HeroState): Map<LocationId, number> {
  const dist = new Map<LocationId, number>();
  const pq: { id: LocationId; d: number }[] = [];
  for (const t of targets) { dist.set(t, 0); pq.push({ id: t, d: 0 }); }
  while (pq.length) {
    let bi = 0;
    for (let i = 1; i < pq.length; i++) if (pq[i].d < pq[bi].d) bi = i;
    const { id, d } = pq.splice(bi, 1)[0];
    if (d > (dist.get(id) ?? Infinity)) continue;
    const stepInto = 1 + nodePenalty(s, cat, id, hero); // cost a neighbour pays to enter `id`
    for (const e of cat.edges) {
      const nb = e.a === id ? e.b : e.b === id ? e.a : null;
      if (!nb) continue;
      const nd = d + stepInto;
      if (nd < (dist.get(nb) ?? Infinity)) { dist.set(nb, nd); pq.push({ id: nb, d: nd }); }
    }
  }
  return dist;
}

/** Empirically tuned heuristic weights (override from the sim harness with AI_TUNE='{"favorCards":5}'). */
export const AI_TUNE = {
  favorCards: 4,     // cards one favor side-trip may burn (grows with a swollen hand)
  questCards: 6,
  openingCards: 9,
  surplus: 3,        // hand cards beyond this are free to spend on trips
  driftW: 1,         // cards-equivalent per hop a goal pulls the hero from his post / heavy plots
  valueW: 1,         // extra card budget per favor point on offer
  zoneW: 4,
  extraCardW: 4,
  mobilityW: 3,
  commitEdge: 8,
  tripLossMax: 3,
  fightLife: 5,      // never step into an avoidable fight with fewer life cards than this (0 = off)
  fightHand: 2,      // ...or with fewer cards in hand than this
  soften: 1,         // 1 = a teammate wears down the minion blocking a plot before the breaker arrives
  havenRest: 1,      // 1 = rest in a Haven whenever damage/corruption can be healed there
  stopDraw: 1,       // 1 = end the turn on a good Encounter draw rather than step on into peril/foes
};
// each card beyond the first on one hop costs extra: moving must cost ONE card almost always
const EXTRA_CARD_W = () => AI_TUNE.extraCardW;

interface CardRoute { cost: number; cards: number; path: LocationId[]; mob: number }

/** Cheapest route from the hero to every reachable location, tracking the hand as a
 *  consumable multiset of terrains: a hop with a matching card left costs exactly one
 *  card; without one it costs the printed any-card price (Horse/Boat applied). So the
 *  router picks roads the hand can pay for card-by-card, and routes through terrain it
 *  does not hold only when the alternative is worse. Peril/monster penalties still
 *  apply. Bounded: state count and total cost are capped. */
function cardRoutes(s: GameState, cat: Catalog, hero: HeroState): Map<LocationId, CardRoute> {
  const horse = hasItem(hero, 'item-horse', 'Horse');
  const boat = hasItem(hero, 'item-boat', 'Boat');
  const kinds: Terrain[] = [];
  const start: number[] = [];
  for (const t of terrainsInHand(cat, hero)) {
    let i = kinds.indexOf(t);
    if (i < 0) { i = kinds.length; kinds.push(t); start.push(0); }
    if (start[i] < 5) start[i]++;
  }
  type St = { loc: LocationId; have: number[]; cost: number; cards: number; hand: number; path: LocationId[] };
  const penalty = new Map<LocationId, number>();
  const pen = (id: LocationId) => { let v = penalty.get(id); if (v === undefined) { v = nodePenalty(s, cat, id, hero); penalty.set(id, v); } return v; };
  // Terrain mix of everything he will draw from: where the hand cannot pay the next hop,
  // the deck decides whether he can keep moving at all.
  const mix = new Map<Terrain, number>();
  let mixN = 0;
  for (const cid of [...hero.deck, ...hero.discard]) {
    const t = cat.combatCards[cid]?.terrain;
    if (t) { mix.set(t, (mix.get(t) ?? 0) + 1); mixN++; }
  }
  const mobility = (loc: LocationId, have: number[]): number => {
    const outs = neighbors(cat, loc);
    if (!outs.length) return 0;
    const scores = outs.map((e) => {
      if (e.water && boat) return 1;
      const i = kinds.indexOf(e.terrain);
      if (i >= 0 && have[i] > 0) return 1;
      const deckShare = mixN ? (mix.get(e.terrain) ?? 0) / mixN : 0;
      const cheap = !e.water && horse && (e.cost || 1) <= 2 ? 0.6 : 0;
      return Math.max(cheap, Math.min(0.8, deckShare * 2));
    });
    return 0.5 * Math.max(...scores) + 0.5 * (scores.reduce((a, b) => a + b, 0) / scores.length);
  };  const seen = new Map<string, number>();
  const best = new Map<LocationId, CardRoute>();
  const queue: St[] = [{ loc: hero.location, have: start, cost: 0, cards: 0, hand: hero.hand.length, path: [] }];
  let expanded = 0;
  while (queue.length && expanded < 6000) {
    let bi = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].cost < queue[bi].cost) bi = i;
    const cur = queue.splice(bi, 1)[0];
    const key = cur.loc + '|' + cur.have.join(',');
    if (seen.has(key)) continue;
    seen.set(key, cur.cost);
    expanded++;
    if (cur.path.length && !best.has(cur.loc)) best.set(cur.loc, { cost: cur.cost, cards: cur.cards, path: cur.path, mob: AI_TUNE.mobilityW * (1 - mobility(cur.loc, cur.have)) });
    if (cur.cost > 40 || cur.path.length >= 14) continue;
    for (const e of neighbors(cat, cur.loc)) {
      const to = otherEnd(e, cur.loc);
      if (cur.path.includes(to) || to === hero.location) continue;
      const base = Math.max(1, e.cost || 1);
      let n: number, have = cur.have;
      if (e.water && boat) n = 1;
      else {
        const i = kinds.indexOf(e.terrain);
        if (i >= 0 && cur.have[i] > 0) { n = 1; have = cur.have.slice(); have[i]--; }
        else n = e.water ? base : horse ? Math.max(1, base - 1) : base;
      }
      if (n > cur.hand) continue;
      const step = 1 + EXTRA_CARD_W() * (n - 1) + pen(to);
      queue.push({ loc: to, have, cost: cur.cost + step, cards: cur.cards + n, hand: cur.hand - n, path: [...cur.path, to] });
    }
  }
  return best;
}

/** Among the hero's currently-LEGAL moves, pick the first step of the best route
 *  to `targets` — weighting peril, monster-held nodes and card economy, not just
 *  raw hops. The hero thus weaves around the perilised corridor, dodges monsters
 *  and spends matching-terrain cards, only eating a peril when the detour would
 *  cost more than crossing it (or the target itself is perilous). Returns null if
 *  no legal move makes progress toward the target. */
function legalStepToward(s: GameState, cat: Catalog, hero: HeroState, targets: Set<LocationId>): LocationId | null {
  if (!targets.has(hero.location)) {
    const routes = cardRoutes(s, cat, hero);
    let pick: CardRoute | null = null;
    for (const t of targets) {
      const r = routes.get(t);
      if (r && (!pick || r.cost + r.mob < pick.cost + pick.mob)) pick = r;
    }
    if (pick) {
      const first = pick.path[0];
      if (aiMoves(cat, hero).some((m) => m.to === first)) return first;
    }
  }
  const field = weightedDistField(s, cat, targets, hero);
  const here = field.get(hero.location);
  if (here === undefined || !isFinite(here) || here === 0) return null;
  let best: LocationId | null = null;
  let bestScore = Infinity;
  for (const mv of aiMoves(cat, hero)) {
    const onward = field.get(mv.to);
    if (onward === undefined || onward >= here) continue; // must make progress
    const score = onward + 1 + nodePenalty(s, cat, mv.to, hero)
      + MISMATCH_W * (mv.viaAnyCards ? 1 : 0) + CARD_COST_W * (mv.cost - 1) + (mv.cost >= 3 ? 3 : 0)
      - (cat.locations[mv.to]?.kind === 'haven' ? 0.5 : 0); // prefer safe haven waypoints on ties
    if (score < bestScore) { bestScore = score; best = mv.to; }
  }
  return best;
}

const STAGE_III = 2 * STAGE_SIZE; // marker height at which a marker is one stage from the Finale
/** A hero at or below this many life cards stops to recover instead of marching on. */
const RECOVER_LIFE = 8;

/** Recovery for a hero whose life pool is nearly empty: rest (a Haven also heals real
 *  damage), or head for a Haven when the damage can only be healed there. Resting
 *  nudges Sauron's laggard marker, so it is only done when truly needed. */
function planRecover(s: GameState, cat: Catalog, hero: HeroState, reserve = 0): HeroAction | null {
  if (hero.life - reserve > (hero.id === 'thalin' ? RECOVER_LIFE - 2 : RECOVER_LIFE)) return null;
  const inHaven = canUseHaven(s, cat, hero);
  const here = restGain(cat, hero, inHaven), atHaven = restGain(cat, hero, true);
  const canRest = !hero.hasMovedThisTurn && !hero.restedThisTurn;
  const critical = hero.life <= 4;
  // Rest only when it hands back enough cards to pay for the marker it advances.
  if (canRest && here >= (critical ? 1 : MIN_REST_GAIN)) return { kind: 'rest' };
  // Real damage that only a Haven heals is worth the walk when that is most of the gain.
  if (!inHaven && !hero.hasMovedThisTurn && atHaven - here >= MIN_REST_GAIN && hero.hand.length > 0) {
    const back = legalStepToward(s, cat, hero, nearestHavens(cat, s));
    if (back) return { kind: 'move', to: back };
  }
  return null;
}

/** A hero at or below this many life cards does not walk into a fight he can avoid. */
const LOW_LIFE = 10;

/** How urgently the heroes should break a plot, given the two ways Sauron ends
 *  the game: (A) any ONE marker reaches the Finale (18); (B) ALL THREE reach the
 *  Shadow Falls (10, the midpoint). Threat A is driven by the LEADER marker;
 *  threat B by the LAGGARD (the lowest marker is the bottleneck — once it hits
 *  the Falls, all three are there). A plot's danger is its per-turn advance
 *  scaled by how close whichever threat it feeds is to completing; the nearer
 *  the loss, the more decisive breaking that plot is. */
function plotDanger(st: { yellow: number; red: number; black: number }, marker: 'yellow' | 'red' | 'black', advance: number): number {
  const height = st[marker];
  const vals = [st.yellow, st.red, st.black];
  const maxM = Math.max(...vals), minM = Math.min(...vals);
  // Threat A — single marker to the Finale. Only the leader (or a marker level
  // with it) is racing; distance-to-finale sharpens the closer it gets.
  const threatA = Math.max(1, STORY_FINALE - maxM);
  const relA = height >= maxM - 1 ? 1 : 0.15;
  const dangerA = (advance * relA * 24) / threatA;
  // Threat B — all three to the Falls. The laggard gates it; keeping the lowest
  // marker down defends it. Only markers still below the Falls matter here.
  let dangerB = 0;
  if (height < SHADOW_FALLS) {
    const threatB = Math.max(1, SHADOW_FALLS - minM);
    const relB = height <= minM + 1 ? 1 : 0.3;
    dangerB = (advance * relB * 24) / threatB;
  }
  // A 3/turn plot is critical: it outranks anything else the party could break.
  return (dangerA + dangerB) * (advance >= 3 ? 2 : 1);
}

type ActivePlot = NonNullable<GameState['sauron']['activePlots']>[number];

/** Whether a plot deserves the heroes' favor and detours. Only the counters
 *  matter: 1/turn plots are not worth chasing or paying for (unless one more
 *  tick would reach the Finale); 2/turn plots are; 3/turn plots are critical. */
function plotWorthy(s: GameState, cat: Catalog, e: ActivePlot): boolean {
  const plot = cat.plots.find((p) => p.id === e.eventId);
  if (!plot) return false;
  const advance = plot.advance ?? 1;
  if (advance >= 2) return true;
  const marker = (plot.marker ?? 'red') as 'yellow' | 'red' | 'black';
  const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
  return (st[marker] ?? 0) + advance >= STORY_FINALE;
}

function worthyPlots(s: GameState, cat: Catalog): ActivePlot[] {
  return (s.sauron.activePlots ?? []).filter((e) => plotWorthy(s, cat, e));
}

/** Co-located allies pool favor onto the active hero so he can break a plot he
 *  can't solo-afford. Heroes at the same location freely trade favor (rulebook
 *  p.24); this pulls exactly the shortfall from the richest willing ally (never
 *  draining one who might need it, and skipping Isolated heroes who can't trade).
 *  Returns a single trade — repeated calls chain across turns/steps until the
 *  active hero can afford the counter, then he breaks the plot. */
function planFavorPool(s: GameState, cat: Catalog, hero: HeroState, cost: number): HeroAction | null {
  const shortfall = cost - hero.favor;
  if (shortfall <= 0) return null;
  // A favor-gain cap (Corruption) would silently burn any traded favor above the
  // recipient's remaining allowance — cap the ask so an ally's favor is never wasted.
  let want = shortfall;
  const gainCap = corruptionFavorGainCap(cat, hero);
  if (gainCap !== undefined) {
    const remaining = gainCap - (hero.favorGainedThisTurn ?? 0);
    if (remaining <= 0) return null;
    want = Math.min(want, remaining);
  }
  const donors = otherHeroesHere(s, hero.id)
    .filter((a) => a.favor > 0 && !corruptionBlocksSocial(cat, a))
    .sort((a, b) => b.favor - a.favor);
  if (!donors.length) return null;
  const donor = donors[0];
  const n = Math.min(want, donor.favor);
  if (n <= 0) return null;
  return { kind: 'trade-favor', fromId: donor.id, toId: hero.id, n };
}

/** Multi-hero coordination — the core cooperative tactic experienced players use.
 *  Rather than every hero charging the single most-dangerous plot (double-teaming
 *  one break while other threats climb), assign each AFFORDABLE plot to the hero
 *  best placed to break it (least peril/monster-weighted distance), so the party
 *  COVERS several plots at once. Then, for the most dangerous plot that no single
 *  hero can solo-afford but the party's pooled favor CAN, converge the two nearest
 *  heroes on it (breaker + feeder) to meet and pool favor for a last-moment break
 *  (rulebook p.24 — heroes at one location trade favor freely). The plan is a
 *  deterministic function of shared state, so every hero derives the same
 *  assignment without communicating. Returns THIS hero's target (a plot location,
 *  or the plot-slot set for an off-board plot), or null when the hero has no plot
 *  role this step (it should bank favor instead). */
export function coordinatedPlotTarget(
  s: GameState, cat: Catalog, hero: HeroState,
  st: { yellow: number; red: number; black: number },
): Set<LocationId> | null {
  const active = worthyPlots(s, cat);
  if (!active.length) return null;
  const activeHeroes = s.heroes.filter((h) => h.status === 'active')
    .slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  if (activeHeroes.length <= 1) return null; // solo hero: nothing to coordinate
  const plotSlots = new Set<LocationId>(
    Object.values(cat.locations).filter((l) => l.plotSlot).map((l) => l.id),
  );
  const targetSetFor = (loc: LocationId | null) => (loc ? new Set<LocationId>([loc]) : plotSlots);
  type P = { loc: LocationId | null; cost: number; danger: number };
  const plots: P[] = [];
  for (const e of active) {
    const plot = cat.plots.find((p) => p.id === e.eventId);
    if (!plot) continue;
    const marker = (plot.marker ?? 'red') as 'yellow' | 'red' | 'black';
    plots.push({
      loc: (e.location ?? null) as LocationId | null,
      cost: plot.favorToCounter ?? 2,
      danger: plotDanger(st, marker, plot.advance ?? 1),
    });
  }
  if (!plots.length) return null;
  plots.sort((a, b) => b.danger - a.danger);

  // Peril fields are per-hero (they key off wisdom), so cache by hero + target.
  const distCache = new Map<string, number>();
  const distTo = (h: HeroState, loc: LocationId | null): number => {
    const ck = `${h.id}|${loc ?? '#slots'}`;
    let d = distCache.get(ck);
    if (d === undefined) {
      d = weightedDistField(s, cat, targetSetFor(loc), h).get(h.location) ?? Infinity;
      distCache.set(ck, d);
    }
    return d;
  };

  // 1. Split coverage: choose the assignment of affordable plots to heroes that covers
  //    the most danger (then the least walking). Enumerated exhaustively — a handful
  //    of plots and heroes. A hero already under way keeps a small edge for his plot,
  //    so the split does not churn step to step, but never at the price of leaving a
  //    more dangerous plot uncovered.
  const assign = new Map<HeroId, LocationId | null>();
  const used = new Set<HeroId>();
  const claimed = new Set<P>();
  {
    const COMMIT_EDGE = AI_TUNE.commitEdge;
    let bestScore = -Infinity;
    let bestPicks: { h: HeroState; p: P }[] = [];
    const rec = (i: number, taken: Set<HeroId>, score: number, picks: { h: HeroState; p: P }[]) => {
      if (i === plots.length) {
        if (score > bestScore) { bestScore = score; bestPicks = picks; }
        return;
      }
      rec(i + 1, taken, score, picks);
      const p = plots[i];
      for (const h of activeHeroes) {
        if (taken.has(h.id) || h.favor < p.cost) continue;
        const d = distTo(h, p.loc);
        if (!Number.isFinite(d)) continue;
        const key = h.aiPlan?.key;
        const edge = key && key === (p.loc ?? SLOTS_KEY) && h.location !== key ? COMMIT_EDGE : 0;
        // Danger is discounted by the walk: a plot reached three turns late has advanced three more times.
        rec(i + 1, new Set([...taken, h.id]), score + (p.danger * 1000) / (1 + d / 8) - d + edge, [...picks, { h, p }]);
      }
    };
    rec(0, new Set(), 0, []);
    for (const { h, p } of bestPicks) { assign.set(h.id, p.loc); used.add(h.id); claimed.add(p); }
  }
  if (assign.has(hero.id)) return targetSetFor(assign.get(hero.id)!);

  // 2. Converge to pool: for EACH plot no one can solo-afford but the party's
  //    combined favor could cover, send its two nearest heroes to meet. Check
  //    every such plot (not just the single most-dangerous one) before giving
  //    up — a hero irrelevant to the top pooling target may still be one of
  //    the two nearest heroes to a lesser one, and bailing out on the first
  //    miss was silently abandoning those plots to advance uncontested.
  const eligible = activeHeroes.filter((h) => !used.has(h.id) && !corruptionBlocksSocial(cat, h) && h.favor > 0);
  for (const p of plots) {
    if (claimed.has(p) || activeHeroes.some((h) => !used.has(h.id) && h.favor >= p.cost)) continue; // covered, or an unassigned hero can solo it
    // The smallest meeting whose favor adds up to the cost (the pair or trio that
    // reaches it soonest) — not simply the two nearest, who may hold too little.
    let team: HeroState[] | null = null;
    let teamD = Infinity;
    const n = eligible.length;
    for (let mask = 1; mask < (1 << n); mask++) {
      const sub = eligible.filter((_, i) => mask & (1 << i));
      if (sub.length < 2 || sub.length > 3) continue;
      if (sub.reduce((t, h) => t + h.favor, 0) < p.cost) continue;
      const d = sub.reduce((t, h) => t + distTo(h, p.loc), 0) + sub.length * 0.5;
      if (d < teamD) { teamD = d; team = sub; }
    }
    if (team && Number.isFinite(teamD) && team.some((h) => h.id === hero.id)) return targetSetFor(p.loc);
  }
  // 3. Spare hero with favor in hand: favor has no use beyond breaking plots (and
  //    is easy to lose), so rather than wandering off to farm more, head for the
  //    nearest affordable plot — preferring one no other hero is already covering.
  const covered = new Set<LocationId | null>(assign.values());
  let spare: { p: P; d: number; free: boolean } | null = null;
  for (const p of plots) {
    if (hero.favor < p.cost) continue;
    const d = distTo(hero, p.loc);
    if (!Number.isFinite(d)) continue;
    const free = !covered.has(p.loc);
    if (!spare || (free && !spare.free) || (free === spare.free && d < spare.d)) spare = { p, d, free };
  }
  if (spare) return targetSetFor(spare.p.loc);
  return null;
}

/** Breaking Sauron's plots is THE hero win path: if his colored markers fill he
 *  wins, and if the heroes never counter plots they almost never win. This plans
 *  the best plot-breaking action for the hero:
 *   - counter a plot now if standing on it (or on a plot slot for off-board
 *     plots) AND it is affordable;
 *   - otherwise take the legal step that moves closest to the most dangerous
 *     affordable plot's location.
 *  Danger is ranked by proximity to the two loss conditions — a single marker at
 *  the Finale, or all three at the Shadow Falls (see plotDanger). Returns null
 *  when no plot is affordable/reachable. */
function planPlotCounter(s: GameState, cat: Catalog, hero: HeroState): HeroAction | null {
  const active = worthyPlots(s, cat);
  if (!active.length) return null;
  const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
  // Standing on a counterable plot is the highest-value action: counter it now if
  // affordable, otherwise pull the favor shortfall from a co-located ally (heroes
  // freely trade favor, rulebook p.24) — the "break a plot with pooled favour at
  // the last moment" tactic. This must precede the affordability filter below so
  // it still fires when no single hero can solo-afford the break.
  {
    const here = targetablePlot(s, cat, hero.id);
    if (here && plotWorthy(s, cat, here)) {
      const hp = cat.plots.find((p) => p.id === here.eventId);
      const cost = hp?.favorToCounter ?? 2;
      if (hero.favor >= cost) return { kind: 'counter-plot' };
      const pool = planFavorPool(s, cat, hero, cost);
      if (pool) return pool;
    }
  }
  // Multi-hero coordination: split plot coverage across the party / converge a
  // feeder on an urgent pooled break (see coordinatedPlotTarget). Replaces the
  // independent per-hero targeting below so heroes don't all chase one plot.
  if (s.heroes.filter((h) => h.status === 'active').length > 1) {
    const target = coordinatedPlotTarget(s, cat, hero, st);
    if (target) {
      const step = legalStepToward(s, cat, hero, target);
      if (step) return { kind: 'move', to: step, plan: planOf(target) };
    }
    return null; // no productive plot step this turn — the caller banks favor
  }
  const plotSlots = new Set<LocationId>(
    Object.values(cat.locations).filter((l) => l.plotSlot).map((l) => l.id),
  );
  type Cand = { loc: LocationId | null; cost: number; urgency: number };
  const cands: Cand[] = [];
  for (const e of active) {
    const plot = cat.plots.find((p) => p.id === e.eventId);
    if (!plot) continue;
    const cost = plot.favorToCounter ?? 2;
    if (hero.favor < cost) continue; // unaffordable — earn favor first (handled by caller)
    const marker = (plot.marker ?? 'red') as 'yellow' | 'red' | 'black';
    const advance = plot.advance ?? 1;
    const loc = (e.location ?? null) as LocationId | null;
    // Path exposure: the weighted cost (peril + monster/bluff nodes) to reach the
    // plot from where the hero stands — 0 if already on it. Deducted so that, all
    // else near-equal, the hero breaks the plot he can reach with the least risk.
    const field = weightedDistField(s, cat, loc ? new Set<LocationId>([loc]) : plotSlots, hero);
    const exposure = field.get(hero.location) ?? 0;
    // danger dominates; path exposure steers among comparable plots; favor cost is
    // a mild tiebreak (prefer cheaper breaks).
    cands.push({ loc, cost, urgency: plotDanger(st, marker, advance) * 100 - EXPOSURE_W * exposure - cost });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.urgency - a.urgency);
  // (on-plot counter / favour-pooling is handled at the top of this function.)
  // step toward the most dangerous candidate's location
  const best = cands[0];
  const targets = best.loc ? new Set<LocationId>([best.loc]) : plotSlots;
  const step = legalStepToward(s, cat, hero, targets);
  return step ? { kind: 'move', to: step, plan: planOf(targets) } : null;
}

const SLOTS_KEY = '#slots';
function planOf(targets: Set<LocationId>): { key: string; targets: string[] } {
  return { key: targets.size === 1 ? [...targets][0] : SLOTS_KEY, targets: [...targets] };
}

/** The destination this hero already set out for, while it is still worth reaching:
 *  the plot is still in play and he has not arrived. */
function heldTargets(s: GameState, cat: Catalog, hero: HeroState): Set<LocationId> | null {
  const p = hero.aiPlan;
  if (!p) return null;
  if (!worthyPlots(s, cat).some((e) => (e.location ?? SLOTS_KEY) === p.key)) return null;
  if (p.key !== SLOTS_KEY && hero.location === p.key) return null;
  return new Set(p.targets);
}

/** Dry-run of the trip toward `targets` with the cards actually in hand: each hop
 *  spends a matching-terrain card if one is left, else the path's any-card cost.
 *  Returns the cards the trip will burn and how many foes stand on the way, so the
 *  go / recover-first decision is made once, up front, on the true arrival state. */
function projectTrip(s: GameState, cat: Catalog, hero: HeroState, targets: Set<LocationId>, routes?: Map<LocationId, CardRoute>): { cards: number; foes: number; loss: number } {
  routes ??= cardRoutes(s, cat, hero);
  let pick: CardRoute | null = null;
  for (const t of targets) {
    const r = routes.get(t);
    if (r && (!pick || r.cost + r.mob < pick.cost + pick.mob)) pick = r;
  }
  if (!pick) return { cards: targets.has(hero.location) ? 0 : 99, foes: 0, loss: 0 };
  let foes = 0, loss = 0;
  for (const loc of pick.path) {
    const l = foeLoss(s, cat, hero, loc);
    if (l > 0) { foes++; loss += l; }
  }
  return { cards: pick.cards + pick.mob / Math.max(0.01, AI_TUNE.mobilityW), foes, loss };
}
/** Consulting a Character present at the hero's location yields +2 favor (Eleanor
 *  +1 more) — the heroes' richest, most reliable favor source and the classic
 *  "ask the characters for favours" tactic experienced players lean on. Worth an
 *  action whenever there is a plot race to fund AND favor is the actual
 *  bottleneck (the hero cannot yet afford the cheapest active plot's counter).
 *  Skips a Character whose consult would self-corrupt (an active corruption plot
 *  taints them) and Isolated heroes (who may not consult). */
function planConsult(s: GameState, cat: Catalog, hero: HeroState): HeroAction | null {
  const active = worthyPlots(s, cat);
  if (!active.length) return null; // no plot race → no favor need
  if (corruptionBlocksSocial(cat, hero)) return null; // Isolated: cannot consult
  const cheapest = Math.min(
    ...active.map((e) => cat.plots.find((p) => p.id === e.eventId)?.favorToCounter ?? 2),
  );
  if (hero.favor >= cheapest) return null; // already able to break a plot — don't burn the token
  for (const c of charactersHere(s, hero.id)) {
    if (consultWouldCorrupt(s, c)) continue;
    // With a plot worth breaking and not enough favor, favor is the point of the consult.
    return { kind: 'consult', character: c, choice: 'favor' };
  }
  return null;
}

/** A tainted consult costs 1 Corruption, still worth it when its 2 favor lets the hero
 *  break a plot he otherwise cannot afford and that plot is far along its marker track. */
function taintedConsultBreaksPlot(s: GameState, cat: Catalog, hero: HeroState): boolean {
  if (hero.corruption >= 3) return false;
  const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
  return worthyPlots(s, cat).some((e) => {
    const plot = cat.plots.find((p) => p.id === e.eventId);
    if (!plot) return false;
    const cost = plot.favorToCounter ?? 2;
    const marker = (plot.marker ?? 'red') as 'yellow' | 'red' | 'black';
    return hero.favor < cost && hero.favor + 2 >= cost && (st[marker] ?? 0) >= STAGE_III - 4;
  });
}

function planAlwaysConsult(s: GameState, cat: Catalog, hero: HeroState, rng: Rng): HeroAction | null {
  if (corruptionBlocksSocial(cat, hero)) return null;
  const chars = charactersHere(s, hero.id);
  for (const c of chars) {
    if (consultWouldCorrupt(s, c)) continue;
    return { kind: 'consult', character: c, choice: pickConsultChoice(s, cat, hero, c, rng) };
  }
  const tainted = chars.find((c) => consultWouldCorrupt(s, c));
  if (tainted && taintedConsultBreaksPlot(s, cat, hero)) return { kind: 'consult', character: tainted, choice: 'favor' };
  return null;
}

/** True when Sauron has an active plot the heroes ought to break but this hero
 *  can't yet afford — a cue to go earn favor (explore) rather than idle. */
function urgentUnaffordablePlot(s: GameState, cat: Catalog, hero: HeroState): boolean {
  const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
  for (const e of worthyPlots(s, cat)) {
    const plot = cat.plots.find((p) => p.id === e.eventId);
    if (!plot) continue;
    const cost = plot.favorToCounter ?? 2;
    if (hero.favor >= cost) continue;
    const marker = (plot.marker ?? 'red') as 'yellow' | 'red' | 'black';
    if ((st[marker] ?? 0) >= STAGE_III - 4) return true;
  }
  return false;
}

/** Resting (and being defeated) advances Sauron's most-behind marker one space —
 *  which is exactly how the "all three markers reach the Shadow Falls" loss
 *  completes. Once his laggard is climbing into the Falls, every rest hands him
 *  progress on that threat, so the heroes should rest only when truly desperate. */
function restAdvancesThreatB(s: GameState): boolean {
  const st = s.story.sauron ?? { yellow: 0, red: 0, black: 0 };
  return Math.min(st.yellow, st.red, st.black) >= SHADOW_FALLS - 3;
}

/** Hop distance from every location to the nearest of `targets` (plain BFS). */
function hopField(cat: Catalog, targets: Iterable<LocationId>): Map<LocationId, number> {
  const dist = new Map<LocationId, number>();
  let frontier: LocationId[] = [];
  for (const t of targets) { dist.set(t, 0); frontier.push(t); }
  while (frontier.length) {
    const next: LocationId[] = [];
    for (const id of frontier) {
      for (const e of neighbors(cat, id)) {
        const nb = otherEnd(e, id);
        if (!dist.has(nb)) { dist.set(nb, dist.get(id)! + 1); next.push(nb); }
      }
    }
    frontier = next;
  }
  return dist;
}

const centralityCache = new WeakMap<Catalog, { id: LocationId; score: number }[]>();
/** Havens ranked by how close they sit to the places a plot may be laid (every plot
 *  slot): the staging posts from which a hero can answer any plot soonest. */
function rankedPosts(cat: Catalog): { id: LocationId; score: number }[] {
  let r = centralityCache.get(cat);
  if (r) return r;
  const slots = Object.values(cat.locations).filter((l) => l.plotSlot).map((l) => l.id);
  const havens = Object.values(cat.locations).filter((l) => l.kind === 'haven').map((l) => l.id);
  r = havens.map((h) => {
    const f = hopField(cat, [h]);
    return { id: h, score: slots.reduce((n, sl) => n + (f.get(sl) ?? 9), 0) / Math.max(1, slots.length) };
  }).sort((a, b) => a.score - b.score);
  centralityCache.set(cat, r);
  return r;
}

/** How well the hero's own cards can pay for moving around `loc` (two hops out): the share
 *  of his card pool matching the terrain of the paths there. Beravor's even deck fits
 *  anywhere; a hero heavy in one terrain fits that region; a Horse or Boat lifts the
 *  mismatches. This is his "zone of influence": where he can keep moving cheaply. */
function zoneFit(cat: Catalog, hero: HeroState, loc: LocationId): number {
  const mix = new Map<Terrain, number>();
  let n = 0;
  for (const cid of [...hero.hand, ...hero.deck, ...hero.discard, ...hero.damagePool]) {
    const t = cat.combatCards[cid]?.terrain;
    if (t) { mix.set(t, (mix.get(t) ?? 0) + 1); n++; }
  }
  if (!n) return 0.5;
  const horse = hasItem(hero, 'item-horse', 'Horse');
  const boat = hasItem(hero, 'item-boat', 'Boat');
  const near = new Set<LocationId>([loc]);
  for (const e of neighbors(cat, loc)) {
    const a = otherEnd(e, loc);
    near.add(a);
    for (const e2 of neighbors(cat, a)) near.add(otherEnd(e2, a));
  }
  let sum = 0, cnt = 0;
  const seen = new Set<object>();
  for (const l of near) for (const e of neighbors(cat, l)) {
    if (seen.has(e)) continue;
    seen.add(e);
    const share = Math.min(1, ((mix.get(e.terrain) ?? 0) / n) * 3);
    const floor = e.water ? (boat ? 1 : 0) : horse ? 0.6 : 0;
    sum += Math.max(share, floor); cnt++;
  }
  return cnt ? sum / cnt : 0.5;
}
/** The Haven this hero should stage at while no plot calls him: a central Haven, with
 *  the party spread across different ones so they cover different plots. Pure function
 *  of shared state, so every hero derives the same assignment. */
function postFor(s: GameState, cat: Catalog, hero: HeroState): LocationId {
  const posts = rankedPosts(cat).slice(0, 5).map((p) => p.id);
  const taken = new Set<LocationId>();
  const heroes = s.heroes.filter((h) => h.status === 'active').slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  const dist = new Map(heroes.map((h) => [h.id, hopField(cat, [h.location])]));
  const pairs: { h: HeroId; p: LocationId; d: number }[] = [];
  for (const h of heroes) for (const p of posts) pairs.push({ h: h.id, p, d: (dist.get(h.id)!.get(p) ?? 99) - AI_TUNE.zoneW * zoneFit(cat, h, p) });
  pairs.sort((a, b) => a.d - b.d);
  const assigned = new Map<HeroId, LocationId>();
  for (const pr of pairs) {
    if (assigned.has(pr.h) || taken.has(pr.p)) continue;
    assigned.set(pr.h, pr.p); taken.add(pr.p);
  }
  return assigned.get(hero.id) ?? posts[0];
}

/** Keep only the goals worth the detour: close to the hero's post (so favor is gathered
 *  on the way, not across the map), unless they are right next to him. */
function nearPost(s: GameState, cat: Catalog, hero: HeroState, goals: Set<LocationId>, radius: number): Set<LocationId> {
  const post = hopField(cat, [postFor(s, cat, hero)]);
  const here = hopField(cat, [hero.location]);
  return new Set([...goals].filter((g) => (post.get(g) ?? 99) <= radius || (here.get(g) ?? 99) <= 1));
}

/** Goals the hero can reach for few enough cards to be worth it. Cards are the heroes'
 *  only resource: a 1-favor token that costs a dozen cards to fetch (and as many to
 *  walk back) is a net loss, so favor/quest detours are priced by the cards the trip
 *  would actually burn, not by hops from a distant post. */
function cheapGoals(s: GameState, cat: Catalog, hero: HeroState, goals: Set<LocationId>, maxCards: number): Set<LocationId> {
  const out = new Set<LocationId>();
  // A swollen hand is cards doing nothing (and a Storms-of-Mordor target): the surplus is free to spend.
  const limit = Math.max(maxCards, hero.hand.length - AI_TUNE.surplus);
  const routes = cardRoutes(s, cat, hero);
  // Where the hero is useful: his post and the plots worth breaking. A goal that drags him
  // away from both has to be worth the extra walk back.
  const anchors = [postFor(s, cat, hero), ...worthyPlots(s, cat).map((e) => e.location as LocationId | undefined).filter((l): l is LocationId => !!l)];
  const anchorField = hopField(cat, anchors);
  const here = anchorField.get(hero.location) ?? 0;
  for (const g of goals) {
    const t = projectTrip(s, cat, hero, new Set([g]), routes);
    const drift = Math.max(0, (anchorField.get(g) ?? 0) - here);
    const value = (s.map.favorAt?.[g] ?? 0) + ((s.map.charactersAt?.[g]?.length ?? 0) > 0 ? 2 : 0);
    const budget = limit + AI_TUNE.valueW * Math.max(0, value - 1);
    if (t.cards + AI_TUNE.driftW * drift <= budget && t.loss <= AI_TUNE.tripLossMax) out.add(g);
  }
  return out;
}
/** Favor is the currency that breaks plots, and plots are the win path, so the
 *  heroes must bank favor. Favor tokens sit on the board (every Haven starts with
 *  one; event cards add more). This retrieves the token underfoot, or — when
 *  Sauron has plots to break — steps (on a peril/monster-weighted route) toward
 *  the nearest favor token. Returns null when there is nothing to gain. */
function planEarnFavor(s: GameState, cat: Catalog, hero: HeroState): HeroAction | null {
  if (favorHere(s, hero.id) > 0) return { kind: 'retrieve-favor' };
  const active = worthyPlots(s, cat);
  if (!active.length) return null; // no plots worth breaking => no urgency
  const tokenLocs = Object.entries(s.map.favorAt ?? {})
    .filter(([, n]) => (n ?? 0) > 0).map(([l]) => l as LocationId);
  // A Character to consult is worth +2 favor, as good as a token or two.
  if (!corruptionBlocksSocial(cat, hero)) {
    for (const [l, cs] of Object.entries(s.map.charactersAt ?? {})) {
      if (cs.some((c) => !consultWouldCorrupt(s, c))) tokenLocs.push(l as LocationId);
    }
  }
  const targets = cheapGoals(s, cat, hero, hero.hand.length > IDLE_HAND_MAX ? new Set(tokenLocs) : nearPost(s, cat, hero, new Set(tokenLocs), 6), AI_TUNE.favorCards);
  targets.delete(hero.location);
  if (!targets.size) return null;
  const step = legalStepToward(s, cat, hero, targets);
  return step ? { kind: 'move', to: step } : null;
}

/** Proactive play while no plot demands a response (e.g. the first turns): work
 *  the hero's Starting/Advanced quest, bank favor tokens, consult Characters for
 *  favor, and otherwise stage toward the locations plots are fixed on, instead of
 *  shuttling between havens. Returns null when there is nothing productive. */
function planPrepare(s: GameState, cat: Catalog, hero: HeroState, rng: Rng): HeroAction | null {
  const inHaven = canUseHaven(s, cat, hero);
  if (inHaven && !hero.hasMovedThisTurn && !hero.restedThisTurn && (hero.corruption > 1 || hero.damagePool.length > 1)) return null;
  const social = !corruptionBlocksSocial(cat, hero);
  if (social && hero.favor < 5) {
    for (const c of charactersHere(s, hero.id)) {
      if (!consultWouldCorrupt(s, c)) return { kind: 'consult', character: c, choice: pickConsultChoice(s, cat, hero, c, rng) };
    }
  }
  // The opening turns, before any plot worth breaking is on the board, belong to the
  // hero's Starting/Advanced quest (training, favor, items — what makes him stronger
  // for the plots and the Finale). Once plots arrive, favor and plots come first.
  const questLocs = Object.entries(s.map.questAt ?? {})
    .filter(([, ids]) => ids.includes(hero.id)).map(([l]) => l as LocationId);
  const healthy = hero.life > LOW_LIFE + 4;
  const questGoals = new Set(questLocs);
  questGoals.delete(hero.location);
  const questStep = (cap: number): HeroAction | null => {
    if (!healthy) return null;
    if (questLocs.includes(hero.location) && canExplore(s, cat, hero.id)) return { kind: 'explore' };
    const goals = questGoals.size ? cheapGoals(s, cat, hero, questGoals, cap) : questGoals;
    const to = goals.size ? legalStepToward(s, cat, hero, goals) : null;
    return to ? { kind: 'move', to } : null;
  };
  const opening = worthyPlots(s, cat).length === 0;
  if (opening) {
    const q = questStep(AI_TUNE.openingCards);
    if (q) return q;
  }
  // Favor first (tokens, Characters): it is what breaks plots. Quests are only about
  // getting stronger — and often a fight — so they come after the favor trail runs dry.
  const goals = new Set<LocationId>();
  for (const [l, n] of Object.entries(s.map.favorAt ?? {})) if ((n ?? 0) > 0) goals.add(l as LocationId);
  if (social && hero.favor < 5) {
    for (const [l, cs] of Object.entries(s.map.charactersAt ?? {})) {
      if (cs.some((c) => !consultWouldCorrupt(s, c))) goals.add(l as LocationId);
    }
  }
  goals.delete(hero.location);
  const near = cheapGoals(s, cat, hero, hero.hand.length > IDLE_HAND_MAX ? goals : nearPost(s, cat, hero, goals, 4), AI_TUNE.favorCards);
  const toGoal = near.size ? legalStepToward(s, cat, hero, near) : null;
  if (toGoal) return { kind: 'move', to: toGoal };
  const q = questStep(AI_TUNE.questCards);
  if (q) return q;
  // Nothing to collect: stage at this hero's post, ready to answer wherever a plot lands.
  const post = postFor(s, cat, hero);
  const toZone = post !== hero.location ? legalStepToward(s, cat, hero, new Set([post])) : null;
  return toZone ? { kind: 'move', to: toZone } : null;
}

// ---- strategies --------------------------------------------------------
/** Pure random walk: legal but unguided — the noise-floor baseline. */
export const randomWalk: HeroStrategy = {
  name: 'random-walk',
  combatOption: (_s, _cat, opts, rng) => pick(rng, opts).id,
  encounterOption: (_s, opts, rng) => {
    const enabled = opts.map((o, i) => ({ o, i })).filter((x) => x.o.enabled);
    return enabled.length ? pick(rng, enabled).i : 0;
  },
  heroAction: (s, cat, heroId, rng) => {
    const hero = s.heroes.find((h) => h.id === heroId)!;
    const acts: HeroAction[] = [];
    const foes = engageableMonsters(s, heroId);
    for (const m of foes) acts.push({ kind: 'engage', monsterId: m });
    if (canExplore(s, cat, heroId)) acts.push({ kind: 'explore' });
    for (const mv of aiMoves(cat, hero)) acts.push({ kind: 'move', to: mv.to });
    if (cat.locations[hero.location].kind === 'haven' && !hero.restedThisTurn && !hero.hasMovedThisTurn) acts.push({ kind: 'rest' });
    acts.push({ kind: 'end' });
    return pick(rng, acts);
  },
};

/** Heuristic play: fight monsters that block the way, explore for rewards, push
 *  toward havens (favor/allies, plot-breaking), and rest when corruption bites. */
export const heuristic: HeroStrategy = {
  name: 'heuristic',
  combatOption: (_s, _cat, opts) => opts[0].id, // engine orders best-first
  encounterOption: (_s, opts) => firstEnabled(opts),
  heroAction: (s, cat, heroId) => {
    const hero = s.heroes.find((h) => h.id === heroId)!;
    const foes = engageableMonsters(s, heroId);
    if (foes.length) return { kind: 'engage', monsterId: foes[0] };
    // breaking plots is the win path: counter one here, or step toward it
    const plot = planPlotCounter(s, cat, hero);
    if (plot) return plot;
    // can't break a plot yet — bank favor (retrieve tokens / step toward one)
    const earn = planEarnFavor(s, cat, hero);
    if (earn) return earn;
    // an urgent plot we can't afford yet → go earn favor by exploring
    if (urgentUnaffordablePlot(s, cat, hero) && canExplore(s, cat, heroId)) return { kind: 'explore' };
    // rest if badly corrupted or hurt while sitting in a haven — but resting
    // advances Sauron's laggard marker, so demand a higher bar once that would
    // feed the "all three at the Falls" loss.
    const corrBar = restAdvancesThreatB(s) ? 3 : 1;
    const hurtBar = restAdvancesThreatB(s) ? 4 : 2;
    if (!hero.restedThisTurn && !hero.hasMovedThisTurn && cat.locations[hero.location].kind === 'haven' && (hero.corruption > corrBar || hero.damagePool.length > hurtBar)) {
      return { kind: 'rest' };
    }
    // Travel as far as the hand allows BEFORE taking the terminal Encounter step
    // (Explore): the Travel step repeats until out of cards (rulebook p.22).
    const moves = aiMoves(cat, hero);
    if (moves.length) {
      // hunt nearby monsters first, else head for the nearest haven
      const monsterLocs = new Set<LocationId>(
        Object.entries(s.map.monstersAt).filter(([, m]) => m.length).map(([l]) => l),
      );
      const goal = monsterLocs.size
        ? bfsFirstStep(cat, hero.location, monsterLocs)
        : bfsFirstStep(cat, hero.location, nearestHavens(cat, s));
      const target = moves.find((m) => m.to === goal) ?? moves[0];
      return { kind: 'move', to: target.to };
    }
    // Out of moves: take the Encounter step (ends the turn) or end.
    if (canExplore(s, cat, heroId)) return { kind: 'explore' };
    if (!hero.restedThisTurn && !hero.hasMovedThisTurn && cat.locations[hero.location].kind === 'haven') return { kind: 'rest' };
    return { kind: 'end' };
  },
};

/** Cautious play: like heuristic but avoids stepping into influenced (perilous)
 *  nodes when a safer legal move exists, and rests more readily. */
export const cautious: HeroStrategy = {
  name: 'cautious',
  combatOption: (_s, _cat, opts) => opts[0].id,
  encounterOption: (_s, opts) => firstEnabled(opts),
  heroAction: (s, cat, heroId, rng) => {
    const base = heuristic.heroAction(s, cat, heroId, rng);
    if (base.kind !== 'move') return base;
    const hero = s.heroes.find((h) => h.id === heroId)!;
    if (cat.locations[hero.location].kind === 'haven' && !hero.restedThisTurn && !hero.hasMovedThisTurn && !restAdvancesThreatB(s) && (hero.corruption > 0 || hero.damagePool.length > 0)) {
      return { kind: 'rest' };
    }
    const influenced = (loc: LocationId) => (s.sauron.locationInfluence?.[loc] ?? 0) > 0;
    if (influenced(base.to)) {
      const safe = aiMoves(cat, hero).filter((m) => !influenced(m.to));
      if (safe.length) return { kind: 'move', to: safe[0].to };
    }
    return base;
  },
};

export const STRATEGIES: Record<string, HeroStrategy> = {
  'random-walk': randomWalk, heuristic, cautious,
};

/** Whether stepping onto `loc` means a fight: a minion, monster token or
 *  unrevealed rumor (indistinguishable from a monster to the hero) sits there. */
function fightAhead(s: GameState, _hero: HeroState, loc: LocationId): boolean {
  const known = (s.map.revealedMonstersAt ?? []).includes(loc);
  return (s.map.monstersAt[loc]?.length ?? 0) > 0
    || (s.map.minionsAt?.[loc]?.length ?? 0) > 0
    || ((s.map.rumorsAt?.[loc] ?? 0) > 0 && !known);
}

/** Argalad's Scout with several adjacent locations: look where the hero is headed (the
 *  first hop of his planned route that holds tokens), else at the biggest pile. */
function surveyOption(s: GameState, cat: Catalog, opts: { id: string }[]): string {
  const seat = s.pendingChoice?.seat;
  const hero = typeof seat === 'number' ? s.heroes[seat] : undefined;
  const locOf = (id: string) => id.slice('survey:'.length);
  if (hero) {
    const plan = planPlotCounter(s, cat, hero);
    const targets = plan && plan.kind === 'move' ? new Set<LocationId>(plan.plan?.targets ?? []) : null;
    if (targets && targets.size) {
      const routes = cardRoutes(s, cat, hero);
      let best: CardRoute | null = null;
      for (const t of targets) { const r = routes.get(t); if (r && (!best || r.cost < best.cost)) best = r; }
      const hit = best?.path.map((p) => opts.find((o) => locOf(o.id) === p)).find(Boolean);
      if (hit) return hit.id;
    }
  }
  const size = (id: string) => (s.map.monstersAt[locOf(id)]?.length ?? 0) + (s.map.rumorsAt?.[locOf(id)] ?? 0);
  return [...opts].sort((a, b) => size(b.id) - size(a.id))[0].id;
}

/** The option an AI hero takes for the pending choice. */
export function aiChoice(s: GameState, cat: Catalog, strat: HeroStrategy, rng: () => number): string {
  const pc = s.pendingChoice!;
  if (pc.kind === 'survey' && pc.options.length) return surveyOption(s, cat, pc.options);
  return strat.combatOption(s, cat, pc.options, rng);
}

/** Mission-aware play: reads the scenario's hero win condition and biases the
 *  heuristic toward it. For a corruption-cap mission (e.g. Noble Blood) it
 *  avoids needless combat and cleanses aggressively; for monster/minion-cap
 *  missions it hunts; otherwise it seeks favor by exploring. This is the hook
 *  the simulations pointed at — the "best" line depends on the mission. */
export const missionAware: HeroStrategy = {
  name: 'mission-aware',
  combatOption: (s, cat, opts, rng) => solveCombatOption(s, cat, opts, rng),
  encounterOption: (_s, opts) => firstEnabled(opts),
  heroAction: (s, cat, heroId, rng) => {
    const kind = cat.heroMissions[s.secretHeroMission ?? cat.scenario.heroMission]?.condition?.kind ?? '';
    const hero = s.heroes.find((h) => h.id === heroId)!;
    const inHaven = canUseHaven(s, cat, hero);
    // Argalad's Scout (free, once/turn): scout the face-down tokens in an
    // adjacent location to tell a real monster from a false rumor. Knowing a token
    // is blank lets him route THROUGH the bluff instead of around it. Always worth
    // it when adjacent tokens are unrevealed — it costs no action.
    if (canSurvey(s, cat, heroId)) return { kind: 'survey' };
    // breaking plots is the win path — pursue it before mission-specific play
    const plot0 = planPlotCounter(s, cat, hero);
    if (plot0 && (plot0.kind === 'counter-plot' || plot0.kind === 'trade-favor')) return plot0;
    // A Character at the hero's location is always worth consulting (2 favor or a one-shot
    // ability); the only reasons to pass are an Isolated hero or a Character whose consult would corrupt him.
    const consultNow = planAlwaysConsult(s, cat, hero, rng);
    if (consultNow) return consultNow;
    // Commitment: a hero already under way keeps his destination (and the route he
    // sized up when he left) until the plot is gone or he arrives. The go / recover-
    // first call is made ONCE, before departing, on the cards the trip will burn —
    // never re-made mid-trip just because the trip itself spent cards.
    const held = plot0 && plot0.kind === 'move' && plot0.plan?.key === hero.aiPlan?.key ? heldTargets(s, cat, hero) : null;
    let plot: HeroAction | null = plot0;
    let reserve = 0;
    if (held) {
      const st0 = legalStepToward(s, cat, hero, held);
      if (st0) plot = { kind: 'move', to: st0, plan: hero.aiPlan };
    } else if (plot0 && plot0.kind === 'move' && plot0.plan) {
      const trip = projectTrip(s, cat, hero, new Set(plot0.plan.targets));
      reserve = Math.min(8, Math.round(trip.loss));
      // A trip whose fights alone would exhaust the life pool is not a plan, however
      // valuable the plot: pick it up again once recovered.
      if (trip.loss >= hero.life && hero.life > 0) plot = null;
    }
    // Arrived at a Haven this turn: stop there. Cards in hand are the heroes' only
    // resource, and a haven is safe (no Shadow cards, better location cards, rest/heal).
    // Don't keep marching (spending more cards) unless Sauron is near a win.
    if (plot && plot.kind === 'move' && inHaven && hero.hasMovedThisTurn && !hero.restedThisTurn && !sauronThreatUrgent(s)) {
      return { kind: 'end' };
    }
    // A hero running on empty (travel and encounters drain the life pool) cannot march
    // or survive the Encounter step: recover before anything else.
    const recover = held ? null : planRecover(s, cat, hero, reserve);
    if (recover) return recover;
    // Fighting is never a goal: it is only the toll on the road to a plot. A hurt hero
    // does not pay it — he recovers first (rest anywhere for wear, in a Haven for real
    // damage) and, if he cannot, simply stops here rather than walking into the fight.
    // Thalin the dwarf keeps fighting on even without killing his foe, so he tolerates more.
    if (!held && plot && plot.kind === 'move' && fightAhead(s, hero, plot.to)) {
      const loss = Math.round(foeLoss(s, cat, hero, plot.to));
      if (hero.life - loss <= LOW_LIFE - 2 || hero.life <= (hero.id === 'thalin' ? LOW_LIFE - 2 : LOW_LIFE)) {
        const heal = planRecover(s, cat, hero, loss);
        if (heal) return heal;
        if (hero.hasMovedThisTurn && !sauronThreatUrgent(s)) return { kind: 'end' };
      }
    }
    // Fund the plot race: consulting a co-located Character for favor (the classic
    // "ask the characters for favours" tactic) is the heroes' best favor source —
    // do it before marching when favor is the bottleneck.
    const consult = planConsult(s, cat, hero);
    if (consult) return consult;
    if (plot) return plot;
    const earn = planEarnFavor(s, cat, hero);
    if (earn) return earn;
    const prep = planPrepare(s, cat, hero, rng);
    if (prep) return prep;
    // Card-conserving haven-hopping (user tactic): with nothing productive to
    // chase, and already hopped to a haven this turn, bank the remaining cards
    // and END here (hand is additive/no discard; havens are safe from shadow and
    // peril) rather than burning cards to stop exposed in the open — unless
    // Sauron is near a win (then tempo beats card economy).
    if (inHaven && hero.hasMovedThisTurn && hero.corruption === 0 && hero.damagePool.length === 0
        && !sauronThreatUrgent(s) && !hero.restedThisTurn) {
      return { kind: 'end' };
    }

    if (kind === 'heroCorruptionAtMost') {
      // purity race: cleanse in havens, shun avoidable danger, don't pick fights.
      // Resting feeds Sauron's laggard, so near the Falls only rest when it matters.
      const restBar = restAdvancesThreatB(s) ? 1 : 0;
      if (inHaven && !hero.hasMovedThisTurn && (hero.corruption > restBar || hero.damagePool.length > restBar)) return { kind: 'rest' };
      // Head for a haven to cleanse, weaving around peril/monsters (peril-aware
      // routing) rather than marching straight through the influenced corridor.
      const havenStep = legalStepToward(s, cat, hero, nearestHavens(cat, s));
      if (havenStep) return { kind: 'move', to: havenStep };
      const influenced = (loc: LocationId) => (s.sauron.locationInfluence?.[loc] ?? 0) > 0;
      const moves = aiMoves(cat, hero);
      const safe = moves.filter((m) => !influenced(m.to) && !fightAhead(s, hero, m.to));
      const pool = (hero.corruption > 0 ? safe : moves.filter((m) => !fightAhead(s, hero, m.to)));
      const target = pool[0];
      if (target) return { kind: 'move', to: target.to };
      return inHaven && !hero.hasMovedThisTurn ? { kind: 'rest' } : { kind: 'end' };
    }
    if (kind === 'monstersAtMost' || kind === 'minionsAtMost') {
      // The secret mission is the second priority: hunt only a healthy hero's neighbours,
      // and only while no plot worth breaking is pulling him elsewhere (we are past `plot`).
      const foes = engageableMonsters(s, heroId);
      if (foes.length && hero.life > LOW_LIFE) return { kind: 'engage', monsterId: foes[0] };
    }
    if ((kind === 'heroFavorAtLeast' || kind === 'allQuestsComplete') && hero.life > LOW_LIFE
        && canExplore(s, cat, heroId) && !fightAhead(s, hero, hero.location)) {
      return { kind: 'explore' }; // favor/quests come from encounters
    }
    return idlePlay(s, cat, hero);
  },
};

/** Softener coordination: when a plot sits under a minion and a teammate can afford
 *  to break it, ANOTHER hero walks in first and fights all-out (damage over survival),
 *  expecting to fall — the minion keeps the damage, so the breaker faces a wounded
 *  foe. Deterministic from shared state, so every hero derives the same roles. */
function softenPlan(s: GameState, cat: Catalog): { loc: LocationId; breaker: HeroId; softener: HeroId } | null {
  if (!AI_TUNE.soften) return null;
  const heroes = s.heroes.filter((h) => h.status === 'active').slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  if (heroes.length < 2) return null;
  for (const e of worthyPlots(s, cat)) {
    const loc = e.location as LocationId | undefined;
    const ids = loc ? (s.map.minionsAt?.[loc] ?? []) : [];
    if (!loc || !ids.length) continue;
    const health = ids.reduce((t, id) => t + (s.map.minionHealth?.[id] ?? cat.minions[id]?.health ?? 0), 0);
    if (health <= 2) continue; // already worn down: the breaker can finish it
    const cost = cat.plots.find((p) => p.id === e.eventId)?.favorToCounter ?? 2;
    const rich = heroes.slice().sort((a, b) => b.favor - a.favor);
    const breaker = rich[0];
    if (breaker.favor < cost) continue;
    const dist = (h: HeroState) => weightedDistField(s, cat, new Set<LocationId>([loc]), h).get(h.location) ?? Infinity;
    if (!Number.isFinite(dist(breaker))) continue;
    const cands = heroes.filter((h) => h.id !== breaker.id && h.life >= 2 && h.hand.length >= 1 && Number.isFinite(dist(h)) && dist(h) <= 12)
      .sort((a, b) => dist(a) - dist(b));
    if (cands.length) return { loc, breaker: breaker.id, softener: cands[0].id };
  }
  return null;
}

/** Fighting is never a goal: do not walk into an avoidable fight on fumes (under
 *  `fightLife` life cards or `fightHand` cards in hand). Recover instead, or stay put —
 *  unless Sauron is near a win or he is the designated softener. Forced fights
 *  (ambush on arrival) are unaffected. Also: rest in Havens whenever it heals, and
 *  end the turn on a worthwhile Encounter draw rather than step on into peril. */
const baseMissionAction = missionAware.heroAction;
missionAware.heroAction = (s, cat, heroId, rng) => {
  let act = baseMissionAction(s, cat, heroId, rng);
  const hero = s.heroes.find((h) => h.id === heroId)!;
  const sp = softenPlan(s, cat);
  const keep = act.kind === 'counter-plot' || act.kind === 'trade-favor' || act.kind === 'survey' || act.kind === 'consult'
    || (act.kind === 'move' && !!act.plan);
  if (sp && sp.softener === heroId && !keep && hero.location !== sp.loc && hero.life >= 2) {
    const step = legalStepToward(s, cat, hero, new Set([sp.loc]));
    if (step) return { kind: 'move', to: step, soften: sp.loc };
  }
  // The breaker waits to step onto a still-unhurt minion while his softener is on the way.
  if (sp && sp.breaker === heroId && act.kind === 'move' && act.to === sp.loc) {
    const ids = s.map.minionsAt?.[sp.loc] ?? [];
    const unhurt = ids.every((id) => (s.map.minionHealth?.[id] ?? Infinity) >= (cat.minions[id]?.health ?? 0));
    if (unhurt) return { kind: 'end' };
  }
  if (act.kind === 'move' && fightAhead(s, hero, act.to) && !act.soften && !sauronThreatUrgent(s)
      && (hero.life < AI_TUNE.fightLife || hero.hand.length < AI_TUNE.fightHand)) {
    if (!hero.hasMovedThisTurn && !hero.restedThisTurn && restGain(cat, hero, canUseHaven(s, cat, hero)) >= 1) return { kind: 'rest' };
    return { kind: 'end' };
  }
  if (AI_TUNE.havenRest && canUseHaven(s, cat, hero) && !hero.hasMovedThisTurn && !hero.restedThisTurn
      && (act.kind === 'end' || act.kind === 'explore') && (hero.damagePool.length > 0 || hero.corruption > 0)) {
    act = { kind: 'rest' };
  }
  if (AI_TUNE.stopDraw && act.kind === 'move' && hero.hasMovedThisTurn && !act.soften && !sauronThreatUrgent(s)
      && !hero.encounterStepDone && canExplore(s, cat, heroId) && !isPerilous(s, cat, hero.location, heroWisdom(cat, hero))
      && (isPerilous(s, cat, act.to, heroWisdom(cat, hero)) || fightAhead(s, hero, act.to))) {
    return { kind: 'end' };
  }
  return act;
};

/** Hand size above which sitting out is no longer free: Storms of Mordor-style effects
 *  strip a hand down to five, so a swollen hand is a liability, not savings. */
const IDLE_HAND_MAX = 8;

/** Tertiary play, when no plot or mission step applies: get stronger for the next
 *  plot. A hero with nothing worth doing sits still in a safe place and draws a bigger
 *  hand next turn (once — two idle turns in a row is a liability); otherwise he heals,
 *  explores where it is quiet, or drifts toward the Haven nearest the action zone.
 *  Never hunts monsters. */
function idlePlay(s: GameState, cat: Catalog, hero: HeroState): HeroAction {
  const inHaven = canUseHaven(s, cat, hero);
  const streak = hero.idleStreak ?? 0;
  if (inHaven && !hero.hasMovedThisTurn && !hero.restedThisTurn && restGain(cat, hero, true) >= MIN_REST_GAIN) return { kind: 'rest' };
  const healthy = hero.life > LOW_LIFE;
  // Drift toward the action zone while healthy and not already in it.
  if (healthy && !hero.hasMovedThisTurn) {
    const post = postFor(s, cat, hero);
    const step = post !== hero.location ? legalStepToward(s, cat, hero, new Set([post])) : null;
    if (step && !fightAhead(s, hero, step)) return { kind: 'move', to: step };
  }
  if (inHaven && !hero.hasMovedThisTurn && !hero.restedThisTurn && streak < 1 && hero.hand.length <= IDLE_HAND_MAX) {
    return { kind: 'end', idle: true };
  }
  if (canExplore(s, cat, hero.id) && healthy && !fightAhead(s, hero, hero.location)) return { kind: 'explore' };
  const step = legalStepToward(s, cat, hero, nearestHavens(cat, s));
  if (step && !fightAhead(s, hero, step)) return { kind: 'move', to: step };
  if (!hero.restedThisTurn && !hero.hasMovedThisTurn && restGain(cat, hero, inHaven) >= MIN_REST_GAIN) return { kind: 'rest' };
  return { kind: 'end', idle: !hero.hasMovedThisTurn };
}

STRATEGIES['mission-aware'] = missionAware;

// ---- driver ------------------------------------------------------------
export interface PlayoutResult {
  winner: 'Hero' | 'Sauron' | null;
  reason: string;
  turns: number;
  steps: number;
  combatBouts: number;
  perils: number;
  shadowPlays: number;
  plotMoves: number;
  finalCorruption: number;
  finalFavor: number;
}

/** Run one full game to completion with `strat` driving the heroes and the
 *  built-in Lidless Eye driving Sauron. Deterministic for a fixed (seed, strat). */
export function playoutGame(
  cat: Catalog, seed: number, strat: HeroStrategy, maxSteps = 20000,
  opts?: { heroIds?: HeroId[]; doctrine?: SauronDoctrine },
): PlayoutResult {
  let s = newGame(cat, seed, opts?.heroIds);
  if (opts?.doctrine) s.sauron.doctrine = opts.doctrine;
  const rng = mulberry32(seed ^ 0x9e3779b9);
  let steps = 0;
  while (!s.winner && steps < maxSteps) {
    steps++;
    if (s.pendingChoice) { s = resolveChoice(s, cat, aiChoice(s, cat, strat, rng)); continue; }
    if (s.pendingCombat && !s.pendingTree) { continue; }
    if (s.pendingTree) { s = autoResolvePendingTree(s, cat); continue; }
    if (s.pendingEncounter) {
      const plan = encounterPlan(s, cat);
      if (plan && !plan.complete) { s = chooseEncounter(s, cat, strat.encounterOption(s, plan.pending!.options, rng)); continue; }
      s = resolveEncounter(s, cat); continue;
    }
    if (s.phase === 'HeroActions') {
      const hero = s.heroes[s.activeHeroIndex];
      if (hero.status !== 'active' || hero.actionsRemaining <= 0) { s = endHeroActions(s, cat); continue; }
      const act = strat.heroAction(s, cat, hero.id, rng);
      s = applyHeroAction(s, cat, hero.id, act);
      continue;
    }
    s = advance(s, cat);
  }
  const detail = (needle: string) => s.log.filter((e) => e.detail?.includes(needle)).length;
  return {
    winner: s.winner ?? null,
    reason: s.winReason ?? '(unfinished)',
    turns: s.story.turn,
    steps,
    combatBouts: s.log.filter((e) => e.type === 'combat-bout').length,
    perils: detail('peril '),
    shadowPlays: detail('shadow '),
    plotMoves: detail('plot '),
    finalCorruption: s.heroes.reduce((n, h) => n + h.corruption, 0),
    finalFavor: s.heroes.reduce((n, h) => n + h.favor, 0),
  };
}

export function applyHeroAction(s: GameState, cat: Catalog, heroId: HeroId, act: HeroAction): GameState {
  act = coerceHeroAction(s, cat, heroId, act);
  const r = applyCoerced(s, cat, heroId, act);
  // Track deliberate sit-outs so the AI never idles two turns in a row.
  if (act.kind === 'end' || act.kind === 'move' || act.kind === 'rest' || act.kind === 'explore' || act.kind === 'engage') {
    const h = r.heroes.find((x) => x.id === heroId);
    if (h) {
      const next = act.kind === 'end' && act.idle ? (h.idleStreak ?? 0) + 1 : act.kind === 'end' ? h.idleStreak : 0;
      if (next) h.idleStreak = next; else delete h.idleStreak;
    }
  }
  return r;
}

function applyCoerced(s: GameState, cat: Catalog, heroId: HeroId, act: HeroAction): GameState {
  if (act.kind !== 'move' && act.kind !== 'end') {
    const h = s.heroes.find((x) => x.id === heroId);
    if (h?.travelPath?.length) { s = clone(s); s.heroes.find((x) => x.id === heroId)!.travelPath = []; }
  }
  switch (act.kind) {
    case 'engage': return heroEngage(s, cat, heroId, act.monsterId);
    case 'explore': return heroExplore(s, cat, heroId);
    case 'move': {
      const r = heroMove(s, cat, heroId, act.to);
      const h = r.heroes.find((x) => x.id === heroId);
      if (h && act.plan && h.location === act.to) h.aiPlan = act.plan;
      if (h) { if (act.soften) h.aiSoften = act.soften; else delete h.aiSoften; }
      return r;
    }
    case 'rest': { const r = heroRest(s, cat, heroId); const h = r.heroes.find((x) => x.id === heroId); if (h) { delete h.aiPlan; delete h.aiSoften; } return r; }
    case 'counter-plot': return heroDiscardPlot(s, cat, heroId);
    case 'retrieve-favor': return heroRetrieveFavor(s, cat, heroId);
    case 'consult': return heroConsultCharacter(s, cat, heroId, act.character, act.choice);
    case 'survey': return heroSurvey(s, cat, heroId);
    case 'trade-favor': return heroTradeFavor(s, cat, act.fromId, act.toId, act.n);
    case 'end': return endHeroActions(s, cat);
  }
}

/** Plain-language description of what an AI hero is about to do (shown to a
 *  human Sauron, who steps the heroes' turns one action at a time). */
export function describeHeroAction(s: GameState, cat: Catalog, heroId: HeroId, raw: HeroAction): string {
  const act = coerceHeroAction(s, cat, heroId, raw);
  const hero = s.heroes.find((h) => h.id === heroId)!;
  const name = cat.heroes[heroId]?.name ?? heroId;
  const loc = (id: string) => cat.locations[id]?.name ?? id;
  const here = loc(hero.location);
  switch (act.kind) {
    case 'move': return `${name} travels from ${here} to ${loc(act.to)}.`;
    case 'explore': return `${name} goes to the Encounter step at ${here} (draws Encounter cards).`;
    case 'engage': {
      const foe = cat.monsters[act.monsterId]?.name ?? cat.minions[act.monsterId]?.name ?? 'a foe';
      return `${name} engages ${foe} at ${here}.`;
    }
    case 'rest': return `${name} rests at ${here}.`;
    case 'counter-plot': return `${name} spends favor to counter a plot at ${here}.`;
    case 'retrieve-favor': return `${name} picks up a favor token at ${here}.`;
    case 'consult': return `${name} consults ${act.character} at ${here} (${act.choice === 'ability' ? 'ability' : 'favor'}).`;
    case 'survey': return `${name} surveys (looks at) Sauron's board information.`;
    case 'trade-favor': return `${name} passes favor to ${cat.heroes[act.toId]?.name ?? act.toId}.`;
    case 'end': return `${name} ends the turn${hero.encounterStepDone ? '' : ' (then draws Encounter cards if the location is not perilous)'}.`;
  }
}

function coerceHeroAction(s: GameState, cat: Catalog, heroId: HeroId, act: HeroAction): HeroAction {
  const hero = s.heroes.find((h) => h.id === heroId)!;
  // Rest is a once-per-turn step (rulebook p.20): if the hero has already rested,
  // there is nothing more to rest for — end the turn instead of repeating it.
  if (act.kind === 'rest' && hero.restedThisTurn) act = { kind: 'end' };
  // The Encounter step needs something to draw; otherwise fall through to ending.
  if (act.kind === 'explore' && !canExplore(s, cat, heroId)) act = { kind: 'end' };
  // Ambush: while a foe stands on the hero, Travel is illegal — coerce any
  // move/explore/counter-plot/retrieve-favor/consult into engaging the foe
  // first (rules-faithful; requireHeroTurn in economy.ts rejects ALL of these
  // with an "Ambush" error otherwise — 'consult' was missing here and could
  // throw an uncaught exception whenever an AI-controlled hero shared its
  // ambushed location with a Character token, crashing the game/validator).
  if (ambushPending(s, hero, cat)
    && (act.kind === 'move' || act.kind === 'explore' || act.kind === 'counter-plot'
      || act.kind === 'retrieve-favor' || act.kind === 'consult')) {
    const foes = engageableMonsters(s, heroId);
    if (foes.length) act = { kind: 'engage', monsterId: foes[0] };
  }
  // A card-forced fight (Flocks of Crebain, Seem Fairer Feel Fouler) must happen
  // before anything else, including resting, surveying or simply ending the turn.
  if (hero.forcedFoe && act.kind !== 'engage' && forcedFoePresent(s, hero)) {
    const foes = engageableMonsters(s, heroId);
    const foe = foes.includes(hero.forcedFoe) ? hero.forcedFoe : foes[0];
    if (foe) act = { kind: 'engage', monsterId: foe };
  }
  return act;
}

/** M15: drive the AI-controlled hero side one full "half turn" — from the start
 *  of the heroes' turn until control passes back to Sauron (or the game ends).
 *  Used when a human plays Sauron: the heroes act autonomously via `strat`.
 *
 *  `isAiHero` lets a caller mix AI- and human-controlled heroes in the same
 *  game (online multiplayer, where individual hero roles may be claimed by
 *  real players while others are left to the AI): whenever the hero whose
 *  decision is next due is NOT AI-controlled, the loop stops and returns
 *  control to the caller instead of acting on that hero's behalf — the
 *  human's own dispatched actions (via the normal UI/network path) take it
 *  from there. Defaults to "every hero is AI" (solo-vs-human-Sauron mode). */
export function advanceHeroSide(
  s: GameState, cat: Catalog, strat: HeroStrategy, rng: Rng,
  isAiHero: (heroId: HeroId) => boolean = () => true, maxSteps = 5000,
  /** When given, the loop stops BEFORE applying the next AI hero action and
   *  reports it here (for a human Sauron who steps the heroes one action at a time). */
  peek?: { heroId?: HeroId; act?: HeroAction },
): GameState {
  let steps = 0;
  while (!s.winner && s.activeSide === 'Hero' && steps < maxSteps) {
    steps++;
    if (s.sauronCombatInfluence) break; // a human Sauron places combat influence first
    if (peek && s.pendingReveal) break; // a human Sauron confirms the Peril draw before the heroes go on
    if (s.pendingChoice) {
      const seat = s.pendingChoice.seat;
      if (seat === 'sauron') break; // a human Sauron picks the foe's card
      const heroId = typeof seat === 'number' ? s.heroes[seat]?.id : undefined;
      if (heroId && !isAiHero(heroId)) break; // that hero's own controller decides
      s = resolveChoice(s, cat, aiChoice(s, cat, strat, rng)); continue;
    }
    if (s.pendingShadowReaction) { break; }
    if (s.pendingTree) {
      if (s.pendingTree.actor === 'sauron') break; // human Sauron decides via the UI
      if (!isAiHero(s.pendingTree.heroId)) break; // the affected hero's own controller decides
      s = autoResolvePendingTree(s, cat); continue;
    }
    if (s.pendingCombat) { break; }
    if (s.pendingCombatOrPeril || s.pendingPerilPick || s.pendingFinaleChampion) { break; }
    if (s.pendingEncounter) {
      const heroId = s.heroes[s.activeHeroIndex]?.id;
      if (heroId && !isAiHero(heroId)) break;
      const plan = encounterPlan(s, cat);
      if (plan && !plan.complete && plan.pending?.by === 'sauron') break; // a human Sauron decides
      if (plan && !plan.complete) { s = chooseEncounter(s, cat, strat.encounterOption(s, plan.pending!.options, rng)); continue; }
      s = resolveEncounter(s, cat); continue;
    }
    if (s.phase === 'HeroActions') {
      const hero = s.heroes[s.activeHeroIndex];
      if (!isAiHero(hero.id)) break; // control returns to this hero's human owner
      if (hero.status !== 'active' || hero.actionsRemaining <= 0) {
        if (peek && hero.status === 'active') { peek.heroId = hero.id; peek.act = { kind: 'end' }; break; }
        s = endHeroActions(s, cat); continue;
      }
      const act = strat.heroAction(s, cat, hero.id, rng);
      if (peek) { peek.heroId = hero.id; peek.act = act; break; }
      s = applyHeroAction(s, cat, hero.id, act);
      continue;
    }
    s = advance(s, cat);
  }
  return s;
}
