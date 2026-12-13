import { useState } from 'react';
import type { Catalog, GameState } from '../engine/types';
import { buildBlocks, liveInfo } from './PhaseTracker';
import { buildCharacterRows, buildFavorRows, buildPlotRows, buildQuestRows, buildTokenRows, type LocRow } from './locator';

type Tab = 'phases' | 'tokens' | 'favor' | 'chars' | 'quests' | 'plots';
const TABS: { id: Tab; label: string }[] = [
  { id: 'phases', label: 'Phases' }, { id: 'tokens', label: 'Tokens' }, { id: 'favor', label: 'Favor' }, { id: 'chars', label: 'Characters' },
  { id: 'quests', label: 'Quests' }, { id: 'plots', label: 'Plots' },
];

interface Props {
  state: GameState; cat: Catalog; sauronView: boolean;
  onFocus: (loc: string) => void;
  onPreview: (loc: string | null) => void;
}

/** Floating, minimizable "where is everything" panel. Purely presentational:
 *  rows only read state; clicking one asks the map to center + pulse a location. */
export default function LocatorPanel({ state, cat, sauronView, onFocus, onPreview }: Props) {
  const [open, setOpen] = useState(() => typeof window === 'undefined' || window.innerWidth > 600);
  const [tab, setTab] = useState<Tab>('tokens');

  const rows: LocRow[] = tab === 'tokens' ? buildTokenRows(state, cat, sauronView)
    : tab === 'favor' ? buildFavorRows(state, cat)
    : tab === 'chars' ? buildCharacterRows(state, cat)
    : tab === 'quests' ? buildQuestRows(state, cat)
    : tab === 'plots' ? buildPlotRows(state, cat) : [];

  if (!open) {
    return (
      <div className="locator min" data-testid="locator">
        <button className="ghost locator-toggle" onClick={() => setOpen(true)} title="Show the locator panel">📍 Locator</button>
      </div>
    );
  }

  const { livePhase, who } = liveInfo(state, cat);
  return (
    <div className="locator" data-testid="locator">
      <div className="locator-head">
        <b>📍 Locator</b>
        <button className="ghost locator-toggle" onClick={() => setOpen(false)} title="Minimize" aria-label="Minimize locator">–</button>
      </div>
      <div className="locator-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`locator-tab${tab === t.id ? ' on' : ''}`}
            onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>
      <div className="locator-body">
        {tab === 'phases' && (
          <div data-testid="locator-phases">
            <p className="muted">Turn {state.story.turn}/{state.story.length} · {who}</p>
            {buildBlocks(state).map((b) => {
              const active = b.phase.includes(livePhase);
              return (
                <div key={b.title} className={`locator-phase pt-${b.side}${active ? ' active' : ''}`} title={b.steps.map((s) => `${s.label}: ${s.tip}`).join('\n')}>
                  {b.side === 'sauron' ? '👁' : '🛡'} {b.title}
                  {active && <em>{b.steps.filter((s) => s.current !== false).map((s) => s.label).join(' · ')}</em>}
                </div>
              );
            })}
          </div>
        )}
        {tab !== 'phases' && rows.length === 0 && <p className="muted">none</p>}
        {tab !== 'phases' && rows.map((r) => (
          <button key={r.loc} className="locator-row" data-testid="locator-row" data-loc={r.loc}
            onClick={() => onFocus(r.loc)} onMouseEnter={() => onPreview(r.loc)} onMouseLeave={() => onPreview(null)}
            onFocus={() => onPreview(r.loc)} onBlur={() => onPreview(null)}>
            <b>{r.locName}</b>
            {r.items.map((it, i) => <span key={i}>{it}</span>)}
          </button>
        ))}
      </div>
    </div>
  );
}
