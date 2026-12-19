// Orchestrator: the public engine surface tying phases + combat + choices.
import type { Catalog, GameState, HeroId, MonsterId } from './types';
import { beginCombat, resolveCombatChoice, resolveDefenderChoice, resolveSauronDraw, resolvePreparation, resolveUrukChoice, resolveDeclareChoice } from './combat';
import { spendActionForCombat, resolveRestCleanse } from './phases';
import { resolveQuestRewardChoice, raiseQuestSauronChoice, resolveQuestSauronChoice } from './quests';
import { resolveSurveyChoice } from './economy';
import { clone, moveHero, advanceLeftmostMarker, resolveTrainingChoice, resolveHavenChoice, raiseHavenChoice } from './mechanics';
import { retrieveGollumPlot } from './sauronmech';
import { log } from './log';

export { newGame } from './setup';
export {
  heroMove, heroRest, endHeroActions, advance, engageableMonsters, checkWin,
  heroExplore, resolveEncounter, canExplore, chooseEncounter, encounterPlan, revealEncounter, dismissReveal,
  dismissCombatSummary,
  sauronStoryStep, sauronResolveEvents, sauronEndActionStep, resolveCombatOrPeril,
} from './phases';
export {
  sauronPlayPlot, sauronDiscardPlot, canDiscardActivePlot, sauronBeginAction, sauronActionYields,
  sauronPlaceInfluence, sauronExtractInfluence, sauronConfirmInfluence, sauronBankInfluence, canBankInfluence, sauronSpawnMonster, sauronDrawMonsterToken,
  plotLocationChoices,
  sauronMoveFigure, sauronHealMinion, sauronPlayShadow,   setupPlaceInfluence, sauronKeepDrawnPlot, setupExtractInfluence, setupConfirmInfluence, sauronKeepStartingHand, sauronFinishCommand,
  playablePlots, playableShadow, reserveMinions, monsterTargetsIn, woundedMinions, healMinionUpTo4, boardFigures,
  moveTargets, adjacentLocations, sauronCommandTargets,
} from './sauronPlay';
export { legalMoves, moveOptions, validateMovePayment } from './mechanics';
export { resolveShadowReaction, resolveTreeDecision, autoResolvePendingTree } from './combat';
export {
  heroDarkPath, heroRetrieveFavor, heroConsultCharacter, heroCompleteQuest,
  heroDiscardPlot, heroTradeFavor, heroTradeItem, heroTradeQuest, 
  favorHere, charactersHere, plotHere, targetablePlot, canDarkPath, canCompleteQuest, otherHeroesHere,
  canDiscardPlot, plotCounterCost, consultWouldCorrupt,
  heroSurvey, canSurvey,
} from './economy';

/** Spend an action and open combat vs a monster at the hero's location. */
export function heroEngage(
  state: GameState, cat: Catalog, heroId: HeroId, monsterId: MonsterId,
): GameState {
  const hero = state.heroes.find((h) => h.id === heroId)!;
  const s1 = spendActionForCombat(state, heroId);
  return beginCombat(s1, cat, heroId, monsterId, hero.location);
}

/** Answer the pending choice. Dispatches by kind. */
export function resolveChoice(state: GameState, cat: Catalog, optionId: string): GameState {
  const ch = state.pendingChoice;
  if (!ch) throw new Error('No pending choice');
  const cleared = { ...state, pendingChoice: null };
  switch (ch.kind) {
    case 'combat-prep': {
      const draw = optionId.startsWith('prep-') ? parseInt(optionId.slice(5), 10) || 0 : 0;
      return resolvePreparation(cleared, cat, draw);
    }
    case 'combat-card':
      return resolveCombatChoice(cleared, cat, optionId);
    case 'marker-tie': {
      const s = clone(cleared);
      const [, , heroId, n] = ch.id.split('-');
      const steps = parseInt(n, 10) || 1;
      let moved = advanceLeftmostMarker(s, optionId as never);
      for (let i = 1; i < steps; i++) moved = advanceLeftmostMarker(s) ?? moved;
      log(s, 'hero-rest', heroId, `Sauron's ${moved ?? 'leftmost'} marker advances (chosen)`);
      raiseHavenChoice(s, cat);
      return s;
    }
    case 'rest-cleanse':
      return resolveRestCleanse(cleared, cat, ch.id, optionId);
    case 'haven-tie': {
      const s = clone(cleared);
      resolveHavenChoice(s, cat, optionId);
      return s;
    }
    case 'escape-move': {
      const s = clone(cleared);
      const h = s.heroes.find((x) => ch.id === `escape-move-${x.id}`);
      if (h && cat.locations[optionId]) moveHero(s, h.id, optionId);
      return s;
    }
    case 'combat-declare':
      return resolveDeclareChoice(cleared, cat, optionId);
    case 'uruk-treat':
      return resolveUrukChoice(cleared, cat, optionId);
    case 'gollum-retrieve': {
      const s = clone(cleared);
      retrieveGollumPlot(s, cat, optionId, (m) => log(s, 'sauron', 'Sauron', m));
      return s;
    }
    case 'combat-sauron-draw':
      return resolveSauronDraw(cleared, cat, optionId);
    case 'combat-defender':
      return resolveDefenderChoice(cleared, cat, optionId);
    case 'quest-reward': {
      const s = clone(cleared);
      resolveQuestRewardChoice(s, cat, optionId);
      raiseQuestSauronChoice(s, cat);
      return s;
    }
    case 'quest-sauron': {
      const s = clone(cleared);
      resolveQuestSauronChoice(s, cat, optionId);
      return s;
    }
    case 'survey': {
      const s = clone(cleared);
      resolveSurveyChoice(s, cat, optionId);
      return s;
    }
    case 'training': {
      const s = clone(cleared);
      resolveTrainingChoice(s, cat, optionId);
      return s;
    }
    default:
      throw new Error(`Unknown choice kind '${ch.kind}'`);
  }
}
