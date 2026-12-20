# Known issues (beta)

Found in the pre-beta fidelity audit and not fixed yet. Reports and PRs welcome.

## Privacy
- Online play now redacts hidden state per player (hands, decks, Sauron's plots/Shadow hand, secret missions, facedown monster tokens, seed). The host's own device still holds the full state, and some log lines may name hidden cards. Not yet tested with real browser peers.

## Rules fidelity
**Encounters**
- #85 and #41 were re-audited and match the printed text. #27 Land of the Great Eye was fixed: the top 5 cards of the life pool go on top of the rest pool (printed text), not the damage pool.
- "Sauron may…" decisions are taken by a human Sauron (#23, #71, #88). In #68 ("allow Sauron to…") the printed choice belongs to the hero, so the hero decides.
- Discarding items/corruption/cards, raising attributes and choosing monster-token locations are human choices. Character placements have a fixed printed location, so no choice is needed.

**Sauron cards**
- Peril cards: Dark Tower uses the minion at the hero's location, else one deployed from the reserve (the printed text says only "the minion"). A human Sauron chooses the minion for Nine for Mortal Men and the locations for Undying Regret (never the hero's location) and A New Power Is Rising.
- Event and Shadow card choices pause for a human Sauron via `pendingTree`.

**Turn cycle**
- A human hero chooses among tied leftmost markers when resting or when defeated (AI heroes auto-pick yellow → black → red).

- A human Sauron chooses among equidistant nearest Havens after a hero is defeated (`pendingChoice`, seat `sauron`, kind `haven-tie`; the AI picks the Haven ringed by most influence). Online role map: `src/net/roles.ts` already routes `choice` with seat `sauron` to Sauron.
- Human picks now pause (AI still auto-resolves) for: which Plot a hero counters, which Character a human Sauron moves (Thieves of Tharbad) or removes, and which location a monster token is removed from.
- Text-fidelity fixes (see `test/card-text-fidelity.spec.ts`): Heavy Rains and Lost in the Shadows (Sauron moves the hero), Dangers, Both Real and Imagined (condition on monster tokens, wisdom confirmed against the physical card), Lady of the Golden Wood, Cirdan (move is optional), Iarwain/Athelas (damage pool goes to the rest pool), and monster-token removal events (any location on the board).
- Fixed in the second audit pass (all with tests): Squint-eyed Southerner (influence in a chosen Enedwaith location), Radagast (hero picks the Haven), Gandalf Stormcrow (Gandalf moves 4+ spaces away, then 1 influence leaves the Shadow Pool), Dunadan Guards the Shire (up to 4 monster/influence tokens at one Eriador location), Lord of the Rings (Plot or Shadow card from the discard), Ill-met Company (Sauron draws 2 and picks 1), Orc Scouts (shuffles itself and the Peril discard into the Peril deck), Ithil-Stone (place in hand or play immediately), Grievous Loss (pool or stronghold extension per Corruption card), the monster combat decks (25 cards each as printed, were 11) and Hill of Sorcery (a human Sauron chooses). A human actor now picks (AI auto-resolves) for: Beorning's minion, Brand/Edoras tokens, multi-location influence spreads, They Are Terrible, the Lidless Eye donor.
- Beta feedback pass 2 (with tests): Storms of Mordor hits every hero and the heroes (not Sauron) choose their discards; a human Sauron now picks his own decisions on hero-owned Perils even when the hero is AI (Ill-met Company corruption card, Undying Regret locations); a Defeat-quest substitution combat (e.g. Thalin's A New Threat) opens inside the Encounter step instead of as a later Ambush; Gollum is Captured gives a yellow (Ring) +2; Sauron has his own Mission panel. Still open: encounter/Peril art vs text mismatches (need card names), and the report that heroes move after their Encounter step (needs the card/seed).
- Audited with no mismatch: hero stats/abilities, quest texts and rewards, monster stats/abilities, hero and skill combat cards, missions.
- Genuinely ambiguous (left as is): none.

## UI
- Secret mission progress is shown (fulfilled right now / not yet). Finale champion is chosen by a human hero team; disabled action buttons explain why on hover.
- Local play has one human side; "hot-seat" (two humans) is done online, so there is no "pass device" screen. `docs/ui.md` may be outdated.

## Pre-launch audit (remaining items)
Most items from the pre-launch audit are fixed (token discard and refill, event scopes, influence cap, minion healing, Peril triggers, combat ordering, Shadow Pool cap, Grievous Loss). Left open:
- Nothing open from this audit. (The Event-step hero choice for Sauron choose one hero is only a choice with more than one active hero; with one, it applies to that hero.)

## Network
- A hero's disconnect likewise keeps the seat (and open decisions) on hold for the grace period, then the AI takes over that hero.
- Reveals are per token: faces a hero already saw stay up; tokens that arrive afterwards stay face-down.
- The full redacted state, including the log, is resent on every change.
- A Sauron disconnect keeps his seat (and his open decisions) on hold for the 3-minute grace period; afterwards the AI answers any open Sauron decision. A kicked player's seat is also held for that grace period.

## Beta feedback pass 3

- Fixed: Perils/hero-mission art was mapped by vmod order, not by card (e.g. The Weakness of Men showed the Trapped art). `scripts/match-art-ocr.py` now remaps encounters/perils/events/missions by OCR (needs `pip install winocr`; run after `extract-art.py`; cache in `scripts/.art-ocr-cache.json`).
- Fixed: Cleanse is only part of the Rest step (any legal Rest); the standalone Haven Cleanse action is gone.
- Fixed: a human hero exploring an event quest now gets its printed choices (Cirdan's optional move to Belfalas).
- Fixed: the Encounter step always resolves the lowest-priority applicable card (no player choice).
- Fixed: the Explore button/quick button are now labelled Encounter (Explore is part of Travel; the Encounter step is separate).
- Fixed: the Monsters in the East starting plot is placed at the Sea of Udun (counterable, shown on the locator).
- Known: Rest auto-picks which Corruption card to discard (cheapest affordable) instead of asking a human.

## Beta feedback pass 4

- Rest cleanse: a human hero now chooses which Corruption card to discard (or none); the AI still auto-picks the cheapest.
- His Arm Has Grown Long is no longer offered where Peril was already faced / the spot is already perilous.
- Nine for Mortal Men: failing to defeat the commanded minion no longer ends the hero's turn.
- Corruption choices (Sauron picking one of two, hero Rest cleanse) now show each card's effect and cost.
- Hero AI with an empty hand now spends Preparation agility on drawing cards.
- Not reproduced / need a log: #5 (move into a monster location without combat; if Sauron chose Peril the foe stays and ambushes next turn, which is by the rules), #6 (AI skipped a consult), #7 (Anticipate played by the foe works in the engine; the hero's faceup card is only shown in Sauron's prompt).

## Beta feedback pass 5

- Hero AI now always consults a Character at its location (favor or ability) unless Isolated or the consult would corrupt it.
- OCR art remap extended to shadow (6 fixed) and corruption cards. Combat cards and plots are still unaudited.
