// Local co-op's devices (platform/web/fsa_coop.js): which one drives which player.
// Needs a build, but no disc: the game's side is replaced, so only the page is tested.
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.Module?._fsa_coop_pad);
  await page.evaluate(() => {
    window.pads = []; window.joined = 1; window.gamepads = [];
    navigator.getGamepads = () => gamepads;
    Module._fsa_coop_pad = (port, on, buttons, sx, sy, cx, cy, tl, tr) => { pads[port] = { on, buttons, sx, sy, cx, cy, tl, tr }; };
    Module._fsa_coop_request = (p, on) => { joined = on ? joined | 1 << p : joined & ~(1 << p); return 1; };
    Module._fsa_coop_state = () => joined | joined << 8;
    window.pad = (index, ...down) => ({ id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index, connected: true, mapping: 'standard',
      axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), value: +down.includes(i) })) });
    Module.fsaCoopInit();
  });
});
const port = (page, n) => page.evaluate((i) => { fsaCoop.poll(); return pads[i]; }, n);

test('alone, the arrows are the C-stick; joined with ";" they walk player 2', async ({ page }) => {
  await page.keyboard.down('ArrowUp');
  expect(await port(page, 0)).toMatchObject({ sx: 0, sy: 0, cx: 0, cy: 127 });
  await page.keyboard.up('ArrowUp');
  await page.keyboard.down('KeyD'); await page.keyboard.down('KeyC');   // R has its analog pull
  expect(await port(page, 0)).toMatchObject({ sx: 127, sy: 0, tr: 255 });
  await page.keyboard.up('KeyD'); await page.keyboard.up('KeyC');

  await page.keyboard.down('Semicolon');
  await port(page, 0);
  await page.keyboard.up('Semicolon');
  await port(page, 0);
  await page.keyboard.down('ArrowLeft');
  expect(await port(page, 1)).toMatchObject({ on: 1, sx: -127, cx: 0 });
  expect(await port(page, 0)).toMatchObject({ sx: 0, cx: 0 });
});

test('Start on a second gamepad joins, and each pad drives its own player', async ({ page }) => {
  const press = (a, b) => page.evaluate(([x, y]) => { gamepads = [pad(0, ...x), pad(1, ...y)]; fsaCoop.poll(); fsaCoop.poll(); return pads; }, [a, b]);
  await press([0], []);                                // A on the first: player 1's
  await press([], []);
  let p = await press([], [9]);                        // Start on the second
  expect(p[0].buttons | p[1].buttons, 'the joining press is not played').toBe(0);
  await press([], []);
  p = await press([0], [1]);
  expect([p[0].buttons, p[1].buttons]).toEqual([0x100, 0x200]);
  expect(p[2].on).toBe(0);
  await page.screenshot({ path: test.info().outputPath('roster.png') });
});

test('the phones panel opens over the player list', async ({ page }) => {
  await page.evaluate(() => fsaCoop.poll());
  await page.locator('#phones').click();
  const qr = page.locator('#phonespanel svg');
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((svg) => {
    const r = svg.getBoundingClientRect();
    return [0.1, 0.5, 0.9].flatMap((x) => [0.1, 0.5, 0.9].map((y) => document.elementFromPoint(r.x + r.width * x, r.y + r.height * y)))
      .every((e) => e.closest('#phonespanel'));
  })).toBe(true);
  await page.screenshot({ path: test.info().outputPath('phones.png') });
});
