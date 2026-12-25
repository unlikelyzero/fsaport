// Local co-op's devices (platform/web/fsa_coop.js): which one drives which player.
// Needs a build, but no disc: the game's side is replaced, so only the page is tested.
import { test, expect } from '@playwright/test';
import { fakePads, Pad, Phone } from './devices.mjs';

test.beforeEach(async ({ page }) => {
  await fakePads(page);
  await page.goto('/');
  await page.waitForFunction(() => window.Module?._fsa_coop_pad);
  await page.evaluate(() => {
    window.pads = []; window.joined = 1;
    Module._fsa_coop_pad = (port, on, buttons, sx, sy, cx, cy, tl, tr) => { pads[port] = { on, buttons, sx, sy, cx, cy, tl, tr }; };
    Module._fsa_coop_request = (p, on) => { joined = on ? joined | 1 << p : joined & ~(1 << p); return 1; };
    Module._fsa_coop_state = () => joined | joined << 8;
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
  const press = (a, b) => page.evaluate(([x, y]) => { fakePad(0, { down: x }); fakePad(1, { down: y }); fsaCoop.poll(); fsaCoop.poll(); return pads; }, [a, b]);
  await press([0], []);                                // A on the first: player 1's
  await press([], []);
  let p = await press([], [9]);                        // Start on the second
  expect(p[0].buttons | p[1].buttons, 'the joining press is not played').toBe(0);
  await press([], []);
  p = await press([0], [1]);
  expect([p[0].buttons, p[1].buttons]).toEqual([0x100, 0x200]);
  expect(p[2].on).toBe(0);
  await page.screenshot({ path: test.info().outputPath('roster.png') });

  // Unplugged, it lets go at once and gives its player up after three seconds.
  await page.evaluate(() => fakePad(1, null));
  expect(await port(page, 1)).toMatchObject({ on: 1, buttons: 0 });
  await expect.poll(async () => (await port(page, 1)).on, { timeout: 10_000 }).toBe(0);
});

test('a phone and a controller each press their own player\'s buttons', async ({ page, browser, baseURL }) => {
  await page.evaluate(() => { Module._fsa_harness_reads = () => 0; });
  await page.locator('#phones').click();
  const { hash } = new URL(await page.locator('#phonespanel a').textContent());
  const phone = await Phone.join(browser, page, `http://127.0.0.1:${Number(new URL(baseURL).port) + 50}/${hash}`, 0);
  await expect(phone.page.locator('body')).toHaveClass('p0');
  const pad = new Pad(page, 0), idle = { sx: 0, sy: 0, buttons: 0 };
  await pad.set('.+START'); await port(page, 0);
  await pad.set('.'); await port(page, 0);
  for (const [move, a, round = a] of [
    ['UR+B', { sx: 127, sy: 127, buttons: 0x200 }, { sx: 90, sy: 90, buttons: 0x200 }],   // a stick is round
    ['.+R', { sx: 0, sy: 0, buttons: 0x20, tr: 255 }],
    ['L+A', { sx: -127, sy: 0, buttons: 0x100 }],
  ]) {
    await phone.set(move);
    expect(await port(page, 0), move + ' on the phone').toMatchObject(a);
    expect(await port(page, 1)).toMatchObject(idle);
    await phone.set('.');
    await pad.set(move);
    expect(await port(page, 1), move + ' on the controller').toMatchObject(round);
    expect(await port(page, 0)).toMatchObject(idle);
    await pad.set('.');
  }
  await phone.page.context().close();                  // or it keeps its seat in the next tests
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
