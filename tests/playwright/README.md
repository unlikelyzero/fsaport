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
  wide takes four (and moves twice). `BCK2`: coloured, only that colour's Link.
- Keys are carried: chest (`TKRA`, A from right below it), then walk into the `DOOR`.
- `LWSW` torches: lantern, stand below, A. `PONT` pads want a block or a Link on them.
- 4 life is one heart.

## Not covered yet

- Lake Hylia past the lake shore, the cave from the coloured blocks on, Hyrule Castle (0-2).
- Several players: `game.mjs` drives port 0 only. The harness can already connect
  ports 1-3 and add players (`pads`, `players_on_stage` in docs/HARNESS.md).
