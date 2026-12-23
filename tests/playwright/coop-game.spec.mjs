// Local co-op in the game itself: a player who joins in the middle of a stage has
// their own Link, keeps it in the next stage, and leaves. Pads go straight to the
// game (fsa_coop_pad), so it is exact to the read; coop.spec.mjs has the devices.
import { test, expect } from '@playwright/test';
import { Game } from './game.mjs';

const hold = (page, port, { x = 0, y = 0, buttons = 0 } = {}) =>
  page.evaluate(([p, b, sx, sy]) => Module._fsa_coop_pad(p, 1, b, sx, sy, 0, 0, 0, 0), [port, buttons, x, y]);
const stageOf = ({ globals: G }) => `${G['getGameView_802D6A9C()->mStage_0x4']}-${G['getGameView_802D6A9C()->mLevel_0x8']}`;
const at = (s, i) => s.players[i].mPos.slice(0, 2);
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test('a player joins mid-stage, is still there in the next stage, and leaves', async ({ page }) => {
  const game = new Game(page);
  await game.start({ stage: '0-1' });
  await page.evaluate(() => {
    Module._fsa_coop_enable(1);
    Module._fsa_coop_pad(0, 1, 0, 0, 0, 0, 0, 0, 0);
  });
  const state = () => page.evaluate(() => Module._fsa_coop_state() & 15);
  // A now and then, through the messages, until all is quiet.
  const talk = async (n) => { for (let i = 0; i < n; i++) { await hold(page, 0, { buttons: 0x100 }); await game.move('.:4'); await hold(page, 0); await game.move('.:56'); } };
  // Player 2's stick moves Link 2 and not Link 1; player 1's the other way round.
  const apart = async () => {
    for (const [mover, other] of [[1, 0], [0, 1]]) {
      const best = [];
      for (const dir of [{ x: 100 }, { x: -100 }, { y: 100 }, { y: -100 }]) {   // a wall may be in the way of some
        const before = await game.look();
        await hold(page, mover, dir); await game.move('.:30'); await hold(page, mover); await game.move('.:4');
        const after = await game.look();
        best.push([far(at(before, mover), at(after, mover)), far(at(before, other), at(after, other))]);
      }
      expect(Math.max(...best.map((b) => b[0])), `player ${mover + 1} walks`).toBeGreaterThan(20);
      expect(Math.max(...best.map((b) => b[1])), `player ${other + 1} stands`).toBeLessThan(15);   // Links push each other a little
    }
  };

  await talk(10);
  expect(stageOf(await game.look())).toBe('0-1');
  expect(await state()).toBe(1);
  expect(await page.evaluate(() => Module._fsa_coop_request(1, 1))).toBe(1);
  await hold(page, 1);
  await game.move('.:120');
  expect(await state()).toBe(3);
  await apart();
  await page.screenshot({ path: test.info().outputPath('joined.png') });

  await page.evaluate(() => Module._fsa_test_goal());
  // The goal is four spots in a row, 32 apart, the first under Link 1. Every player has to stand on one.
  const [x, y] = at(await game.look(), 0);
  for (let i = 0; i < 100; i++) {
    const here = at(await game.look(), 1), dx = x + 32 - here[0], dy = y - here[1];
    if (Math.abs(dx) < 5 && Math.abs(dy) < 5) break;
    await hold(page, 1, { x: Math.abs(dx) < 5 ? 0 : 100 * Math.sign(dx), y: Math.abs(dy) < 5 ? 0 : -100 * Math.sign(dy) });
    await game.move('.:2');
  }
  await hold(page, 1);
  for (let i = 0; i < 200 && !(stageOf(await game.look()) === '0-3' && (await game.look()).players); i++) await talk(1);
  await talk(10);
  expect(stageOf(await game.look())).toBe('0-3');
  expect(await state()).toBe(3);
  await apart();
  await page.screenshot({ path: test.info().outputPath('next-stage.png') });

  await page.evaluate(() => Module._fsa_coop_request(1, 0));
  await game.move('.:60');
  expect(await state()).toBe(1);
  expect(game.errors).toEqual([]);
});

// Co-op as it is by default, with nobody joining: real keys, the page's own loop.
test('alone with co-op on, the keyboard walks and the arrows make formations', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/?iso=local.iso&nosave=1&stage=0-1');
  const look = () => page.evaluate(() => {
    if (!window.Module?.calledRun) return {};
    const from = Module._fsa_harness_look();
    return JSON.parse(new TextDecoder().decode(HEAPU8.slice(from, HEAPU8.indexOf(0, from))) || '{}');
  });
  await expect.poll(async () => (await look()).players?.length, { timeout: 60_000 }).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => Module.fsaCoopOn)).toBe(true);
  await page.waitForTimeout(6000);                     // the stage's opening
  const tap = async (key, ms) => { await page.keyboard.down(key); await page.waitForTimeout(ms); await page.keyboard.up(key); await page.waitForTimeout(300); };
  const before = at(await look(), 0);
  await tap('KeyA', 500);
  expect(far(before, at(await look(), 0)), 'A walks').toBeGreaterThan(20);
  const loose = (await look()).players[0].field_0x120c;
  await tap('ArrowUp', 300);
  expect((await look()).players[0].field_0x120c, 'an arrow makes a formation').not.toBe(loose);
  expect(await page.evaluate(() => Module._fsa_coop_state() & 15)).toBe(1);
  expect(errors).toEqual([]);
});

// Player 1 in a cave and player 2 in a house, by upstream's script (docs/MULTIPLAYER.md).
test('two players in different rooms each get their own picture', async ({ page }) => {
  await page.goto('/?iso=local.iso&nosave=1&script=scripts/coop_stage_1_2_rooms.json');
  const shown = page.locator('.coopview').filter({ visible: true });
  await expect(shown).toHaveCount(2, { timeout: 240_000 });
  await page.waitForTimeout(1000);
  for (const view of await shown.locator('canvas').all()) {
    expect(await view.evaluate((c) => new Set(c.getContext('2d').getImageData(0, 0, 240, 160).data).size), 'not blank').toBeGreaterThan(16);
  }
  await page.screenshot({ path: test.info().outputPath('rooms.png') });
});
