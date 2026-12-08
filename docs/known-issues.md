# Known issues (beta)

Found in the pre-beta fidelity audit and not fixed yet. Reports and PRs welcome.

## Privacy
- Online play now redacts hidden state per player (hands, decks, Sauron's plots/Shadow hand, secret missions, facedown monster tokens, seed). The host's own device still holds the full state, and some log lines may name hidden cards. Not yet tested with real browser peers.

## Rules fidelity
**Encounters**
- #27 Land of the Great Eye, #85 and #41 were re-audited and match the printed text.
- "Sauron may…" decisions are taken by a human Sauron (#23, #71, #88). #68 is still taken by the hero.
- Discarding items/corruption/cards, raising attributes and choosing monster-token locations are human choices. Character placements have a fixed printed location, so no choice is needed.

**Sauron cards**
- Peril cards: Dark Tower uses the minion at the hero's location, else one deployed from the reserve (the printed text says only "the minion"). A human Sauron chooses the minion for Nine for Mortal Men and the locations for Undying Regret (never the hero's location) and A New Power Is Rising.
- Event and Shadow card choices pause for a human Sauron via `pendingTree`.

**Turn cycle**
- A human hero chooses among tied leftmost markers when resting. When a hero is defeated, the tie is still auto-picked (yellow → black → red).

## UI
- Secret mission progress is shown (fulfilled right now / not yet). Finale champion is chosen by a human hero team; disabled action buttons explain why on hover.
- Local play has one human side; "hot-seat" (two humans) is done online, so there is no "pass device" screen. `docs/ui.md` may be outdated.

## Tests not yet written
- Deadly Finesse, consult-corruption match, and defeat skipping the Encounter step.
