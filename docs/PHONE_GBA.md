# Phones as Game Boy Advances: design plan

**Status: step 1 works, with a picture.** `tools/serve.py --phones` lets up to
four phones join by QR code, each as a controller with a Game Boy Advance's
buttons and a cropped live picture of its own Link. Works on a real phone;
`tests/playwright/phones.spec.mjs` plays it with four phone pages.

- Phones 2 to 4 join when a stage starts (`GameRoot::createModeScreen`): the
  menus allow several players only with linked GBAs, which is step 2.
- A phone that leaves lets go of its buttons. Its Link stands still until the
  next stage; unplugging it would stop the game for everyone.
- The D-pad walks. Four buttons in a block: A item, B sword, R lifts, L gathers
  the Links, and L with a direction makes a formation. Select is the GameCube's X.

The rest is the plan; steps 2 to 5 are not built. "Checked" means read in this
repo's code; "estimate" and "to test" mean what they say.

## Goal

The game runs in Chrome on the Mac, shown on the big screen. Up to four people
join by scanning a QR code. Each phone is that player's Game Boy Advance: it
has the buttons, and it shows the player's own screen when their Link goes into
a house, a cave or (Shadow Battle) out of the others' sight. No app to install.

## What the game does today (checked)

- **Two kinds of player.** `gGameRoot_8053AAF8->field_0x83` holds 2 bits per
  player: 1 = GBA, 2 = controller. Stages lay out differently by it
  (`map500.csv` against `map500_ctrl.csv`, `game_view_802D39B8.cpp`). A
  controller player's interiors open in a window on the TV, one at a time.
- **The GBA draws its own screen.** The game does not send pictures. Per player
  it queues files by name to a GBA address (tiles, palettes, tables:
  `queueGbaFile_80304C10`, `tu_80301CD0.cpp`), then sends one small record a
  frame: scroll, status bits and sprite words (`lbl_80506DE8`, at most 0x68
  bytes). A program from the disc, `client_thread.bin`, turns that into a picture.
- **Keys come back as one word** (`GbaClient_803007D0::mKeys`: ten buttons and a
  CRC byte), decoded in `cls_804AA8C8::pollInputs_8030A43C`.
- **The port has no GBA.** `GBAGetStatus`, `GBARead`, `GBAWrite` and
  `GBAJoyBoot` answer "not ready" (`platform/hw_stubs.cpp`).
- **A linked GBA can be faked.** The harness's `gba_link` poke sets the client
  fields for "linked" and the game accepts it (`harness_state.cpp`). That is a
  diagnostics-build feature, but it shows where the seam is.
- **`tools/serve.py` listens on 127.0.0.1 only** and serves the disc image. It
  must stay that way.

## Decisions

### 1. Where to cut in: at the game's GBA client, not at the cable

| Option | For | Against |
|---|---|---|
| **A. Fill `GbaClient` directly (recommended)** | the game's own logic for four GBA players runs; small; already shown by `gba_link` | the client thread must be kept from undoing it, which the poke already has to deal with |
| B. Imitate the cable behind the `GBA*` calls | no game code touched | the start-up handshake and every reply have to be worked out from the GBA program |
| C. Run `client_thread.bin` in a GBA emulator on each phone | exact picture | sends disc code to phones, needs tight link timing over Wi-Fi, and `PORTING.md` rules out binding to the GBA client program |

### 2. How the phone gets its picture

| Option | For | Against |
|---|---|---|
| **A. Send the game's records; the phone draws (recommended, if the spike works)** | sharp at any size; about 6 KB/s a player at 60 records a second, plus files once per area; no work for the Mac's GPU | the record, map and tile formats have to be written down and a tile-and-sprite renderer written |
| B. Mac draws each player's screen, streams video | reuses the port's renderer, which already draws the 240 x 160 window | that window draws one player at a time; four extra passes, read-backs and encodes a frame; soft picture and more delay |
| C. Only a controller; the picture stays on the TV | nearly free | not a GBA: private screens are the point of the game's battles and hidden rooms |

C is still the first milestone, because it is useful alone and A or B needs
everything it builds. A is a bet on the formats being readable. Spike it for a
fixed time; if one indoor room cannot be drawn correctly by then, take B.

Both keep the assets on the local network: phones get tiles from the player's
own disc while they play, hold them in memory only, and nothing is published.

### 3. How phones connect

| Option | For | Against |
|---|---|---|
| **A. WebSocket through a small relay on the Mac (recommended)** | one connection, works on a plain `http://` page, easy to test | TCP: one lost packet delays the next ones |
| B. WebRTC data channels, phone to game tab | can drop late input rather than wait | still needs a relay to introduce the two sides; more ways to fail on home routers |

Input is tiny and always sent as the whole button state, so a late message is
corrected by the next one. Start with A, measure, and move only the input to B
if it feels slow.

```
phone page  --ws://mac.local:8900-->  relay (LAN)  <--ws://127.0.0.1--  game tab
 buttons, screen                      pairing only                       fsa.wasm
```

The relay is a **separate listener** from `serve.py`: it serves the phone page
and the socket and nothing else, so the disc image is never reachable from the
network. It relays; it never parses game data.

### 4. Pairing and safety

- The game page shows a QR code: the Mac's address and a random code for the
  session. The relay refuses a socket without it, and any fifth player.
- The first phone is player 1, and so on; the page shows who is who in the
  Link's colour. Each phone keeps a token, so a locked or refreshed phone gets
  its own Link back.
- When a phone drops, its buttons are released at once and the game is told the
  GBA is unlinked; it should then open its own controller window (mode 22; to
  test). Reconnecting resumes.
- Off unless asked for: a "Play with phones" button starts listening.
- macOS may ask whether to accept incoming connections. Guest Wi-Fi often keeps
  devices apart; the page should say so when nobody can connect.

### 5. The phone page

- Landscape: 240 x 160 screen in the middle at a whole-number scale, D-pad left,
  A and B right, L and R at the top corners, Start and Select below.
  Portrait: screen on top, buttons under it.
- Reuse what `platform/web/touch.js` already solves: finger sliding between
  buttons, sizes, releasing everything on blur.
- A GBA has a D-pad and no C-stick. In GBA mode the game takes its own path for
  that; how formations are given there is **to test**, not assumed.
- On a plain `http://` page browsers withhold some features, notably keeping the
  screen awake. iPhones also have no full-screen for ordinary pages (adding to
  the Home Screen gets close). HTTPS with a local certificate would fix the
  first, at the price of a warning people have to click through. Start without.
- When the player's Link is on the TV, the phone shows what the original did
  (to check against the client's modes), so eyes go to the right screen.

### 6. Speed

Target: button to game under 50 ms. Expected parts, all estimates: Wi-Fi 5 to
20 ms, relay under 1 ms, up to one 16.7 ms frame waiting for the next pad read.
Measure with a time stamp echoed by the game tab before tuning anything.

## Plan

| Step | Result | Done when |
|---|---|---|
| 0. Ports | the page's input call takes a port, not only port 0 (`fsa_touch_set`, `platform/input.cpp`), outside the diagnostics build | a Playwright test moves four Links separately |
| 1. Phones as controllers | relay, QR code, phone page with buttons, reconnect | four phones play a stage with the picture on the TV |
| 2. Linked GBAs | connected phones become kind-1 players through the client seam | the stage loads the GBA layout and the TV no longer opens the window |
| 3. Picture spike (fixed time) | records and files dumped for one house; a page that draws it from the dump | it matches the TV window for the same room, or choose video |
| 4. Live screens | the chosen picture path, for all four | four Links in four different rooms, each right on its own phone |
| 5. The rest | GBA sound, menus and messages on the phone, Shadow Battle | a battle played start to end on phones |

Steps 0 and 1 are worth having whatever happens later. They also give the
four-player tests what they need: a test can open four phone pages as easily as
four people can.

## Biggest risks

1. **The picture formats.** `fn_80304FB0`, the link update, is only a 77 % match
   in the decomp and marked "behaviour drift", so what it builds may be wrong in
   the port. Step 3 exists to find that out early.
2. **The start-up handshake.** `gba_link` has only been shown to satisfy the
   input and transfer-queue checks, not the player-entry screens. Step 2 tests it.
3. **Nobody has compared four-player GBA play with the original here.** Dolphin
   with linked GBAs would be the reference.

## Questions to settle

- Must phones and controllers mix in one game? The code keeps a kind per player,
  and one controller player is enough to pick the controller layout, but whether
  the player-entry screens allow a mix is not checked. This plan assumes all
  phones or all controllers.
- Is one Mac on home Wi-Fi the only setting, or also play over the internet?
  This plan covers only the home network.
