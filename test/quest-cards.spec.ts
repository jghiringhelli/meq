import { describe, it, expect } from 'vitest';
import { cat, freshGame } from './helpers';
import { acceptQuestCard, tryCompleteQuestsOnExplore } from '../src/engine/quests';
import { heroTradeQuest } from '../src/engine/economy';

describe('Encounter Quest cards', () => {
  it('are kept face-up and pay the reward only after exploring the target', () => {
    const s = freshGame(7);
    s.humanSide = null as any;
    const hero = s.heroes[0];
    const id = 'enc-mordor-and-brown-lands-quest-smoke-on-the-horizon';
    const favor = hero.favor;
    expect(acceptQuestCard(s, cat, hero.id, id)).toBe(true);
    expect(hero.questCards).toHaveLength(1);
    expect(hero.favor).toBe(favor);
    const target = hero.questCards![0].target;
    expect(s.map.questAt?.[target]).toContain(hero.id);

    tryCompleteQuestsOnExplore(s, cat, hero.id, target);
    expect(hero.questCards).toHaveLength(0);
    expect(hero.favor).toBe(favor + 2);
    expect(s.map.questAt?.[target] ?? []).not.toContain(hero.id);
  });

  it('can be traded to a hero at the same location, moving the marker', () => {
    const s = freshGame(7);
    s.humanSide = null as any;
    const [a, b] = s.heroes;
    if (!b) return;
    acceptQuestCard(s, cat, a.id, 'enc-mordor-and-brown-lands-quest-smoke-on-the-horizon');
    s.phase = 'HeroActions';
    s.activeHeroIndex = 0;
    b.location = a.location;
    const t = heroTradeQuest(s, cat, a.id, b.id, a.questCards![0].cardId);
    expect(t.heroes[0].questCards).toHaveLength(0);
    expect(t.heroes[1].questCards).toHaveLength(1);
    const target = t.heroes[1].questCards![0].target;
    expect(t.map.questAt?.[target]).toEqual([b.id]);
  });

  it('are not completed by exploring elsewhere', () => {
    const s = freshGame(7);
    s.humanSide = null as any;
    const hero = s.heroes[0];
    acceptQuestCard(s, cat, hero.id, 'enc-mordor-and-brown-lands-quest-smoke-on-the-horizon');
    tryCompleteQuestsOnExplore(s, cat, hero.id, 'shire' as any);
    expect(hero.questCards).toHaveLength(1);
  });
});
