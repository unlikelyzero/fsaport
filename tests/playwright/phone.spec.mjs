// One real game played by a regular player and three phones, with nothing but their buttons:
// the start of Hyrule Castle. Two of them lift a stone that one cannot, a phone goes down the
// stairs under it alone and comes back, and all four walk on to the castle's gate.
//
// It ends there because the gate opens from a lever at the far end of that cave, and the
// stage's goal is a long way behind it (2000 Force Gems, bosses): routes/hyrule-castle.txt
// steers all four Links from one pad, so it cannot be played back by four people.
//
// phones.spec.mjs has the phones' features one by one, coop.spec.mjs the devices without a game.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { Bot } from './bot.mjs';
import { Game } from './game.mjs';
import { fakePads, Pad, Phone, Seat, together } from './devices.mjs';

const minutes = (n) => ({ timeout: n * 60_000 * (process.env.WATCH ? 5 : 1) });
const INDOORS = 8;                                     // layers from here on are houses and caves
const leadsTo = (warp) => { const n = warp.mSpawnParam_0x90 >> 24 & 7; return n && n + 7; };   // act_warp.cpp
const MSG = 'lbl_8053AD78->mWindows[0]->field_0x24';     // not 0 while a message is open
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

let game, bots = [], log = [];
// Straight onto a warp, until it has taken him to another layer.
async function onto(i, { mPos: [x, y] }) {
  const from = (await game.look()).players[i].mLayer_0x3b4;
  for (let k = 0; k < 60; k++) {
    const { mPos: [px, py], mLayer_0x3b4: now } = (await game.look()).players[i];
    if (now !== from) break;
    const way = (y - py > 2 ? 'D' : y - py < -2 ? 'U' : '') + (x - px > 2 ? 'R' : x - px < -2 ? 'L' : '');
    await bots[i].do((way || '.') + ':' + Math.max(1, Math.min(6, Math.floor(Math.max(Math.abs(x - px), Math.abs(y - py)) / 1.5))));
  }
  await game.move('.:120');                            // arriving
}
// What everybody's game looked like, to read when a step fails and to plan further steps with.
async function note(what) {
  const s = await game.look(), layers = new Set(s.players?.map((p) => p.mLayer_0x3b4));
  const maps = {};
  for (const l of layers) maps[l] = await game.page.evaluate((n) => Module.UTF8ToString(Module._fsa_harness_map(n)).split('\n'), l);
  log.push({ what, n: s.n, globals: s.globals, coop: await game.page.evaluate(() => fsaCoop.state()), players: s.players,
    actors: s.actors?.filter((a) => layers.has(a.mLayer_0x4)).map((a) => `${a.mActorId}@${a.mPos.map(Math.round)} layer ${a.mLayer_0x4} param ${a.mSpawnParam_0x90}`), maps });
  return s;
}
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus && info.status !== 'timedOut') await note('failed').catch(() => {});
  writeFileSync(info.outputPath('seen.json'), JSON.stringify({ log, notes: bots.map((b) => b.notes), errors: game?.errors }, null, 1));
});

test('three phones and a controller play the start of Hyrule Castle together', async ({ page, browser, baseURL }) => {
  test.setTimeout(minutes(15).timeout);
  bots = []; log = [];
  game = new Game(page);
  await fakePads(page);
  const layer = (s, i) => s.players[i].mLayer_0x3b4;
  const all = (move, who = bots) => together(game, who.map((b) => [b.game, move]));

  await test.step('the phones join by the page\'s link, then the game starts, then the controller joins', async () => {
    await page.goto('/');
    await page.locator('#phones').click();
    // The address the relay has in tests, with the code from the link on the page.
    const { hash } = new URL(await page.locator('#phonespanel a').textContent());
    const url = `http://127.0.0.1:${Number(new URL(baseURL).port) + 50}/${hash}`;
    const phones = [];
    for (let n = 0; n < 3; n++) {
      phones.push(await Phone.join(browser, page, url, n));
      phones[n].page.on('pageerror', (e) => game.errors.push(`phone ${n + 1}: ${e}`));
      await expect(phones[n].page.locator('#say')).toHaveText('Waiting for the game…');
    }
    await game.start({ stage: '0-3', players: 1 });
    for (const [n, phone] of phones.entries()) await expect(phone.page.locator('body')).toHaveClass('p' + n, { timeout: 30_000 });
    for (const [who, device] of [...phones, new Pad(page, 0)].entries()) {
      const bot = new Bot(new Seat(game, device));
      bot.who = who;                                   // whose Link it steers, and only that one
      bots.push(bot);
    }
    await game.move('.:600');                          // the stage's opening
    await bots[0].play('say');
    await all('.+START:4', [bots[3]]);
    await game.move('.:120');
    expect(await page.evaluate(() => fsaCoop.state().slots)).toEqual(['phone0', 'phone1', 'phone2', 'pad0']);
    expect(await page.evaluate(() => Module._fsa_coop_state() & 15), 'the game has four players').toBe(15);
    // Some messages wait for the player they are for (the P1 beside the owl's), so everybody presses A, whoever is steering.
    const say = async () => {
      for (let i = 0; i < 40; i++) {
        await game.move('.:120');
        if (!(await game.look()).globals[MSG]) return;
        await all('.+A:3');
      }
      throw new Error('message does not end, whoever presses A');
    };
    for (const bot of bots) bot.say = say;
    await bots[0].play('say');
    await note('everybody is in');
  }, minutes(3));

  await test.step('each moves their own Link and no other', async () => {
    for (const [i, bot] of bots.entries()) {
      const tries = [];
      for (const way of ['D', 'U', 'L', 'R']) {        // a wall or another Link may be in the way
        const a = await game.look();
        await all(way + ':24', [bot]); await game.move('.:6');
        const b = await game.look();
        tries.push(b.players.map((p, k) => Math.round(far(p.mPos, a.players[k].mPos))));
        if (tries.at(-1)[i] > 20 && tries.at(-1).every((d, k) => k === i || d < 8)) break;
      }
      expect(tries.at(-1)[i], `player ${i + 1}; how far each Link went: ${JSON.stringify(tries)}`).toBeGreaterThan(20);
      expect(tries.at(-1).filter((d, k) => k !== i && d >= 8), `player ${i + 1} moves others: ${JSON.stringify(tries)}`).toEqual([]);
    }
  }, minutes(2));

  const [green, red, blue, purple] = bots;             // red is on a phone, purple has the controller
  await test.step('all go north, to the next screen', async () => {
    // The owl stops the first who comes within 80 of it, speaks to him and flies off.
    const owl = async () => (await game.look()).actors.some((a) => a.mActorId === 'KEPO');
    await green.play('@768,2896');
    for (let i = 0; i < 30 && await owl(); i++) {
      if ((await game.look()).players[0].mPos[1] > 2872) await all('U:6', [green]);
      await green.say();
    }
    await note('the owl has spoken');
    expect(await owl(), 'the owl has left').toBe(false);
    // The screen changes once all four are at its edge. A soldier may knock one back on the way.
    let s;
    for (let i = 0; i < 6; i++) {
      s = await game.look();
      const late = [0, 1, 2, 3].filter((k) => s.players[k].mPos[1] > 2688);
      if (!late.length) break;
      for (const k of late) if (s.players[k].mPos[1] > 2740) await bots[k].play(`@${[752, 784, 752, 784][k]},${[2712, 2712, 2736, 2736][k]}?`);
      await all('U:60', late.map((k) => bots[k]));
      await game.move('.:60');
    }
    await game.move('.:60');
    s = await note('the screen with the stone');
    expect(s.players.map((p) => p.mPos[1] < 2688)).toEqual([true, true, true, true]);
  }, minutes(3));

  const stone = async () => (await game.look()).actors.filter((a) => a.mActorId === 'RCK2').find((a) => a.mSerial === serial);
  let serial;
  await test.step('one cannot lift the stone, two can', async () => {
    const rock = (await game.look()).actors.filter((a) => a.mActorId === 'RCK2').sort((a, b) => far(a.mPos, [560, 2456]) - far(b.mPos, [560, 2456]))[0];
    expect(rock, 'a stone for two (RCK2) on this screen').toBeTruthy();
    serial = rock.mSerial;
    const [x, y] = rock.mPos;
    // Side by side at its right, 16 apart, each cutting their way through the bushes.
    await purple.play(`@${x + 30},2640 cut:${x + 30},${y - 8}`);
    for (let i = 0; i < 2; i++) { await all('L:10', [purple]); await all('.+R:90', [purple]); await game.move('.:30'); }
    const still = await stone();
    expect(still && far(still.mPos, [x, y]) + still.mPos[2], 'the stone stays with one').toBe(0);
    await red.play(`@${x + 30},2640 @${x + 30},${y + 8}? cut:${x + 30},${y + 8}`);   // cuts only if the way is not free
    await note('two at the stone');
    for (let i = 0; i < 6 && await stone(); i++) {     // up with one long press, away with the next
      if (!(await stone()).mPos[2]) await all('L:10', [purple, red]);
      await all('.+R:90', [purple, red]); await game.move('.:40');
    }
    await note('the stone is gone');
    expect(await stone(), 'the stone is gone').toBeUndefined();
  }, minutes(3));

  await test.step('a phone goes down the stairs alone, and shows the cave', async () => {
    const s = await game.look(), me = s.players[1];
    const stairs = s.actors.filter((a) => a.mActorId === 'WARP' && !a.mLayer_0x4 && leadsTo(a) >= INDOORS).sort((a, b) => far(a.mPos, me.mPos) - far(b.mPos, me.mPos))[0];
    expect(stairs, 'stairs under the stone').toBeTruthy();
    const phone = red.game.device.page;
    await phone.evaluate(() => { window.pictures = 0; ws.addEventListener('message', (e) => { pictures += typeof e.data !== 'string'; }); });
    await all('R:24', [purple]);                       // out of the way
    const [x, y] = stairs.mPos;                        // open at the top only
    await red.play(`@${x + 23},${y - 23} @${x},${y - 23}`);
    await onto(1, stairs);
    const inside = await note('red is in the cave');
    expect(inside.players.map((p) => p.mLayer_0x3b4 >= INDOORS), 'only red is in the cave').toEqual([false, true, false, false]);
    expect(await page.evaluate(() => [0, 1, 2, 3].map((p) => !!fsaCoopViews.room(p))), 'only red has a room to show').toEqual([false, true, false, false]);
    await expect.poll(async () => { await game.move('.:10'); return phone.evaluate(() => pictures); }, { timeout: 20_000 }).toBeGreaterThan(2);
    await phone.screenshot({ path: test.info().outputPath('cave-phone.png') });
  }, minutes(3));

  await test.step('and comes back up', async () => {
    let s = await game.look();
    const down = s.players[1].mPos.slice(0, 2);
    // The way up works again once he has been off it.
    for (const way of ['R', 'L', 'D', 'U']) {
      if (far((await game.look()).players[1].mPos, down) > 20) break;
      await all(way + ':24', [red]);
    }
    await note('red has walked in the cave');
    for (let i = 0; i < 6; i++) {
      s = await game.look();
      if (layer(s, 1) < INDOORS) break;
      const up = s.actors.filter((a) => a.mActorId === 'WARP' && a.mLayer_0x4 === layer(s, 1) && !leadsTo(a)).sort((a, b) => far(a.mPos, down) - far(b.mPos, down))[0];
      expect(up, 'a way up from this cave').toBeTruthy();
      await onto(1, up);
    }
    s = await note('red is back');
    expect(layer(s, 1), 'red is outside').toBeLessThan(INDOORS);
    await expect.poll(async () => { await game.move('.:10'); return page.evaluate(() => !!fsaCoopViews.room(1)); }, { timeout: 20_000 }).toBe(false);
  }, minutes(3));

  await test.step('all four walk on to the castle\'s gate', async () => {
    for (const [i, bot] of [green, blue, purple, red].entries()) {
      if (i > 1) await bot.play('@590,2640?');         // back through the bushes they cut
      await bot.play(`@768,2620? @${[744, 792, 760, 776][i]},2508?`);
    }
    const s = await note('at the gate');
    for (const [i, p] of s.players.entries()) {
      expect(p.mLife_0xbfc, `player ${i + 1} lives`).toBeGreaterThan(0);
      expect(far(p.mPos, [768, 2500]), `player ${i + 1} is at the gate, not at ${p.mPos}`).toBeLessThan(60);
    }
    await page.screenshot({ path: test.info().outputPath('gate.png') });
  }, minutes(3));
  expect(game.errors).toEqual([]);
});
