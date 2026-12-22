import { test, expect } from '@playwright/test';
import { findPath } from './bot.mjs';

test('findPath goes round a wall, never through a corner, and says when it cannot', () => {
  const wall = (gap) => (x, y) => x === 5 && y !== gap;
  const path = findPath(wall(9), [2, 2], [8, 2]);
  expect(path.at(-1)).toEqual([8, 2]);
  expect(path).toContainEqual([5, 9]);
  for (const [i, [x, y]] of path.entries()) if (i && x !== path[i - 1][0]) expect(wall(9)(x, path[i - 1][1])).toBe(false);
  expect(findPath(wall(-1), [2, 2], [8, 2])).toEqual([]);
});
