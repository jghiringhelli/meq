import { useEffect, useMemo, useRef, useState } from 'react';
import type { Catalog, GameState } from '../engine/types';
import { STORY_FINALE } from '../engine/types';
import { reserveMinions } from '../engine/sauronPlay';
import { splitReveal } from '../engine/encounter';
import { characterArt, minionArt, heroArt, token, plotArt, eventArt, monsterArt, shadowPoolArt, boardArt } from '../data/art';
import { useInspect, type InspectPayload } from './CardInspector';

interface Props {
  state: GameState; cat: Catalog;
  moveTargets: string[];
  onMove?: (to: string) => void;
  /** Cost/terrain of each legal Travel step from the active hero's location;
   *  drawn as arrows on the map (the obvious payment is named on each arrow). */
  moveHints?: { to: string; terrain: string; water: boolean; payable: boolean; cost: number }[];
  /** Characters at the active hero's location who can be consulted this turn
   *  (matches econ.characters in App.tsx) — clicking their board token opens a
   *  favor/ability choice instead of just showing info. */
  consultable?: string[];
  consultDisabled?: boolean;
  onConsult?: (character: string, choice: 'favor' | 'ability') => void;
  /** Locations Sauron may currently add one influence token to (mid-game Place
   *  Influence sub-flow, or the interactive Setup placement) — clicking one of
   *  these dispatches onPlaceInfluence instead of the normal inspect/move click. */
  placeInfluenceTargets?: string[];
  onPlaceInfluence?: (loc: string) => void;
  /** Locations holding a token placed in the current setup / Place Influence action (shown with a "−" to take it back). */
  extractInfluenceLocs?: string[];
  onExtractInfluence?: (loc: string) => void;
  /** Legal destinations for Sauron's currently-selected figure in the Move
   *  Command sub-action (SauronPanel's figure picker, lifted up into
   *  App.tsx's state) — a third on-map click-mode, distinct from move/place
   *  so all three never look alike (blue ring + arrow badge here). */
  moveFigureTargets?: string[];
  onMoveFigureTarget?: (loc: string) => void;
  /** Legal destinations for Sauron's currently-selected monster/minion in the
   *  Spawn/Deploy Command sub-actions — a fourth on-map click-mode (green ring
   *  + a dot badge), distinct from the other three. */
  commandTargets?: string[];
  onCommandTarget?: (loc: string) => void;
  /** Does THIS browser's viewer control Sauron? Solo/hotseat has only one
   *  screen so this always matches `state.humanSide === 'Sauron'`, but online
   *  it must come from the roster (per-viewer) — otherwise revealing facedown
   *  monster tokens to Sauron would also reveal them on every hero player's
   *  screen, since `state` itself is shared across all connected browsers. */
  sauronView?: boolean;
  /** Human Sauron: clicking the glowing next space on an Eye track starts that action. */
  onBeginAction?: (track: 'influence' | 'draw' | 'command') => void;
  /** Locator panel: center the map on `loc` and pulse a ring there (n changes per click so repeats re-fire). */
  focusLocation?: { loc: string; n: number } | null;
  /** Locator panel row hover: preview-highlight a location. */
  previewLocation?: string | null;
}

const TERRAIN_COLOR: Record<string, string> = {
  woods: '#7dc86a', swamp: '#c9d15a', mountain: '#d9d9d9',
  plains: '#f0cf6a', hill: '#e08a4a', '': '#aaa',
};

// Region-pair colours for facedown monster-token backs (heroes see only the
// square region token, never the monster's identity until combat reveals it).
const REGION_COLOR: Record<string, string> = {
  Orange: '#d2691e', Yellow: '#d9b32b', Purple: '#7d3ca0',
  Grey: '#8a8a8a', Green: '#3a9d4a', Red: '#b23b3b', Blue: '#3a6ea5',
};

// Per-token outline colors so figures read clearly against the board art:
// red = Sauron minions, orange = monster tokens, white = allies/characters,
// and each hero gets its own signature color.
const MINION_BORDER = '#e02424';
const MONSTER_BORDER = '#f08a1e';
const ALLY_BORDER = '#f5f5f5';
const HERO_COLOR: Record<string, string> = {
  thalin: '#3fa7ff', argalad: '#4ad07a', eleanor: '#c86ad0',
  eometh: '#e8c23a', beravor: '#d0503a',
};
const heroColor = (id: string) => HERO_COLOR[id] ?? '#e8dcc0';
const pretty = (id: string) => id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const CAL = false; // calibration: show a dot at every node centre
const MIN_ZOOM = 1, MAX_ZOOM = 5;

// "Turn Reference" phase highlight. The board art (top-left parchment) prints
// the turn sequence; we light the line(s) matching the current engine phase so
// the player always sees "you are here". The printed order famously has a step
// out of place vs. the manual, so we map by MEANING (not printed position):
// each engine phase points at the y-band(s) of the line(s) it represents on the
// reference art (measured in reference-image pixels, then scaled to the board).
const TR_REF_W = 6112, TR_REF_H = 4203;
const TR_BANDS: Record<string, [number, number][]> = {
  // Heroes ready & rest — the "Hero Rally Step" and the hero-turn "Rest Step".
  HeroRefresh: [[805, 841], [1063, 1099]],
  // Ambush → Travel (Move / Combat-Peril / Explore) → Encounter, plus the free
  // Exploring actions (Retrieve Favor … Discard Plots): one contiguous block.
  HeroActions: [[1100, 1570]],
  SauronRefresh: [[839, 875]],   // Story Step
  SauronEvents: [[877, 947]],    // Plot Step + Event Step
  SauronMinions: [[948, 984]],   // Action Step
  StoryAdvance: [[992, 1028]],   // Hero Draw Step (end-of-turn housekeeping)
};

interface Chip { key: string; art: string; border: string; count: number; label: string; fill: string; init: string; fit?: 'meet' | 'slice'; facedown?: boolean; tip?: string; inspect?: InspectPayload; }

export default function Board({ state, cat, moveTargets, onMove, moveHints, consultable, consultDisabled, onConsult, sauronView, onBeginAction, placeInfluenceTargets, onPlaceInfluence, extractInfluenceLocs, onExtractInfluence, moveFigureTargets, onMoveFigureTarget, commandTargets, onCommandTarget, focusLocation, previewLocation }: Props) {
  const [hover, setHover] = useState<string | null>(null);
  const [pulse, setPulse] = useState<string | null>(null);
  const inspect = useInspect();
  const [view, setView] = useState({ z: 1, x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const locs = Object.values(cat.locations);
  const { width: w, height: h } = cat.board;
  // Resolve through the BYO-art index so a user-loaded .vmod supplies the map (the raw path 404s on static hosting).
  const image = boardArt() || cat.board.image;
  const targetSet = new Set(moveTargets);
  const placeSet = new Set(placeInfluenceTargets ?? []);
  const extractSet = new Set(extractInfluenceLocs ?? []);
  const moveFigSet = new Set(moveFigureTargets ?? []);
  const commandSet = new Set(commandTargets ?? []);

  // Distance to the nearest other node — drives per-node token scale so a
  // location's figures never spill into its neighbours' circles.
  const nn = useMemo(() => {
    const m: Record<string, number> = {};
    for (const a of locs) {
      let best = Infinity;
      for (const b of locs) {
        if (a.id === b.id) continue;
        const d = Math.hypot(a.coords.x - b.coords.x, a.coords.y - b.coords.y);
        if (d < best) best = d;
      }
      m[a.id] = Number.isFinite(best) ? best : 400;
    }
    return m;
  }, [locs]);

  // All figures occupying a location, in draw priority (heroes first).
  const buildFigs = (lid: string): Chip[] => {
    const figs: Chip[] = [];
    const heroes = state.map.heroesAt[lid] ?? [];
    if (heroes.length) {
      const h0 = cat.heroes[heroes[0]!];
      const h0State = state.heroes.find((h) => h.id === heroes[0]);
      const bonusTxt = (key: 'fortitude' | 'strength' | 'agility' | 'wisdom') => {
        const b = h0State?.statBonus?.[key] ?? 0;
        return b ? `+${b}` : '';
      };
      figs.push({
        key: 'hero', art: heroArt(heroes[0]!).figure, border: heroColor(heroes[0]!),
        count: heroes.length, label: heroes.map((id) => cat.heroes[id].name).join(', '),
        fill: '#22406e', init: heroes.map((id) => cat.heroes[id].name[0]).join(''), fit: 'meet',
        tip: h0 ? `${h0.name}\nFortitude ${h0.fortitude}${bonusTxt('fortitude')} · Strength ${h0.strength}${bonusTxt('strength')} · Agility ${h0.agility}${bonusTxt('agility')} · Wisdom ${h0.wisdom}${bonusTxt('wisdom')}\n${h0.abilityName}: ${h0.abilityText}` : undefined,
        inspect: h0 ? { title: h0.name, img: heroArt(h0.id).portrait || heroArt(h0.id).figure,
          subtitle: `Hero · Fort ${h0.fortitude}${bonusTxt('fortitude')} · Str ${h0.strength}${bonusTxt('strength')} · Agi ${h0.agility}${bonusTxt('agility')} · Wis ${h0.wisdom}${bonusTxt('wisdom')}`,
          lines: [`${h0.abilityName}`], text: h0.abilityText } : undefined,
      });
    }
    for (const mid of state.map.minionsAt?.[lid] ?? []) {
      const m = cat.minions[mid];
      const hp = state.map.minionHealth?.[mid] ?? m?.health;
      figs.push({ key: 'min' + mid, art: m ? minionArt(m.image) : '', border: MINION_BORDER, count: 1, fit: 'meet',
        label: m?.name ?? mid, fill: '#7a2020', init: (m?.name ?? '?')[0],
        tip: m ? `${m.name} (elite minion)\nHealth ${hp}/${m.health} · Fortitude ${m.fortitude} · Strength ${m.strength} · Wisdom ${m.wisdom}\n${m.ability}` : undefined,
        inspect: m ? { title: m.name, img: minionArt(m.image),
          subtitle: `Minion · Health ${hp}/${m.health} · Fort ${m.fortitude} · Str ${m.strength} · Wis ${m.wisdom}`,
          text: m.ability } : undefined });
    }
    // Monster tokens are placed facedown: heroes see only the square region-pair
    // token back, never which monster it is — UNLESS revealed (combat, Argalad's
    // Scout, or an "examine tokens" effect). Sauron always sees every face.
    const regionFill = REGION_COLOR[cat.locations[lid]?.regionColor] ?? '#6a4a2a';
    const all = sauronView ?? state.humanSide === 'Sauron';
    // Per-token reveal: faces the heroes already saw stay up; later arrivals stay face-down.
    const sp = all ? { seen: (state.map.monstersAt[lid] ?? []) as string[], seenRumors: state.map.rumorsAt?.[lid] ?? 0, hidden: 0 } : splitReveal(state.map, lid);
    const seenCount: Record<string, number> = {};
    for (const id of sp.seen) seenCount[id] = (seenCount[id] ?? 0) + 1;
    for (const [id, c] of Object.entries(seenCount)) {
      const mon = cat.monsters[id];
      figs.push({ key: 'mon' + id, art: monsterArt(id), border: MONSTER_BORDER, count: c,
        label: mon?.name ?? id, fill: regionFill,
        init: (mon?.name ?? '?')[0], facedown: false,
        tip: mon
          ? `${mon.name}${c > 1 ? ` ×${c}` : ''}\nFortitude ${mon.fortitude} · Strength ${mon.strength} · Wisdom ${mon.wisdom}\n${mon.ability}`
          : undefined,
        inspect: mon ? { title: mon.name, img: monsterArt(id),
          subtitle: `Monster · Fort ${mon.fortitude} · Str ${mon.strength} · Wis ${mon.wisdom}`,
          text: mon.ability } : undefined });
    }
    // False-rumor (blank) tokens are placed facedown too: to a hero they are
    // indistinguishable from a real monster token (the bluff); Sauron knows.
    if (sp.seenRumors > 0) {
      figs.push({ key: 'rumor', art: '', border: MONSTER_BORDER, count: sp.seenRumors,
        label: 'False rumor', fill: regionFill, init: '', facedown: true,
        tip: 'False rumor — a blank token placed as a bluff (no monster). It is discarded if flipped in combat.' });
    }
    if (sp.hidden > 0) {
      figs.push({ key: 'monhidden', art: '', border: MONSTER_BORDER, count: sp.hidden,
        label: 'Monster token', fill: regionFill, init: '', facedown: true,
        tip: 'Facedown monster token — hidden until combat or a reveal effect (Argalad’s Scout).' });
    }    for (const cid of state.map.charactersAt?.[lid] ?? []) {
      const canConsult = !!onConsult && (consultable ?? []).includes(cid) && !consultDisabled;
      figs.push({
        key: 'chr' + cid, art: characterArt(cid), border: ALLY_BORDER, count: 1,
        label: pretty(cid), fill: '#4a7ea0', init: pretty(cid)[0], fit: 'meet',
        tip: canConsult ? `${pretty(cid)} — click to consult (favor or recruit as ally)` : pretty(cid),
        inspect: {
          title: pretty(cid), img: characterArt(cid), subtitle: 'Character',
          text: canConsult
            ? 'Consult this character: gain 2 favor, or recruit them as an ally (their ability).'
            : undefined,
          actions: canConsult ? [
            { label: '✦✦ Gain 2 favor', onClick: () => onConsult!(cid, 'favor') },
            { label: '→ Recruit ability', onClick: () => onConsult!(cid, 'ability') },
          ] : undefined,
        },
      });
    }
    return figs;
  };

  // Info payload for a location — every named node is inspectable (region,
  // type, current influence/favor/occupants) so the whole map reads like the
  // physical board's reference.
  const locInfo = (l: (typeof locs)[number]): InspectPayload => {
    const inf = state.sauron.locationInfluence?.[l.id] ?? 0;
    const fav = state.map.favorAt?.[l.id] ?? 0;
    const heroesHere = (state.map.heroesAt?.[l.id] ?? []).map((h) => cat.heroes[h]?.name ?? h);
    const lines = [`Region: ${l.regionName ?? l.regionColor} (${l.regionColor})`, `Type: ${l.kind}`];
    if (inf) lines.push(`Sauron influence: ${inf}`);
    if (fav) lines.push(`Favor tokens: ${fav}`);
    if (heroesHere.length) lines.push(`Heroes here: ${heroesHere.join(', ')}`);
    const enc = l.kind === 'haven' ? 'Haven' : (l.regionName ?? l.regionColor);
    if (enc) lines.push(`Encounter deck: ${enc}`);
    return { title: l.name, subtitle: `${l.regionName ?? l.regionColor} · ${l.kind}`, lines };
  };

  // Visible viewport size expressed in board (viewBox) units. Because the board
  // is fit with preserveAspectRatio="meet", one axis is letterboxed, so the
  // visible area is LARGER than w×h on that axis — we must account for it or the
  // clamp stops the board short of (or past) the true viewport edge.
  const viewport = () => {
    const svg = svgRef.current;
    const cw = svg?.clientWidth || w, ch = svg?.clientHeight || h;
    const f = Math.min(cw / w, ch / h) || 1; // viewBox → client px scale
    return { f, Vw: cw / f, Vh: ch / f };
  };
  const clampPan = (z: number, x: number, y: number) => {
    const { Vw, Vh } = viewport();
    // Lock each board edge flush to the viewport: never reveal empty background,
    // and when the board is smaller than the viewport on an axis, keep centered.
    const maxX = Math.max(0, (w * z - Vw) / 2), maxY = Math.max(0, (h * z - Vh) / 2);
    return { x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) };
  };
  // Zoom on wheel, centred on the cursor. Attached as a NATIVE non-passive
  // listener: React's synthetic onWheel is passive, so there e.preventDefault()
  // is ignored and the browser zooms/scrolls the whole PAGE instead of the map.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const ctm = svg.getScreenCTM();
      const pt = ctm ? new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse()) : null;
      setView((v) => {
        const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.z * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        if (!pt) return { z, ...clampPan(z, v.x, v.y) };
        // Keep the board point under the cursor fixed while zooming.
        const A = pt.x - w / 2, B = pt.y - h / 2;
        const x = A - (z / v.z) * (A - v.x);
        const y = B - (z / v.z) * (B - v.y);
        return { z, ...clampPan(z, x, y) };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w, h]);
  const onPointerDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, ox: view.x, oy: view.y, moved: false };
    // Do NOT setPointerCapture here: capturing on pointer-down retargets the
    // following `click` to the <svg>, so child on-map handlers (a node's Travel
    // click, a deck pile opening its reference) never fire. Capture only once a
    // real DRAG begins (in onPointerMove), which keeps plain clicks intact.
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const { f } = viewport();
    const scale = 1 / f; // client px → viewBox units (uniform under "meet")
    const dx = (e.clientX - d.x) * scale, dy = (e.clientY - d.y) * scale;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 3) {
      d.moved = true;
      try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    if (d.moved) setView((v) => ({ z: v.z, ...clampPan(v.z, d.ox + dx, d.oy + dy) }));
  };
  const endDrag = () => { setTimeout(() => { drag.current = null; }, 0); };
  const reset = () => setView({ z: 1, x: 0, y: 0 });
  const activeHero = state.heroes[state.activeHeroIndex];
  const activeLoc = activeHero && activeHero.status === 'active' ? cat.locations[activeHero.location] : undefined;
  const centerOnHero = () => {
    if (!activeLoc) return;
    const z = Math.max(view.z, 1.8);
    setView({ z, ...clampPan(z, -z * (activeLoc.coords.x - w / 2), -z * (activeLoc.coords.y - h / 2)) });
  };

  useEffect(() => {
    const l = focusLocation ? cat.locations[focusLocation.loc] : undefined;
    if (!l) return;
    const z = Math.max(view.z, 1.8);
    setView({ z, ...clampPan(z, -z * (l.coords.x - w / 2), -z * (l.coords.y - h / 2)) });
    setPulse(l.id);
    const t = setTimeout(() => setPulse(null), 3200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLocation]);

  // One chip (figure token) rendered as a rounded art tile with a colored border.
  const renderChip = (c: Chip, cx: number, cy: number, T: number, s: number) => (
    <g key={c.key} transform={`translate(${cx},${cy})`}
      style={{ cursor: c.inspect ? 'help' : undefined }}
      onClick={c.inspect ? (e) => { e.stopPropagation(); inspect(c.inspect!); } : undefined}>
      {c.tip && <title>{c.tip}</title>}
      {c.art
        ? <image href={c.art} x={-T / 2} y={-T / 2} width={T} height={T} preserveAspectRatio={c.fit === 'meet' ? 'xMidYMid meet' : 'xMidYMid slice'}
            style={{ clipPath: `inset(0 round ${T * 0.18}px)` }} />
        : <><rect x={-T / 2} y={-T / 2} width={T} height={T} rx={T * 0.18} fill={c.fill} />
            {c.facedown
              ? <rect x={-T * 0.28} y={-T * 0.28} width={T * 0.56} height={T * 0.56} rx={T * 0.1} fill="#1a1012" opacity={0.55} />
              : <text y={T * 0.16} textAnchor="middle" fontSize={T * 0.5} fontWeight={700} fill="#f0e2c0">{c.init}</text>}</>}
      <rect x={-T / 2} y={-T / 2} width={T} height={T} rx={T * 0.18} fill="none" stroke={c.border} strokeWidth={Math.max(2, 3.5 * s)} />
      {c.count > 1 && (
        <g transform={`translate(${T / 2 - 3},${T / 2 - 3})`}>
          <circle r={T * 0.24} fill="#141014" stroke={c.border} strokeWidth={Math.max(1.5, 2 * s)} />
          <text y={T * 0.09} textAnchor="middle" fontSize={T * 0.32} fontWeight={700} fill="#f0e2c0">{c.count}</text>
        </g>
      )}
    </g>
  );

  return (
    <div className="board-wrap" data-testid="board">
      <div className="board-controls">
        <button onClick={() => setView((v) => ({ z: Math.min(MAX_ZOOM, v.z * 1.2), ...clampPan(Math.min(MAX_ZOOM, v.z * 1.2), v.x, v.y) }))}>＋</button>
        <button onClick={() => setView((v) => ({ z: Math.max(MIN_ZOOM, v.z / 1.2), ...clampPan(Math.max(MIN_ZOOM, v.z / 1.2), v.x, v.y) }))}>－</button>
        <button onClick={reset} title="Reset view">⟲</button>
        <button onClick={centerOnHero} disabled={!activeLoc} title="Center on the active hero" data-testid="center-hero">◎</button>
      </div>
      <svg ref={svgRef} className="board" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={endDrag} onPointerLeave={endDrag}
        style={{ cursor: drag.current ? 'grabbing' : 'grab' }}>
        <g transform={`translate(${w / 2 + view.x} ${h / 2 + view.y}) scale(${view.z}) translate(${-w / 2} ${-h / 2})`}>
        {image && <image href={image} x={0} y={0} width={w} height={h} />}
        {image && (() => {
          const bands = TR_BANDS[state.phase];
          if (!bands) return null;
          const sx = w / TR_REF_W, sy = h / TR_REF_H;
          const x = 108 * sx, bw = 356 * sx;
          return (
            <g pointerEvents="none">
              {bands.map(([y0b, y1b], i) => (
                <rect key={'trhl' + i} x={x} y={y0b * sy} width={bw} height={(y1b - y0b) * sy}
                  rx={10 * sx} fill="#ffd970" fillOpacity={0.20}
                  stroke="#ffd970" strokeOpacity={0.85} strokeWidth={5 * sx} />
              ))}
            </g>
          );
        })()}

        {cat.edges.map((e, i) => {
          const a = cat.locations[e.a].coords, b = cat.locations[e.b].coords;
          return (
            <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={TERRAIN_COLOR[e.terrain] ?? '#aaa'} strokeWidth={6}
              strokeOpacity={0.35} strokeDasharray="14 12" strokeLinecap="round" />
          );
        })}

        {activeLoc && (
          <g pointerEvents="none" transform={`translate(${activeLoc.coords.x},${activeLoc.coords.y})`}>
            <circle className="hero-glow" r={95} fill="none" stroke={heroColor(activeHero.id)} strokeWidth={10} />
            <circle className="hero-glow hero-glow--2" r={95} fill="none" stroke="#fff3c4" strokeWidth={5} />
          </g>
        )}

        {activeLoc && (moveHints ?? []).map((m) => {
          const to = cat.locations[m.to];
          if (!to || !onMove) return null;
          const a = activeLoc.coords, b = to.coords;
          const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
          const R0 = 96, R1 = 104;
          if (len < R0 + R1 + 40) return null;
          const x1 = a.x + ux * R0, y1 = a.y + uy * R0, x2 = b.x - ux * R1, y2 = b.y - uy * R1;
          const col = TERRAIN_COLOR[m.terrain] ?? '#aaa';
          const hx = x2 - ux * 60, hy = y2 - uy * 60, px = -uy * 38, py = ux * 38;
          const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          const text = `${m.water ? '🌊 ' : ''}${m.terrain || 'any'} · ${m.payable ? `✓ have card` : `${m.cost} card${m.cost === 1 ? '' : 's'}`}`;
          const label = view.z < 1.6 ? (m.payable ? `✓ ${m.terrain}` : `${m.cost}`) : text;
          const go = (e: React.MouseEvent) => { e.stopPropagation(); if (!drag.current?.moved) onMove(m.to); };
          return (
            <g key={'mv' + m.to} className={`move-arrow${m.payable ? ' move-arrow--easy' : ''}`} style={{ cursor: 'pointer' }} onClick={go}>
              <title>{`Travel to ${to.name}: ${text}`}</title>
              <line x1={x1} y1={y1} x2={hx} y2={hy} stroke="transparent" strokeWidth={90} />
              <line x1={x1} y1={y1} x2={hx} y2={hy} stroke="#000" strokeOpacity={0.55} strokeWidth={m.payable ? 30 : 22} strokeLinecap="round" />
              <line x1={x1} y1={y1} x2={hx} y2={hy} stroke={col} strokeWidth={m.payable ? 18 : 11} strokeLinecap="round" strokeDasharray={m.payable ? undefined : '28 20'} />
              <polygon points={`${x2},${y2} ${hx + px},${hy + py} ${hx - px},${hy - py}`} fill={col} stroke="#000" strokeOpacity={0.6} strokeWidth={4} />
              <g transform={`translate(${mx},${my})`}>
                <rect x={-label.length * 12.5} y={-31} width={label.length * 25} height={62} rx={31} fill="#14100a" fillOpacity={0.88} stroke={col} strokeWidth={m.payable ? 4 : 2} />
                <text textAnchor="middle" y={13} fontSize={38} fontWeight={m.payable ? 700 : 500} fill="#f0e2c0">{label}</text>
              </g>
            </g>
          );
        })}

        {locs.map((l) => {
          const favor =   state.map.favorAt?.[l.id] ?? 0;
          const influence = state.sauron.locationInfluence?.[l.id] ?? 0;
          // Influence intensity: 4 red bands — 1 lightest … 4 (values 4–6+)
          // super-intense, almost black. White number on the red badge.
          const infLevel = influence <= 0 ? 0 : Math.min(4, influence);
          const infColor = ['', '#e0574a', '#b8342a', '#7a1414', '#2e0606'][infLevel];
          const isTarget = targetSet.has(l.id);
          const isPlaceTarget = placeSet.has(l.id);
          const isMoveFigureTarget = moveFigSet.has(l.id);
          const isCommandTarget = commandSet.has(l.id);
          const isHover = hover === l.id || previewLocation === l.id;
          const isPulse = pulse === l.id;
          const regionCol = REGION_COLOR[l.regionColor] ?? '#c9a24a';
          const questHeroes = state.map.questAt?.[l.id] ?? [];
          const eventPlotsHere = (state.sauron.activeEventPlots ?? []).filter((m) => m.location === l.id);
          const figs = buildFigs(l.id);

          // Adaptive geometry: cell = half the distance to nearest neighbour,
          // so tokens grow in open country and shrink where nodes are packed.
          const cell = Math.min(nn[l.id] * 0.5, 210);
          const s = clamp(cell / 140, 0.7, 1.4);
          // Circles printed on the board art are all the SAME size, so the
          // highlight/hit ring uses a FIXED board-pixel radius measured off the
          // art (~90px to the inner edge of the printed colour ring) instead of
          // scaling with neighbour spacing.
          const rr = 90;
          const T = clamp(84 * s, 52, 120);
          const gap = 6 * s;

          // How many chips fit within the cell before we collapse to a "+n" tile.
          const maxFit = Math.max(1, Math.floor((cell * 2) / (T + gap)));
          const cap = Math.min(maxFit, 5);
          const overflow = figs.length > cap ? figs.length - (cap - 1) : 0;
          const shown = overflow ? figs.slice(0, cap - 1) : figs;
          const nTiles = shown.length + (overflow ? 1 : 0);
          const totalW = nTiles > 0 ? nTiles * T + (nTiles - 1) * gap : 0;
          const startX = -totalW / 2 + T / 2;
          // Figures sit a touch below the node's dead-centre (rather than
          // dead-on-centre), matching where tokens rest on the printed board
          // circle and leaving the location's name banner (top of the circle)
          // unobstructed.
          const figY = 14 * s;
          const activate = () => {
            if (isPlaceTarget) onPlaceInfluence?.(l.id);
            else if (isMoveFigureTarget) onMoveFigureTarget?.(l.id);
            else if (isCommandTarget) onCommandTarget?.(l.id);
            else if (isTarget) onMove?.(l.id);
            else inspect(locInfo(l));
          };

          return (
            <g key={l.id} transform={`translate(${l.coords.x},${l.coords.y})`}
              className={isTarget || isPlaceTarget || isMoveFigureTarget || isCommandTarget ? 'node target' : 'node'}
              onMouseEnter={() => setHover(l.id)} onMouseLeave={() => setHover(null)}
              role="button" tabIndex={0} aria-label={l.name}
              onFocus={() => setHover(l.id)} onBlur={() => setHover(null)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } }}
              onClick={() => {
                if (drag.current?.moved) return;
                activate();
              }}
              style={{ cursor: 'pointer' }}>

              {/* Lit ring: a legal move target (or a hovered node) is ringed in
                  its REGION colour ENTIRELY OUTSIDE the printed circle, so the
                  highlight never covers the location's name banner or art. A
                  soft wide glow sits behind a crisp ring; targets gently pulse.
                  Each on-map click-mode gets its own colour (region/blue/red/
                  green) so none are ever visually ambiguous with another. */}
              {(isTarget || isPlaceTarget || isMoveFigureTarget || isCommandTarget || isHover) && (() => {
                const rG = rr + 24; // just outside the printed circle's outer ring
                const active = isTarget || isPlaceTarget || isMoveFigureTarget || isCommandTarget;
                const col = isPlaceTarget ? '#e0574a' : isMoveFigureTarget ? '#4a7ee0' : isCommandTarget ? '#3ab86a' : regionCol;
                return (
                  <g pointerEvents="none">
                    <circle r={rG} fill="none" stroke={col}
                      strokeWidth={active ? 24 : 16} strokeOpacity={active ? 0.22 : 0.13}>
                      {active && <animate attributeName="stroke-opacity" values="0.28;0.10;0.28" dur="1.7s" repeatCount="indefinite" />}
                    </circle>
                    <circle r={rG} fill="none" stroke={col}
                      strokeWidth={active ? 7 : 5} strokeOpacity={active ? 0.95 : 0.7}>
                      {active && <animate attributeName="r" values={`${rG - 2};${rG + 3};${rG - 2}`} dur="1.7s" repeatCount="indefinite" />}
                    </circle>
                  </g>
                );
              })()}
              {isPulse && (
                <g pointerEvents="none" data-testid="loc-highlight" data-loc={l.id}>
                  <circle r={rr + 24} fill="none" stroke="#ffd970" strokeWidth={10}>
                    <animate attributeName="r" values={`${rr + 18};${rr + 70};${rr + 18}`} dur="1.1s" repeatCount="indefinite" />
                    <animate attributeName="stroke-opacity" values="1;0.15;1" dur="1.1s" repeatCount="indefinite" />
                  </circle>
                  <circle r={rr + 24} fill="none" stroke="#ffd970" strokeWidth={6} />
                </g>
              )}
              {influence > 0 && <circle r={rr + 2} fill={infColor} fillOpacity={0.10 + infLevel * 0.07} stroke={infColor} strokeWidth={4} strokeOpacity={0.35 + infLevel * 0.14} />}
              {CAL && <circle r={10} fill="#ff2d2d" stroke="#000" strokeWidth={2} />}

              {/* "+" pip: this location will accept one more influence token
                  right now (mid-game Place Influence action, or Setup). */}
              {isPlaceTarget && (
                <g transform={`translate(0,${-(rr + 46)})`} style={{ cursor: onPlaceInfluence ? 'pointer' : undefined }}
                  onClick={(e) => { e.stopPropagation(); if (!drag.current?.moved) onPlaceInfluence?.(l.id); }}>
                  <circle r={17} fill="#e0574a" stroke="#1a0303" strokeWidth={3} />
                  <text y={6} textAnchor="middle" fontSize={22} fontWeight={700} fill="#fff" pointerEvents="none">+</text>
                </g>
              )}

              {/* "◉" pip: Sauron's selected monster/minion may be spawned here right now. */}
              {isCommandTarget && (
                <g transform={`translate(0,${-(rr + 46)})`} pointerEvents="none">
                  <circle r={17} fill="#3ab86a" stroke="#0a2313" strokeWidth={3} />
                  <text y={6} textAnchor="middle" fontSize={18} fontWeight={700} fill="#fff">◉</text>
                </g>
              )}

              {/* "→" pip: Sauron's selected figure may move here right now
                  (Command action's Move sub-flow). */}
              {isMoveFigureTarget && (
                <g transform={`translate(0,${-(rr + 46)})`} pointerEvents="none">
                  <circle r={17} fill="#4a7ee0" stroke="#0a1a33" strokeWidth={3} />
                  <text y={6} textAnchor="middle" fontSize={20} fontWeight={700} fill="#fff">→</text>
                </g>
              )}

              {/* figure cluster, centered on the node (nudged slightly below dead-centre) */}
              {shown.map((c, i) => renderChip(c, startX + i * (T + gap), figY, T, s))}
              {overflow > 0 && (() => {
                const cx = startX + shown.length * (T + gap);
                return (
                  <g transform={`translate(${cx},${figY})`}>
                    <rect x={-T / 2} y={-T / 2} width={T} height={T} rx={T * 0.18} fill="#141014" stroke="#c8b890" strokeWidth={Math.max(2, 3 * s)} />
                    <text y={T * 0.16} textAnchor="middle" fontSize={T * 0.4} fontWeight={700} fill="#f0e2c0">+{overflow}</text>
                  </g>
                );
              })()}

              {/* influence badge (top-left): white number on the red band */}
              {influence > 0 && (
                <g transform={`translate(${-(rr - 2)},${-(rr - 2)})`}>
                  <circle r={13 * s} fill={infColor} stroke="#1a0303" strokeWidth={3 * s} />
                  <text y={5 * s} textAnchor="middle" fontSize={17 * s} fontWeight={700} fill="#ffffff">{influence}</text>
                </g>
              )}

              {/* hero Quest marker (top-right): a small portrait of the hero(es)
                  whose Starting/Advanced quest objective is here */}
              {questHeroes.length > 0 && (() => {
                const qx = rr - 2, qy = -(rr - 2), r = 14 * s;
                const first = questHeroes[0];
                const face = heroArt(first)?.figure;
                const extra = questHeroes.length - 1;
                return (
                  <g transform={`translate(${qx},${qy})`}>
                    <title>{`Quest objective: ${questHeroes.map((h) => cat.heroes[h]?.name ?? h).join(', ')}`}</title>
                    {/* easily-visible pulsing glow so the objective stands out */}
                    <circle r={r + 9 * s} fill="#7dffa0" fillOpacity={0.22} stroke="#7dffa0" strokeWidth={3 * s} strokeOpacity={0.85}>
                      <animate attributeName="r" values={`${r + 6 * s};${r + 12 * s};${r + 6 * s}`} dur="1.6s" repeatCount="indefinite" />
                      <animate attributeName="stroke-opacity" values="0.9;0.3;0.9" dur="1.6s" repeatCount="indefinite" />
                    </circle>
                    <circle r={r + 2 * s} fill="#1e6b2e" stroke="#8fe6a0" strokeWidth={3 * s} />
                    {face
                      ? <image href={face} x={-r} y={-r} width={r * 2} height={r * 2}
                          preserveAspectRatio="xMidYMin slice" style={{ clipPath: 'inset(0 round 50%)' }} />
                      : <text y={5 * s} textAnchor="middle" fontSize={15 * s} fontWeight={700} fill="#eafaea">
                          {(cat.heroes[first]?.name ?? first)[0]}</text>}
                    <circle r={r} fill="none" stroke={heroColor(first)} strokeWidth={3 * s} />
                    {extra > 0 && (
                      <g transform={`translate(${r * 0.7},${r * 0.7})`}>
                        <circle r={9 * s} fill="#1e6b2e" stroke="#8fe6a0" strokeWidth={2 * s} />
                        <text y={4 * s} textAnchor="middle" fontSize={12 * s} fontWeight={700} fill="#eafaea">+{extra}</text>
                      </g>
                    )}
                  </g>
                );
              })()}

              {/* Encounter-substitution quest (left-middle, crimson ⚔): exploring here
                  draws a combat against the quest's foe INSTEAD of Encounter cards. */}
              {(() => {
                const subs = state.heroes.flatMap((h) => (h.quests?.combats ?? [])
                  .filter((c) => c.location === l.id && (() => {
                    const q = cat.quests[c.questId];
                    return q?.type === 'Advanced Quest' ? !h.quests?.advancedDone : !h.quests?.startingDone;
                  })())
                  .map((c) => ({ hero: h.id, monster: c.monster })));
                if (!subs.length) return null;
                const r = 14 * s;
                return (
                  <g transform={`translate(${-(rr + 4)},${-6 * s})`}>
                    <title>{subs.map((x) => `${cat.heroes[x.hero]?.name ?? x.hero}'s quest: exploring here → combat ${cat.monsters[x.monster]?.name ?? x.monster} instead of Encounter cards`).join('\n')}</title>
                    <circle r={r + 2 * s} fill="#7a1d14" stroke="#ffb09c" strokeWidth={3 * s} />
                    <text y={6 * s} textAnchor="middle" fontSize={17 * s} fill="#fff">⚔</text>
                  </g>
                );
              })()}

              {/* active event marker (bottom-right, green): an event-deck plot
                  sits here — a hero can Explore this location to discard it */}
              {eventPlotsHere.length > 0 && (() => {
                const ex = rr - 2, ey = rr - 2, r = 13 * s;
                const plot = cat.plots.find((p) => p.id === eventPlotsHere[0].eventId);
                const ev = plot ? undefined : cat.events.find((x) => x.id === eventPlotsHere[0].eventId);
                return (
                  <g transform={`translate(${ex},${ey})`}>
                    <title>{`Active event: ${plot?.name ?? ev?.name ?? eventPlotsHere[0].eventId}\n${plot?.effect ?? ev?.text ?? ''}\n(Explore here to ${plot ? 'discard' : 'resolve'})`}</title>
                    <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={3 * s} transform="rotate(45)"
                      fill="#1e6b2e" stroke="#8fe6a0" strokeWidth={3 * s} />
                    <text y={5 * s} textAnchor="middle" fontSize={15 * s} fontWeight={700} fill="#eafaea">!</text>
                  </g>
                );
              })()}

              {/* favor badge (bottom-left, mirroring the top-left influence badge) */}
              {favor > 0 && (() => {
                const art = token('favor');
                const fx = -(rr - 2), fy = rr - 2;
                return art
                  ? <g transform={`translate(${fx},${fy})`} data-testid="favor-badge" data-loc={l.id}>
                      <title>{`Favor tokens: ${favor}`}</title>
                      <circle r={30 * s} fill="#ffd970" fillOpacity={0.3} stroke="#ffd970" strokeWidth={3 * s}>
                        <animate attributeName="stroke-opacity" values="1;0.35;1" dur="1.8s" repeatCount="indefinite" />
                      </circle>
                      <image href={art} x={-24 * s} y={-24 * s} width={48 * s} height={48 * s} />
                      <circle cx={20 * s} cy={-18 * s} r={11 * s} fill="#3a2c08" stroke="#ffd970" strokeWidth={2 * s} />
                      <text x={20 * s} y={-12 * s} textAnchor="middle" fontSize={16 * s} fontWeight={700} fill="#ffe9a0">{favor}</text>
                    </g>
                  : <g transform={`translate(${fx},${fy})`} data-testid="favor-badge" data-loc={l.id}>
                      <title>{`Favor tokens: ${favor}`}</title>
                      <circle r={30 * s} fill="#ffd970" fillOpacity={0.3} stroke="#ffd970" strokeWidth={3 * s}>
                        <animate attributeName="stroke-opacity" values="1;0.35;1" dur="1.8s" repeatCount="indefinite" />
                      </circle>
                      <circle r={22 * s} fill="#d8b24a" stroke="#5a4410" strokeWidth={3 * s} />
                      <text y={9 * s} textAnchor="middle" fontSize={26 * s} fontWeight={700} fill="#3a2c08">{favor}</text>
                    </g>;
              })()}

              {/* active Sauron plot marker (red numbered token): a plot on the
                  tower is anchored to this location — placed top-centre, above
                  the node, its number matching the plot's tower slot (1–3). */}
              {(() => {
                const pidx = (state.sauron.activePlots ?? []).findIndex((m) => m.location === l.id);
                if (pidx < 0) return null;
                const pm = (state.sauron.activePlots ?? [])[pidx];
                const plot = cat.plots.find((p) => p.id === pm.eventId);
                const img = token('plotMarker' + (pidx + 1));
                const w = 64 * s, my = -(rr + 22 * s);
                return (
                  <g transform={`translate(0,${my})`} style={{ cursor: 'help' }}>
                    <title>{`Active plot ${pidx + 1}: ${plot?.name ?? pm.eventId}\n${plot?.affectsText ?? ''}`}</title>
                    <circle r={w * 0.62} fill="#ff5a4a" fillOpacity={0.25} stroke="#ff5a4a" strokeWidth={3 * s} data-testid="plot-badge" data-loc={l.id}>
                      <animate attributeName="stroke-opacity" values="1;0.35;1" dur="1.8s" repeatCount="indefinite" />
                    </circle>
                    {img
                      ? <image href={img} x={-w / 2} y={-w / 2} width={w} height={w} preserveAspectRatio="xMidYMid meet" />
                      : (<g><circle r={24 * s} fill="#7a0f0f" stroke="#e8b0a0" strokeWidth={3 * s} />
                          <text y={9 * s} textAnchor="middle" fontSize={28 * s} fontWeight={700} fill="#ffe8e0">{pidx + 1}</text></g>)}
                  </g>
                );
              })()}

              {/* name label — HOVER-ONLY (rulebook feel: the board stays clean) */}
              {isHover && (() => {
                const fs = Math.max(16, 22 * s);
                const ly = -(T / 2 + 12 * s);
                return (
                  <g transform={`translate(0,${ly})`} pointerEvents="none">
                    <rect x={-(l.name.length * fs * 0.42 + 14) / 2} y={-fs - 8} width={l.name.length * fs * 0.42 + 14} height={fs + 12}
                      rx={7} fill="#1a120b" stroke="#6b5a3a" strokeWidth={2} opacity={0.95} />
                    <text x={0} y={-6} textAnchor="middle" fontSize={fs} fill="#f0e2c0">{l.name}</text>
                  </g>
                );
              })()}

              {/* Click hit overlay: when this node is a legal target for travel,
                  influence placement, Sauron's Move-figure destination, or a
                  Spawn/Deploy target, a transparent disc on TOP of any tokens
                  captures the click — otherwise a monster/influence chip's
                  inspect handler (which stops propagation) would swallow it
                  and the click could never reach the node's own handler.
                  Drawn last so it wins the hit test, for all four on-map
                  click-modes alike. */}
              {((isTarget && onMove) || (isPlaceTarget && onPlaceInfluence) || (isMoveFigureTarget && onMoveFigureTarget) || (isCommandTarget && onCommandTarget)) && (
                <circle r={rr} fill="transparent" style={{ cursor: 'pointer' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (drag.current?.moved) return;
                    if (isPlaceTarget) onPlaceInfluence?.(l.id);
                    else if (isMoveFigureTarget) onMoveFigureTarget?.(l.id);
                    else if (isCommandTarget) onCommandTarget?.(l.id);
                    else onMove?.(l.id);
                  }}>
                  <title>{isPlaceTarget ? `Place influence at ${l.name}` : isMoveFigureTarget ? `Move here: ${l.name}` : isCommandTarget ? `Target: ${l.name}` : `Travel to ${l.name}`}</title>
                </circle>
              )}
            </g>
          );
        })}

        {/* On-map deck piles: the printed deck spaces on the board art are
            clickable, opening the same reference almanac reached from the top
            Reference bar. Left column = the six regional Encounter decks; the
            Dark Tower = the Plot deck; the Shadow Pool box = Shadow cards.
            (Drawn before the tower so active plot cards keep their own hover.) */}
        {(() => {
          const openRef = (key: string) => window.dispatchEvent(new CustomEvent('meq-open-ref', { detail: key }));
          // The left column holds the six regional Encounter decks, stacked
          // top-to-bottom in this fixed printed order (identified by their card
          // back gem colours). Each slot opens that region's sub-tab directly.
          const encOrder = [
            'Haven',
            'Eriador and Enedwaith',
            'Rhudaur and Grey Mountains',
            'Mist Mountains and Mirkwood',
            'Rohan and Gondor',
            'Mordor and Brown Lands',
          ];
          const encTop = 1690, encH = 2320, bandH = encH / encOrder.length;
          const piles: { key: string; x: number; y: number; w: number; h: number; label: string }[] = [
            ...encOrder.map((region, i) => ({
              key: `encounters:${region}`, x: 70, y: Math.round(encTop + bandH * i),
              w: 500, h: Math.round(bandH), label: `${region} encounters`,
            })),
            // The Plot *deck* (the face-down draw pile) is the 4th, unnumbered
            // emblem frame at the foot of the tower, below the 3 numbered
            // active-plot slots. Its hotspot is kept to that frame only.
            { key: 'plots', x: 5436, y: 2385, w: 274, h: 470, label: 'Plot deck' },
            { key: 'shadow', x: 5175, y: 3638, w: 810, h: 517, label: 'Shadow Pool' },
          ];
          return (
            <g>
              {piles.map((p) => (
                <rect key={'pile' + p.key} x={p.x} y={p.y} width={p.w} height={p.h} rx={16}
                  fill="transparent" style={{ cursor: 'pointer' }}
                  onClick={(e) => { e.stopPropagation(); openRef(p.key); }}>
                  <title>{`${p.label} — click to open the ${p.key} reference`}</title>
                </rect>
              ))}
              {/* A small always-visible card-back + count badge marks the Plot
                  deck's dedicated spot (above the 3 numbered slots), so it
                  reads as "the deck lives here" rather than an invisible
                  hotspot a player has to discover by accident. */}
              {(() => {
                const n = state.sauron.plotDeck?.length ?? 0;
                const bx = 5436 + 274 / 2, by = 2385 + 470 / 2;
                return (
                  <g pointerEvents="none">
                    <rect x={bx - 60} y={by - 40} width={120} height={80} rx={8}
                      fill="#1a0d0d" stroke="#c0392b" strokeWidth={3} opacity={0.85} />
                    <text x={bx} y={by - 6} textAnchor="middle" fontSize={20} fontWeight={700} fill="#f0d0c0">🂠 Deck</text>
                    <text x={bx} y={by + 22} textAnchor="middle" fontSize={20} fontWeight={700} fill="#e8c078">{n} left</text>
                  </g>
                );
              })()}
            </g>
          );
        })()}

        {/* Interactive board furniture: the printed reference regions are
            clickable and open an info panel with their live state — the top
            Story track (turn, phase, every marker) and, at the tower's base,
            Sauron's Actions / Shadow Pool economy. */}
        {(() => {
          const st = state.story.sauron ?? { yellow: 0, red: 0, black: 0 };
          const R = STORY_FINALE;
          const storyInfo = () => inspect({
            title: 'Story Track', subtitle: `Turn ${state.story.turn} · ${state.phase}`,
            lines: [
              `Hero (green): space ${Math.min(R, state.story.sauronProgress ?? 0)}/${R}`,
              `Ring (yellow): space ${Math.min(R, st.yellow)}/${R}`,
              `War (red): space ${Math.min(R, st.red)}/${R}`,
              `Corruption (black): space ${Math.min(R, st.black)}/${R}`,
            ],
            text: 'Each Story Step (after turn 1) advances the Hero marker +2 and each active plot\'s coloured Sauron marker; a hero Rest also nudges Sauron\'s least-advanced marker +1. Whoever reaches FINALE on their track wins the game.',
          });
          const actionsInfo = () => inspect({
            title: 'Sauron Actions — the Eye', subtitle: 'Action Step economy',
            lines: [
              `Eye actions this step: ${state.sauronActionsLeft ?? '—'}`,
              `Shadow Pool (chest): ${state.sauron.influence}`,
              `Shadow hand: ${state.sauron.shadowHand?.length ?? 0} cards`,
              `Doctrine: ${state.sauron.doctrine ?? 'balanced'}`,
            ],
            text: 'During the Action Step Sauron spends Eye actions: (1) Gain influence — up to 2 into the Shadow Pool, the rest as extension; (2) Draw Shadow & Plot cards; (3) Command up to X minions/monster tokens (max 1 new monster token).',
          });
          const favorInfo = () => {
            const boardFavor = Object.values(state.map.favorAt ?? {}).reduce((a, b) => a + b, 0);
            const favorLocs = Object.entries(state.map.favorAt ?? {}).filter(([, n]) => n > 0);
            const chars = Object.entries(state.map.charactersAt ?? {}).flatMap(([lid, cs]) => (cs ?? []).map((c) => `${pretty(c)} at ${cat.locations[lid]?.name ?? lid}`));
            const allies = state.heroes.flatMap((hh) => (hh.allies ?? []).map((a) => `${pretty(a)} (with ${cat.heroes[hh.id]?.name ?? hh.id})`));
            const lines = state.heroes.map((hh) => `${cat.heroes[hh.id]?.name ?? hh.id}: ${hh.favor} favor${hh.bankedFavor ? ` (+${hh.bankedFavor} banked)` : ''}`);
            lines.push(`Favor tokens on the board: ${boardFavor}${favorLocs.length ? ` (${favorLocs.map(([l, n]) => `${cat.locations[l]?.name ?? l} ×${n}`).join(', ')})` : ''}`);
            if (allies.length) lines.push(`Allies recruited: ${allies.join(', ')}`);
            if (chars.length) lines.push(`Characters on the board: ${chars.join(', ')}`);
            inspect({
              title: 'Favor & Characters', subtitle: 'Hero economy',
              lines,
              text: 'Heroes earn Favor from quests and encounters and spend it to counter Sauron plots, redeem Corruption, and recruit Characters. Favor tokens dropped on the board are picked up with the free Retrieve Favor action. Recruited Characters become allies that travel with their hero.',
            });
          };
          const influenceInfo = () => {
            const li = state.sauron.locationInfluence ?? {};
            const total = Object.values(li).reduce((a, b) => a + b, 0);
            const spots = Object.entries(li).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
            const lines = [
              `Shadow Pool (chest): ${state.sauron.influence}`,
              `Influence on the map: ${total} across ${spots.length} location(s)`,
            ];
            for (const [lid, n] of spots.slice(0, 8)) lines.push(`  ${cat.locations[lid]?.name ?? lid}: ${n}`);
            if (spots.length > 8) lines.push(`  …and ${spots.length - 8} more`);
            inspect({
              title: 'Influence', subtitle: 'Sauron\'s reach',
              lines,
              text: 'Sauron places Influence on locations to make them perilous (heroes there draw Peril cards) and to fuel plots. Influence in the Shadow Pool (chest) is Sauron\'s spendable reserve. Heroes reduce influence through quests, encounters, and clearing effects.',
            });
          };
          const eventDeckInfo = () => {
            const missions = state.sauron.activeEventPlots ?? [];
            const lines = missions.length
              ? missions.map((m) => {
                  const p = cat.plots.find((x) => x.id === m.eventId);
                  const ev = p ? undefined : cat.events.find((x) => x.id === m.eventId);
                  return `${p?.name ?? ev?.name ?? m.eventId} — at ${cat.locations[m.location!]?.name ?? m.location}`;
                })
              : ['No Event-deck missions currently in play.'];
            inspect({
              title: 'Event Deck', subtitle: `${missions.length} active mission(s)`,
              lines,
              text: 'Event-deck missions (drawn from the Event deck) sit at their target location, advancing their coloured story marker every Story Step until a hero Explores that location to discard them.',
            });
          };
          const zones: { key: string; x: number; y: number; w: number; h: number; on: () => void; tip: string }[] = [
            { key: 'story', x: 2760, y: 40, w: 3200, h: 230, on: storyInfo, tip: 'Story track — turn, phase & markers' },
            { key: 'actions', x: 5130, y: 2960, w: 940, h: 700, on: actionsInfo, tip: 'Sauron Actions & Shadow Pool' },
            { key: 'favor', x: 1225, y: 90, w: 925, h: 480, on: favorInfo, tip: 'Favor & Characters — hero economy' },
            { key: 'influence', x: 1660, y: 3615, w: 915, h: 480, on: influenceInfo, tip: 'Influence — Sauron\'s reach' },
            { key: 'eventdeck', x: 2160, y: 40, w: 560, h: 230, on: eventDeckInfo, tip: 'Event deck — active missions' },
          ];
          const activeMissions = state.sauron.activeEventPlots ?? [];
          return (
            <g>
              {zones.map((z) => (
                <rect key={'zone' + z.key} x={z.x} y={z.y} width={z.w} height={z.h}
                  fill="transparent" style={{ cursor: 'pointer' }}
                  onClick={(e) => { e.stopPropagation(); z.on(); }}>
                  <title>{z.tip}</title>
                </rect>
              ))}
              {/* Event-deck badge (top-left, just left of the Story track): a
                  visible marker so an active Event-deck mission is not only
                  shown as an icon at its board location, but also flagged here
                  where the physical Event deck box sits. */}
              {activeMissions.length > 0 && (
                <g transform="translate(2440,155)" style={{ cursor: 'pointer' }}
                  onClick={(e) => { e.stopPropagation(); eventDeckInfo(); }}>
                  <title>{`Event Deck: ${activeMissions.length} active mission(s) — click for details`}</title>
                  <circle r={90} fill="#1e6b2e" stroke="#8fe6a0" strokeWidth={6} />
                  <text y={12} textAnchor="middle" fontSize={64} fontWeight={700} fill="#eafaea">{activeMissions.length}</text>
                </g>
              )}
            </g>
          );
        })()}

        {/* Current Event / Quest card slot (top-left): public information. Shows the
            latest Event card and, if one is in play, the latest event quest. */}
        {(() => {
          const lastEvId = state.sauron.activeEvents?.length
            ? state.sauron.activeEvents[state.sauron.activeEvents.length - 1].eventId
            : (state.sauron.eventDiscard ?? []).slice(-1)[0];
          const missions = state.sauron.activeEventPlots ?? [];
          const lastQ = missions[missions.length - 1];
          const evCard = lastEvId ? cat.events.find((e) => e.id === lastEvId) : undefined;
          const qPlot = lastQ ? cat.plots.find((x) => x.id === lastQ.eventId) : undefined;
          const qEv = lastQ && !qPlot ? cat.events.find((x) => x.id === lastQ.eventId) : undefined;
          const qName = qPlot?.name ?? qEv?.name;
          const qImg = qPlot ? plotArt(qPlot.image) : qEv ? eventArt(qEv.id) : '';
          const qLoc = lastQ?.location ? (cat.locations[lastQ.location]?.name ?? lastQ.location) : '?';
          const evImg = evCard ? eventArt(evCard.id) : '';
          if (!evCard && !lastQ) return null;
          const X = 92, Y = 124, W = 296, H = 478;
          return (
            <g>
              {evCard && (
                <g style={{ cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); inspect({ title: evCard.name, img: evImg, subtitle: 'Latest Event card', text: evCard.text ?? '' }); }}>
                  <title>{`Latest Event: ${evCard.name}`}</title>
                  {evImg
                    ? <image href={evImg} x={X} y={Y} width={W} height={lastQ ? H / 2 - 6 : H} preserveAspectRatio="xMidYMid meet" />
                    : <rect x={X} y={Y} width={W} height={lastQ ? H / 2 - 6 : H} fill="#2a1a10" stroke="#e8c078" strokeWidth={4} />}
                </g>
              )}
              {lastQ && (
                <g style={{ cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); inspect({ title: qName ?? lastQ.eventId, img: qImg || undefined, subtitle: `Latest quest · at ${qLoc}`, text: qPlot?.effect ?? qEv?.text ?? '' }); }}>
                  <title>{`Latest quest: ${qName ?? lastQ.eventId} (at ${qLoc})`}</title>
                  {qImg
                    ? <image href={qImg} x={X} y={evCard ? Y + H / 2 + 6 : Y} width={W} height={evCard ? H / 2 - 6 : H} preserveAspectRatio="xMidYMid meet" />
                    : <rect x={X} y={evCard ? Y + H / 2 + 6 : Y} width={W} height={evCard ? H / 2 - 6 : H} fill="#10281a" stroke="#8fe6a0" strokeWidth={4} />}
                </g>
              )}
            </g>
          );
        })()}

        {/* Minion reference cards (left column): the five printed minion cards
            are always inspectable — clicking any opens its description, so the
            player can review a minion's stats/ability whether it is deployed on
            the map, in reserve, or defeated. (Card bounds measured off the art;
            a reserve token, when present, is drawn on top with the same info.) */}
        {(() => {
          const cards: { id: string; y: number; h: number }[] = [
            { id: 'minion-black-serpent', y: 2400, h: 300 },
            { id: 'minion-mouth-of-sauron', y: 2740, h: 300 },
            { id: 'minion-gothmog', y: 3100, h: 300 },
            { id: 'minion-ringwraiths', y: 3450, h: 300 },
            { id: 'minion-witch-king', y: 3800, h: 370 },
          ];
          return (
            <g>
              {cards.map((c) => {
                const m = cat.minions[c.id];
                if (!m) return null;
                return (
                  <rect key={'mcard' + c.id} x={960} y={c.y} width={560} height={c.h}
                    fill="transparent" style={{ cursor: 'pointer' }}
                    onClick={(e) => { e.stopPropagation(); inspect({ title: m.name, img: minionArt(m.image), subtitle: 'Minion reference card', text: m.ability }); }}>
                    <title>{`${m.name} — click for its description`}</title>
                  </rect>
                );
              })}
            </g>
          );
        })()}

        {/* Sauron's Plot track — the three plot slots sit on the Dark Tower
            along the board's right edge (each slot bears Sauron's emblem in
            the board art, numbered 1–3 top→bottom). An active plot's card art
            overlays its slot; empty slots let the tower emblem show through.
            Clicking an empty slot just confirms it's empty — it does NOT open
            the full Plot deck browser (that's the dedicated 'plots' pile
            hotspot above slot 1, matching where the physical draw pile sits),
            so players don't mistake "no active plot here" for "browse the
            whole deck". */}
        {(() => {
          const active = state.sauron.activePlots ?? [];
          const cx = 5573, w = 280, h = 470;           // tower plot-slot geometry — measured off the printed frames
          const ys = [822, 1424, 2023];                // slot centres, top → bottom
          return (
            <g pointerEvents="none">
              {ys.map((cy, i) => {
                const pm = active[i];
                const p = pm ? cat.plots.find((x) => x.id === pm.eventId) : undefined;
                const img = p ? plotArt(p.image) : '';
                const x = cx - w / 2, y = cy - h / 2;
                if (!p) {
                  return (
                    <rect key={'plotslot' + i} x={x} y={y} width={w} height={h} rx={10}
                      fill="transparent" stroke="#6b4a3a" strokeWidth={2} strokeDasharray="10 8" opacity={0.4}
                      pointerEvents="auto" style={{ cursor: 'pointer' }}
                      onClick={(e) => { e.stopPropagation(); inspect({ title: `Plot slot ${i + 1}`, subtitle: 'Empty',
                        text: 'No plot is currently active in this slot. Sauron reveals plots from his Plot deck during the Action Step.' }); }}>
                      <title>{`Plot slot ${i + 1} — empty`}</title>
                    </rect>
                  );
                }
                return (
                  <g key={'plotslot' + i} pointerEvents="auto" style={{ cursor: 'pointer' }}
                    onClick={(e) => { e.stopPropagation(); inspect({ title: p.name, img, subtitle: `Active Plot ${i + 1}`,
                      lines: [`Affects: ${p.affectsText || '—'}`, `Favor to counter: ${p.favorToCounter ?? '—'}`], text: p.effect || '' }); }}>
                    <title>{`${p.name}\nAffects: ${p.affectsText || '—'}\nFavor to counter: ${p.favorToCounter ?? '—'}\n\n${p.effect || ''}`}</title>
                    <rect x={x} y={y} width={w} height={h} rx={10}
                      fill="#1a0d0d" stroke="#c0392b" strokeWidth={5} opacity={0.97} />
                    {img && (
                      <image href={img} x={x + 3} y={y + 3} width={w - 6} height={h - 6}
                        preserveAspectRatio="xMidYMid slice" style={{ clipPath: `inset(0 round 8px)` }} />
                    )}
                    <text x={cx} y={y - 12} textAnchor="middle" fontSize={22} fontWeight={700}
                      fill="#f0d0c0">{p.name}</text>
                  </g>
                );
              })}
            </g>
          );
        })()}

        {/* Sauron's Actions & Shadow Pool — live overlays at the tower's base
            (same spots as the clickable 'actions'/'shadow' hotspots above),
            drawn in the same always-visible style as the Plot track: no click
            needed to see the current state, though the hotspots remain for a
            full breakdown. Eye tokens (👁 covered / plain number = open) mirror
            CounterBar's EyeTracksViz; the Shadow Pool box shows the same
            board-photo art (0..12 tokens) used in the top HUD. */}
        {(() => {
          const eye = state.sauron.eye ?? { influence: 0, draw: 0, command: 0 };
          // The nine printed action spaces sit in ONE row (y≈3406), three per
          // track, left→right: Place Influence 6·5·4, Draw 2·2·1, Command 3·2·1.
          // Centres measured off the board art.
          const tracks: { key: 'influence' | 'draw' | 'command'; label: string; xs: number[]; slots: number[] }[] = [
            { key: 'influence', label: 'Place Influence', xs: [5171, 5269, 5364], slots: [6, 5, 4] },
            { key: 'draw', label: 'Draw Shadow & Plot', xs: [5480, 5578, 5669], slots: [2, 2, 1] },
            { key: 'command', label: 'Command', xs: [5791, 5883, 5981], slots: [3, 2, 1] },
          ];
          const rowY = 3406, rr = 46;
          const left = state.sauronActionsLeft ?? 0;
          const max = state.sauronActionsMax ?? 0;
          const spending = state.phase === 'SauronMinions' && left > 0 && !state.sauronPending;
          const openShadowRef = () => window.dispatchEvent(new CustomEvent('meq-open-ref', { detail: 'shadow' }));
          const sx = 5175, sy = 3638, sw = 810, sh = 517;
          return (
            <g pointerEvents="none">
              {max > 0 && (
                <text x={5571} y={3290} textAnchor="middle" fontSize={30} fontWeight={700} fill="#fff"
                  stroke="#1a0d0d" strokeWidth={6} paintOrder="stroke">
                  Actions: {max - left}/{max} used
                </text>
              )}
              {tracks.map((tr) => {
                const covered = eye[tr.key];
                return (
                  <g key={'eyetrack' + tr.key}>
                    <title>{`${tr.label}: ${covered}/3 spaces covered`}</title>
                    {tr.xs.map((cx, i) => {
                      const on = i < covered;
                      const next = spending && i === covered; // the space the next action would cover
                      return (
                        <g key={i}>
                          {on && <circle cx={cx} cy={rowY} r={rr} fill="#7a1d14" stroke="#ffb09c" strokeWidth={5} opacity={0.88} />}
                          {on && <text x={cx} y={rowY + 14} textAnchor="middle" fontSize={44}>👁</text>}
                          {next && <circle cx={cx} cy={rowY} r={rr + 6} fill="none" stroke="#ffd35c" strokeWidth={7} strokeDasharray="14 8">
                            <animate attributeName="opacity" values="1;0.25;1" dur="1.4s" repeatCount="indefinite" />
                          </circle>}
                          {next && onBeginAction && (
                            <circle cx={cx} cy={rowY} r={rr + 6} fill="transparent" pointerEvents="auto" style={{ cursor: 'pointer' }}
                              onClick={(e) => { e.stopPropagation(); if (!drag.current?.moved) onBeginAction(tr.key); }}>
                              <title>{`Start action: ${tr.label}`}</title>
                            </circle>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}
              <g pointerEvents="auto" style={{ cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); openShadowRef(); }}>
                <image href={shadowPoolArt(state.sauron.influence)} x={sx} y={sy} width={sw} height={sh}
                  preserveAspectRatio="xMidYMid slice" style={{ clipPath: `inset(0 round 12px)` }} />
                <title>{`Shadow Pool — ${Math.min(12, state.sauron.influence)} influence placed (chest: ${state.sauron.influence})`}</title>
              </g>
            </g>
          );
        })()}

        {/* Story-track markers on the physical track along the board's top edge:
            the Hero (green) marker and Sauron's three story markers — Ring
            (yellow), War/Military (red), Corruption (black). Space 0 = START
            (x2774, measured as the true centre of the printed START cell —
            NOT ~2867, which sat ~90px into cell 1 and made the marker cluster
            straddle the START/cell-1 boundary) … space 18 = FINALE (~x5865);
            cells are evenly spaced so each marker interpolates linearly.
            Markers are fanned in a tight 2×2 so a shared space stays legible
            without spilling into the neighbouring cell. */}
        {(() => {
          const xS = 2774, xF = 5865, ty = 150, R = STORY_FINALE;
          const st = state.story.sauron ?? { yellow: 0, red: 0, black: 0 };
          // Linear map: space 0 sits centred in the START cell (xS), space R on
          // FINALE (xF). The four markers are kept legible by their 2×2 fan —
          // sized/offset generously (board art is ~6100px wide) so they read
          // clearly even zoomed far out, and never crowd across a cell boundary.
          const at = (v: number) => xS + (xF - xS) * (Math.max(0, Math.min(R, v)) / R);
          const heroImg = token('heroStoryMarker');
          const markers = [
            { k: 'hero', v: state.story.sauronProgress ?? 0, fill: '#3a9d4a', dx: -26, dy: -26, init: 'H', name: 'Hero', img: heroImg },
            { k: 'ring', v: st.yellow, fill: '#d9b32b', dx: 26, dy: -26, init: 'R', name: 'Ring', img: token('sauronStoryMarkerYellow') },
            { k: 'war', v: st.red, fill: '#b23b3b', dx: -26, dy: 26, init: 'W', name: 'War', img: token('sauronStoryMarkerRed') },
            { k: 'corruption', v: st.black, fill: '#3a3a44', dx: 26, dy: 26, init: 'C', name: 'Corruption', img: token('sauronStoryMarkerBlack') },
          ];
          const r = 22;
          return (
            <g pointerEvents="none">
              {markers.map((m) => {
                const cx = at(m.v) + m.dx, cy = ty + m.dy;
                return (
                  <g key={'story' + m.k}>
                    <title>{`${m.name} marker — space ${Math.max(0, Math.min(R, m.v))}/${R}`}</title>
                    {m.img
                      ? <image href={m.img} x={cx - r} y={cy - r} width={r * 2} height={r * 2} preserveAspectRatio="xMidYMid meet" />
                      : <><circle cx={cx} cy={cy} r={r} fill={m.fill} stroke="#1a120b" strokeWidth={3} opacity={0.97} />
                          <text x={cx} y={cy + 7} textAnchor="middle" fontSize={22} fontWeight={700} fill="#f7efd8">{m.init}</text></>}
                  </g>
                );
              })}
            </g>
          );
        })()}

        {/* "Favor and Characters" box (top-left of the board art): recruited
            allies travel WITH their hero rather than sitting on a location, so
            they have no map node — they gather here as portrait chips, ringed in
            their hero's colour. (Box interior measured off the art.) */}
        {(() => {
          const allies: { ally: string; heroId: string }[] = [];
          for (const hh of state.heroes) for (const a of hh.allies ?? []) allies.push({ ally: a, heroId: hh.id });
          if (!allies.length) return null;
          const bx0 = 1315, by0 = 175, bw = 875, csz = 96, gap = 20;
          const cols = Math.max(1, Math.floor((bw + gap) / (csz + gap)));
          const rC = csz / 2;
          return (
            <g>
              {allies.map((a, i) => {
                const col = i % cols, row = Math.floor(i / cols);
                const cx = bx0 + rC + col * (csz + gap);
                const cy = by0 + rC + row * (csz + gap);
                const art = characterArt(a.ally);
                return (
                  <g key={'ally' + a.ally + i} transform={`translate(${cx},${cy})`} style={{ cursor: 'help' }}
                    onClick={(e) => { e.stopPropagation(); inspect({ title: pretty(a.ally), img: art, subtitle: `Ally · with ${cat.heroes[a.heroId]?.name ?? a.heroId}` }); }}>
                    <title>{`${pretty(a.ally)} — ally travelling with ${cat.heroes[a.heroId]?.name ?? a.heroId}`}</title>
                    <circle r={rC + 3} fill="#140f0a" stroke={heroColor(a.heroId)} strokeWidth={5} />
                    {art
                      ? <image href={art} x={-rC} y={-rC} width={csz} height={csz} preserveAspectRatio="xMidYMid slice" style={{ clipPath: 'inset(0 round 50%)' }} />
                      : <text y={9} textAnchor="middle" fontSize={40} fontWeight={700} fill="#cfe0ea">{pretty(a.ally)[0]}</text>}
                  </g>
                );
              })}
            </g>
          );
        })()}

        {/* Off-board minions rest on their printed reference cards (left column):
            a minion not deployed on the map — never spawned yet, or defeated and
            returned to reserve — shows as a token over its description card so
            the player sees which minions are still off the board. (Card portrait
            centres measured off the art.) */}
        {(() => {
          const reserve = new Set(reserveMinions(state, cat));
          if (!reserve.size) return null;
          const slot: Record<string, { x: number; y: number }> = {
            'minion-black-serpent': { x: 1030, y: 2520 },
            'minion-mouth-of-sauron': { x: 1030, y: 2895 },
            'minion-gothmog': { x: 1030, y: 3255 },
            'minion-ringwraiths': { x: 1030, y: 3620 },
            'minion-witch-king': { x: 1030, y: 3965 },
          };
          const rC = 66;
          return (
            <g>
              {Object.entries(slot).map(([mid, p]) => {
                if (!reserve.has(mid)) return null;
                const m = cat.minions[mid];
                const art = m ? minionArt(m.image) : '';
                return (
                  <g key={'rsv' + mid} transform={`translate(${p.x},${p.y})`} style={{ cursor: 'help' }}
                    onClick={(e) => { e.stopPropagation(); if (m) inspect({ title: m.name, img: art, subtitle: `Minion (in reserve — not on the board)`, text: m.ability }); }}>
                    <title>{`${m?.name ?? mid} — in reserve (not on the board)`}</title>
                    <circle r={rC + 3} fill="#140f0a" stroke={MINION_BORDER} strokeWidth={5} opacity={0.97} />
                    {art
                      ? <image href={art} x={-rC} y={-rC} width={rC * 2} height={rC * 2} preserveAspectRatio="xMidYMid meet" style={{ clipPath: 'inset(0 round 50%)' }} />
                      : <text y={9} textAnchor="middle" fontSize={34} fontWeight={700} fill="#e8c0b0">{(m?.name ?? '?')[0]}</text>}
                  </g>
                );
              })}
            </g>
          );
        })()}

        {/* Hover overlay: a detailed panel of every figure at the hovered node,
            drawn last so it sits above neighbouring nodes even when crowded. */}
        {(() => {
          if (!hover) return null;
          const l = cat.locations[hover];
          if (!l) return null;
          const figs = buildFigs(hover);
          if (figs.length < 2) return null; // single/empty nodes: the inline label is enough
          const rowH = 34, pad = 10, iconW = 28;
          const bw = 210, bh = pad * 2 + 24 + figs.length * rowH;
          const bx = l.coords.x + 40, by = l.coords.y - bh / 2;
          return (
            <g pointerEvents="none">
              <rect x={bx} y={by} width={bw} height={bh} rx={10} fill="#140f0a" stroke="#8a734a" strokeWidth={2.5} opacity={0.97} />
              <text x={bx + pad} y={by + pad + 16} fontSize={20} fontWeight={700} fill="#f0e2c0">{l.name}</text>
              {figs.map((c, i) => {
                const ry = by + pad + 24 + i * rowH;
                return (
                  <g key={c.key} transform={`translate(${bx + pad},${ry})`}>
                    {c.art
                      ? <image href={c.art} x={0} y={0} width={iconW} height={iconW} preserveAspectRatio="xMidYMid slice" style={{ clipPath: 'inset(0 round 5px)' }} />
                      : <><rect x={0} y={0} width={iconW} height={iconW} rx={5} fill={c.fill} /><text x={iconW / 2} y={iconW * 0.68} textAnchor="middle" fontSize={16} fontWeight={700} fill="#f0e2c0">{c.init}</text></>}
                    <rect x={0} y={0} width={iconW} height={iconW} rx={5} fill="none" stroke={c.border} strokeWidth={2.5} />
                    <text x={iconW + 8} y={iconW * 0.72} fontSize={17} fill="#e8dcc0">{c.label}{c.count > 1 ? ` ×${c.count}` : ''}</text>
                  </g>
                );
              })}
            </g>
          );
        })()}

        {/* "−" pips (top layer so no hotspot covers them): one beside each "+" on locations
            holding a token placed during THIS setup / Place Influence action. */}
        {onExtractInfluence && locs.filter((l) => extractSet.has(l.id)).map((l) => (
          <g key={`ex-${l.id}`} transform={`translate(${l.coords.x + (placeSet.has(l.id) ? 44 : 0)},${l.coords.y - 136})`}
            style={{ cursor: 'pointer' }}
            onClick={(e) => { e.stopPropagation(); if (!drag.current?.moved) onExtractInfluence(l.id); }}>
            <title>{`Take back influence placed at ${l.name}`}</title>
            <circle r={17} fill="#3a3a3a" stroke="#e8d9b0" strokeWidth={3} />
            <text y={6} textAnchor="middle" fontSize={26} fontWeight={700} fill="#fff" pointerEvents="none">−</text>
          </g>
        ))}
        </g>
      </svg>
    </div>
  );
}
