import { test, expect } from '@playwright/test';
import { Bot, findPath } from './bot.mjs';

test('findPath goes round a wall, never through a corner, and says when it cannot', () => {
  const wall = (gap) => (x, y) => x === 5 && y !== gap;
  const path = findPath(wall(9), [2, 2], [8, 2]);
  expect(path.at(-1)).toEqual([8, 2]);
  expect(path).toContainEqual([5, 9]);
  for (const [i, [x, y]] of path.entries()) if (i && x !== path[i - 1][0]) expect(wall(9)(x, path[i - 1][1])).toBe(false);
  expect(findPath(wall(-1), [2, 2], [8, 2])).toEqual([]);
});

test('a command that paces back and forth is stopped', async () => {
  const me = { mPos: [0, 0, 0], mLayer_0x3b4: 0 };
  const s = { players: [me], globals: {}, actors: [{ mActorId: 'KEY0', mLayer_0x4: 0, mPos: [100, 0, 0], mLife: 0 }] };
  const bot = new Bot({ move: async () => {}, state: async () => s });
  bot.s = s;
  bot.walk = async () => { for (;;) { me.mPos[0] = me.mPos[0] ? 0 : 38; await bot.sync(); } };
  expect(await bot.run('lift:KEY0')).toBe(false);
  expect(bot.notes.join()).toContain('going in circles');
  // Getting somewhere is not a loop.
  bot.walk = async () => { for (let i = 0; i < 40; i++) { me.mPos[0] += 20; await bot.sync(); } return true; };
  expect(await bot.run('@800,0')).toBe(true);
});
