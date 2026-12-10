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

## Pre-launch audit (remaining items)
Most items from the pre-launch audit are fixed (token discard and refill, event scopes, influence cap, minion healing, Peril triggers, combat ordering, Shadow Pool cap, Grievous Loss). Left open:
- Simultaneous 0 life: the rulebook does not say who prevails and it would need a new oth defeated outcome; the hero is checked first.
- A hero choosing which damage card to take needs new UI; the card is still chosen automatically.
- The Event-step hero choice for Sauron choose one hero only applies when more than one hero is active.

## Network
- Peer identity is a client-chosen persistent id (no session token): treat online games as friends-only. A client cannot take another player's open seat, release it, or send malformed actions, but a determined peer who knows another player's id could impersonate them.
- The bug-report export contains the host's full (unredacted) state.
- The full redacted state, including the log, is resent on every change.
