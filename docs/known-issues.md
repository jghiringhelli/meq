# Known issues (beta)

Found in the pre-beta fidelity audit and not fixed yet. Reports and PRs welcome.

## Privacy
- Online play now redacts hidden state per player (hands, decks, Sauron's plots/Shadow hand, secret missions, facedown monster tokens, seed). The host's own device still holds the full state, and some log lines may name hidden cards. Not yet tested with real browser peers.

## Rules fidelity
**Encounters**
- #27 Land of the Great Eye, #85 and #41 were re-audited and match the printed text.
- "Sauron may…" decisions are taken by a human Sauron (#23, #71, #88). In #68 ("allow Sauron to…") the printed choice belongs to the hero, so the hero decides.
- Discarding items/corruption/cards, raising attributes and choosing monster-token locations are human choices. Character placements have a fixed printed location, so no choice is needed.

**Sauron cards**
- Peril cards: Dark Tower uses the minion at the hero's location, else one deployed from the reserve (the printed text says only "the minion"). A human Sauron chooses the minion for Nine for Mortal Men and the locations for Undying Regret (never the hero's location) and A New Power Is Rising.
- Event and Shadow card choices pause for a human Sauron via `pendingTree`.

**Turn cycle**
- A human hero chooses among tied leftmost markers when resting or when defeated (AI heroes auto-pick yellow → black → red).

## UI
- Secret mission progress is shown (fulfilled right now / not yet). Finale champion is chosen by a human hero team; disabled action buttons explain why on hover.
- Local play has one human side; "hot-seat" (two humans) is done online, so there is no "pass device" screen. `docs/ui.md` may be outdated.

## Pre-launch audit (not fixed yet; rules changes await owner approval)
Found by an independent read-only review. Each item compares printed card/rule text with the code.
- Event spawn scope: Stone Figures in the Trollshaws and Warrior of the Lidless Eye place monsters at the hero's location instead of the printed regions/locations.
- A monster token stays on the map if the hero does not win the combat; the rulebook discards it either way.
- Monster-token piles are never refilled from discards.
- Influence extension cap uses the printed maximum instead of the current Stronghold influence.
- Boromir's Dream gives favor to every hero and advances the marker once per hero.
- "Place 1 favor in X" events (Dunadan Guards the Shire, Brand Becomes King of Dale, Commander of Edoras) give the favor to the hero instead of the board.
- Several events are incomplete or mis-scoped: From Argonath to the Sea, Eowyn Sister-Daughter, The Trees of Fangorn, The Foe-Hammer, He Has At Least Heard.
- "Sauron choose one hero" events always pick the first active hero.
- Minion healing is full instead of up to 4, and ignores heroes at the location.
- His Arm Has Grown Long never triggers a Peril; Gothmog's aura is not counted by `isPerilous` for hero encounters.
- Combat edge cases: flee is checked before defeat, simultaneous 0 life favors the hero, Roar can cancel "cannot be canceled" cards, Enraged cap is applied before later damage.
- Other minor items: Shadow Pool 4x-stage cap on card gains, Grievous Loss timing, Endure shuffling, hero choosing which damage card to take.

## Network
- Peer identity is a client-chosen persistent id (no session token): treat online games as friends-only. A client cannot take another player's open seat, release it, or send malformed actions, but a determined peer who knows another player's id could impersonate them.
- The bug-report export contains the host's full (unredacted) state.
- The full redacted state, including the log, is resent on every change.
