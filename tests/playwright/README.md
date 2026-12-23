# Playthrough tests

Plays the web build in the installed Chrome. Needs `build/web` (with
`scripts/new_game.json` from `tools/harness_scripts/` in `build/web/scripts/`)
and your own disc image:

    npm install
    FSA_ISO=/path/to/game.iso npm test
    FSA_ISO=/path/to/game.iso npm test -- --project=fast     # or legit, or parts
    FSA_ISO=/path/to/game.iso npm test -- -g Cave            # one stage

- `phones.spec.mjs`: phone pages join the game, move their own Links and get a
  steady picture (docs/PHONE_GBA.md).
- `coop.spec.mjs`: which device drives which player in local co-op. Needs no disc.
- `coop-game.spec.mjs`: a player who joins mid-stage and stays into the next stage,
  playing alone with co-op on, and two players in different rooms.
  Needs `coop_stage_1_2_rooms.json` in `build/web/scripts/` as well.
- `fast.spec.mjs`: the whole game, each stage won by a test hook (below).
- `legit.spec.mjs`: the game played fairly, with the pad alone. One test per stage,
  each following `routes/STAGE.txt`. A stage starts directly (`{ stage: '0-1' }`),
  so tests are independent and run in parallel; only Lake Hylia starts at the title.
- Both, and the live game, drive the port through the same two files:
- `game.mjs`: runs the game an exact number of pad reads at a time.
- `bot.mjs`: walks, fights, collects and reads messages by itself, path finding
  on the game's collision map (`fsa_harness_map`).
- `live.mjs`: a paused game to work out a route with. `"hearts":true` in its start
  options keeps the hearts full (`fsa_test_heal`), to scout ahead; `legit` never does.

## The whole game

`fast.spec.mjs` plays from a new game to "The End" in one run. It wins every stage
on the spot with `Module._fsa_test_goal()` (`harness_state.cpp`), which puts the
stage's goal under Link; in the last stage it does what the final battle does when
won. The finish, results, saving, map, stage order and ending are the game's own.
It does not show that a stage can be played or a boss beaten: that is what the
recorded routes below are for. `LOG=1` prints each stage as it is reached.
`WATCH=1` shows any test in a window, with sound and at normal speed (about half an
hour for this one).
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
| `swat[:ROUNDS]` | hold this spot: sword for what flies in, the held item for what stays away |
| `guard[:QUIET]` | stand still and cut what comes near, back on the spot after each fight |
| `mow:KIND` | step near the closest of a kind, `guard`, and on until none is left (`MOZO`, `KETH`) |
| `chase:KIND` | run down one that flees (`SLK2`, Shadow Link), clear of its bombs, trying each Link until one hurts it |
| `lift:KIND` | pick up the nearest one of a kind (`KEY0`) |
| `carry:x,y` | carry the key there, picking it up again when it is knocked away |
| `shove:x,y` | push the nearest big block (`BLCK`) there, with as many Links as it takes |
| `nudge:x,y` | the last few steps, to the unit |
| `cut:x,y` | straight there through bushes |
| `swing:KIND` | swing on the spot until none of a kind is left: with the Links in a row, a wall soldiers run into |
| `flank:KIND` | circle round one with a shield and cut it from behind (`SLR4`, soldiers) |
| `until:KIND` or `until:x,y` … `done` | skip the words in between once one of that kind is there, or once there is a way there |
| `loose` | end a formation (Y, and B if that opened the menu) |
| `where:MOZO` | every actor of a kind, with its life and setup value |
| `blocked` | keys and controllers the watch window ignored, so that only the bot plays |
| `quit` | close it (then it can be started again) |
| `say` | read a message to its end |
| `all` `map` `map8` `shot` | every actor / collision, 16 or 8 units a cell / screenshot at ROUTE.png |
| `reload` | take changes to bot.mjs without restarting |

The reply is one line of state and the actors that came (+) or went (-). Read
that first, `map8` next, and a screenshot only when neither explains it. To
rewind, stop it, cut the end off the route file and start it again. Send
several commands at once. `SHOW=1` in front of `node live.mjs` plays in a window
to watch.

A command that keeps finding Link in the same spot with nothing changed around him
(16 looks) stops with "going in circles near X,Y": it fails the test, or stops
the live game's replay there. Each hit Link takes is noted, with what was near.
A Link who falls gets up if he holds a fairy, and the route goes on. It ends when the stage is won.

The game dumps its state once a second. `Game.look()` asks for it now: `guard`,
`swat` and `chase` use it, since bats and Shadow Link are elsewhere a second later.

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
- Y opens the formation menu when the Links are already together; B closes it.
- An arrow shot through a lit torch lights the unlit one behind it.
- `PSWK` levers: all four in a column (C-stick down), grab with R, hold D+R long.
- Shadow Link (`SLK2`) takes any Link's hits in his first round. Then he has a colour,
  and only that Link hurts him; another's touch sends him off, or a round back.
- Bats (`KETH`) sleep until a Link is 60 away: shoot them from further off.
- `TFLR` trick floors open into the cellar. The actor is at the corner, not the middle.
- `GOL2`, the barrier round the goal, wants a sword at full power (2000 Force Gems):
  strike its four posts, then one Link on each pad. Struck too early, it sends the
  Links back to the start with their gems, for another lap.
- A soldier troop's chief (`SLR4`) stands by until its men are beaten.
- A fairy in reserve revives the Links once: wait, then A.
- `WARP` doors say where they lead: `param & 15` is the kind, see `act_warp.cpp`.

## Not covered yet

- Lake Hylia past the lake shore, and Hyrule Castle (0-3).
- The cave past the coloured blocks. It has been played live to its goal with
  `hearts`, not fairly: the recorded start reaches the plant room (`MOZO`) with half a
  heart. That start is exact moves; it has to become commands.
- The cave's goal wants 2000 Force Gems and one lap gave 1167. Short of that, the goal
  sends the Links back near the start with their gems, all doors shut: play it twice.
- Lake Hylia once timed out in the opening (`new_game.json`, step 11) with three
  games running at once; it passes alone. The cause is not known.
- Several players: `game.mjs` drives port 0 only. The harness can already connect
  ports 1-3 and add players (`pads`, `players_on_stage` in docs/HARNESS.md).
