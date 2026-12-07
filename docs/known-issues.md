# Known issues (beta)

Found in the pre-beta fidelity audit and not fixed yet. Reports and PRs welcome.

## Privacy`r`n- Online play now redacts hidden state per player (hands, decks, Sauron's plots/Shadow hand, secret missions, facedown monster tokens, seed). The host's own device still holds the full state, and some log lines may name hidden cards. Not yet tested with real browser peers.`r`n`r`n## Rules fidelity
**Hero combat cards**
- Random-discard cards (Éometh Trample, Overhead Swing, Wear Down) can pick the opponent's already-revealed card.
- Eleanor: Rest draws only from the life pool; Retreat is forced to the first adjacent location.
- Strategize (reveal hand) and Anticipate (reveal first) are no-ops; Heightened Senses / Outmaneuver auto-declare the type.

**Encounters**
- `heal` for "rest pool" cards, `healPer`, #27 Land of the Great Eye, #85 (`addInfluence` vs `placeInfluence`) and #41 (lost condition) differ from the printed text.
- `moveToEncounter` does not run an encounter at the destination; `reusable` is a no-op.
- Costs inside option sequences are not enforced (#35, #55, #88, #71); conditions use pre-resolution state (#8, #11).
- "Sauron may…" decisions are taken by the hero (#20, #22, #50, #52, #70).
- Several human choices are auto-picked (discard hand/item/corruption, place character, etc.).

**Sauron cards**
- Smeagol Escapes, Urgent Summons, Rise of the Uruk-hai: missing/incorrect effects.
- Winter Storm cap lands one turn late; Black Serpent placement and Gothmog aura are missing.
- Peril cards (Dark Tower, Nine for Mortal Men, Undying Regret) are simplified; `spawnMonster` ignores placement rules.
- Saruman's Lies ("any hero") and Storms of Mordor (each hero) differ from the text; Gollum is Tortured has no favor cost.
- A human Sauron is still auto-resolved on the starting plot, Peril choice and some event choices.

**Turn cycle**
- resting advances a marker even if nothing is recovered.
- A tie for the leftmost marker auto-picks yellow → black → red.
- "No more than 2 monster tokens" ignores blank tokens.
- Corruption stat penalties are applied to the hero draw but not to the peril Wisdom check.

## UI
- Consult buttons say "Recruit".
- Finale champion is auto-picked; no display of secret mission progress; no reasons on disabled buttons.
- No hot-seat "pass device" screen; `docs/ui.md` is outdated.
