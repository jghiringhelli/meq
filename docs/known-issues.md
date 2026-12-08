# Known issues (beta)

Found in the pre-beta fidelity audit and not fixed yet. Reports and PRs welcome.

## Privacy
- Online play now redacts hidden state per player (hands, decks, Sauron's plots/Shadow hand, secret missions, facedown monster tokens, seed). The host's own device still holds the full state, and some log lines may name hidden cards. Not yet tested with real browser peers.

## Rules fidelity
**Encounters**
- #27 Land of the Great Eye, #85 and #41 may differ slightly from the printed text (not re-audited).
- Conditions on some cards read the state before the card's own earlier steps resolve (#8, #11).
- "Sauron may…" / "allow Sauron to…" decisions (#23, #68, #71, #88) are taken by the hero, even when Sauron is human.
- Several human choices in the tree machinery are still auto-picked (discard item/corruption, place character).

**Sauron cards**
- Peril cards: Dark Tower uses the minion at the hero's location, else one deployed from the reserve (the printed text says only "the minion"). Nine for Mortal Men (minion) and Undying Regret / A New Power Is Rising (placement location) are auto-chosen even for a human Sauron.
- Some event choices of a human Sauron are still auto-resolved.

**Turn cycle**
- A tie for the leftmost marker auto-picks yellow → black → red (the rulebook lets the hero choose).

## UI
- Finale champion is auto-picked; no display of secret mission progress; no reasons on disabled buttons.
- No hot-seat "pass device" screen; `docs/ui.md` is outdated.
