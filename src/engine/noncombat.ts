// Non-combat effect application (M3). Encounter + event cards carry an `ops`
// list (parsed in scripts/build-catalog.py) of atomic operations. applyOps()
// applies them to a hero (favor / corruption / life) or globally (influence),
// clamped to legal ranges. Unparsed cards carry no ops and act as flavor.
import type { Catalog, GameState, HeroId, EffectOp } from './types';
import { addShadowPool, defeatHero } from './mechanics';
import { dealHeroDamage, heroDefeated } from './heroLife';
import { gainCorruption, discardCorruption, grantFavor } from './corruption';
import { log } from './log';

/** Apply a list of card ops. `heroId` is the affected hero (for hero-scoped
 *  ops); global ops (influence) ignore it. Mutates `s` in place. */
export function applyOps(s: GameState, cat: Catalog, heroId: HeroId | null, ops: EffectOp[], source: string): void {
  const hero = heroId ? s.heroes.find((h) => h.id === heroId) ?? null : null;
  const who = hero ? (cat.heroes[hero.id]?.name ?? hero.id) : 'Sauron';
  const parts: string[] = [];
  for (const op of ops) {
    switch (op.op) {
      case 'gainFavor': if (hero) { grantFavor(cat, hero, op.n); parts.push(`${who} gains ${op.n} favor (now ${hero.favor})`); } break;
      case 'loseFavor':
        if (hero) {
          const had = hero.favor;
          hero.favor = Math.max(0, hero.favor - op.n);
          parts.push(`${who} discards ${had - hero.favor} favor (${hero.favor} left)`);
        }
        break;
      case 'gainCorruption':
        if (hero) {
          const res = gainCorruption(s, cat, hero.id, op.n);
          const held = (hero.corruptionCards ?? []).map((c) => cat.corruption[c]?.name ?? c);
          parts.push(`${who} draws corruption: ${res}${held.length ? ` — now holds ${held.join(', ')}` : ''}`);
        }
        break;
      case 'removeCorruption':
        if (hero) { const n = discardCorruption(s, cat, hero.id, op.n); parts.push(`${who} discards ${n} corruption card(s) (${hero.corruption} left)`); }
        break;
      case 'damage':
        if (hero) {
          dealHeroDamage(hero, op.n);
          parts.push(`${who} takes ${op.n} damage (life ${hero.life})`);
          if (heroDefeated(hero)) defeatHero(s, cat, hero);
        }
        break;
      case 'addInfluence': parts.push(`Sauron's Shadow Pool +${addShadowPool(s, op.n)} (now ${s.sauron.influence})`); break;
      case 'removeInfluence': s.sauron.influence = Math.max(0, s.sauron.influence - op.n); parts.push(`Sauron's Shadow Pool −${op.n} (now ${s.sauron.influence})`); break;
    }
  }
  if (ops.length) {
    const summary = parts.length ? parts.join('; ') : ops.map((o) => `${o.op}${'n' in o ? ` ${o.n}` : ''}`).join(', ');
    log(s, 'effect', heroId ?? 'system', `${source}: ${summary}`);
  }
}
