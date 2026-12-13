import type { Catalog, GameState } from '../engine/types';

/** One clickable line of the Locator panel: a location plus what is there. */
export interface LocRow { loc: string; locName: string; items: string[]; }

const pretty = (id: string) => id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const locName = (cat: Catalog, id: string) => cat.locations[id]?.name ?? id;

function group(cat: Catalog, entries: [string, string][]): LocRow[] {
  const byLoc = new Map<string, string[]>();
  for (const [loc, text] of entries) byLoc.set(loc, [...(byLoc.get(loc) ?? []), text]);
  return [...byLoc.entries()]
    .map(([loc, items]) => ({ loc, locName: locName(cat, loc), items }))
    .sort((a, b) => a.locName.localeCompare(b.locName));
}

/** Monster tokens, false rumors and minions per location. Mirrors Board's
 *  hidden-information rule: a hero viewer sees only "face-down token" (monsters
 *  and bluff rumors indistinguishable) unless that location is revealed. */
export function buildTokenRows(state: GameState, cat: Catalog, sauronView: boolean): LocRow[] {
  const entries: [string, string][] = [];
  const locs = new Set([
    ...Object.keys(state.map.monstersAt ?? {}), ...Object.keys(state.map.rumorsAt ?? {}), ...Object.keys(state.map.minionsAt ?? {}),
  ]);
  for (const loc of locs) {
    const revealed = sauronView || (state.map.revealedMonstersAt ?? []).includes(loc);
    const counts: Record<string, number> = {};
    for (const id of state.map.monstersAt?.[loc] ?? []) counts[id] = (counts[id] ?? 0) + 1;
    const rumors = state.map.rumorsAt?.[loc] ?? 0;
    if (revealed) {
      for (const [id, c] of Object.entries(counts)) entries.push([loc, `${cat.monsters[id]?.name ?? id}${c > 1 ? ` ×${c}` : ''}`]);
      if (rumors > 0) entries.push([loc, `False rumor${rumors > 1 ? ` ×${rumors}` : ''}`]);
    } else {
      const n = Object.values(counts).reduce((a, b) => a + b, 0) + rumors;
      if (n > 0) entries.push([loc, `face-down token${n > 1 ? ` ×${n}` : ''}`]);
    }
    for (const mid of state.map.minionsAt?.[loc] ?? []) {
      const m = cat.minions[mid];
      const hp = state.map.minionHealth?.[mid] ?? m?.health;
      entries.push([loc, `${m?.name ?? mid} (minion${m ? ` · health ${hp}/${m.health}` : ''})`]);
    }
  }
  return group(cat, entries);
}

export function buildCharacterRows(state: GameState, cat: Catalog): LocRow[] {
  const entries: [string, string][] = [];
  for (const [loc, ids] of Object.entries(state.map.charactersAt ?? {})) for (const id of ids) entries.push([loc, pretty(id)]);
  for (const h of state.heroes) {
    if (h.status === 'active' && h.location) entries.push([h.location, `🛡 ${cat.heroes[h.id]?.name ?? h.id}`]);
  }
  return group(cat, entries);
}

/** Public quest markers and event missions (secret hero missions never listed). */
export function buildQuestRows(state: GameState, cat: Catalog): LocRow[] {
  const entries: [string, string][] = [];
  for (const [loc, ids] of Object.entries(state.map.questAt ?? {})) {
    for (const hid of ids) {
      const q = state.heroes.find((h) => h.id === hid)?.quests;
      const qid = q && !q.startingDone ? q.startingQuestId : q?.advancedUnlocked && !q.advancedDone ? q.advancedQuestId : undefined;
      entries.push([loc, `${cat.heroes[hid]?.name ?? hid}: ${(qid && cat.quests[qid]?.name) || 'quest'}`]);
    }
  }
  for (const pm of state.sauron.activeEventPlots ?? []) {
    if (!pm.location) continue;
    const name = cat.plots.find((x) => x.id === pm.eventId)?.name ?? cat.events.find((x) => x.id === pm.eventId)?.name ?? pm.eventId;
    entries.push([pm.location, `Mission: ${name}`]);
  }
  return group(cat, entries);
}

export function buildFavorRows(state: GameState, cat: Catalog): LocRow[] {
  return group(cat, Object.entries(state.map.favorAt ?? {}).filter(([, n]) => n > 0).map(([loc, n]): [string, string] => [loc, `Favor ×${n}`]));
}

export function buildPlotRows(state: GameState, cat: Catalog): LocRow[] {
  return group(cat, (state.sauron.activePlots ?? []).flatMap((pm): [string, string][] => pm.location ? [[pm.location, cat.plots.find((x) => x.id === pm.eventId)?.name ?? pm.eventId]] : []));
}
