# Known issues (beta)

Found in the pre-beta fidelity audit and not fixed yet. Reports and PRs welcome.

## Privacy
- Online play now redacts hidden state per player (hands, decks, Sauron's plots/Shadow hand, secret missions, facedown monster tokens, seed). The host's own device still holds the full state, and some log lines may name hidden cards. Not yet tested with real browser peers.

## Rules fidelity
**Hero combat cards**
- Eleanor: Retreat is forced to the first adjacent location.
- Strategize (reveal hand) is a no-op; Heightened Senses / Outmaneuver auto-declare the type.

**Encounters**
- `heal` for "rest pool" cards, `healPer`, #27 Land of the Great Eye, #85 (`addInfluence` vs `placeInfluence`) and #41 (lost condition) differ from the printed text.
- `moveToEncounter` does not run an encounter at the destination; `reusable` is a no-op.
- Costs inside option sequences are not enforced (#35, #55, #88, #71); conditions use pre-resolution state (#8, #11).
- "Sauron may…" decisions are taken by the hero (#20, #22, #50, #52, #70).
- Several human choices are auto-picked (discard hand/item/corruption, place character, etc.).

**Sauron cards**
- Peril cards: Dark Tower uses the minion at the hero's location, else one deployed from the reserve (rule text is ambiguous). Nine for Mortal Men (minion) and Undying Regret / A New Power Is Rising (placement location) are auto-chosen even for a human Sauron.
- Some event choices of a human Sauron are still auto-resolved.

**Turn cycle**
- A tie for the leftmost marker auto-picks yellow → black → red.

## UI
- Consult buttons say "Recruit".
- Finale champion is auto-picked; no display of secret mission progress; no reasons on disabled buttons.
- No hot-seat "pass device" screen; `docs/ui.md` is outdated.
