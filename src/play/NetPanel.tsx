import { useState } from 'react';
import type { Catalog, GameState } from '../engine/types';
import type { Net } from '../net/session';
import { allRoles, SAURON_ROLE, type Roster } from '../net/roles';
import ArtLoader from './ArtLoader';
import { conflictsWithHeldSide } from '../net/host';

/** Start-screen form for joining an existing online game by code. */
export function JoinScreen({ net, onJoin, onCancel }: {
  net: Net; onJoin: (code: string, name: string) => void | Promise<void>; onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = code.trim().length >= 4 && name.trim().length > 0 && !busy;
  const connect = async () => { setBusy(true); try { await onJoin(code, name); } finally { setBusy(false); } };
  return (
    <div className="app">
      <header className="app-header"><h1>Join online game</h1></header>
      <main className="app-main">
        <div className="net-form">
          <label>Your name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={16} placeholder="e.g. Frodo" />
          </label>
          <label>Game code
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} placeholder="ABCDE" />
          </label>
          {net.error && <p className="error">{net.error}</p>}
          <div className="start-actions">
            <button className="primary" disabled={!ready} onClick={connect}>{busy ? 'Connecting…' : 'Connect'}</button>
            <button className="ghost" onClick={onCancel}>Back</button>
          </div>
          <p className="muted">You'll connect directly to the host — no server involved. Ask the host for the 5-letter game code.</p>
          <ArtLoader />
        </div>
      </main>
    </div>
  );
}

const roleLabel = (cat: Catalog, role: string) =>
  role === SAURON_ROLE ? 'Sauron' : (cat.heroes[role]?.name ?? role);

/** In-game panel: shows the game code, seated players, and role controls. */
export function NetPanel({ net, state, cat, roster, onClaim, onKick, onLeave }: {
  net: Net; state: GameState; cat: Catalog; roster: Roster | null;
  onClaim: (role: string, release: boolean) => void;
  onKick: (playerId: string) => void;
  onLeave: () => void;
}) {
  if (net.role === 'off') return null;
  const roles = allRoles(state);
  const me = net.playerId;
  const conflict = (role: string) => !!roster && conflictsWithHeldSide(roster, net.role === 'host' ? 'host' : me, role);
  const isOpenHeroRole = (role: string) => {
    if (role === SAURON_ROLE) return false;
    const c = roster?.[role];
    return !c || c.kind === 'open';
  };
  const claimRandom = () => {
    const open = roles.filter(isOpenHeroRole);
    if (open.length === 0) return;
    const pick = open[Math.floor(Math.random() * open.length)];
    onClaim(pick, false);
  };
  return (
    <section className="panel net-panel">
      <h3>
        Online · <span className="net-role">{net.role}</span>
        {net.gameId && <> · code <code className="net-code">{net.gameId}</code></>}
        <span className={`net-dot ${net.connected ? 'ok' : 'bad'}`} title={net.connected ? 'connected' : 'disconnected'} />
      </h3>

      {net.role === 'host' && (
        <div className="net-players">
          <strong>{net.peers.length + 1} connected</strong>
          <ul>
            <li>You (host)</li>
            {net.peers.map((p) => (
              <li key={p.playerId}>
                {p.name}
                <button className="ghost tiny" title="Remove player" onClick={() => onKick(p.playerId)}>kick</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="net-roles">
        {(() => {
          const iHaveRole = roles.some((r) => roster?.[r]?.kind === 'human' && roster[r].playerId === me);
          const anyOpen = roles.some(isOpenHeroRole);
          if (iHaveRole || !anyOpen || conflict('x')) return null;
          return (
            <button type="button" className="ghost tiny net-random-claim" onClick={claimRandom}>
              🎲 Claim a random hero
            </button>
          );
        })()}
        {roles.map((role) => {
          const c = roster?.[role];
          const owned = c?.kind === 'human';
          const mine = owned && c.playerId === me;
          const offline = owned && c.connected === false;
          const who = !c || c.kind === 'open' ? 'AI / open' : c.kind === 'ai' ? 'AI' : `${c.name}${offline ? ' (disconnected)' : ''}`;
          return (
            <div key={role} className={`net-role-row${offline ? ' net-role-offline' : ''}`}>
              <span className="net-role-name">{roleLabel(cat, role)}</span>
              <span className="net-role-who">{who}</span>
              {mine
                ? <button className="ghost tiny" onClick={() => onClaim(role, true)}>release</button>
                : (!owned && (conflict(role)
                  ? <button className="ghost tiny" disabled title={role === SAURON_ROLE ? 'You already play a hero — release it first' : 'You play Sauron — release him first'}>claim</button>
                  : <button className="ghost tiny" onClick={() => onClaim(role, false)}>claim</button>))}
            </div>
          );
        })}
      </div>

      <button className="ghost tiny" onClick={onLeave}>Leave game</button>
    </section>
  );
}
