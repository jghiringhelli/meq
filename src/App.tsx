import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { loadCatalog } from './data/loadAssets';
import type { Catalog, CombatSummary, GameState, HeroId, MonsterId, Side } from './engine/types';
import {
  newGame, legalMoves, engageableMonsters, canExplore,
  favorHere, charactersHere, plotHere, canCleanse, canDarkPath, canCompleteQuest, otherHeroesHere,
  canDiscardPlot, plotCounterCost,
  canSurvey, moveTargets as moveTargetsFor, sauronCommandTargets, moveOptions, resolveChoice,
} from './engine/game';
import { applyAction, type Action } from './engine/actions';
import { autoResolvePendingTree } from './engine/combat';
import { choosePeril } from './engine/sauronmech';
import Board from './play/Board';
import CounterBar from './play/CounterBar';
import PlotRow from './play/PlotRow';
import ActivePanel, { activeCount } from './play/ActivePanel';
import DeckBar from './play/DeckBar';
import RefTabs from './play/RefTabs';
import HeroPanel from './play/HeroPanel';
import HeroesIntel from './play/HeroesIntel';
import CombatBoard from './play/CombatBoard';
import ChoiceModal from './play/ChoiceModal';
import CombatSummaryModal from './play/CombatSummaryModal';
import PhaseTracker from './play/PhaseTracker';
import LocatorPanel from './play/LocatorPanel';
import EncounterPanel from './play/EncounterPanel';
import RevealTray from './play/RevealTray';
import LogPane from './play/LogPane';
import NotesPanel from './play/NotesPanel';
import NewGameSetup from './play/NewGameSetup';
import SauronPanel from './play/SauronPanel';
import SauronSummary from './play/SauronSummary';
import MissionPanel from './play/MissionPanel';
import ShareGame from './play/ShareGame';
import { evalMission } from './engine/missions';
import TurnCycle from './play/TurnCycle';
import { JoinScreen, NetPanel } from './play/NetPanel';
import ArtLoader from './play/ArtLoader';
import AboutTutorial from './play/AboutTutorial';
import SmartNext from './play/SmartNext';
import Collapsible from './play/Collapsible';
import TravelModal from './play/TravelModal';
import { useInspect } from './play/CardInspector';
import ReportBugModal from './play/ReportBugModal';
import { toast } from './play/Toast';
import { loadHeroStepMode, saveHeroStepMode, playHeroTurnSummary, type HeroStepMode } from './play/heroSummary';
import DialogFocus from './play/DialogFocus';
import { getUserArt, heroArt } from './data/art';
import { pendingHeroTasks } from './engine/turnTasks';
import { placementTargets } from './engine/influence';
import { advanceHeroSide, aiChoice, applyHeroAction, describeHeroAction, missionAware, mulberry32 } from './engine/heroAI';
import type { HeroAction } from './engine/heroAI';
import { useGameSession } from './net/session';
import { emptyRoster, rolesOf, mayDispatch, SAURON_ROLE, markDisconnected, markReconnected, isAiHeroRole, aiHeroesFromRoster, type Roster } from './net/roles';
import { redactFor } from './net/redact';
import { applyRemoteAction, checkRemoteAction, rejectionMessage, claimRole as hostClaimRole, dropPlayer } from './net/host';
import {
  saveGame, loadSavedGame, recordCompletedGame, listSavedGames, deleteSavedGame,
  loadHistory, type HistoryEntry,
} from './play/persistence';

/** Renders into one of the two fixed dock containers (top / bottom) so stacked banners and panels never overlap. */
function Docked({ el, className, children }: { el: HTMLElement | null; className: string; children: ReactNode }) {
  return el ? createPortal(<div className={className}>{children}</div>, el) : null;
}

/** A freshly hosted game: the host starts out holding whichever side they chose to play. */
function initialHostRoster(empty: Roster, s: GameState): Roster {
  if (s.humanSide === 'Sauron') return hostClaimRole(empty, s, 'host', 'Host', SAURON_ROLE, false) ?? empty;
  if (s.humanSide === 'Hero') {
    return s.heroes.reduce<Roster>((r, h) => hostClaimRole(r, s, 'host', 'Host', h.id, false) ?? r, empty);
  }
  return empty;
}

export default function App() {
  const catalog = useMemo<Catalog | null>(() => {
    try { return loadCatalog(); } catch (e) { console.error(e); return null; }
  }, []);
  const [reportOpen, setReportOpen] = useState(false);
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 1e9));
  const [state, setState] = useState<GameState | null>(null);
  const [setup, setSetup] = useState(false);
  const [pendingHost, setPendingHost] = useState(false);
  const [joining, setJoining] = useState(false);
  const [saves, setSaves] = useState(() => listSavedGames());
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [artMatched, setArtMatched] = useState(() => (getUserArt() ? 1 : 0));
  const [travelTo, setTravelTo] = useState<string | null>(null);
  const [historyView, setHistoryView] = useState<CombatSummary | null>(null);
  const [focusMap, setFocusMap] = useState(() => {
    try { return localStorage.getItem('meq-focus-map') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('meq-focus-map', focusMap ? '1' : '0'); } catch { /* ignore */ }
  }, [focusMap]);
  // Per-section open/closed override for the reference/log rail (Collapsible):
  // when a section has no explicit entry here, it falls back to `!focusMap`
  // (collapsed by default in focus mode, expanded otherwise), so the global
  // toggle acts as a bulk collapse/expand while each chip stays individually
  // clickable to peek at just that one thing.
  const [panelOpen, setPanelOpen] = useState<Record<string, boolean>>({});
  const isPanelOpen = (key: string) => panelOpen[key] ?? ((key === 'mission' || key === 'sauronMission' || key === 'net' || key === 'heroesIntel' || key === 'sauronHand') && !focusMap);
  const togglePanel = (key: string) => setPanelOpen((m) => ({ ...m, [key]: !isPanelOpen(key) }));
  const toggleFocusMap = () => { setFocusMap((v) => !v); setPanelOpen({}); };
  const heroRng = useRef(mulberry32(0));
  // Sauron's Move-figure / Spawn-monster / Deploy-minion Command sub-actions:
  // the figure/monster/minion being acted on is picked in SauronPanel (lifted
  // up into this state so Board can highlight destinations), but the
  // DESTINATION is clicked directly on the map. Hoisted above every early
  // `return` below (landing/setup/join screens) — these hooks must run on
  // EVERY render regardless of whether `state` exists yet, or React throws
  // "Rendered more hooks than during the previous render" the instant a game
  // actually starts and the component's render path reaches further down.
  const [sauronMoveFigureSel, setSauronMoveFigureSel] = useState<{ kind: 'monster' | 'minion'; id: string; loc: string } | null>(null);
  // Human Sauron vs AI heroes: the heroes' turn is stepped one action at a time.
  // `act` is what they are about to do; `results` recaps what the last action did.
  const [heroPanel, setHeroPanel] = useState<
    { heroId?: HeroId; act?: HeroAction; text?: string; results: string[] } | null
  >(null);
  // 'step': a panel per AI hero action (Continue); 'summary': the AI heroes play the whole turn, then one dismissible recap.
  const [heroStepMode, setHeroStepModeState] = useState<HeroStepMode>(loadHeroStepMode);
  const setHeroStepMode = (m: HeroStepMode) => { setHeroStepModeState(m); saveHeroStepMode(m); setHeroPanel(null); };
  const [heroSummary, setHeroSummary] = useState<string[] | null>(null);
  const summaryFrom = useRef(-1);
  const [sauronMin, setSauronMin] = useState(false);
  const [topDock, setTopDock] = useState<HTMLElement | null>(null);
  const [bottomDock, setBottomDock] = useState<HTMLElement | null>(null);
  const [focusLoc, setFocusLoc] = useState<{ loc: string; n: number } | null>(null);
  const [previewLoc, setPreviewLoc] = useState<string | null>(null);
  const lastActLogLen = useRef(-1);
  // Recap window of what Sauron just did, shown once his turn ends.
  const [sauronReport, setSauronReport] = useState<string[] | null>(null);
  const sauronSeen = useRef(-1);
  useEffect(() => {
    if (!state) { sauronSeen.current = -1; return; }
    if (sauronSeen.current < 0 || sauronSeen.current > state.log.length) { sauronSeen.current = state.log.length; return; }
    if (state.activeSide !== 'Hero' || state.winner) return;
    const fresh = state.log.slice(sauronSeen.current);
    sauronSeen.current = state.log.length;
    const lines = fresh.filter((e) => e.side === 'Sauron' && e.type !== 'setup' && e.type !== 'phase').map((e) => e.detail);
    if (lines.length && state.humanSide !== 'Sauron') setSauronReport(lines);
  }, [state?.activeSide, state?.log.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (state?.activeSide === 'Sauron') { lastActLogLen.current = -1; summaryFrom.current = -1; }
  }, [state?.activeSide]);

  // ---- Multiplayer session (host-authoritative). Off by default (solo play). ----
  const [roster, setRoster] = useState<Roster | null>(null);
  const rosterRef = useRef<Roster | null>(null);
  rosterRef.current = roster;
  const stateRef = useRef<GameState | null>(null);
  stateRef.current = state;
  const netRef = useRef<ReturnType<typeof useGameSession> | null>(null);
  // A dropped connection doesn't instantly evict a player — give them a grace
  // window to reconnect (tab refresh, wifi hiccup) and resume their role(s)
  // automatically via their stable persistent id (see net/identity.ts),
  // instead of being treated as a stranger who has to re-claim their seat.
  const RECONNECT_GRACE_MS = 3 * 60 * 1000;
  const dropTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const net = useGameSession({
    onState: (s) => setState(s),
    onRoster: (r) => setRoster(r),
    onRemoteAction: (playerId, action) => {
      if (!catalog) return;
      const cur = stateRef.current;
      if (cur) {
        const res = checkRemoteAction(cur, rosterRef.current, catalog, playerId, action);
        if (!res.ok) {
          netRef.current?.sendRejected(playerId, rejectionMessage(res.reason));
          const who = netRef.current?.peers.find((p) => p.playerId === playerId)?.name ?? 'A player';
          toast(`${who}'s action was rejected (${res.reason}).`, 'info');
          return;
        }
      }
      setState((s) => (s ? applyRemoteAction(s, rosterRef.current, catalog, playerId, action) : s));
    },
    onRejected: (reason) => toast(reason, 'error'),
    onIdentityMismatch: () => toast('A connection was refused: identity mismatch.', 'error'),
    onJoin: (playerId) => {
      // Cancel any pending grace-period eviction — this persistent id is back.
      const pending = dropTimersRef.current.get(playerId);
      if (pending) { clearTimeout(pending); dropTimersRef.current.delete(playerId); }
      setRoster((r) => (r ? markReconnected(r, playerId) : r));
      const n = netRef.current; const s = stateRef.current; const r = rosterRef.current;
      if (n && s) n.broadcastState(s, viewFor(s, r));
      if (n && r) n.broadcastRoster(r);
    },
    onClaim: (playerId, name, role, release) => {
      setRoster((r) => {
        const s = stateRef.current; if (!s) return r;
        return hostClaimRole(r, s, playerId, name, role, release);
      });
    },
    onLeave: (playerId) => {
      const who = netRef.current?.peers.find((p) => p.playerId === playerId)?.name ?? 'A player';
      toast(`${who} disconnected — their seat is held for 3 minutes, then the AI takes over.`, 'info');
      // Reserve their role(s) — don't hand them to AI/open yet — and only
      // fully release after the grace window if they never come back.
      setRoster((r) => (r ? markDisconnected(r, playerId) : r));
      const timer = setTimeout(() => {
        setRoster((r) => (r ? dropPlayer(r, playerId) : r));
        dropTimersRef.current.delete(playerId);
      }, RECONNECT_GRACE_MS);
      dropTimersRef.current.set(playerId, timer);
    },
    onKicked: () => { toast('The host removed you from the game.', 'error'); setState(null); },
  });
  netRef.current = net;
  // Surface connection problems (hosting failure, lost host) as a toast.
  const lastNetError = useRef<string | null>(null);
  useEffect(() => {
    if (net.error && net.error !== lastNetError.current) toast(net.error, 'error');
    lastNetError.current = net.error;
  }, [net.error]);

  // Host: push authoritative state / roster to clients whenever they change.
  // Each client gets a REDACTED view (hidden hands/decks/missions stay on the host);
  // views depend on who holds which role, so a roster change re-sends the state too.
  const viewFor = (s: GameState, r: Roster | null) => (pid: string) =>
    redactFor(s, r && pid ? rolesOf(r, pid) : []);
  useEffect(() => {
    if (net.role === 'host' && state) net.broadcastState(state, viewFor(state, rosterRef.current));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, roster]);
  // Dev/test hook: expose the live GameState so e2e validation can read the full
  // engine state (and run the same invariant checks as the headless validator)
  // after every UI action. Never enabled in production builds.
  useEffect(() => {
    const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env ?? {};
    if (env.DEV) (window as unknown as { __MEQ_STATE__?: GameState | null }).__MEQ_STATE__ = state;
  }, [state]);
  useEffect(() => {
    if (net.role === 'host' && roster) net.broadcastRoster(roster);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roster]);
  // Host: keep the engine's `humanSide` flag in sync with who actually holds
  // the Sauron role online. The phase machine (advance(), sauronmech.ts,
  // encounter.ts combat-or-peril/shadow reactions) only knows this one
  // game-wide flag — it predates multiplayer and has no roster concept — so
  // whenever a connected human claims/releases Sauron post-setup, this is
  // what makes the engine actually pause and wait for their SauronPanel
  // clicks instead of silently auto-playing the whole turn via the AI.
  useEffect(() => {
    if (net.role !== 'host' || !roster) return;
    const sauronClaim = roster[SAURON_ROLE];
    const wantSide: Side = sauronClaim?.kind === 'human' ? 'Sauron' : 'Hero';
    // Per-hero control (mixed teams): a hero is human iff a human holds its role.
    setState((s) => {
      if (!s) return s;
      const ai = aiHeroesFromRoster(s, roster);
      const same = s.aiHeroes && s.aiHeroes.length === ai.length && s.aiHeroes.every((id, i) => id === ai[i]);
      return s.humanSide !== wantSide || !same ? { ...s, humanSide: wantSide, aiHeroes: ai } : s;
    });
  }, [net.role, roster]);

  // A hero's seat was released (or became AI) while a decision of theirs was open on
  // Sauron's turn (the Hero-side driver below is not running): the AI answers it.
  useEffect(() => {
    if (net.role !== 'host' || !roster || !catalog) return;
    setState((s) => {
      if (!s || s.winner || s.activeSide === 'Hero') return s;
      const t = s.pendingTree;
      if (t?.actor === 'hero' && isAiHeroRole(roster, t.heroId)) return autoResolvePendingTree(s, catalog);
      return s;
    });
  }, [net.role, roster, catalog, state?.pendingTree]);

  // Sauron's seat was released (the 3-minute grace expired) while a decision of his was open:
  // the AI answers it so the game cannot hang.
  useEffect(() => {
    if (net.role !== 'host' || !roster || !catalog) return;
    if (roster[SAURON_ROLE]?.kind === 'human') return;
    setState((s) => {
      if (!s || s.winner) return s;
      if (s.pendingTree?.actor === 'sauron') return autoResolvePendingTree(s, catalog);
      if (s.pendingShadowReaction) return applyAction(s, catalog, { t: 'shadowReaction', cardId: null, skip: 'turn' });
      if (s.pendingCombatOrPeril) return applyAction(s, catalog, { t: 'combatOrPeril', choice: 'combat' });
      if (s.pendingPerilPick?.applicable.length) return choosePeril(s, catalog, s.pendingPerilPick.applicable[0]);
      return s;
    });
  }, [net.role, roster, catalog, state?.pendingTree, state?.pendingShadowReaction, state?.pendingCombatOrPeril, state?.pendingPerilPick]);

  // Drive whichever hero roles are AI-controlled: in solo play (no roster)
  // that means the WHOLE hero side, only when a human plays Sauron (the
  // classic solo-vs-AI toggle). Online (host, with a roster) it's per-hero —
  // a role stays AI-driven only while nobody has claimed it (open/ai), or its
  // claimant is disconnected; a connected human owner always acts for
  // themselves via the normal dispatch path, so the AI can never race ahead
  // of them and "steal" their turn.
  const isAiHero = useCallback((heroId: HeroId): boolean => {
    if (net.role !== 'host') return state?.humanSide === 'Sauron';
    if (!roster) return true; // freshly hosted, nobody has claimed anything yet
    return isAiHeroRole(roster, heroId);
  }, [net.role, roster, state?.humanSide]);

  // A choice owed by an AI-controlled hero (e.g. Training picked during Sauron's Event
  // step) is made by the hero AI — the driver below only runs on the Hero side. Never
  // shown to a human Sauron: it would reveal the hero's cards.
  useEffect(() => {
    if (!catalog || !state || state.winner || net.role === 'client') return;
    const pc = state.pendingChoice;
    if (!pc || pc.seat === 'sauron' || state.activeSide === 'Hero') return;
    const hero = state.heroes.find((h) => h.seat === pc.seat);
    if (!hero || !isAiHero(hero.id)) return;
    setState(resolveChoice(state, catalog, aiChoice(state, catalog, missionAware, heroRng.current)));
  }, [catalog, state, net.role, isAiHero]);

  // Finale champion: when every hero is AI-driven (online, nobody claimed them) the AI picks
  // the strongest drawn hand, as the manual advises.
  useEffect(() => {
    if (!catalog || !state || state.winner || net.role === 'client') return;
    const p = state.pendingFinaleChampion;
    if (!p || !p.heroIds.every((id) => isAiHero(id))) return;
    const power = (id: HeroId) => (state.heroes.find((h) => h.id === id)?.hand ?? [])
      .reduce((n, c) => n + (catalog.combatCards[c]?.attack ?? 0) + (catalog.combatCards[c]?.defense ?? 0), 0);
    const best = [...p.heroIds].sort((a, b) => power(b) - power(a))[0];
    dispatch({ t: 'chooseChampion', heroId: best });
  }, [catalog, state, net.role, isAiHero]);

  useEffect(() => {
    if (!catalog || !state || state.winner) return;
    if (net.role === 'client') return;
    if (state.activeSide !== 'Hero') return;
    // Solo mode keeps the original all-or-nothing gate (no roster to consult).
    if (net.role !== 'host' && state.humanSide !== 'Sauron') return;
    // Online: only bother running the driver if some hero role actually needs
    // the AI right now — otherwise every hero present is human-controlled and
    // this is a no-op loop that would just spin every render.
    if (net.role === 'host' && !state.heroes.some((h) => isAiHero(h.id))) return;
    // Pause the AI hero driver ONLY for the decisions a human Sauron must make;
    // every other pending (hero choices, combat, encounters) is resolved inside
    // advanceHeroSide, so it must be allowed to run to reach/resume them.
    if (state.pendingCombatOrPeril || state.pendingPerilPick || state.pendingFinaleChampion || state.pendingShadowReaction) return;
    // Hero card decisions of an AI hero are resolved inside the driver; only Sauron's or a human hero's pause it.
    if (state.pendingTree && (state.pendingTree.actor === 'sauron' || !isAiHero(state.pendingTree.heroId))) return;
    // The interactive Setup influence placement precedes turn 1 entirely —
    // don't let the hero AI race ahead while a human Sauron is still laying
    // out the starting board.
    if (state.setupInfluencePending || state.setupHandPending) return;
    if (net.role !== 'host' && state.humanSide === 'Sauron' && heroStepMode === 'summary') {
      if (summaryFrom.current < 0 || summaryFrom.current > state.log.length) summaryFrom.current = state.log.length;
      const r = playHeroTurnSummary(state, catalog, missionAware, heroRng.current, isAiHero, summaryFrom.current);
      if (r.state !== state) {
        summaryFrom.current = r.state.log.length;
        setState(r.state);
        if (r.lines.length) setHeroSummary((old) => [...(old ?? []), ...r.lines]);
      }
      return;
    }
    if (net.role !== 'host' && state.humanSide === 'Sauron') {
      if (heroPanel?.act) return; // waiting for Sauron to press Continue
      const peek: { heroId?: HeroId; act?: HeroAction } = {};
      const next = advanceHeroSide(state, catalog, missionAware, heroRng.current, isAiHero, 5000, peek);
      const results = lastActLogLen.current < 0 ? [] : next.log.slice(lastActLogLen.current)
        .filter((e) => e.type !== 'phase' && e.type !== 'setup')
        .map((e) => e.detail);
      if (peek.act && peek.heroId) {
        setState(next);
        setHeroPanel({ heroId: peek.heroId, act: peek.act, text: describeHeroAction(next, catalog, peek.heroId, peek.act), results });
      } else {
        setState(next);
        if (results.length && !heroPanel) setHeroPanel({ results });
      }
      return;
    }
    const next = advanceHeroSide(state, catalog, missionAware, heroRng.current, isAiHero);
    setState(next);
  }, [catalog, state, net.role, isAiHero, heroPanel, heroStepMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Persist the in-progress game on every change; archive it when it ends.
  const saveWarned = useRef(false);
  useEffect(() => {
    if (!state) return;
    if (net.role === 'client') return;
    if (state.winner) {
      recordCompletedGame(seed, state);
      setHistory(loadHistory());
    } else if (!saveGame(seed, state)) {
      if (!saveWarned.current) {
        saveWarned.current = true;
        toast('Could not save your game (browser storage is full or blocked). Progress is kept only until you close the page.', 'error');
      }
    } else saveWarned.current = false;
  }, [state, seed]);

  const start = useCallback((heroIds?: HeroId[], humanSide: Side = 'Hero', startingPlotId?: string) => {
    if (!catalog) return;
    const fresh = Math.floor(Math.random() * 1e9);
    setSeed(fresh);
    heroRng.current = mulberry32(fresh ^ 0x9e3779b9);
    const s = newGame(catalog, fresh, heroIds, humanSide, humanSide === 'Sauron', startingPlotId);
    s.interactiveFinale = true;
    setState(s);
    setSetup(false);
    if (pendingHost) {
      setPendingHost(false);
      net.createHost().then(() => {
        // If the host picked "Sauron" on the setup screen, honor that as an
        // implicit self-claim of the role — otherwise the roster→humanSide
        // sync effect below would immediately flip it back to AI-Sauron,
        // since a freshly hosted roster starts with every role 'open'.
        const empty = emptyRoster(s);
        setRoster(initialHostRoster(empty, s));
      }).catch((e) => toast(`Could not host the game: ${e?.message ?? e}`, 'error'));
    }
  }, [catalog, pendingHost, net]);

  const joinGame = useCallback(async (code: string, name: string) => {
    // Drop any stale session (e.g. an earlier connection left open after "Main menu").
    if (net.role !== 'off' || net.connected) net.leave();
    try { await net.join(code, name); setJoining(false); }
    catch { /* error surfaced via net.error */ }
  }, [net]);

  // Drop transient per-game UI state whenever the game is replaced or abandoned, so an old
  // game's prompt can never be applied to the next one.
  const resetTransient = useCallback(() => {
    setHeroPanel(null); setHeroSummary(null); summaryFrom.current = -1; setSauronReport(null); setTravelTo(null); setSauronMoveFigureSel(null);
    lastActLogLen.current = -1;
  }, []);

  const leaveNet = useCallback(() => {
    net.leave();
    setRoster(null);
    if (net.role === 'client') { setState(null); resetTransient(); }
  }, [net, resetTransient]);

  // Several games can be saved at once; starting a new one never deletes another.
  const requestNewGame = useCallback(() => { setSetup(true); }, []);

  // Delete the CURRENT game's save and return to the start screen.
  const deleteGame = useCallback(() => {
    if (!window.confirm('Delete the current game? This cannot be undone.')) return;
    if (net.role !== 'off') leaveNet();
    deleteSavedGame(seed);
    setState(null);
    resetTransient();
    setSetup(false);
  }, [seed, net, leaveNet, resetTransient]);

  const deleteSave = useCallback((sv: number) => {
    if (!window.confirm('Delete this saved game? This cannot be undone.')) return;
    deleteSavedGame(sv);
    setSaves(listSavedGames());
  }, []);

  // Leave the board for the main menu WITHOUT deleting anything — the game
  // is still autosaved and listed under "Saved games".
  const backToMenu = useCallback(() => {
    if (net.role === 'host' && !window.confirm('Leaving the board ends the online session for everyone connected. Continue?')) return;
    if (net.role !== 'off') leaveNet();
    setState(null);
    resetTransient();
    setSetup(false);
  }, [net, leaveNet, resetTransient]);

  // Refresh the saved-games list whenever the start screen is shown.
  useEffect(() => { if (!state) setSaves(listSavedGames()); }, [state]);

  const resume = useCallback((sv: number, host = false) => {
    const g = loadSavedGame(sv);
    if (!g) { setSaves(listSavedGames()); return; }
    heroRng.current = mulberry32(g.seed ^ 0x9e3779b9 ^ (g.state.round * 7919));
    setSeed(g.seed); setState(g.state);
    if (host) {
      const s = g.state;
      net.createHost().then(() => {
        const empty = emptyRoster(s);
        setRoster(initialHostRoster(empty, s));
      }).catch((e) => toast(`Could not host the game: ${e?.message ?? e}`, 'error'));
    }
  }, [net]);

  const handleClaim = useCallback((role: string, release: boolean) => {
    if (net.role === 'client') { net.claimRole(role, release); return; }
    setRoster((r) => {
      const s = stateRef.current; if (!s) return r;
      return hostClaimRole(r, s, 'host', 'Host', role, release);
    });
  }, [net]);

  const inspect = useInspect();

  // Which side(s) THIS browser's viewer is entitled to see secrets for. Solo /
  // local hotseat play (net off) has no other human on the network to keep
  // secrets from, so it falls back to the game-wide `humanSide` toggle as
  // before. Online, it's derived from the roster: whichever role(s) this
  // exact peer has actually claimed — never the shared `state.humanSide`
  // flag, which reflects only whatever the host picked once at setup and is
  // otherwise meaningless once several distinct humans are connected.
  // NOTE: this hook must run on EVERY render (even before a game exists /
  // `state` is null) to keep hook order stable — it's computed here, above
  // the early `if (!state) return …` below, rather than after it.
  const viewerSide: Side | 'both' | 'none' = useMemo(() => {
    if (!state) return 'none';
    if (net.role === 'off') return state.humanSide ?? 'Hero';
    if (!roster) return 'none';
    const mine = rolesOf(roster, net.playerId);
    const hasSauron = mine.includes(SAURON_ROLE);
    const hasHero = mine.some((r) => r !== SAURON_ROLE);
    return hasSauron && hasHero ? 'both' : hasSauron ? 'Sauron' : hasHero ? 'Hero' : 'none';
  }, [net.role, net.playerId, roster, state]);

  if (!catalog) return <div className="app"><p className="error">Catalog failed to load.</p></div>;
  if (joining) {
    return <JoinScreen net={net} onJoin={joinGame} onCancel={() => { leaveNet(); setJoining(false); }} />;
  }
  if (setup) {
    return <NewGameSetup cat={catalog} onStart={(ids, side, plot) => start(ids, side, plot)} onCancel={() => { setPendingHost(false); setSetup(false); }} />;
  }
  if (!state) {
    return (
      <div className="app start-screen">
        <div className="start-hero">
          <svg className="start-hero__art" viewBox="0 0 600 140" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
            <defs>
              <linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2a2013" />
                <stop offset="100%" stopColor="#1a1710" />
              </linearGradient>
            </defs>
            <rect x="0" y="0" width="600" height="140" fill="url(#skyGrad)" />
            <path d="M0,140 L0,95 L60,50 L110,95 L150,60 L210,100 L260,40 L320,100 L370,70 L420,105 L470,55 L520,100 L560,80 L600,100 L600,140 Z" fill="#241d13" />
            <path d="M280,100 L300,15 L306,15 L310,30 L316,15 L320,15 L340,100 Z" fill="#181209" />
            <rect x="303" y="34" width="4" height="10" fill="#3a2f1e" />
            <circle cx="303" cy="26" r="10" fill="none" stroke="#c9a24b" strokeWidth="1.2" opacity="0.55" />
          </svg>
          <div className="start-hero__content">
            <h1>Middle-earth Quest</h1>
            <span className="subtitle">unofficial fan port — solo &amp; online</span>
          </div>
        </div>
        <p className="fan-disclaimer">
          Unofficial, non-commercial fan project — not affiliated with, endorsed by, or
          sponsored by Fantasy Flight Games, Asmodee, or the Tolkien Estate / Middle-earth
          Enterprises. Ships no official artwork; you may optionally load your own copy of
          the VASSAL module's images below, kept in your browser only.
        </p>
        <main className="app-main start-main">
          <section className="start-card start-card--play">
            <h2 className="start-card__title">1. Start playing</h2>
            <div className="start-actions">
              <button className="primary start-cta" onClick={requestNewGame}>🎲 New game</button>
              <button className="secondary start-cta" onClick={() => { setPendingHost(true); setSetup(true); }}>🌐 Host online game</button>
              <button className="secondary start-cta" onClick={() => setJoining(true)}>🔗 Join online game</button>
            </div>
            {saves.length > 0 && (
              <div className="saved-games">
                <h3 className="saved-games__title">Saved games</h3>
                {saves.map((sv, i) => {
                  const who = sv.humanSide === 'Sauron' ? '👁 You play Sauron' : sv.humanSide === 'Hero' ? '🛡 You play the Heroes' : '🤖 All AI';
                  return (
                    <div key={sv.seed} className="saved-games__row">
                      <div className="saved-games__info">
                        <b>Game {i + 1} · Turn {sv.turn} — {who}</b>
                        <small>Heroes: {sv.heroes.map((h) => catalog?.heroes[h]?.name ?? h).join(', ')}</small>
                        <small>Last played {new Date(sv.savedAt).toLocaleString()} · seed {sv.seed}</small>
                      </div>
                      <button className="primary" onClick={() => resume(sv.seed)}>▶ Play</button>
                      <button className="secondary" onClick={() => resume(sv.seed, true)} title="Resume and host it online so friends can join">🌐 Host</button>
                      <button className="ghost danger" onClick={() => deleteSave(sv.seed)}>🗑 Delete</button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="start-card start-card--art">
            <h2 className="start-card__title">2. Load the art <span className="start-card__badge">optional</span></h2>
            <p className="start-card__hint">
              The game plays fine with plain text/placeholder cards. If you own the community
              VASSAL module for this game, load it below to see the real scans instead — nothing
              is ever uploaded, and the images are cached in this browser (IndexedDB) so you only load them once.
            </p>
            <ArtLoader onLoaded={(matched) => setArtMatched(matched)} />
            {artMatched > 0 && catalog && (
              <div className="art-preview">
                <p className="art-preview__label">Preview — your loaded art:</p>
                <div className="art-preview__strip">
                  {Object.keys(catalog.heroes).slice(0, 6).map((id) => {
                    const src = heroArt(id).sheet || heroArt(id).figure || heroArt(id).portrait;
                    if (!src) return null;
                    return <img key={id} src={src} alt={catalog.heroes[id].name} className="art-preview__thumb" />;
                  })}
                </div>
              </div>
            )}
          </section>

          {history.length > 0 && (
            <section className="start-card history">
              <h2 className="start-card__title">Recent games</h2>
              <ul>
                {history.slice(0, 8).map((h, i) => (
                  <li key={i}>
                    <span className={`badge ${h.winner === 'Hero' ? 'hero' : 'sauron'}`}>
                      {h.winner ?? 'unfinished'}
                    </span>
                    seed {h.seed} · round {h.round} · {h.winReason ?? ''}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="start-card start-card--learn">
            <h2 className="start-card__title">Learn to play</h2>
            <AboutTutorial />
          </section>
        </main>
      </div>
    );
  }

  const cat = catalog;
  const activeHero = state.heroes[state.activeHeroIndex];
  const inHeroActions = state.phase === 'HeroActions' && !state.pendingCombat &&
    !state.pendingChoice && !state.pendingReveal && !state.pendingTree && !state.pendingPerilPick;

  const seesHeroMission = viewerSide === 'Hero' || viewerSide === 'both';
  // Do I actually control Sauron on THIS browser? Solo/off falls back to the
  // game-wide toggle (viewerSide already does that); online it's the roster
  // claim. Used to gate Sauron's decision UI (SauronPanel, the Combat-or-Peril
  // and Shadow-reaction banners) so a hero-only client's screen is never
  // blocked by a modal for a decision that isn't theirs to make — dispatch was
  // already correctly role-checked server-side, but the UI wasn't.
  const iControlSauron = viewerSide === 'Sauron' || viewerSide === 'both';
  // Locations Sauron may click on the map right now to place one influence
  // token — either the mid-game Place Influence sub-action (sauronPending), or
  // the interactive Setup extension placement (setupInfluencePending); both
  // share the same extension-rule legality (engine/influence.ts).
  const placingSetup = iControlSauron && !!state.setupInfluencePending && state.setupInfluencePending.remaining > 0;
  const placingAction = iControlSauron && state.phase === 'SauronMinions' && state.sauronPending?.track === 'influence' && state.sauronPending.remaining > 0;
  const placingCombat = iControlSauron && !!state.sauronCombatInfluence && !state.pendingChoice;
  const placeInfluenceTargets = placingSetup || placingAction || placingCombat ? placementTargets(state, cat) : undefined;
  const doPlaceInfluence = (loc: string) =>
    dispatch({ t: placingCombat ? 'sauronCombatInfluence' : placingSetup ? 'setupPlaceInfluence' : 'sauronPlaceInfluence', loc } as Action);
  const settingUp = iControlSauron && !!state.setupInfluencePending;
  const inAction = iControlSauron && state.phase === 'SauronMinions' && state.sauronPending?.track === 'influence';
  const extractInfluenceLocs = settingUp ? [...new Set(state.setupInfluencePending!.placed ?? [])]
    : inAction ? [...new Set(state.sauronPending!.placed ?? [])] : undefined;
  const doExtractInfluence = (loc: string) =>
    dispatch({ t: settingUp ? 'setupExtractInfluence' : 'sauronExtractInfluence', loc } as Action);
  // Sauron's Move-figure Command sub-action — same on-map pattern as influence
  // placement, just its own colour/badge so the two click-modes are never
  // visually ambiguous. (sauronMoveFigureSel's useState is hoisted above the
  // early returns near the top of this component — see comment there.)
  const moveFigureTargets = iControlSauron && state.phase === 'SauronMinions' && state.sauronPending?.track === 'command'
    && sauronMoveFigureSel ? moveTargetsFor(state, cat, sauronMoveFigureSel.kind, sauronMoveFigureSel.loc, sauronMoveFigureSel.id) : undefined;
  const doMoveFigure = (to: string) => {
    if (!sauronMoveFigureSel) return;
    dispatch({ t: 'sauronMoveFigure', kind: sauronMoveFigureSel.kind, id: sauronMoveFigureSel.id, from: sauronMoveFigureSel.loc, to } as Action);
    setSauronMoveFigureSel(null);
  };
  // Spawn-monster / deploy-minion Command sub-actions: same lifted-selection
  // pattern as Move-figure above — SauronPanel's sidebar picks WHICH
  // monster/minion, then the destination is clicked on the map.
  // (sauronCommandSel's useState is hoisted above the early returns near the
  // top of this component — see comment there.)
  const heldToken = state.sauronPending?.heldToken;
  const commandTargets = iControlSauron && state.phase === 'SauronMinions' && state.sauronPending?.track === 'command'
    ? (heldToken ? sauronCommandTargets(state, cat, 'spawn') : undefined)
    : undefined;
  const doCommandTarget = (loc: string) => {
    if (heldToken) dispatch({ t: 'sauronSpawnMonster', loc } as Action);
  };
  // Do I control the specific hero a pending tree-decision affects? Per-hero
  // (not the coarse viewerSide) since online multiplayer can split hero roles
  // across different people.
  const iControlHero = (heroId: string): boolean => {
    if (net.role === 'off') return state.humanSide === 'Hero';
    if (!roster) return false;
    return rolesOf(roster, net.playerId).includes(heroId);
  };
  // May THIS viewer answer the pending Choice? Only the controller of the seat it belongs to.
  const mayAnswerChoice = (() => {
    const c = state.pendingChoice;
    if (!c) return false;
    if (c.seat === 'sauron') return iControlSauron;
    const owner = state.heroes.find((h) => h.seat === c.seat)?.id ?? activeHero.id;
    return iControlHero(owner);
  })();

  // Single mutation seam. Every player intent becomes a serializable Action so
  // it can also be sent over the wire (multiplayer). In a networked client the
  // action is forwarded to the host; otherwise it is applied locally.
  const dispatch = (action: Action) => {
    if (net.role === 'client') { net.sendAction(action); return; }
    setState((s) => {
      if (!s) return s;
      try { return applyAction(s, cat, action); }
      catch (e) {
        console.warn('Illegal action ignored:', action, e);
        // Deferred: a state updater must stay side-effect free (toasts are de-duplicated).
        const msg = e instanceof Error ? e.message : String(e);
        queueMicrotask(() => toast(`That move isn't allowed: ${msg}`, 'error'));
        return s;
      }
    });
  };
  // May THIS browser perform an action? Online clients are role-checked by the
  // host, so don't offer buttons that would be silently dropped.
  const canDo = (action: Action): boolean => {
    if (net.role === 'off' || net.role === 'host') return true;
    if (!roster) return false;
    try { return mayDispatch(roster, net.playerId, false, state, action); } catch { return false; }
  };

  const doAdvance = () => dispatch({ t: 'advance' });
  // Node click opens the interactive Travel window; the actual move is
  // dispatched once the player confirms which card(s) to spend.
  const doMove = (to: string) => setTravelTo(to);
  const doTravel = (cards: string[]) => { dispatch({ t: 'move', heroId: activeHero.id, to: travelTo!, cards }); setTravelTo(null); };
  const doRest = () => dispatch({ t: 'rest', heroId: activeHero.id });
  const doRestTrain = () => dispatch({ t: 'rest', heroId: activeHero.id, beravorTrain: true });
  const doCombatOrPeril = (choice: 'combat' | 'peril') => dispatch({ t: 'combatOrPeril', choice });
  const doShadowReaction = (cardId: string | null) => dispatch({ t: 'shadowReaction', cardId });
  const doTreeDecision = (optionIndex: number) => dispatch({ t: 'treeDecision', optionIndex });
  const doEngage = (m: MonsterId) => dispatch({ t: 'engage', heroId: activeHero.id, monsterId: m });
  const doEndTurn = () => dispatch({ t: 'endHeroActions' });
  const doChoice = (optId: string) => dispatch({ t: 'choice', optionId: optId });
  const doExplore = () => dispatch({ t: 'explore', heroId: activeHero.id });
  const doDismissCombatSummary = () => dispatch({ t: 'dismissCombatSummary' });
  const doResolveEncounter = () => dispatch({ t: 'resolveEncounter' });
  const doChooseEncounter = (i: number) => dispatch({ t: 'chooseEncounter', index: i });
  const doRevealEncounter = (cardId?: string) => dispatch({ t: 'revealEncounter', cardId });
  const doDismissReveal = () => dispatch({ t: 'dismissReveal' });

  const doDarkPath = () => dispatch({ t: 'darkPath', heroId: activeHero.id });
  const doRetrieveFavor = () => dispatch({ t: 'retrieveFavor', heroId: activeHero.id });
  const doConsult = (c: string, choice: 'favor' | 'ability') => dispatch({ t: 'consult', heroId: activeHero.id, character: c, choice });
  const doQuest = () => dispatch({ t: 'completeQuest', heroId: activeHero.id });
  const doDiscardPlot = () => dispatch({ t: 'discardPlot', heroId: activeHero.id });
  const doCleanse = () => dispatch({ t: 'cleanse', heroId: activeHero.id });
  const doTradeFavor = (from: string, to: string, n: number) => dispatch({ t: 'tradeFavor', heroId: from, toId: to, n });
  const doTradeItem = (from: string, to: string, item: string) => dispatch({ t: 'tradeItem', heroId: from, toId: to, item });
  const doTradeQuest = (from: string, to: string, cardId: string) => dispatch({ t: 'tradeQuest', heroId: from, toId: to, cardId });
  const doSurvey = () => dispatch({ t: 'survey', heroId: activeHero.id });

  const canQuestHere = inHeroActions && canCompleteQuest(state, cat, activeHero.id);
  const econ = {
    favorHere: inHeroActions ? favorHere(state, activeHero.id) : 0,
    characters: inHeroActions ? charactersHere(state, activeHero.id) : [],
    plotHere: inHeroActions ? plotHere(state, cat, activeHero.id) : false,
    canDiscardPlot: inHeroActions ? canDiscardPlot(state, cat, activeHero.id) : false,
    plotCost: inHeroActions ? plotCounterCost(state, cat, activeHero.id) : undefined,
    canCleanse: inHeroActions ? canCleanse(state, cat, activeHero.id) : false,
    canDarkPath: inHeroActions ? canDarkPath(state, activeHero.id) : false,
    canQuest: !!canQuestHere,
    tradeTargets: inHeroActions ? otherHeroesHere(state, activeHero.id).map((h) => h.id) : [],
    canSurvey: inHeroActions ? canSurvey(state, cat, activeHero.id) : false,
    onSurvey: doSurvey,
    onDarkPath: doDarkPath, onRetrieveFavor: doRetrieveFavor, onConsult: doConsult,
    onQuest: doQuest, onDiscardPlot: doDiscardPlot, onCleanse: doCleanse, onTradeFavor: doTradeFavor, onTradeItem: doTradeItem, onTradeQuest: doTradeQuest,
  };

  // Once the hero has taken his turn-ending action (Explore, Rest, etc.),
  // actionsRemaining drops to 0 and Travel is no longer legal — the engine
  // already throws on heroMove in this state, but the board must also stop
  // offering (highlighting) moves so the player isn't shown a dead end.
  const moves = inHeroActions && activeHero.status === 'active' && activeHero.actionsRemaining > 0
    ? legalMoves(cat, activeHero) : [];
  const engageable = inHeroActions ? engageableMonsters(state, activeHero.id) : [];
  const moveSet = new Set(moves.map((m) => m.to));
  const moveHints = moves.length
    ? moveOptions(cat, activeHero).filter((o) => moveSet.has(o.to))
      .map((o) => ({ to: o.to, terrain: o.terrain, water: o.water, payable: o.terrainPayable, cost: o.anyCardCost }))
    : undefined;
  const ambush = inHeroActions && engageable.length > 0;
  const exploreHere = inHeroActions && !ambush && canExplore(state, cat, activeHero.id);
  // A card effect (e.g. "A Path Through the Mountains") sometimes asks the hero
  // to choose an adjacent location as a free bonus move. Rather than a separate
  // text-button-only UI, resolve it via the SAME map-click interaction used for
  // regular travel: match each option's label back to a location id and, when
  // it's this human's decision, let the map highlight/click drive the choice
  // too (the text buttons below remain as an always-available fallback).
  const pendingMoveTree = state.pendingTree
    && state.pendingTree.actor === 'hero' && iControlHero(state.pendingTree.heroId)
    && /move to (an? )?adjacent location/i.test(state.pendingTree.prompt)
    ? state.pendingTree
    : null;
  const pendingMoveTargets: { loc: string; idx: number }[] = pendingMoveTree
    ? pendingMoveTree.options
        .map((o, idx) => {
          const loc = Object.keys(cat.locations).find((id) => cat.locations[id]?.name === o.label);
          return loc ? { loc, idx } : null;
        })
        .filter((x): x is { loc: string; idx: number } => !!x)
    : [];
  const doPendingMove = (to: string) => {
    const hit = pendingMoveTargets.find((x) => x.loc === to);
    if (hit) doTreeDecision(hit.idx);
  };

  // One-line live summaries shown on each collapsed rail chip's hover tooltip
  // (Collapsible), so the player can glance at the essentials without opening
  // the full panel.
  const trackSummary = `turn ${state.story.turn}/${state.story.length} · red ${state.story.sauron?.red ?? 0}/18 · infl ${state.sauron.influence}`;
  const decksSummary = `Shadow ${state.sauron.shadowDiscard?.length ?? 0} · Events ${state.sauron.eventDiscard?.length ?? 0}`;
  const plotsSummary = (state.sauron.activePlots ?? []).length
    ? (state.sauron.activePlots ?? []).map((pm) => cat.plots.find((p) => p.id === pm.eventId)?.name ?? pm.eventId).join(', ')
    : 'none active';
  const sauronMissionCard = state.secretSauronMission ? cat.sauronMissions[state.secretSauronMission] : undefined;
  const missionSummary = seesHeroMission && state.secretHeroMission
    ? cat.heroMissions[state.secretHeroMission]?.name ?? '???' : '???';
  const sauronLastSummary = (() => {
    for (let i = state.log.length - 1; i >= 0; i--) {
      const e = state.log[i];
      if (e.side === 'Sauron' && e.type !== 'setup') return e.detail?.slice(0, 60) ?? '';
    }
    return 'no turn yet';
  })();
  const netSummary = (() => {
    const roles = Object.values(roster ?? {});
    const humans = roles.filter((r) => r?.kind === 'human').length;
    return `${humans}/${roles.length} seats claimed`;
  })();
  const turnCycleSummary = state.activeSide === 'Sauron' ? "Sauron's turn"
    : `${cat.heroes[activeHero.id]?.name ?? activeHero.id}'s turn`;
  const logSummary = state.log.length ? (state.log[state.log.length - 1].detail?.slice(0, 60) ?? '') : 'empty';

  // The "obvious next thing" for the active hero's turn, in the natural order a
  // player would work through their Explore actions: fight an ambush, retrieve
  // free favor, consult a waiting character (opens a favor/ability choice),
  // complete a satisfied quest, then explore — falling back to ending the turn
  // only once none of those remain. Optional-but-costly moves (breaking a plot,
  // cleansing corruption) are deliberately NOT auto-suggested here: they stay as
  // manual buttons and only appear in the "you could still…" warning before
  // ending the turn.
  const prettyName = (id: string) => id.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const nextHeroStep = (): { label: string; run: () => void } | null => {
    if (!inHeroActions || activeHero.status !== 'active') return null;
    if (ambush && engageable.length) {
      const m = engageable[0];
      const name = cat.monsters[m]?.name ?? cat.minions[m]?.name ?? m;
      return { label: `Fight ${name} ▶`, run: () => doEngage(m) };
    }
    if (activeHero.actionsRemaining > 0) {
      if (econ.favorHere > 0) {
        return { label: `Retrieve ${econ.favorHere} favor ▶`, run: doRetrieveFavor };
      }
      if (econ.characters.length > 0) {
        const c = econ.characters[0];
        return {
          label: `Consult ${prettyName(c)} ▶`,
          run: () => inspect({
            title: prettyName(c), subtitle: 'Consult this character',
            text: 'Gain 2 favor, or recruit them as a permanent ally (they leave the board and travel with you).',
            actions: [
              { label: '✦✦ Gain 2 favor', onClick: () => doConsult(c, 'favor') },
              { label: '→ Recruit ability', onClick: () => doConsult(c, 'ability') },
            ],
          }),
        };
      }
      if (canQuestHere) return { label: 'Complete quest ▶', run: doQuest };
    }
    if (exploreHere) return { label: 'Explore ▶', run: doExplore };
    return null;
  };
  const heroStep = nextHeroStep();

  // Smart next-step button: only when the human runs the heroes (a human Sauron
  // is guided by the SauronPanel instead). It ends the hero turn or advances the
  // dark side's AI step, glowing when nothing is left and warning otherwise.
  const travelModalOpen = !!(travelTo && inHeroActions && !ambush);
  const anyPending = !!(state.sauronCombatInfluence || state.pendingCombat || state.pendingChoice || state.pendingEncounter
    || state.pendingReveal || state.pendingTree || state.pendingCombatOrPeril || state.pendingPerilPick || state.pendingFinaleChampion || state.pendingShadowReaction
    || state.lastCombatSummary || travelModalOpen || state.setupInfluencePending || state.setupHandPending);
  const smartMode: 'endTurn' | 'advance' | null =
    state.winner || anyPending || iControlSauron ? null
      : inHeroActions ? (canDo({ t: 'endHeroActions' }) ? 'endTurn' : null)
        : state.phase !== 'HeroActions' ? (canDo({ t: 'advance' }) ? 'advance' : null) : null;
  const smartTasks = smartMode === 'endTurn' && !heroStep ? pendingHeroTasks(state, cat) : [];
  const smartLabel = smartMode === 'endTurn'
    ? (heroStep ? heroStep.label : 'End hero turn ▶')
    : (SMART_ADVANCE_LABELS[state.phase] ?? 'Continue ▶');
  // A human Sauron owns his own steps: other players see the button greyed out.
  const waitingForSauron = !iControlSauron && state.activeSide === 'Sauron' && roster?.[SAURON_ROLE]?.kind === 'human';
  const smartProceed = smartMode === 'endTurn' && heroStep ? heroStep.run : doEndTurn;
  const smartReady = smartMode === 'endTurn' ? (!!heroStep || smartTasks.length === 0) : true;

  return (
    <div className="app">
      <header className="app-header">
        {smartMode && (
          <SmartNext
            label={smartLabel}
            ready={smartReady}
            tasks={smartTasks}
            waitingFor={waitingForSauron ? 'Sauron to finish his turn' : undefined}
            onProceed={smartMode === 'endTurn' ? smartProceed : doAdvance}
          />
        )}
        <h1>Middle-earth Quest</h1>
        <span className="subtitle">Turn {state.story.turn} · {PHASE_STEPS.find((s) => s.phases.includes(state.phase))?.label ?? state.phase}
          {state.winner ? ` · WINNER: ${state.winner}` : ''}</span>
        <div style={{ flex: 1 }} />
        {!state.winner && state.phase !== 'HeroActions' && !state.pendingChoice && !state.pendingCombat
          && !state.pendingReveal && !state.pendingTree && !state.setupInfluencePending
          && !(iControlSauron && state.activeSide === 'Sauron') && canDo({ t: 'advance' }) && (
          <button className="primary" onClick={doAdvance} disabled={waitingForSauron}
            title={waitingForSauron ? 'Waiting for Sauron to finish his turn' : undefined}>Advance phase ▶</button>
        )}
        <button className="ghost" title={focusMap ? 'Show the reference bars and side panels again' : 'Collapse the reference bars and side panels into a slim rail for a bigger map (each can still be opened individually)'}
          onClick={toggleFocusMap}>{focusMap ? '☰ Show panels' : '🗺 Focus map'}</button>
        <button className="ghost" title="Describe a bug and file a GitHub issue with a full technical snapshot"
          onClick={() => setReportOpen(true)}>Report a problem</button>
        <button className="ghost" title="Leave the board for the main menu (the game stays saved — use Resume to come back)"
          onClick={backToMenu}>☰ Main menu</button>
        {net.role !== 'client' && (
          <button className="ghost" title="Delete the current game and return to the menu"
            onClick={deleteGame}>Delete game</button>
        )}
      </header>

      <div className="top-rail">
        <Collapsible id="track" icon="📊" label="Track" summary={trackSummary} open={isPanelOpen('track')} onToggle={togglePanel}>
          <CounterBar state={state} cat={cat} revealHeroMission={seesHeroMission} revealSauronMission={iControlSauron} />
        </Collapsible>
        <Collapsible id="decks" icon="🂠" label="Discards" summary={decksSummary} open={isPanelOpen('decks')} onToggle={togglePanel}>
          <DeckBar state={state} cat={cat} />
        </Collapsible>
        <Collapsible id="plots" icon="🚩" label="Plots" summary={plotsSummary} open={isPanelOpen('plots')} onToggle={togglePanel}>
          <PlotRow state={state} cat={cat} />
        </Collapsible>
        <Collapsible id="active" icon="🗺" label="Active" summary={`${activeCount(state)} in play`} open={isPanelOpen('active')} onToggle={togglePanel}>
          <ActivePanel state={state} cat={cat} />
        </Collapsible>
      </div>
      <RefTabs state={state} cat={cat} sauronView={iControlSauron} />
      <PhaseTracker state={state} cat={cat} />

      <main className="app-main play-layout">
        <Board
          state={state} cat={cat}
          moveTargets={pendingMoveTree ? pendingMoveTargets.map((x) => x.loc) : (ambush || !iControlHero(activeHero.id) ? [] : moves.map((m) => m.to))}
          onMove={pendingMoveTree ? doPendingMove : (inHeroActions && !ambush && iControlHero(activeHero.id) ? doMove : undefined)}
          moveHints={pendingMoveTree || ambush || !seesHeroMission ? undefined : moveHints}
          consultable={econ.characters} consultDisabled={!inHeroActions || activeHero.actionsRemaining <= 0 || ambush || !iControlHero(activeHero.id)}
          onConsult={doConsult}
          sauronView={iControlSauron}
          focusLocation={focusLoc} previewLocation={previewLoc}
          placeInfluenceTargets={placeInfluenceTargets}
          onPlaceInfluence={placeInfluenceTargets ? doPlaceInfluence : undefined}
          onBeginAction={iControlSauron && state.phase === 'SauronMinions' && (state.sauronActionsLeft ?? 0) > 0 && !state.sauronPending
            && !state.pendingShadowReaction && !state.pendingCombat && !state.pendingChoice && !state.pendingTree
            ? (track) => dispatch({ t: 'sauronBeginAction', track }) : undefined}
          extractInfluenceLocs={extractInfluenceLocs}
          onExtractInfluence={extractInfluenceLocs?.length ? doExtractInfluence : undefined}
          moveFigureTargets={moveFigureTargets}
          onMoveFigureTarget={moveFigureTargets ? doMoveFigure : undefined}
          commandTargets={commandTargets}
          onCommandTarget={commandTargets ? doCommandTarget : undefined}
        />
        <aside className={`side${focusMap ? ' side-narrow' : ''}`}>
          <div className="side-rail">
            {seesHeroMission && (
              <Collapsible id="mission" icon="🎯" label="Mission" summary={missionSummary} open={isPanelOpen('mission')} onToggle={togglePanel}>
                <MissionPanel state={state} cat={cat} />
              </Collapsible>
            )}
            {iControlSauron && sauronMissionCard && (
              <Collapsible id="sauronMission" icon="🎯" label="Mission" summary={sauronMissionCard.name} open={isPanelOpen('sauronMission')} onToggle={togglePanel}>
                <div className="mission-panel" data-testid="sauron-mission">
                  <h3>Your secret mission</h3>
                  <div className="mission-card">
                    <strong>{sauronMissionCard.name}</strong>
                    <p>{sauronMissionCard.text}</p>
                    <p className="muted">{evalMission(sauronMissionCard.condition, state, cat) ? '✓ fulfilled right now' : '○ not fulfilled yet'}</p>
                  </div>
                </div>
              </Collapsible>
            )}
            {seesHeroMission && (
              <Collapsible id="sauronSummary" icon="👁" label="Sauron recap" summary={sauronLastSummary} open={isPanelOpen('sauronSummary')} onToggle={togglePanel}>
                <SauronSummary state={state} />
              </Collapsible>
            )}
            {net.role !== 'off' && (
              <Collapsible id="net" icon="🌐" label="Online" summary={netSummary} open={isPanelOpen('net')} onToggle={togglePanel} dir="col">
                <NetPanel net={net} state={state} cat={cat} roster={roster} onClaim={handleClaim} onKick={net.kick} onLeave={leaveNet} />
              </Collapsible>
            )}
            <Collapsible id="turncycle" icon="🔄" label="Turn order" summary={turnCycleSummary} open={isPanelOpen('turncycle')} onToggle={togglePanel} dir="col">
              <TurnCycle state={state} cat={cat} />
            </Collapsible>
            {!!state.combatHistory?.length && (
              <Collapsible id="combathistory" icon="⚔" label="Combat history"
                summary={`${state.combatHistory.length} fought`} open={isPanelOpen('combathistory')} onToggle={togglePanel} dir="col">
                <ul className="combat-history-list">
                  {state.combatHistory.slice().reverse().map((c) => (
                    <li key={c.seq}>
                      <button className="ghost combat-history-row" onClick={() => setHistoryView(c)}>
                        <span className={`combat-history-result r-${c.result}`}>
                          {c.result === 'attacker' ? '✔' : c.result === 'defender' ? '✘' : c.result === 'escape' ? '⤴' : '—'}
                        </span>
                        {c.heroName} vs {c.foeName} ({c.rounds}r{c.damageTaken > 0 ? `, −${c.damageTaken}` : ''})
                      </button>
                    </li>
                  ))}
                </ul>
              </Collapsible>
            )}
          </div>
          {/* Hero hand/deck/damage are private info — never rendered for a
           *  viewer who doesn't control (or co-control) the hero side, so a
           *  human playing Sauron can't see hero hand contents. */}
          {seesHeroMission && (
            <HeroPanel
              state={state} cat={cat} active={inHeroActions && canDo({ t: 'rest', heroId: activeHero.id })}
              engageable={engageable} canExplore={exploreHere} ambush={ambush}
              onRest={doRest} onRestTrain={doRestTrain} onEngage={doEngage} onEndTurn={doEndTurn} onExplore={doExplore}
              econ={econ}
            />
          )}
          {!seesHeroMission && (
            <Collapsible id="heroesIntel" icon="🛡" label="Heroes" summary={state.heroes.map((h) => `${cat.heroes[h.id]?.name ?? h.id} deck ${h.deck.length}`).join(' · ')}
              open={isPanelOpen('heroesIntel')} onToggle={togglePanel} dir="col">
              <HeroesIntel state={state} cat={cat} />
            </Collapsible>
          )}
          {/* Sauron's action UI lives in the sidebar (not a full-screen modal)
           *  so the map stays fully visible/illuminated at all times, and only
           *  renders during Sauron's own turn/phases. */}
          {iControlSauron && (state.activeSide === 'Sauron' || state.activeSide === 'Hero')
            && !state.winner && !state.pendingCombat && !state.pendingChoice && !state.lastCombatSummary && (
            <Docked el={bottomDock} className={`sauron-float${sauronMin ? ' min' : ''}`}>
              <button className="ghost sauron-float-toggle" onClick={() => setSauronMin((v) => !v)}
                title={sauronMin ? 'Show the Sauron controls' : 'Minimize to see more of the map'}>{sauronMin ? '▲ Sauron controls' : '▼ Minimize'}</button>
              {!sauronMin && (
                <SauronPanel state={state} cat={cat} dispatch={dispatch} part="actions"
                  moveFigureSel={sauronMoveFigureSel} onSelectMoveFigure={setSauronMoveFigureSel} />
              )}
            </Docked>
          )}
          {iControlSauron && !state.winner && !state.setupInfluencePending && !state.setupHandPending && (
            <Collapsible id="sauronHand" icon="🃏" label="Your hand"
              summary={`${state.sauron.shadowHand.length} shadow · ${(state.sauron.plotHand ?? []).length} plot`}
              open={isPanelOpen('sauronHand')} onToggle={togglePanel} dir="col">
              <SauronPanel state={state} cat={cat} dispatch={dispatch} part="hand" />
            </Collapsible>
          )}
          <Collapsible id="log" icon="📜" label="Log" summary={logSummary} open={isPanelOpen('log')} onToggle={togglePanel}>
            <LogPane state={state} revealSide={viewerSide} />
          </Collapsible>
          <NotesPanel seed={seed} />
        </aside>
      </main>

      <div className="dock dock-top" ref={setTopDock} />
      <div className="dock dock-bottom" ref={setBottomDock} />
      {bottomDock && !state.pendingCombat && createPortal(
        <LocatorPanel state={state} cat={cat} sauronView={iControlSauron}
          onFocus={(loc) => setFocusLoc((f) => ({ loc, n: (f?.n ?? 0) + 1 }))} onPreview={setPreviewLoc} />, bottomDock)}

      {state.setupInfluencePending && iControlSauron && (
        <Docked el={topDock} className="banner setup-influence-banner">
          <span>
            {state.setupInfluencePending.remaining > 0 ? (<>
              Setup — influence left to place: <b>{state.setupInfluencePending.remaining}</b>. Click a glowing{' '}
              <span style={{ color: '#e0574a', fontWeight: 700 }}>+</span> location on the map.</>)
              : 'Setup — all influence placed. Extract any token you want to move, then confirm in the Sauron panel.'}
          </span>
        </Docked>
      )}
      {state.sauronCombatInfluence && iControlSauron && !state.pendingCombat && (
        <Docked el={topDock} className="banner setup-influence-banner">
          <span>{state.sauronCombatInfluence.note}: click a glowing + location on the map ({state.sauronCombatInfluence.remaining} left).</span>
        </Docked>
      )}
      {state.winner && (
        <div className="game-over-banner" role="status">
          <b>Game over — {state.winner} wins.</b> Use ☰ Main menu to start a new game.
          {' '}<ShareGame state={roster && net.role !== 'off' ? redactFor(state, rolesOf(roster, net.playerId)) : state} revealSide={viewerSide} />
        </div>
      )}
      {heroPanel && iControlSauron && state.activeSide === 'Hero' && !state.pendingCombat && !state.pendingCombatOrPeril && !state.lastCombatSummary
        && !state.pendingShadowReaction && !state.pendingTree && (
        <Docked el={bottomDock} className="hero-step-panel">
          {heroPanel.results.length > 0 && (
            <div className="hero-step-results">
              <b>What just happened</b>
              <ul>{heroPanel.results.slice(-6).map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}
          <div className="hero-step-next">
            <span><b>Heroes:</b> {heroPanel.text ?? 'The heroes finished their turn.'}</span>
            <button className="primary" onClick={() => {
              if (!heroPanel.act || !heroPanel.heroId || !catalog) { lastActLogLen.current = state.log.length; setHeroPanel(null); return; }
              lastActLogLen.current = state.log.length;
              const ns = applyHeroAction(state, catalog, heroPanel.heroId, heroPanel.act);
              setHeroPanel(null);
              setState(ns);
            }}>{heroPanel.act ? 'Continue ▶' : 'OK'}</button>
          </div>
        </Docked>
      )}
      {net.role === 'off' && iControlSauron && state.heroes.some((h) => isAiHero(h.id)) && (
        <Docked el={bottomDock} className="hero-step-mode">
          <label>AI hero turns:{' '}
            <select aria-label="AI hero turn display" value={heroStepMode} onChange={(e) => setHeroStepMode(e.target.value as HeroStepMode)}>
              <option value="step">Step by step</option>
              <option value="summary">Summary</option>
            </select>
          </label>
        </Docked>
      )}
      {heroSummary && iControlSauron && (
        <Docked el={bottomDock} className="hero-step-panel hero-summary">
          <div className="hero-step-results">
            <b>What the heroes did</b>
            <ul>{heroSummary.slice(-30).map((r, i) => <li key={i}>{r}</li>)}</ul>
          </div>
          <div className="hero-step-next"><button className="primary" onClick={() => setHeroSummary(null)}>Dismiss</button></div>
        </Docked>
      )}
      {state.setupInfluencePending && !iControlSauron && (
        <Docked el={topDock} className="banner setup-influence-banner">
          <span>Setup — waiting for Sauron to finish placing starting influence ({state.setupInfluencePending.remaining} left)…</span>
        </Docked>
      )}


      {state.pendingCombat && (
        <CombatBoard state={state} cat={cat}
          onChoose={state.pendingChoice && mayAnswerChoice ? doChoice : undefined} sauronView={iControlSauron} />
      )}

      {state.lastCombatSummary && !state.pendingCombat && !(iControlSauron && state.sauronCombatInfluence) && (
        <CombatSummaryModal summary={state.lastCombatSummary} cat={cat} onContinue={doDismissCombatSummary} sauronView={iControlSauron}
          waiting={!canDo({ t: 'dismissCombatSummary' })} />
      )}

      {historyView && (
        <CombatSummaryModal summary={historyView} cat={cat} readOnly onContinue={() => setHistoryView(null)} />
      )}

      {state.pendingChoice && !state.pendingCombat && !state.lastCombatSummary && mayAnswerChoice && (
        <ChoiceModal cat={cat} choice={state.pendingChoice} onChoose={doChoice} />
      )}
      {state.pendingChoice && !state.pendingCombat && !state.lastCombatSummary && !mayAnswerChoice && (
        <div className="choice-overlay"><div className="choice-modal"><p className="prompt muted">Waiting for another player to choose…</p></div></div>
      )}

      {state.pendingEncounter && !state.pendingCombat && !state.pendingChoice && !state.lastCombatSummary && (
        <EncounterPanel state={state} cat={cat} onResolve={doResolveEncounter} onChoose={doChooseEncounter} onReveal={doRevealEncounter}
          readOnly={!canDo({ t: 'resolveEncounter' })} />
      )}

      {sauronReport && seesHeroMission && !state.pendingCombat && !state.pendingChoice && !state.pendingEncounter && (
        <div className="choice-overlay">
          <div className="choice-modal combat-summary sauron-report" role="dialog" aria-modal="true">
            <DialogFocus onClose={() => setSauronReport(null)} />
            <p className="prompt">👁 What Sauron did</p>
            <div className="ss-block">
              {sauronReport.map((l, i) => <div key={i} className="ss-line">{l}</div>)}
            </div>
            <button onClick={() => setSauronReport(null)}>Continue</button>
          </div>
        </div>
      )}

      {state.pendingReveal && !state.pendingCombat && !state.pendingChoice && !state.pendingEncounter && !state.lastCombatSummary && (
        <RevealTray state={state} cat={cat} onDismiss={doDismissReveal} readOnly={!canDo({ t: 'dismissReveal' })} />
      )}

      {state.pendingCombatOrPeril && !state.pendingCombat && iControlSauron && (
        <Docked el={topDock} className="banner combat-or-peril">
          <span>Combat or Peril at <b>{cat.locations[state.pendingCombatOrPeril.loc]?.name ?? state.pendingCombatOrPeril.loc}</b> — Sauron chooses:</span>
          <button onClick={() => doCombatOrPeril('combat')}>Force combat</button>
          <button onClick={() => doCombatOrPeril('peril')}>Draw Peril</button>
        </Docked>
      )}

      {state.pendingFinaleChampion && (
        <Docked el={topDock} className="banner combat-or-peril">
          <span>Finale — choose the champion who faces the Ringwraith:</span>
          {state.pendingFinaleChampion.heroIds.map((id) => (
            <button key={id} disabled={!canDo({ t: 'chooseChampion', heroId: id })}
              title={canDo({ t: 'chooseChampion', heroId: id }) ? undefined : 'Only the host chooses the champion'}
              onClick={() => dispatch({ t: 'chooseChampion', heroId: id })}>
              {cat.heroes[id]?.name ?? id} (life {state.heroes.find((h) => h.id === id)?.life ?? '?'}, hand {state.heroes.find((h) => h.id === id)?.hand.length ?? '?'})
            </button>
          ))}
        </Docked>
      )}

      {state.pendingPerilPick && iControlSauron && (
        <Docked el={topDock} className="banner combat-or-peril">
          <span>Peril at <b>{cat.locations[state.pendingPerilPick.loc]?.name ?? state.pendingPerilPick.loc}</b> — resolve which drawn Peril?</span>
          {state.pendingPerilPick.applicable.map((id) => (
            <button key={id} title={cat.perils[id]?.effect} onClick={() => dispatch({ t: 'choosePeril', cardId: id })}>
              {cat.perils[id]?.name ?? id}
            </button>
          ))}
        </Docked>
      )}

      {state.pendingShadowReaction && iControlSauron && (
        <Docked el={bottomDock} className="banner shadow-reaction">
          <span>
            Shadow reaction (<b>{state.pendingShadowReaction.window}</b>
            {state.pendingShadowReaction.heroId ? <> vs <b>{cat.heroes[state.pendingShadowReaction.heroId]?.name ?? state.pendingShadowReaction.heroId}</b></> : null})
            {' '}— Sauron may play one Shadow card:
          </span>
          {state.pendingShadowReaction.options.map((o) => (
            <button key={o.id} title={cat.shadow[o.id]?.effect} onClick={() => doShadowReaction(o.id)}>
              {cat.shadow[o.id]?.name ?? o.label} (pool {cat.shadow[o.id]?.poolRequirement ?? '?'})
            </button>
          ))}
          <button onClick={() => doShadowReaction(null)}>Pass</button>
          <button title="Don't ask again about these cards until the next hero turn" onClick={() => dispatch({ t: 'shadowReaction', cardId: null, skip: 'card' })}>Pass on these this turn</button>
          <button title="Don't ask about any Shadow reaction until the next hero turn" onClick={() => dispatch({ t: 'shadowReaction', cardId: null, skip: 'turn' })}>Pass on all this turn</button>
        </Docked>
      )}

      {state.pendingTree
        && ((state.pendingTree.actor === 'sauron' && iControlSauron)
          || (state.pendingTree.actor === 'hero' && iControlHero(state.pendingTree.heroId))) && (
        pendingMoveTree && pendingMoveTargets.length > 0 ? (
          // A "choose an adjacent location" decision is resolved by clicking the
          // highlighted location on the map itself — a full blocking overlay
          // would cover the map and defeat that interaction, so this stays a
          // prominent, fixed (not buried at the bottom of the page) non-blocking
          // banner instead.
          <Docked el={topDock} className="tree-decision-float">
            <b>{state.pendingTree.source}</b> — {state.pendingTree.prompt} (or click the highlighted location on the map)
            {state.pendingTree.options.map((o, i) => (
              <button key={i} disabled={!o.enabled} onClick={() => doTreeDecision(i)}>
                {o.label}
              </button>
            ))}
          </Docked>
        ) : (
          // Every other card/encounter effect-tree decision (e.g. Ill-met
          // Company's "lose 2 favor OR Sauron draws 2 Corruption") blocks the
          // whole screen until resolved — this used to be an easy-to-miss
          // banner at the very bottom of the page, letting play continue with
          // the choice never actually applied.
          <div className="tree-decision-overlay" role="dialog" aria-modal="true">
            <div className="tree-decision-panel">
              <DialogFocus />
              <h3>{state.pendingTree.source}</h3>
              <p>{state.pendingTree.prompt}</p>
              <div className="tree-decision-actions">
                {state.pendingTree.options.map((o, i) => (
                  <button key={i} disabled={!o.enabled} onClick={() => doTreeDecision(i)}>
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )
      )}

      {travelTo && inHeroActions && !ambush && (
        <TravelModal
          cat={cat} hero={activeHero} to={travelTo}
          onConfirm={doTravel} onCancel={() => setTravelTo(null)}
        />
      )}

      {state.winner && (
        <div className="banner">Game over — {state.winner} wins: {state.winReason}</div>
      )}

      {reportOpen && (
        <ReportBugModal seed={seed} state={roster && net.role !== 'off' ? redactFor(state, rolesOf(roster, net.playerId)) : state} onClose={() => setReportOpen(false)} />
      )}
    </div>
  );
}

const PHASE_STEPS: { label: string; phases: string[] }[] = [
  { label: 'Sauron: Story', phases: ['SauronRefresh'] },
  { label: 'Plot / Event', phases: ['SauronEvents'] },
  { label: 'Sauron: Action', phases: ['SauronMinions'] },
  { label: 'Hero Refresh', phases: ['HeroRefresh'] },
  { label: 'Hero Actions', phases: ['HeroActions'] },
  { label: 'Advance', phases: ['StoryAdvance'] },
];

// Friendly caption for the smart button when it advances the (AI) dark side —
// it names the step the click is about to run.
const SMART_ADVANCE_LABELS: Record<string, string> = {
  HeroRefresh: 'Begin hero actions ▶',
  SauronRefresh: 'Sauron: story step ▶',
  SauronEvents: 'Sauron: plot & events ▶',
  SauronMinions: 'Sauron: dark actions ▶',
  StoryAdvance: 'Advance the story ▶',
};
