// The sound at normal speed (platform/audio.cpp, platform/web/fsa_audio.js), and the stage
// each frame is counted under (platform/vi.cpp). With the disc.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { Game } from './game.mjs';

test('the sound plays on while a bot thinks, and the stage stays the stage', async ({ page }) => {
  const watch = process.env.WATCH;
  process.env.WATCH = '1';  // normal speed; the window stays hidden
  const game = new Game(page);
  try { await game.start({ stage: '0-1' }); } finally { if (watch === undefined) delete process.env.WATCH; }
  await page.keyboard.press('Shift');  // Chrome starts sound after a key
  await page.waitForFunction(() => Module.fsaAudio.ctx?.state === 'running');
  await page.evaluate(() => {
    window.went = [];
    Module.fsaFrame = (g, b, e, d, stage, level) => { if (went.at(-1) !== `${stage}-${level}`) went.push(`${stage}-${level}`); };
  });
  const route = fs.readFileSync(new URL('routes/cave-of-no-return.txt', import.meta.url), 'utf8').split('\n')[0].split(' ');
  for (const move of route) await game.move(move);
  const before = await page.evaluate(() => Module.fsaAudio.underruns);
  for (let i = 0; i < 40; i++) { await game.move('.:10'); await page.waitForTimeout(25); }
  expect.soft(await page.evaluate(() => Module.fsaAudio.underruns) - before).toBeLessThanOrEqual(1);
  // Won, it goes to the results without passing through the next stage.
  await page.evaluate(() => Module._fsa_test_goal());
  for (let i = 0; i < 40 && !(await page.evaluate(() => went.at(-1).startsWith('-1'))); i++) await game.move('.:60');
  const went = await page.evaluate(() => window.went.map((s) => s.replace(/^-1-.*/, 'menu')));
  expect(went.slice(went.indexOf('0-1'))).toEqual(['0-1', 'menu']);
  expect(game.errors).toEqual([]);
});

test('a hitch costs one gap in the sound, and the next one like it none', async ({ page }) => {
  await page.goto('/?iso=local.iso&nosave=1&coop=0&stage=0-1');
  await page.waitForFunction(() => window.Module?.fsaClock?.next > 0, null, { timeout: 60_000 });
  await page.keyboard.press('Shift');
  await page.waitForFunction(() => window.Module?.fsaAudio?.played > 200, null, { timeout: 60_000 });
  const gaps = await page.evaluate(async () => {
    const a = Module.fsaAudio, start = a.underruns, wait = (ms) => new Promise((r) => setTimeout(r, ms)), out = [];
    for (let i = 0; i < 6; i++) {
      for (const t = performance.now(); performance.now() - t < 90;);
      await wait(1000);
      out.push(a.underruns - start);
    }
    return out;
  });
  expect(gaps.at(-1), String(gaps)).toBeLessThanOrEqual(2);
  expect(gaps.at(-1), String(gaps)).toBe(gaps[2]);
});

test('the game plays on while a new shader compiles', async ({ page }) => {
  await page.addInitScript(() => {
    window.slow = 0; window.at = [];
    const make = GPUDevice.prototype.createRenderPipelineAsync;
    GPUDevice.prototype.createRenderPipelineAsync = async function (d) {   // once the stage is open: 0.4 s each
      const made = await make.call(this, d);
      if (at.length > 155) { slow++; await new Promise((r) => setTimeout(r, 400)); }
      return made;
    };
    const wait = setInterval(() => {
      if (!window.Module?.fsaClock) return;
      clearInterval(wait); Module.fsaFrame = () => at.push(performance.now());
    }, 2);
  });
  await page.goto('/?iso=local.iso&nosave=1&coop=3&stage=8-3');
  await page.waitForFunction(() => at.length > 157, null, { timeout: 60_000 });
  await page.evaluate(() => { window.from = at.length; });
  for (let i = 0; i < 40 && (i < 12 || !(await page.evaluate(() => slow))); i++) {    // walk and strike until something new is drawn
    await page.keyboard.down('Key' + 'DSAW'[i % 4]);
    await page.waitForTimeout(400);
    await page.keyboard.press('ShiftLeft', { delay: 60 });
    await page.keyboard.press('Space', { delay: 60 });
    for (const k of 'DSAW') await page.keyboard.up('Key' + k);
  }
  await page.waitForTimeout(600);
  const [n, longest] = await page.evaluate(() => [slow, Math.max(...at.slice(from).map((t, i) => t - at[from + i - 1]))]);
  expect(n).toBeGreaterThan(0);
  expect(longest).toBeLessThan(300);
});
