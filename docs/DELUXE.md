# What to take from upstream's `deluxe` branch

Read on 2026-12-23: `upstream/deluxe` at `92efb5a`, against `main` and this fork's
`fix/sword-prompt-choice` at `a94f4e2` plus the uncommitted work beside it. This
comes from reading code and trial merges. Nothing was built or played.

**Done the same day:** the four co-op commits are in, and phones join through co-op.
The rest is the plan as it was written before that. [PHONE_GBA.md](PHONE_GBA.md) and
[MULTIPLAYER.md](MULTIPLAYER.md) say how it works now.

## Recommendation

**Take four commits, the local co-op ones, and leave the rest.** Do not merge the
whole branch. Then make phones one more device in deluxe's co-op, and delete the
fork's own way of adding players.

Deluxe has already built what steps 2 to 4 of [PHONE_GBA.md](PHONE_GBA.md) plan:
the game sees linked Game Boy Advances, players join and leave in the middle of a
stage, and each player's indoor screen is available as a picture. The fork has what
deluxe lacks: the phones themselves, saves that survive a reload, and correct
reading of controllers 2 to 4.

| Group | Commits | Lines added | What it gives | Take? | Why |
|---|---|---|---|---|---|
| 1. GBA link | `8846446` | 2,567 | The game accepts 2 to 4 players, from its own menu too | **Take** | Everything else in co-op stands on it |
| 2. GBA screens | `a494418` | 1,704 | A picture of each player's house or cave | **Take** | The phones need it: indoor rooms no longer open on the TV |
| 3. Drop-in co-op | `485788b` | 2,361 | Join and leave at any time; a list of who plays with what | **Take** | Replaces the fork's "wait for the next stage" |
| 4. Controllers | `92efb5a` | 1,400 | Xbox, PlayStation, Switch and 8BitDo pads, rumble, a pad test panel | **Take** | Small once group 3 is in; needs it |
| 5. Widescreen and zoom | `1537ef8` `b438dee` `6909ae8` | 1,095 | 16:10, 16:9, 21:9, fill window, zoom | Later | Stands alone and is off by default, but the phones' picture crop assumes 4:3 |
| 6. Online play | `b73c47e` `1b38fdb` `643eeca` | 3,147 | Each player runs the game in their own browser | Skip | Changes threads and audio, needs a relay and a disc per player; phones cover one room |
| 7. Public website | `d12cdf3` `90a5550` `3c4deff` | 407 | A GitHub Pages build; the disc kept in the browser | Skip | You play from `tools/serve.py`, which already has the disc |
| 8. Missing Link fix | `9dd4a88` | 7 | Link shows in the GBA window | Have it | Already in `main` |

The other 13 of the 27 commits are merges. About 2,600 of the 8,032 lines in
groups 1 to 4 are recorded test scripts. Groups 1 to 4 must go in that order.
None of them needs group 5, 6 or 7.

## Phones and controllers together

They can live together, but **not by merging both as they are**. Each has its own
way of adding a player, and the two do not know about each other:

- The fork makes players 2 to 4 *controller* players when a stage is built
  (`GameRoot::createModeScreen`), and only if player 1 is a controller player.
- Deluxe makes everyone, player 1 included, a *GBA* player as soon as a second
  person joins. From then on the fork's check fails, so phones would silently stop
  joining.
- While co-op is on, which is the default, deluxe replaces all four pads on every
  read. Depending on the order of the calls, phones are overwritten or bypass the list.

**So let deluxe's list of devices (`fsa_coop.js`) decide who has which port.**

| Question | Answer |
|---|---|
| Who is player 1? | The first device used, on the Mac or a phone. Controllers nobody has joined with also drive player 1 |
| Who gets ports 2 to 4? | The next free one, in order of joining. A fifth controller follows player 1; a fifth phone is turned away, as now |
| How does a controller join? | Start (or Guide) on it. Hold Back to leave |
| How does a phone join? | Scan the code, as now. It plays at once instead of at the next stage |
| Joining before a stage? | The game's own player-count screen then offers that many players |
| A phone drops out? | Its Link follows someone again instead of standing still |
| Shadow Battle? | Everyone must join before it starts; deluxe refuses joins during it |

What has to be written:

1. `phones.js` registers each phone as a device and passes it its buttons.
   `fsaCoop.join(id, slot)` accepts unknown devices, but there is no public way to
   set their buttons yet. That needs a small addition.
2. The relay picks a phone's number today. The co-op list must pick it, or a phone
   and a controller can both get player 2.
3. When a player is indoors, send the phone deluxe's GBA picture. Today's crop of
   the TV window would have nothing to show.
4. Delete the fork's `createModeScreen` change, its phone code in `input.cpp`, and
   its check in `si.cpp`.

Two changes players will notice:

- **In co-op the right stick no longer makes formations**, because the game ignores
  it for a GBA player (`player_8023FBF0.cpp`). Hold L and press a direction instead,
  as phones do now. Player 1 stays a GBA player even after everyone else leaves.
- **The arrow keys stop making formations.** Deluxe gives them to a second keyboard
  player, and until one joins they walk player 1. Keep them as the C-stick until
  someone joins with that half of the keyboard. This is a small change, and it matters
  when playing alone.

## The same bugs, fixed differently?

| Bug | Deluxe | Do |
|---|---|---|
| Controllers 2 to 4 read from the wrong place (`PADStatus` is 16 bytes in Aurora, 12 in the game) | **Not fixed.** GBA players avoid the wrong reads, but co-op copies 64 bytes into the game's 48-byte array | Keep the fork's fix. It cures this too, and its size check guards it |
| Keyboard L and R have no analog pull | Fixed only inside co-op; still broken with `?coop=0` | Keep the fork's fix |
| Saves lost on reload | **Not fixed.** Nothing selects the saved folder. Its README says both "not yet" and that saves stay | Keep the fork's fix |

## Conflicts

For the four commits, applied in order onto the committed work:

| File | Difficulty | What to do |
|---|---|---|
| `platform/input.cpp` | **Medium** | The one real decision: deluxe's calls stay, the fork's phone code goes |
| `extern/aurora/lib/dolphin/si/si.cpp` | Easy | Keep deluxe's hook, drop the fork's phone check |
| `game/src/port/harness_state.cpp` | Easy | Both sides added lines; keep both |
| `platform/harness.cpp` | Easy | Use the version at the tip of `deluxe`, plus the fork's `fsa_harness_look`; leave out the online-play calls |
| `platform/web/index.html` | Easy | Keep the co-op start-up lines, drop those for online play |
| `CMakeLists.txt`, `game/units.txt`, `README.md` | Easy | Lists; keep both sides. Keep the fork's README on saves |
| `docs/NETPLAY.md` | Trivial | Leave it out |

The uncommitted work adds little. Against the whole branch, `platform/vi.cpp` and
`fsa_sched.js` merge cleanly, `CMakeLists.txt` conflicts in the same place, and
`index.html` gains one easy conflict. `phones.js` and `tools/` have no textual
conflict, but `phones.js` is the file that needs the new work above.

**Commit the telemetry, HTTPS and bot work first.** `phones.js` and `index.html`
are being edited by other sessions now.

## Order

1. Commit the three uncommitted pieces, each on its own.
2. On a new branch, bring in groups 1 to 4 in order and settle the conflicts.
   Build into a new folder, not `build/web`.
3. Start the tests with `?coop=0`. They press the arrow keys for formations and
   count exact pad reads, and co-op's own input loop would disturb both.
4. Check that playing alone is unchanged. Stop here if it is not.
5. Fix the arrow keys, then move phones onto the co-op list.
6. Update `PHONE_GBA.md`: steps 2 to 4 become "done with deluxe's code".

Look at group 5 after that.

## Tests that would show nothing broke

| Test | Shows |
|---|---|
| `fast.spec.mjs` | The whole game still runs from a new game to The End |
| `legit.spec.mjs` | Four stages can still be won with the pad alone |
| `bot.spec.mjs`, `otel.spec.mjs` | The bot and the telemetry still work |
| `phones.spec.mjs` | Four phones still play. Its "wait for the next stage" parts must change to joining at once |
| `node tools/pads_test.mjs` (from deluxe) | Controller layouts, without a build or a disc |

Three tests are missing and should be written with step 5:

- a phone and a controller in one game, each moving its own Link;
- a player who joins mid-stage and is still there in the **next** stage;
- keyboard formations with co-op on.

## Not tested, here or upstream

- Here: no build, no run, no measurement. Conflicts come from `git merge-tree` and
  `git merge-file`; a clean text merge can still fail to compile.
- Upstream says it had no physical controller and did not test Firefox or Safari.
  Try a real Xbox pad in Chrome on the Mac before relying on group 4.
- Upstream did not test joining in a dungeon or boss fight, leaving while carrying
  something, or changing stage after a mid-stage join.
- Known upstream: after going back to one player, the hearts may stay hidden until
  they change.
- The GBA picture is right for rooms. What a GBA showed outdoors, and its message
  screens, are still unknown, so phones keep the fork's crop of the TV there.
