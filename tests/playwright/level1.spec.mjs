// Level 1, one test per stage, each replaying a recorded single-player route
// (routes/*.txt) read by read. The game is deterministic under the driver, so
// a change in how it behaves leaves the Links somewhere else at the end.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { Game } from './game.mjs';

test.describe.configure({ mode: 'parallel' });

// `end`: Link's position and life (4 to a heart), and the stage, when the route is done.
const stages = [
  { name: 'Lake Hylia, from the title to the lake shore', route: 'lake-hylia', start: { script: 'scripts/new_game.json' }, stage: '0-0', end: [1104, 1112, 4] },
  { name: 'Cave of No Return, through the coloured blocks', route: 'cave-of-no-return', start: { stage: '0-1' }, stage: '0-1', end: [2008, 2249, 2] },
];

for (const s of stages) {
  test(s.name, async ({ page }) => {
    const game = new Game(page);
    await game.start(s.start);
    for (const move of fs.readFileSync(new URL(`routes/${s.route}.txt`, import.meta.url), 'utf8').trim().split(/\s+/)) await game.move(move);
    await page.screenshot({ path: test.info().outputPath('end.png') });
    const { players: [link], globals: G } = await game.state();
    expect(`${G['getGameView_802D6A9C()->mStage_0x4']}-${G['getGameView_802D6A9C()->mLevel_0x8']}`).toBe(s.stage);
    expect([...link.mPos.slice(0, 2).map(Math.round), link.mLife_0xbfc]).toEqual(s.end);
    expect(game.errors).toEqual([]);
  });
}
