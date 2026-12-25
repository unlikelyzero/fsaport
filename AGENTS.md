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
| `make disc ISO=/path/to/disc.iso` | once, by the disc's owner: links it as `disc.iso`, which the other targets then use |
| `make all` | builds everything (game, telemetry, test tools) and starts nothing |
| `make game`, `make telemetry` | one of them, into `build/web` |
| `make serve` | builds, then serves it on port 8790 |
| `make record` | the same, with every game recorded in Grafana, with this computer and the server (needs Docker, npm and uv) |
| `make record-cpp` | the same with the C++ trial build, in `build/otel-cpp` |
| `make grafana`, `make grafana-stop` | Grafana alone; stopping keeps the recordings |
| `make test` | the tests that need no disc; run it before saying a change works |
| `make test-fast`, `test-legit`, `test-phone`, `test-parts` | the tests that play the game; need a disc. `T="name"` runs one. `test-phone`: a controller and three phones in one game |
| `make test-gamepad` | the controllers alone, without a build or a disc; CI runs it on Windows, Linux and macOS |
| `make test-record` | plays the real game into Grafana and checks that it arrived; needs a disc and Docker |
| `make perf` | plays the same moves in every stage: ms a frame beside the last run's, and the functions they went to; needs a disc. `T="0-1 3-0"` for some stages, `PLAYERS=4` for four players |
| `make symbol AT=0x3cb690` | the source line of an offset in a crash's stack |
| `make compile` | compiles every unit without linking |

Running a target again is safe: it builds only what changed, and leaves a Grafana that
is up alone.

Settings: `PORT=8790`, `PHONES=1`, `BUILD=build/web`, and `ISO=/other.iso` to use
another disc once. They can also stand in `local.mk`, which git ignores.

## Rules

- **No game data in git**, nor anything made from it: no disc image, no `main.dol`,
  no extracted files, no pictures of the game. Never open, copy or upload a disc
  image yourself; the person who owns it runs what needs one.
- **`build/` is not all disposable.** Recordings, routes and notes that git does not
  have live there, and `make clean` deletes all of it. To rebuild from nothing,
  use another folder: `make all BUILD=build/fresh`.
- **Others may be using `build/web`.** Look for a running `tools/serve.py` or
  `live.mjs` before you rebuild it, and use another `BUILD` if there is one.
- **The bot's routes replay frame for frame.** Never change what an existing word in
  `tests/playwright/bot.mjs` does: add a new one, or every route recorded with it breaks.
- **Telemetry stays on this machine** and off unless the server has `--otel`. Never
  record the phones' join code or a phone's stored id, and the game's bytes only as a
  fingerprint (`mask` in `platform/otel/otel.js`): recordings end up in screenshots.
- **Host code must not allocate from the game's heaps**: put a `HostAllocScope`
  (`platform/platform.h`) around C++ library calls made on a game thread.
- **Name the fork in every `gh` command**: `--repo unlikelyzero/fsaport`. Without it `gh`
  picks the original project.
- **Measure speed with nothing else running**: other games cause false stalls of 40 to
  100 ms. The system also keeps compiled shaders, so a second run hides the freeze a new
  player sees when a stage first opens.
- **When a recorded route fails, replay it on the build it was recorded with** before
  blaming the game. If it fails there too, the route or the test is at fault.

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
