// The fake controller (devices.mjs) through the port's own controller code, on any system:
// no build, server or disc, so it runs on every CI platform. The game's side is a stub.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { fakePads, Pad } from './devices.mjs';

const PRESSES = {
  '.+A': { buttons: 0x100 }, '.+B': { buttons: 0x200 }, '.+START': { buttons: 0x1000 },
  '.+L': { buttons: 0x40, tl: 255 }, '.+R': { buttons: 0x20, tr: 255 },
  L: { sx: -127 }, R: { sx: 127 }, U: { sy: 127 }, D: { sy: -127 }, 'UR+B': { sx: 90, sy: 90, buttons: 0x200 },
};
const idle = { on: 1, buttons: 0, sx: 0, sy: 0, cx: 0, cy: 0, tl: 0, tr: 0 };

// '' is the system the test runs on; the others are what the page is told it runs on.
for (const system of ['', 'Windows', 'Linux', 'macOS']) {
  test(`two controllers each drive their own player on ${system || 'this system'}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    if (system) await page.addInitScript((platform) => Object.defineProperty(navigator, 'userAgentData', { value: { platform } }), system);
    await fakePads(page);
    await page.route('http://localhost/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><canvas id="canvas"></canvas>' }));
    await page.goto('http://localhost/');
    await page.evaluate(() => {
      window.ports = []; window.joined = 1;
      window.Module = {
        _fsa_coop_enable() {}, _fsa_coop_state: () => joined | joined << 8,
        _fsa_coop_request: (p, on) => { joined = on ? joined | 1 << p : joined & ~(1 << p); return 1; },
        _fsa_coop_pad: (p, on, buttons, sx, sy, cx, cy, tl, tr) => { ports[p] = { on, buttons, sx, sy, cx, cy, tl, tr }; },
      };
    });
    for (const file of ['fsa_pads.js', 'fsa_coop.js']) await page.addScriptTag({ path: fileURLToPath(new URL(`../../platform/web/${file}`, import.meta.url)) });
    await page.evaluate(() => Module.fsaCoopInit());
    const read = () => page.evaluate(() => { fsaCoop.poll(); return ports; });

    const pads = [new Pad(page, 0), new Pad(page, 1)];
    for (const move of ['.+A', '.+START']) {            // the first is player 1's, Start on the second joins
      const pad = pads[move === '.+A' ? 0 : 1];
      await pad.set(move); await read();
      await pad.set('.'); await read();
    }
    expect(await page.evaluate(() => fsaCoop.state().slots)).toEqual(['pad0', 'pad1', null, null]);
    for (const [move, want] of Object.entries(PRESSES)) {
      for (const [i, pad] of pads.entries()) {
        await pad.set(move);
        const got = await read();
        expect(got[i], `${move} on controller ${i + 1}`).toEqual({ ...idle, ...want });
        expect(got[1 - i], `${move} on controller ${i + 1}, the other`).toEqual(idle);
        await pad.set('.');
      }
    }
    await page.evaluate(() => fakePad(1, null));       // unplugged: its player goes after three seconds
    await expect.poll(async () => (await read())[1].on, { timeout: 10_000 }).toBe(0);
    expect(errors).toEqual([]);
  });
}
