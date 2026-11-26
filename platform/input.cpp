// Input the page supplies on top of Aurora's (keyboard, gamepads): the
// on-screen touch controller (platform/web/touch.js) in port 0, and phones
// (platform/web/phones.js) in any port.
//
// JUTGamePad::read calls fsa_pad_after_read right after PADRead and before
// the game clamps the sticks, so the touch state is merged into exactly what
// a real controller in port 0 would have reported. Buttons are ORed in, so a
// keyboard and the touch pads can be used at once; the stick and the analog
// triggers take whichever source is pushed further.
#include "platform.h"
#include "gba_link.h"

#include <dolphin/pad.h>
#include <emscripten.h>

#include <cstdlib>

namespace {
struct TouchPad {
  u16 buttons = 0;
  s8 stickX = 0;
  s8 stickY = 0;
  u8 triggerL = 0;
  u8 triggerR = 0;
} g_touch;

s8 further(s8 a, s8 b) { return std::abs(b) > std::abs(a) ? b : a; }
s8 clampStick(int v) { return (s8)(v < -127 ? -127 : v > 127 ? 127 : v); }
u8 clampTrigger(int v) { return (u8)(v < 0 ? 0 : v > 255 ? 255 : v); }
}  // namespace

// From the page: the PAD_BUTTON_* / PAD_TRIGGER_* bits held, the main stick
// (-127..127, up positive) and the analog triggers (0..255).
extern "C" EMSCRIPTEN_KEEPALIVE void fsa_touch_set(int buttons, int stickX, int stickY, int triggerL, int triggerR) {
  g_touch.buttons = (u16)buttons;
  g_touch.stickX = clampStick(stickX);
  g_touch.stickY = clampStick(stickY);
  g_touch.triggerL = clampTrigger(triggerL);
  g_touch.triggerR = clampTrigger(triggerR);
}

namespace {
struct Phone {
  bool connected = false;
  PADStatus pad{};
} g_phones[PAD_CHANMAX];
int g_phonePlayers = 0;  // ports taking part in the stage as phones: plugged in until it ends
}  // namespace

// A phone's state, whole every time; `connected` 0 unplugs it.
extern "C" EMSCRIPTEN_KEEPALIVE void fsa_phone_set(int port, int connected, int buttons, int stickX, int stickY, int cX,
                                                   int cY, int triggerL, int triggerR) {
  if (port < 0 || port >= PAD_CHANMAX)
    return;
  Phone& f = g_phones[port];
  f.connected = connected != 0;
  f.pad = {};
  if (!f.connected)
    return;
  f.pad.button = (u16)buttons;
  f.pad.stickX = clampStick(stickX);
  f.pad.stickY = clampStick(stickY);
  f.pad.substickX = clampStick(cX);
  f.pad.substickY = clampStick(cY);
  f.pad.triggerLeft = clampTrigger(triggerL);
  f.pad.triggerRight = clampTrigger(triggerR);
}

extern "C" bool fsa_phone_connected(int port) { return port >= 0 && port < PAD_CHANMAX && g_phones[port].connected; }

// Set when a stage is built (GameRoot::createModeScreen). The game stops for
// everyone when a player's controller is unplugged, so a phone that leaves only
// lets go; its player drops out when the next stage is built.
extern "C" void fsa_phone_players(int mask) { g_phonePlayers = mask; }

// For SIProbe (extern/aurora/lib/dolphin/si/si.cpp): a phone is a controller.
extern "C" bool fsa_phone_plugged(int port) { return fsa_phone_connected(port) || (port >= 0 && ((g_phonePlayers >> port) & 1)); }

static void merge_phone(PADStatus& p, const PADStatus& f) {
  if (p.err != PAD_ERR_NONE) {
    p = f;  // nothing else is plugged in there
    p.err = PAD_ERR_NONE;
    return;
  }
  p.button |= f.button;
  p.stickX = further(p.stickX, f.stickX);
  p.stickY = further(p.stickY, f.stickY);
  p.substickX = further(p.substickX, f.substickX);
  p.substickY = further(p.substickY, f.substickY);
  if (f.triggerLeft > p.triggerLeft)
    p.triggerLeft = f.triggerLeft;
  if (f.triggerRight > p.triggerRight)
    p.triggerRight = f.triggerRight;
}

extern "C" void platform_coop_pads(PADStatus* status);  // platform/coop.cpp
extern "C" void platform_coop_frame();
extern "C" int fsa_coop_on();

extern "C" void fsa_pad_after_read(PADStatus* status) {
  PADStatus& p = status[0];
  // Local co-op (deluxe, platform/coop.cpp): while it is on, the page's device
  // core supplies all four pads (touch included).
  platform_coop_pads(status);
  // After it, so that it does not replace them.
  for (int i = 0; i < PAD_CHANMAX; i++) {
    if (fsa_phone_plugged(i))
      merge_phone(status[i], g_phones[i].pad);
  }
  if (p.err == PAD_ERR_NONE && !fsa_coop_on()) {
    p.button |= g_touch.buttons;
    p.stickX = further(p.stickX, g_touch.stickX);
    p.stickY = further(p.stickY, g_touch.stickY);
    if (g_touch.triggerL > p.triggerLeft)
      p.triggerLeft = g_touch.triggerL;
    if (g_touch.triggerR > p.triggerRight)
      p.triggerRight = g_touch.triggerR;
  }
  // The behaviour harness (platform/harness.cpp): sync points, then replay
  // replaces or record logs all four pads.
  platform_harness_pad(status);
  // The GBA link's local peer (platform/gba_link.cpp, deluxe) takes each GBA's
  // buttons from the pad of its port, as the game saw it at this read.
  FsaGbaPadsRead(status);
  // Co-op joins and leaves land here, at a pad read (scripted or live).
  platform_coop_frame();

  // Port 0's buttons in the log whenever they change, so input problems show.
  // The stick counts as changed when it crosses into another of nine zones
  // (centre and eight directions), not on every unit of travel.
  static u16 last = 0;
  static s8 lastErr = 99;
  static int lastZone = 0;
  static u32 reads = 0;
  reads++;
  int zone = (p.stickX > 40) - (p.stickX < -40) + 3 * ((p.stickY > 40) - (p.stickY < -40));
  if (p.button != last || p.err != lastErr || zone != lastZone) {
    platform_log("[pad] read %u: port0 err %d buttons %04x stick %d,%d\n", reads, p.err, p.button, p.stickX, p.stickY);
    last = p.button;
    lastErr = p.err;
    lastZone = zone;
  }
}

// Debugging: prints the current C call stack (function names from the wasm
// name section) to the console, for game code that cannot include emscripten.h.
extern "C" void fsa_print_stack() {
  emscripten_log(EM_LOG_CONSOLE | EM_LOG_C_STACK, "[stack]");
}
