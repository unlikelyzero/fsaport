// The playthrough played fairly: the pad is all these use, no test hooks. One test per
// stage, each following a route (routes/*.txt) of moves and of the bot's commands.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { Game } from './game.mjs';
import { Bot } from './bot.mjs';

test.describe.configure({ mode: 'parallel' });

// `end`: Link's position and life (4 to a heart), and the stage, when the route is done.
// Without it the stage has to be won: the game goes on to the map.
const stages = [
  { name: 'Lake Hylia, from the title to the lake shore', route: 'lake-hylia', start: { script: 'scripts/new_game.json' }, stage: '0-0', end: [1104, 1112, 4] },
  // Two laps: the goal wants 2000 Force Gems.
  { name: 'Cave of No Return, to the goal', route: 'cave-of-no-return', start: { stage: '0-1' } },
];

for (const s of stages) {
  test(s.name, async ({ page }) => {
    test.setTimeout(60 * 60_000);
    const game = new Game(page);
    await game.start(s.start);
    const bot = new Bot(game);
    const { players, globals: G } = await bot.play(fs.readFileSync(new URL(`routes/${s.route}.txt`, import.meta.url), 'utf8'));
    if (process.env.LOG) console.log(bot.notes.join('\n'));
    await page.screenshot({ path: test.info().outputPath('end.png') });
    if (s.end) {
      expect(`${G['getGameView_802D6A9C()->mStage_0x4']}-${G['getGameView_802D6A9C()->mLevel_0x8']}`).toBe(s.stage);
      expect([...players[0].mPos.slice(0, 2).map(Math.round), players[0].mLife_0xbfc]).toEqual(s.end);
    } else expect(G['gGameRoot_8053AAF8->field_0x4c'], 'on the map').toBe(6);
    expect(game.errors).toEqual([]);
  });
}
