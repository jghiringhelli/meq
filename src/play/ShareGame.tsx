import type { GameState } from '../engine/types';
import { dumpLogJson } from '../engine/log';
import { downloadText } from 'boardgame-kit/download';
import { buildGameShareUrl } from './bugReport';

/** Opt-in, anonymous share of a finished game: downloads the JSON log and opens a prefilled
 *  GitHub issue where the player attaches it. Nothing is sent unless the player does it. */
export default function ShareGame({ state, revealSide = 'both' }: {
  state: GameState; revealSide?: 'Hero' | 'Sauron' | 'both' | 'none';
}) {
  const share = () => {
    const ok = window.confirm(
      'Share this finished game to help improve the AI?\n\n'
      + 'A log file (game events, seed and result — no names or personal data) will be downloaded, and a '
      + 'public GitHub issue form will open where you attach it. Nothing is sent unless you submit that form.');
    if (!ok) return;
    const filename = `meq-game-seed${state.seed}-${state.winner ?? 'unfinished'}.json`;
    downloadText(filename, dumpLogJson(state, false, revealSide), 'application/json');
    window.open(buildGameShareUrl({
      seed: state.seed, winner: state.winner, winReason: state.winReason,
      turn: state.story?.turn, humanSide: state.humanSide, filename,
    }), '_blank', 'noopener');
  };
  return <button className="ghost" data-testid="share-game" onClick={share}>Share this game (anonymous)</button>;
}