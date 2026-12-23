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
  const bot = new Bot({ move: async () => {}, state: async () => s, look: async () => s });
  bot.s = s;
  bot.walk = async () => { for (;;) { me.mPos[0] = me.mPos[0] ? 0 : 38; await bot.sync(); } };
  expect(await bot.run('lift:KEY0')).toBe(false);
  expect(bot.notes.join()).toContain('going in circles');
  // Getting somewhere is not a loop.
  bot.walk = async () => { for (let i = 0; i < 40; i++) { me.mPos[0] += 20; await bot.sync(); } return true; };
  expect(await bot.run('@800,0')).toBe(true);
});

test('until skips what is already done, and a route ends when the stage is won', async () => {
  const s = { players: [{ mPos: [0, 0, 0], mLayer_0x3b4: 0, mLife_0xbfc: 12 }], globals: {}, actors: [{ mActorId: 'GOL2', mLayer_0x4: 0, mPos: [0, 0, 0] }] };
  const bot = new Bot({ move: async () => {}, state: async () => s, look: async () => s }), went = [];
  bot.s = s;
  bot.walk = async (x) => { went.push(x); if (x === 3) { s.players = null; s.globals['gGameRoot_8053AAF8->field_0x4c'] = 6; return false; } return true; };
  await bot.play('until:GOL2 @1,0 done until:!DOOR @1,0 done until:!GOL2 @5,0 done @2,0 @3,0 @4,0');
  expect(went).toEqual([5, 2, 3]);
});

test('posts sends back a Link who was shoved off his spot', async () => {
  const s = { players: [0, 1, 2, 3].map(() => ({ mPos: [0, 0, 0] })), globals: {}, actors: [] };
  const bot = new Bot({ move: async () => {}, state: async () => s, look: async () => s }), went = [];
  bot.s = s;
  bot.solo = async (who) => { bot.who = who; return true; };
  bot.walk = async (x, y) => {
    s.players[bot.who].mPos = [x, y, 0]; went.push(bot.who);
    if (went.length === 4) s.players[1].mPos = [9, 9, 0];   // purple shoves red
  };
  expect(await bot.run('posts:20,0,40,0,20,40,40,40')).toBe(true);
  expect(went).toEqual([0, 1, 2, 3, 1]);
});

test('chase tries each Link until one hurts a coloured Shadow Link', async () => {
  const foe = { mActorId: 'SLK2', mLayer_0x4: 0, mPos: [20, 0, 0], mLife: 1000 };
  const s = { players: [0, 1, 2, 3].map(() => ({ mPos: [0, 0, 0], mLayer_0x3b4: 0, mLife_0xbfc: 12 })), globals: {}, actors: [foe] };
  const bot = new Bot({ look: async () => s, state: async () => s, move: async (m) => {
    if (m.includes('B') && bot.who === 2 && (foe.mLife -= 4) < 990) s.actors = [];
  } });
  bot.solo = async (who) => { bot.who = who; return true; };
  bot.together = async () => { bot.who = 0; };
  expect(await bot.chase('SLK2')).toBe(true);
  expect(bot.who).toBe(0);
  expect(await bot.chase('SLK2')).toBe(false);          // nobody there is not a win
});
