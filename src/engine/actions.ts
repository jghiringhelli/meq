// Serializable action layer: the single seam that turns UI intents into
// engine calls. Every action is plain-JSON (no functions/closures), so it can
// be logged, replayed, and — crucially — sent over the wire for multiplayer.
//
// applyAction is a pure (GameState, Catalog, Action) -> GameState reducer that
// delegates to the existing pure engine functions. The App and any future
// network/session layer should route ALL player intents through here.
import type { Catalog, GameState, HeroId, MonsterId, MinionId, LocationId, CardId } from './types';
import type { EyeTrack } from './sauronmech';
import { sauronCombatPlaceInfluence } from './combat';
import { choosePeril } from './sauronmech';
import { chooseFinaleChampion } from './phases';
import { pruneReveals } from './encounter';
import {
  advance, heroMove, heroRest, heroEngage, endHeroActions, resolveChoice,
  heroExplore, resolveEncounter, chooseEncounter, revealEncounter, dismissReveal,
  dismissCombatSummary,
  heroDarkPath, heroRetrieveFavor, heroConsultCharacter, heroCompleteQuest,
  heroDiscardPlot, heroCleanseCorruption, heroTradeFavor, heroTradeItem, heroTradeQuest, heroSurvey, resolveCombatOrPeril,
  resolveShadowReaction, resolveTreeDecision,
  sauronStoryStep, sauronResolveEvents, sauronEndActionStep,
  sauronPlayPlot, sauronDiscardPlot, sauronBeginAction, sauronPlaceInfluence, sauronExtractInfluence, sauronConfirmInfluence, sauronBankInfluence,
  sauronSpawnMonster, sauronDrawMonsterToken, sauronMoveFigure, sauronHealMinion, sauronPlayShadow, setupPlaceInfluence, sauronKeepDrawnPlot, setupExtractInfluence, setupConfirmInfluence, sauronKeepStartingHand, sauronFinishCommand,
} from './game';

/** A serializable player intent. `t` is the discriminant tag. */
export type Action =
  | { t: 'advance' }
  | { t: 'endHeroActions' }
  | { t: 'move'; heroId: HeroId; to: LocationId; cards?: CardId[] }
  | { t: 'rest'; heroId: HeroId; beravorTrain?: boolean }
  | { t: 'engage'; heroId: HeroId; monsterId: MonsterId }
  | { t: 'explore'; heroId: HeroId }
  | { t: 'choice'; optionId: string }
  | { t: 'chooseEncounter'; index: number }
  | { t: 'revealEncounter'; cardId?: CardId }
  | { t: 'dismissReveal' }
  | { t: 'dismissCombatSummary' }
  | { t: 'resolveEncounter' }
  | { t: 'darkPath'; heroId: HeroId }
  | { t: 'retrieveFavor'; heroId: HeroId }
  | { t: 'consult'; heroId: HeroId; character: string; choice: 'favor' | 'ability' }
  | { t: 'completeQuest'; heroId: HeroId }
  | { t: 'discardPlot'; heroId: HeroId }
  | { t: 'cleanse'; heroId: HeroId }
  | { t: 'tradeFavor'; heroId: HeroId; toId: HeroId; n: number }
  | { t: 'tradeItem'; heroId: HeroId; toId: HeroId; item: string }
  | { t: 'tradeQuest'; heroId: HeroId; toId: HeroId; cardId: string }
  | { t: 'survey'; heroId: HeroId }
  | { t: 'combatOrPeril'; choice: 'combat' | 'peril' }
  | { t: 'choosePeril'; cardId: string }
  | { t: 'chooseChampion'; heroId: HeroId }
  | { t: 'shadowReaction'; cardId: CardId | null; skip?: 'turn' | 'card' }
  | { t: 'treeDecision'; optionIndex: number }
  | { t: 'sauronStoryStep' }
  | { t: 'sauronPlayPlot'; plotId: string; loc?: LocationId }
  | { t: 'sauronDiscardPlot'; plotId: string }
  | { t: 'sauronResolveEvents' }
  | { t: 'sauronBeginAction'; track: EyeTrack }
  | { t: 'sauronPlaceInfluence'; loc: LocationId }
  | { t: 'sauronExtractInfluence'; loc: LocationId }
  | { t: 'sauronConfirmInfluence' }
  | { t: 'sauronBankInfluence'; delta: 1 | -1 }
  | { t: 'sauronKeepDrawnPlot'; id: string }
  | { t: 'setupPlaceInfluence'; loc: LocationId }
  | { t: 'setupExtractInfluence'; loc: LocationId }
  | { t: 'setupConfirmInfluence' }
  | { t: 'sauronKeepStartingHand'; shadow: string[]; plot: string[] }
  | { t: 'sauronFinishCommand' }
  | { t: 'sauronCombatInfluence'; loc: string }
  | { t: 'sauronSpawnMonster'; loc: LocationId }
  | { t: 'sauronDrawMonsterToken'; regionId: string }
  | { t: 'sauronMoveFigure'; kind: 'monster' | 'minion'; id: string; from: LocationId; to: LocationId }
  | { t: 'sauronHealMinion'; minionId: MinionId }
  | { t: 'sauronPlayShadow'; cardId: string; heroId?: string }
  | { t: 'sauronEndActionStep' };

export type ActionType = Action['t'];

/** Apply a serializable action to the state, returning the next state. Pure. */
export function applyAction(state: GameState, cat: Catalog, action: Action): GameState {
  const next = applyActionRaw(state, cat, action);
  pruneReveals(next.map);
  return next;
}

function applyActionRaw(state: GameState, cat: Catalog, action: Action): GameState {
  // A card/encounter effect-tree decision (e.g. Ill-met Company's "lose 2 favor
  // OR Sauron draws 2 Corruption") pauses the whole game on `state.pendingTree`
  // until the deciding human resolves it via `treeDecision`. Every other action
  // must be rejected here (not just hidden in the UI) — otherwise a missed or
  // dismissed prompt lets play continue (explore, complete a quest, end the
  // turn...) with the decision's cost/effect never applied, leaving the state
  // inconsistent (reported: hero kept playing past an unresolved Ill-met
  // Company choice, and neither the favor loss nor the corruption draw ever
  // happened).
  if (state.pendingTree && action.t !== 'treeDecision') {
    throw new Error(`A pending decision ("${state.pendingTree.prompt}") must be resolved first`);
  }
  if (state.pendingFinaleChampion && action.t !== 'chooseChampion') {
    throw new Error('The heroes must choose their champion first');
  }
  if (state.pendingPerilPick && action.t !== 'choosePeril') {
    throw new Error('Sauron must choose which Peril resolves first');
  }
  if (state.sauronCombatInfluence && !['sauronCombatInfluence', 'dismissCombatSummary', 'dismissReveal'].includes(action.t)) {
    throw new Error('Sauron must place his combat influence first');
  }
  switch (action.t) {
    case 'advance': return advance(state, cat);
    case 'endHeroActions': return endHeroActions(state, cat);
    case 'move': return heroMove(state, cat, action.heroId, action.to, action.cards);
    case 'rest': return heroRest(state, cat, action.heroId, { beravorTrain: action.beravorTrain });
    case 'engage': return heroEngage(state, cat, action.heroId, action.monsterId);
    case 'explore': return heroExplore(state, cat, action.heroId);
    case 'choice': return resolveChoice(state, cat, action.optionId);
    case 'chooseEncounter': return chooseEncounter(state, cat, action.index);
    case 'revealEncounter': return revealEncounter(state, cat, action.cardId);
    case 'dismissReveal': return dismissReveal(state);
    case 'dismissCombatSummary': return dismissCombatSummary(state);
    case 'resolveEncounter': return resolveEncounter(state, cat);
    case 'darkPath': return heroDarkPath(state, cat, action.heroId);
    case 'retrieveFavor': return heroRetrieveFavor(state, cat, action.heroId);
    case 'consult': return heroConsultCharacter(state, cat, action.heroId, action.character, action.choice);
    case 'completeQuest': return heroCompleteQuest(state, cat, action.heroId);
    case 'discardPlot': return heroDiscardPlot(state, cat, action.heroId);
    case 'cleanse': return heroCleanseCorruption(state, cat, action.heroId);
    case 'tradeFavor': return heroTradeFavor(state, cat, action.heroId, action.toId, action.n);
    case 'tradeItem': return heroTradeItem(state, cat, action.heroId, action.toId, action.item);
    case 'tradeQuest': return heroTradeQuest(state, cat, action.heroId, action.toId, action.cardId);
    case 'survey': return heroSurvey(state, cat, action.heroId);
    case 'combatOrPeril': return resolveCombatOrPeril(state, cat, action.choice);
    case 'choosePeril': return choosePeril(state, cat, action.cardId);
    case 'chooseChampion': return chooseFinaleChampion(state, cat, action.heroId);
    case 'shadowReaction': return resolveShadowReaction(state, cat, action.cardId, action.skip);
    case 'treeDecision': return resolveTreeDecision(state, cat, action.optionIndex);
    case 'sauronStoryStep': return sauronStoryStep(state, cat);
    case 'sauronPlayPlot': return sauronPlayPlot(state, cat, action.plotId, action.loc);
    case 'sauronDiscardPlot': return sauronDiscardPlot(state, cat, action.plotId);
    case 'sauronResolveEvents': return sauronResolveEvents(state, cat);
    case 'sauronBeginAction': return sauronBeginAction(state, cat, action.track);
    case 'sauronPlaceInfluence': return sauronPlaceInfluence(state, cat, action.loc);
    case 'sauronExtractInfluence': return sauronExtractInfluence(state, cat, action.loc);
    case 'sauronConfirmInfluence': return sauronConfirmInfluence(state, cat);
    case 'sauronBankInfluence': return sauronBankInfluence(state, action.delta);
    case 'sauronKeepDrawnPlot': return sauronKeepDrawnPlot(state, cat, action.id);
    case 'setupPlaceInfluence': return setupPlaceInfluence(state, cat, action.loc);
    case 'setupExtractInfluence': return setupExtractInfluence(state, cat, action.loc);
    case 'setupConfirmInfluence': return setupConfirmInfluence(state);
    case 'sauronCombatInfluence': return sauronCombatPlaceInfluence(state, cat, action.loc);
    case 'sauronFinishCommand': return sauronFinishCommand(state);
    case 'sauronKeepStartingHand': return sauronKeepStartingHand(state, cat, action.shadow, action.plot);
    case 'sauronSpawnMonster': return sauronSpawnMonster(state, cat, action.loc);
    case 'sauronDrawMonsterToken': return sauronDrawMonsterToken(state, cat, action.regionId);
    case 'sauronMoveFigure': return sauronMoveFigure(state, cat, action.kind, action.id, action.from, action.to);
    case 'sauronHealMinion': return sauronHealMinion(state, cat, action.minionId);
    case 'sauronPlayShadow': return sauronPlayShadow(state, cat, action.cardId, action.heroId);
    case 'sauronEndActionStep': return sauronEndActionStep(state, cat);
    default: {
      const _exhaustive: never = action;
      throw new Error(`Unknown action ${JSON.stringify((_exhaustive as { t?: unknown })?.t)}`);
    }
  }
}
