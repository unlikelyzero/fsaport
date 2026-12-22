# Playthrough tests

Plays the web build in the installed Chrome. Needs `build/web` (with
`scripts/new_game.json` from `tools/harness_scripts/` in `build/web/scripts/`)
and your own disc image:

    npm install
    FSA_ISO=/path/to/game.iso npm test
    FSA_ISO=/path/to/game.iso npm test -- -g Cave     # one stage

- `phones.spec.mjs`: phone pages join the game, move their own Links and get a
  steady picture (docs/PHONE_GBA.md).
- `level1.spec.mjs`: one test per stage. Each replays `routes/STAGE.txt` and
  checks where Link ends up. A stage starts directly (`{ stage: '0-1' }`), so
  tests are independent and run in parallel; only Lake Hylia starts at the title.
- `game.mjs`: runs the game an exact number of pad reads at a time.
- `bot.mjs`: walks, fights, collects and reads messages by itself, path finding
  on the game's collision map (`fsa_harness_map`).
- `live.mjs`: a paused game to work out a route with.

## The whole game

`game.spec.mjs` plays from a new game to "The End" in one run. It wins every stage
on the spot with `Module._fsa_test_goal()` (`harness_state.cpp`), which puts the
stage's goal under Link; in the last stage it does what the final battle does when
won. The finish, results, saving, map, stage order and ending are the game's own.
It does not show that a stage can be played or a boss beaten: that is what the
recorded routes below are for. `LOG=1` prints each stage as it is reached.
A run started with `stage` has no save file, so its save prompt comes back forever:
stay within a level there, or start from `new_game.json` with `save: true`.

## Working out a route

    python3 ../../tools/serve.py --port 8851 --dir ../../build/web --iso "$FSA_ISO"
    echo '.:180' > /tmp/r.txt
    node live.mjs 8853 http://127.0.0.1:8851 '{"stage":"0-1"}' /tmp/r.txt
    curl --data-raw '@1264,2204 collect all' 127.0.0.1:8853

| command | does |
|---|---|
| `@x,y` | walk there; if it cannot, the rest is skipped |
| `U:30` `.+A:6` `L+R:60` | hold stick and buttons for that many reads (60 = 1 s) |
| `hunt[:N]` / `fight[:RANGE]` | shoot (ranged item) / use the sword on what is near |
| `collect[:RANGE]` | pick up gems and hearts |
| `push:x,y` | slide the coloured block there, with the Link of its colour |
| `solo:r` `together` | steer one Link alone (g r b p) / call the others back |
| `burn[:RANGE]` | `fight` with the lantern |
| `where:MOZO` | every actor of a kind, with its life and setup value |
| `quit` | close it (then it can be started again) |
| `say` | read a message to its end |
| `all` `map` `map8` `shot` | every actor / collision, 16 or 8 units a cell / screenshot at ROUTE.png |
| `reload` | take changes to bot.mjs without restarting |

The reply is one line of state and the actors that came (+) or went (-). Read
that first, `map8` next, and a screenshot only when neither explains it. To
rewind, stop it, cut the end off the route file and start it again. Send
several commands at once.

## How the game plays

- A uses the item or talks, B sword, R lifts, throws and takes items off their
  stands, Y gathers the Links. The stick answers prompts; the D-pad does not.
- C-stick: up is a square, right a row, down a column. Release it (Y) before
  walking on: in formation the Links jam in gaps.
- `RCK2` needs two Links (column, face it, `L+R:60`); a slime may hide under it.
- `BLCK` slides one step and locks: 32 wide takes two Links side by side, 64
  wide takes four (and moves twice). `BCK2`: coloured,
  slides once, one way, for that colour's Link only. The list shows colour and way
  (`b>`); `node blocks.mjs 8853 GOAL...` works out which to push.
- X steers one Link alone, green first, the next one with each tap; Y calls all.
  Both are ignored while the Links are still walking together.
- Keys are carried: chest (`TKRA`, A from right below it), then walk into the `DOOR`.
- `LWSW` torches: lantern, stand below, A. `PONT` pads want a block or a Link on them.
- 4 life is one heart.

## Not covered yet

- Lake Hylia past the lake shore, the cave from the room of the ten cold-breathing plants (`MOZO`) on: the route gets
  there with half a heart, and they kill at that, Hyrule Castle (0-2).
- A route is exact moves, so avoiding one early hit means recording all of it again.
  Before more stages are added, routes should become the commands above, run live.
- Lake Hylia once timed out in the opening (`new_game.json`, step 11) with three
  games running at once; it passes alone. The cause is not known.
- Several players: `game.mjs` drives port 0 only. The harness can already connect
  ports 1-3 and add players (`pads`, `players_on_stage` in docs/HARNESS.md).
