# Working on this repo

A browser port (WebAssembly, WebGPU) of The Legend of Zelda: Four Swords
Adventures: decompiled game code in `game/`, the GameCube's hardware replaced in
`platform/`. It is a long-running fork: design for this fork, not for sending
changes back. `README.md` has the layout.

## Commands

`make` lists them. Use these instead of writing out the commands behind them, and
add a target when a new command is worth keeping.

| Command | Does |
|---|---|
| `make build` | builds the game into `build/web` |
| `make serve` | builds, then serves it on port 8790 |
| `make record` | the same, with every game recorded in Grafana (needs Docker and npm) |
| `make grafana`, `make grafana-stop` | Grafana alone; stopping keeps the recordings |
| `make test` | the tests that need no disc; run it before saying a change works |
| `make test-fast`, `test-legit`, `test-parts` | the tests that play the game; need a disc. `T="name"` runs one |
| `make symbol AT=0x3cb690` | the source line of an offset in a crash's stack |
| `make compile` | compiles every unit without linking |

Settings: `ISO=/path/to/disc.iso`, `PORT=8790`, `PHONES=1`, `BUILD=build/web`. They
can also stand in `local.mk`, which git ignores: the place for a disc's path.

## Rules

- **No game data in git**, nor anything made from it: no disc image, no `main.dol`,
  no extracted files, no pictures of the game. Never open, copy or upload a disc
  image yourself; the person who owns it runs what needs one.
- **`build/` is not all disposable.** Recordings, routes and notes that git does not
  have live there, and `make clean` deletes all of it. To rebuild from nothing,
  use another folder: `make build BUILD=build/fresh`.
- **Others may be using `build/web`.** Look for a running `tools/serve.py` or
  `live.mjs` before you rebuild it, and use another `BUILD` if there is one.
- **The bot's routes replay frame for frame.** Never change what an existing word in
  `tests/playwright/bot.mjs` does: add a new one, or every route recorded with it breaks.
- **Telemetry stays on this machine** and off unless the server has `--otel`. Never
  record disc bytes or file names, the phones' join code, or a phone's stored id.
- **Host code must not allocate from the game's heaps**: put a `HostAllocScope`
  (`platform/platform.h`) around C++ library calls made on a game thread.

## Where to read

| About | Read |
|---|---|
| what was changed in the game's sources, and why | `docs/PORTING.md` |
| telemetry: what is measured, how to add to it | `docs/OBSERVABILITY.md` |
| tests, the bot, recording routes | `tests/playwright/README.md` |
| scripted input and state dumps | `docs/HARNESS.md` |
| co-op, controllers | `docs/MULTIPLAYER.md` |
| phones as Game Boy Advances | `docs/PHONE_GBA.md` |
| diagnostics builds | `docs/DIAGNOSTICS.md` |
