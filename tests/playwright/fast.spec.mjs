// The whole game in one run, the cheap way: a new game, then every stage is won
// where Link stands (fsa_test_goal in harness_state.cpp) and the game does the rest:
// the finish, the results, the save, the map, the next stage, and the ending.
// It proves the stages follow each other to "The End", not that they can be played.
import { test, expect } from '@playwright/test';
import { Game } from './game.mjs';

const ORDER = [0, 1, 2, 3, 4, 5, 6].flatMap((s) => [`${s}-0`, `${s}-1`, `${s}-3`]).concat('7-0', '7-2', '7-3', '9-3');

test('every stage leads to the next, from a new game to the ending', async ({ page }) => {
  const game = new Game(page), seen = [];
  await game.start({ script: 'scripts/new_game.json', save: true, otel: true });
  let since = 0;  // the read the last new stage began at
  for (;;) {
    await game.move('.+A:4');
    await game.move('.:56');
    const { n, globals: G } = await game.state();
    const at = `${G['getGameView_802D6A9C()->mStage_0x4']}-${G['getGameView_802D6A9C()->mLevel_0x8']}`;
    if (G['gGameRoot_8053AAF8->field_0x4c'] === 7 && /^\d+-\d+$/.test(at) && at !== seen.at(-1)) {
      seen.push(at);
      since = n;
      if (process.env.LOG) console.log(n, at);
      expect(seen).toEqual(ORDER.slice(0, seen.length));
    }
    expect(game.errors).toEqual([]);
    if (at === '9-3') break;
    expect(n - since, `reads spent in ${seen.at(-1)}`).toBeLessThan(12_000);
    await page.evaluate(() => Module._fsa_test_goal());
  }
  // The ending and the staff roll run by themselves; "The End" is up by 27,000 reads
  // (look at end.png: nothing in the game's state tells it apart).
  for (let i = 0; i < 10; i++) await game.move('.:3000');
  await page.screenshot({ path: test.info().outputPath('end.png') });
  await test.info().attach('metrics.json', { body: await game.metrics(), contentType: 'application/json' });
  expect(game.errors).toEqual([]);
});
