# Playthrough tests

Plays the web build in the installed Chrome. Needs `build/web` (with
`scripts/new_game.json` from `tools/harness_scripts/` in `build/web/scripts/`)
and your own disc image:

    npm install
    FSA_ISO=/path/to/game.iso npm test
    FSA_ISO=/path/to/game.iso npm test -- --project=fast     # or legit, phone, parts
    FSA_ISO=/path/to/game.iso npm test -- -g Cave            # one stage

`FSA_DIR=build/final` tests another build than `build/web` (from the repo's root).
The three `legit` stages take about 6 to 12 minutes each. To run them side by side, start
each on its own, with ports 100 apart (the phones use the port 50 above) and its own
output folder, since Playwright empties that folder when it starts (`FSA_ISO` as above):

    FSA_PORT=9000 npm test -- --project=legit -g Cave --output=../../build/suite/cave
    FSA_PORT=9100 npm test -- --project=legit -g Castle --output=../../build/suite/castle

- `phone.spec.mjs`: a controller and three phones play one real game (below).
- `phones.spec.mjs`: phone pages join the game, move their own Links and get a
  steady picture, mixed with a controller, from the title and in a cave
  (docs/PHONE_GBA.md).
- `sound.spec.mjs`: no gaps in the sound while a bot thinks, one at most for hitches
  alike, no freeze while a new shader compiles, and each frame counted under its own
  stage. At normal speed.
- `gamepad.spec.mjs`: the fake controller through the port's controller code. Needs no build,
  server or disc: `make test-gamepad`, or `npx playwright test -c gamepad.config.mjs` where
  there is no make. `.github/workflows/gamepad.yml` runs it on Windows, Linux and macOS.
- `coop.spec.mjs`: which device drives which player in local co-op. Needs no disc.
- `coop-game.spec.mjs`: a player who joins mid-stage and stays into the next stage,
  playing alone with co-op on, and two players in different rooms.
  Needs `coop_stage_1_2_rooms.json` in `build/web/scripts/` as well.
- `fast.spec.mjs`: the whole game, each stage won by a test hook (below).
- `legit.spec.mjs`: the game played fairly, with the pad alone. One test per stage,
  each following `routes/STAGE.txt`. A stage starts directly (`{ stage: '0-1' }`),
  so tests are independent and run in parallel; only Lake Hylia starts at the title.
- Both, and the live game, drive the port through the same two files:
- `game.mjs`: runs the game an exact number of pad reads at a time, from its very first.
- `devices.mjs`: fake controllers and phones, for tests with several players (below).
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

## A controller and phones together

    make test-phone                        # from the repo's root, with a disc
    WATCH=1 make test-phone                # in windows: the game and three phones
    make test-phone BUILD=build/mine       # while someone is using build/web

`phone.spec.mjs` plays the start of Hyrule Castle with buttons only. Three phones join by
the page's link, a controller by Start. Each moves their own Link, two lift a stone that one
cannot, a phone goes down the stairs under it and sees the cave, comes back, and all walk to
the castle's gate. The gate opens from a lever at the cave's far end, which the test does not
reach. Each run leaves `seen.json` in `test-results/`: players, actors and map after
every step, to see why one failed or to plan the next.

Each player is a `Bot` on a `Seat` (`devices.mjs`), so the words below work for each of
them, except those that steer several Links from one pad (`solo`, `together`, `posts`,
`push`, `shove`, `loose`, `claws`, `chase`). `together(game, [[seat, 'L+R:60'], ...])` moves several at once.

**Fake controllers.** `fakePads` replaces `navigator.getGamepads`, so the port's own controller
code runs, without a driver, also headless, and the same on Windows, Linux and macOS. Chrome's DevTools protocol has no
controller input (checked in Chrome 159). Not covered: Chrome's own reading of real controllers,
their layouts in the browser, rumble, and Switch 2 controllers over USB and Bluetooth. Those need a real one.

## Working out a route

    python3 ../../tools/serve.py --port 8851 --dir ../../build/web --iso "$FSA_ISO"
    echo '.:180' > /tmp/r.txt
    node live.mjs 8853 http://127.0.0.1:8851 '{"stage":"0-1"}' /tmp/r.txt
    curl --data-raw '@1264,2204 collect all' 127.0.0.1:8853

`live.mjs` writes to the route file: it adds each command that works, and `load:` puts
back an older version. Give it a copy of a route worth keeping.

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
| `rush:KIND` or `rush:KIND,44` | run straight in and stay close, for one that stands off (`SLR3`, ball and chain). Best with one Link. The number is how near to go; wide ones (big `AMOS`) hurt to touch |
| `volley` | Phantom Ganon: strike his ball back until he drops, then cut him |
| `flank:KIND` | circle round one with a shield and cut it from behind (`SLR4`, soldiers) |
| `until:KIND` or `until:x,y` … `done` | skip the words in between once one of that kind is there (`!KIND`: once none is left), or once there is a way there |
| `settle` | wait for the next state dump. `live.mjs` records one wherever it waited, so a replay keeps the same clock |
| `word?` | any word that may fail: the route goes on |
| `posts:x,y,x,y,x,y,x,y` | each Link on his own spot, green first; one shoved off goes back |
| `swim:x,y` | straight there in water, on top or under it |
| `dive:440,580` | gather the gems on the sea bed, under water while the giant bomb goes off: its time from now, and from landing, in frames |
| `blast:KIND` | in shelter, wait until a bomb of that kind has landed and gone off |
| `sortie:KIND` | pink Octoroks: fight between volleys, take each volley on the shield |
| `snipe:KIND,x,y` | from a small island, shoot foes in the water with the level 2 slingshot |
| `claws:KIND` | Manhandla: each claw with the Link of its colour |
| `race:x,y,x,y,…` | corner to corner against the clock |
| `loose` | end a formation (Y, and B if that opened the menu) |
| `where:MOZO` | every actor of a kind, with its life and setup value |
| `poke:x,y` | put the Links there, to scout; not recorded, so follow it with a `load` |
| `save:NAME` `load:NAME` | keep this moment in memory, go back to it (and the route with it): a retry takes seconds |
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
  Links back to the start with their gems, for another lap. In Hyrule Castle it is
  four eyes; strike each.
- `rush` can push against a ledge for good when its target is on another floor. Take the
  stairs first, then `flank` (Hyrule Castle's soldiers).
- The ball and chain (`SLR3`): arrows do nothing; each sword hit pulls the ball in.
- `GENE` starts an ambush when crossed, and shuts the doors until its men are beaten.
- `STBL`, the throne, wants all four in a column against its side.
- Side-on rooms: climb ladders with up alone; drop into a `CNON`, wait, and steer in the
  air. It fires about 5 seconds later.
- Phantom Ganon slashes at a Link who stays near, and throws his ball at one further off.
- A soldier troop's chief (`SLR4`) stands by until its men are beaten.
- A fairy in reserve revives the Links once: wait, then A.
- `WARP` doors say where they lead: `param & 15` is the kind, see `act_warp.cpp`.

## Not covered yet

- Levels 2 to 8. `routes/wip/` has the runs in progress; no test plays them yet:
  - The Coast (1-0): `the-coast.txt` is played, up to and with the dive for the gems on
    the sea bed (six full hearts). `the-coast-rest.txt` is the way on to the goal,
    from an earlier run that won; its timing may need new pauses.
  - Village of the Blue Maiden (1-1): `village.txt` is played, up to the two Shadow
    Links, with 1907 Force Gems. `village-rest.txt` leads on to the goal's posts (2256
    to 2352,128). A pause of 7 frames before the first `chase:SLK2` won that fight.
- A replay is exact as long as the bot's words do what they did when it was recorded:
  add a new word rather than change an old one, or record the route again.
- Lake Hylia once timed out in the opening (`new_game.json`, step 11) with three
  games running at once; it passes alone. The cause is not known.
- Several players: `phone.spec.mjs` plays only the start of a stage with four.
  `make perf PLAYERS=4` steers four, each their own way, through the page's gamepad code
  (`together` in `perf.mjs`). The harness can also connect ports 1-3 and add players (`pads`, `players_on_stage` in docs/HARNESS.md).
