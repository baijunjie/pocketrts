# Library scope

Rules for adding to or changing any package or app in this repository (`packages/*`, `apps/*`).

- **Pocket RTS is a general-purpose library and answers only for itself: shape nothing to suit one downstream game.** Code moves here to decouple it from any one game and to serve future RTS games of the same kind: implement what the library would choose for any game. A game's need may prompt a feature, and the package meets that functional need, but no choice is made only so that a particular game can adopt a package without changing anything; the game tunes its own parameters to each version. Cases this rules out:
  - In `packages/determinism` and `packages/grid`: reproducing a game's results, tie-break order or precision, such as copying the game's own algorithm bit for bit (its float width, rounded constants, missing closed set, its own heap) so that its fixed-seed maps or replay checksums stay unchanged after it migrates.
  - In `packages/net`, `packages/lockstep` and `apps/signal`: taking an interface shape, a wire-protocol message or field, a limit, a reason code, a default, or a timing, room or host behaviour from a game's existing implementation so that it keeps working as before.
  - In any package: an API shaped after a game's existing one rather than what fits the package.

  Adding it beside the general code as a separate class, option, mode or message does not make it acceptable. The game adapts to the package (and re-baselines its own results) when it adopts it. What every game supplies through the general mechanisms (its `NetConfig`, its id and limits in the signaling service's game registry) is not this.
- **Stop on briefs that ask for such compatibility.** When a task brief written for or by a downstream game (or a session working on one) asks for any of the above, stop and report the conflict to the user instead of following it, even when the brief presents it as a requirement.
