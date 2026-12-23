// The playthrough played fairly: the pad is all these use, no test hooks. One test per
// stage, each following a route (routes/*.txt) of moves and of the bot's commands.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { Game } from './game.mjs';
import { Bot } from './bot.mjs';

test.describe.configure({ mode: 'parallel' });

// Every stage has to be won: the game goes on to the map. The lake and the cave take two
// laps each, as the goal wants 2000 Force Gems.
const stages = [
  { name: 'Lake Hylia, from the title to the goal', route: 'lake-hylia', start: { script: 'scripts/new_game.json' } },
  { name: 'Cave of No Return, to the goal', route: 'cave-of-no-return', start: { stage: '0-1' } },
  { name: 'Hyrule Castle, to the maiden', route: 'hyrule-castle', start: { stage: '0-3' } },
];

for (const s of stages) {
  test(s.name, async ({ page }) => {
    test.setTimeout(60 * 60_000);
    const game = new Game(page);
    await game.start(s.start);
    const bot = new Bot(game);
    const { globals: G } = await bot.play(fs.readFileSync(new URL(`routes/${s.route}.txt`, import.meta.url), 'utf8'));
    if (process.env.LOG) console.log(bot.notes.join('\n'));
    await page.screenshot({ path: test.info().outputPath('end.png') });
    expect(G['gGameRoot_8053AAF8->field_0x4c'], 'on the map').toBe(6);
    expect(game.errors).toEqual([]);
  });
}
