# Phones as Game Boy Advances: design plan

**Status: steps 1, 2 and 4 work.** `tools/serve.py --phones` lets up to
four phones join by QR code, each with a Game Boy Advance's buttons and,
in a house or cave, its own screen. Step 1 was tried on a real phone, the rest was not yet;
`tests/playwright/phones.spec.mjs` plays it with four phone pages.

- A phone is a device on the co-op list, like a gamepad (`fsa_coop.js`;
  docs/MULTIPLAYER.md, "Local co-op"). It joins at once, in the menus or in the
  middle of a stage, and the list says which player it is: player 1 if nobody has
  played yet, else the next free one. × in the list makes it follow player 1;
  Start on the phone takes a free Link again. The relay only numbers the phones.
- With two or more players everyone is a linked GBA to the game, on
  `platform/gba_link.cpp`. A player alone is a controller, as before.
- The phone shows what the original GBA did. While its Link is on the TV, and in the
  menus: "Look at the TV screen!" in the Link's colour, drawn by the phone, so no
  pictures are sent. In a house, cave or the Dark World: the player's own screen (the
  Mac draws it, `gba_gcview.cpp`; sent as JPEG, option B below), and the TV shows no
  corner view. Over it the phone draws the hearts, Force Gems, item and what is being
  said, which the game sends to the GBA only (`fsa_phone_status`). The item is an emoji
  (each was held and used in the game to match its number)
  and the letters are the phone's own; the text's colours are left out. The original's screens:
  [Zelda Wiki](https://zeldawiki.wiki/wiki/Game_Boy_Advance_Screen).
- A phone that leaves lets go of its buttons. After 10 seconds its Link follows
  another player; the phone gets the next free Link when it comes back.
- `?players=4` (or `?coop=4`) starts with four Links before the phones are in.
- `?coop=0`, and a harness script, turn phones off too.
- The D-pad walks. Four buttons in a block: A item, B sword, R lifts, L gathers
  the Links, and L with a direction makes a formation. Select is the GameCube's X.

- **Whole screen + sound**, a button on the phone, is for a player who cannot see
  the game's screen: see "Playing from elsewhere" below.
- Plain `http` unless given a certificate: see "HTTPS" below.

The rest is the plan as it was written before that; step 5 is not built. "Checked" means read in this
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
  session. The relay refuses a socket without it, and any fifth player. When the
  Mac joins another network, the code changes to the new address in seconds.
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
  the Home Screen gets close). HTTPS lifts the first
  (next section); without it the page plays a hidden, silent video from the first
  touch, which should keep the screen on (not yet tried on a real phone).
- When the player's Link is on the TV, the phone says to look there, as the original
  did, so eyes go to the right screen.

### 6. Speed

Target: button to game under 50 ms. Expected parts, all estimates: Wi-Fi 5 to
20 ms, relay under 1 ms, up to one 16.7 ms frame waiting for the next pad read.
Measure with a time stamp echoed by the game tab before tuning anything.

## Playing from elsewhere

The game runs on this Mac only. A player somewhere else needs a browser, and a
private network that joins their device to the Mac, such as
[Tailscale](https://tailscale.com). Never forward port 8900 on the router.
Tried between two browsers on one Mac; not yet over Tailscale or on a real phone.

1. Put the Mac and the player's device on the same Tailscale network.
2. Start with `--phones`, and send the player the Tailscale address from the Phones
   panel, `http://100.x.y.z:8900/#CODE`. It is there when Tailscale runs on the Mac
   as the game page loads, and not with a certificate, which is for its name only:
   there, point the name at the Tailscale address. The QR code is the home address.
3. On the phone, tap **Whole screen + sound**. It remembers this. Sound may start
   only at the next touch, and the game itself must have had a click or a key.

How it works: the game page sends each such phone 640 x 480 video at 30 frames a
second, and the sound, by WebRTC. The relay passes on one message each way to set
that up. There are no STUN or TURN servers, so nothing leaves the private network, and
nothing works without one. Chrome hides the Mac's address from the phone, so
the relay tells the phone the one it was reached at. A player in a house or cave
gets that room instead, as on a phone nearby. Buttons stay on the WebSocket.

Without a video connection the phone gets the whole screen as pictures, with no
sound, one per round trip; the game page keeps trying for video. If it never
comes, check that macOS allows Chrome incoming connections (System Settings,
Network, Firewall). A press takes at least one round trip to show: no setting helps that.

## HTTPS

Optional. Without a certificate everything works over `http`, and offline.

**What it gains.** Others on the Wi-Fi can no longer read the join code, buttons
and pictures, or alter the page. Browsers treat the page as secure, which allows
features such as keeping the screen awake (without it a hidden, silent video does that). It makes nothing
faster and gives iPhones no full screen. **What it costs:** a domain, a DNS
record that has to follow the Mac, renewals, and phones that need working DNS to join.

### How it fits together

- **The name.** Browsers trust a certificate for a public name, not for `.local`
  or `192.168.x.x`. Use a name in a domain you control, for example
  `phones.example.com`, with an A record holding the Mac's LAN address. At most
  32 characters with a four-digit port: the QR code holds no more.
- **Proving it is yours.** Let's Encrypt cannot reach the Mac, so use its
  [DNS-01 challenge](https://letsencrypt.org/docs/challenge-types/): the ACME
  client puts a TXT record at `_acme-challenge.phones.example.com`. Nothing is
  opened to the internet. Never forward port 8900 on the router.
- **A changed address.** On another network the Mac has another address and the
  A record is wrong; the certificate is still good. Change the record, with a
  short TTL (60 s). `serve.py` and the Phones panel say when the name does not
  lead to this Mac, and which address it should have. At home, a DHCP
  reservation keeps the address the same.
- **Routers that say no.** Some drop public names with private addresses ("DNS
  rebind protection": FRITZ!Box, pfSense, dnsmasq's `--stop-dns-rebind`). Add the
  name to the router's exceptions. Where you cannot, use `http`.
- **What becomes public.** The name, for good: Let's Encrypt puts every
  certificate in [public logs](https://letsencrypt.org/docs/ct-logs/). Choose one
  that says nothing about you, or get a wildcard (`*.example.com`), which logs only
  that. Anyone who knows the name can look up the LAN address; it is of no use
  outside your network. The join code is never published.

### Getting a certificate

Any ACME client with DNS-01 will do. This is [lego](https://go-acme.github.io/lego/)
version 5; its [provider list](https://go-acme.github.io/lego/dns/) gives the
name for `--dns` and the variable for the token. Cloudflare is the example. The
commands are from lego's documentation and have not been run for this project yet.

1. Make a DNS API token for this one zone only (Cloudflare: Zone Read and DNS Edit),
   and put it in a file outside the repo that only you can read (`chmod 600`).
2. Try the staging server first. It has generous limits, and its certificates are
   not trusted by browsers. Using it means accepting Let's Encrypt's terms
   (`--accept-tos`); an e-mail address is optional.

   ```
   CLOUDFLARE_DNS_API_TOKEN_FILE=~/.fsa-tls/token lego run --server letsencrypt-staging \
     --path ~/.fsa-tls/staging --dns cloudflare --domains phones.example.com
   ```

3. Then the real one: the same without `--server`, and with `--path ~/.fsa-tls/live`.
4. Point the A record at the Mac's address (`ipconfig getifaddr en0` for Wi-Fi).

### Using it

```
python3 tools/serve.py --phones --phones-host phones.example.com \
  --phones-cert ~/.fsa-tls/live/certificates/phones.example.com.crt \
  --phones-key ~/.fsa-tls/live/certificates/phones.example.com.key
```

The certificate file must hold the whole chain (lego's `.crt`, certbot's
`fullchain.pem`). At the start the server joins once as a phone would and stops if
the certificate is out of date or is not for that name. The key can sign as your
name: keep it out of the repo and out of `build/web`.

### Renewing

Run step 3 again, then restart `serve.py`, which reads the certificate only when it
starts and prints its last day. lego works out from the certificate whether renewal
is due, so the command can run before each session. Let's Encrypt
[no longer sends expiry e-mails](https://letsencrypt.org/docs/expiration-emails/).

Certificates last 90 days,
[64 from 10 February 2027](https://letsencrypt.org/2026/10/07/64-day-certs) and
[45 from 16 February 2028](https://letsencrypt.org/2025/12/02/from-90-to-45), so
do not count on a fixed 60-day interval. At most
[5 certificates a week](https://letsencrypt.org/docs/rate-limits/) for the same set
of names: another reason to practise on staging.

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
