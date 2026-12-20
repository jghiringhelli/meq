// Simulation: does playing Anticipate force the opponent's card to be played FIRST and faceup next round?
// Run: node --import tsx scripts/test-anticipate-sim.ts
import { loadCatalog } from '../src/data/loadAssets';
import { newGame } from '../src/engine/setup';
import { beginCombat } from '../src/engine/combat';
import { resolveChoice } from '../src/engine/game';
import type { GameState, HeroId } from '../src/engine/types';

declare const process: { exit(code: number): never };
let failures = 0;
function assert(cond: boolean, msg: string) {
  if (!cond) { console.error('FAIL:', msg); failures++; }
}
const cat = loadCatalog();
const isAnt = (cid?: string) => !!cid && cat.combatCards[cid]?.effectKey === 'next_opp_reveal_first';
const lastBout = (s: GameState) => [...s.log].reverse().find((e) => e.type === 'combat-bout');

const stats = { heroAnticipate: 0, heroChecked: 0, humanChecked: 0, foeAnticipate: 0, foeChecked: 0 };

function fight(seed: number, heroId: HeroId, monster: string, humanSauron: boolean) {
  let s = newGame(cat, seed, [heroId]);
  s.humanSide = humanSauron ? 'Sauron' : 'Hero';
  const hero = s.heroes[0];
  s = beginCombat(s, cat, hero.id, monster as never, hero.location);
  let prevHeroAnt = false, prevFoeAnt = false, rounds = 0;
  while (s.pendingCombat && rounds++ < 400) {
    const ch = s.pendingChoice;
    if (!ch) break;
    const pc = s.pendingCombat;
    if (ch.kind === 'combat-prep') { s = resolveChoice(s, cat, ch.options[0].id); continue; }
    if (ch.kind === 'combat-card') {
      if (prevHeroAnt) {
        // Hero played Anticipate last round: the foe's card must already be committed faceup.
        if (pc.defender.hand.length && !pc.defender.exhausted) {
          stats.heroChecked++;
          assert(!!pc.preDefender?.card && ch.prompt.includes('faceup (Anticipate)'), `[${heroId}#${seed}] hero Anticipate: foe card not shown faceup before the hero chooses`);
        }
        prevHeroAnt = false;
      }
      const ant = ch.options.find((o) => isAnt(o.id));
      const pick = ant ?? ch.options[0];
      const committed = pc.preDefender?.card;
      s = resolveChoice(s, cat, pick.id);
      const b = lastBout(s);
      if (committed && b) assert((b.data as { defenderCard?: string })?.defenderCard === committed, `[${heroId}#${seed}] committed foe card was swapped`);
      if (isAnt(pick.id)) { prevHeroAnt = true; stats.heroAnticipate++; }
      continue;
    }
    if (ch.kind === 'combat-defender') {
      const heroCard = pc.heroPick?.card;
      if (pc.defenderFirst) {
        // Human Sauron commits first, without seeing the hero's card.
        stats.humanChecked++;
        assert(heroCard === undefined, `[${heroId}#${seed}] defender-first: hero card should not be known yet`);
        prevHeroAnt = false;
      } else if (prevFoeAnt && heroCard) {
        stats.foeChecked++;
        assert(ch.prompt.includes('faceup (Anticipate)'), `[${heroId}#${seed}] foe Anticipate: hero card not shown faceup to Sauron`);
        prevFoeAnt = false;
      }
      const ant = ch.options.find((o) => isAnt(o.id));
      const pick = ant ?? ch.options[0];
      if (isAnt(pick.id)) { prevFoeAnt = true; stats.foeAnticipate++; }
      s = resolveChoice(s, cat, pick.id);
      continue;
    }
    s = resolveChoice(s, cat, ch.options[0].id);
  }
}

for (const seed of [1, 2, 3, 4, 5, 6]) {
  for (const h of ['argalad', 'eleanor', 'beravor'] as HeroId[]) {
    for (const human of [false, true]) fight(seed, h, 'mon-snaga', human);
  }
  for (const h of ['thalin', 'eometh'] as HeroId[]) fight(seed, h, 'mon-barrow-wight', true);
}

console.log(JSON.stringify(stats));
assert(stats.heroAnticipate > 0, 'sim exercised hero Anticipate');
assert(stats.heroChecked > 0, 'sim checked the round after a hero Anticipate');
assert(stats.foeAnticipate > 0, 'sim exercised foe Anticipate');
if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('anticipate sim OK');
