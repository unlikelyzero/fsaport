// Phones (docs/PHONE_GBA.md): phone pages on this machine join the game, on the
// co-op list like any device, and each moves its own Link.
import { test, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';

let host, url, errors;
async function join(browser) {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push('phone: ' + e));
  await page.goto(url);
  return page;
}
// How many pictures come in a second.
const pictures = (page) => page.evaluate(() => {
  let n = 0;
  const count = (e) => { n += typeof e.data !== 'string'; };
  ws.addEventListener('message', count);
  return new Promise((r) => setTimeout(() => { ws.removeEventListener('message', count); r(n); }, 1000));
});
const ready = (page) => expect(page.locator('#say')).toHaveText('Waiting for the game…');   // in, before the game runs
const seated = (page, n) => expect(page.locator('body')).toHaveClass('p' + n);
// Put a finger on the pad at (dx, dy) from its middle, or lift it.
async function hold(page, dx, dy) {
  page.cdp ||= await page.context().newCDPSession(page);
  const r = await page.locator('#pad').boundingBox();
  await page.cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart', touchPoints: [{ x: r.x + r.width * (0.5 + dx), y: r.y + r.height * (0.5 + dy) }],
  });
}
const lift = (page) => page.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
// Each player's view: [kind, x, y, w, h], in thousandths of the picture.
const views = () => host.evaluate(() => [0, 1, 2, 3].map((p) => {
  const at = Module._fsa_phone_view(p) >> 2;
  return [...HEAP32.subarray(at, at + 5)];
}));
// The game's state (docs/HARNESS.md), {} before it runs.
const look = () => host.evaluate(() => {
  if (!window.Module?.fsaCoopOn) return {};
  const from = Module._fsa_harness_look();
  return JSON.parse(new TextDecoder().decode(HEAPU8.slice(from, HEAPU8.indexOf(0, from))) || '{}');
});
async function startStage(stage, fast = 1) {
  await host.goto(`/?iso=local.iso&nosave=1&fast=${fast}&stage=${stage}`);
  await expect.poll(async () => (await host.evaluate(() => !!window.Module?.calledRun)) && (await views())[0][0], { timeout: 60_000 }).toBe(1);
}

test.beforeEach(async ({ page, baseURL }) => {
  host = page; errors = [];
  page.on('pageerror', (e) => errors.push('game: ' + e));
  page.on('console', (m) => { if (/^main: |RuntimeError|RangeError/.test(m.text())) errors.push(m.text()); });
  await page.goto('/');
  await page.locator('#phones').click();
  const shown = new URL(await page.locator('#phonespanel a').textContent());
  url = `http://127.0.0.1:${Number(new URL(baseURL).port) + 50}/${shown.hash}`;
});
test.afterEach(async ({ browser }) => { for (const c of browser.contexts()) if (c !== host.context()) await c.close(); });

test('four phones each move their own Link and say to look at the TV', async ({ browser }) => {
  const phones = [];
  for (let i = 0; i < 4; i++) { phones.push(await join(browser)); await ready(phones[i]); }
  await expect((await join(browser)).locator('#say')).toContainText('Four phones');

  await startStage('0-1');
  await host.waitForTimeout(6000);                     // the stage's opening
  expect(await host.evaluate(() => fsaCoopViews.room(-1))).toBeNull();   // a phone that is no player yet
  // In the order of their seats: the relay gives out those that earlier tests used last.
  for (const p of phones) { await expect(p.locator('body')).toHaveClass(/^p\d$/); p.seat = await p.locator('body').getAttribute('class'); }
  phones.sort((a, b) => a.seat.localeCompare(b.seat));
  for (const [i, p] of phones.entries()) await seated(p, i);
  const before = await views();
  expect(before.map((v) => v[0])).toEqual([1, 1, 1, 1]);
  await hold(phones[0], 0.4, 0);                       // green right, red left
  await hold(phones[1], -0.4, 0);
  await expect.poll(async () => { const v = await views(); return v[0][1] - v[1][1]; })
    .toBeGreaterThan(before[0][1] - before[1][1] + 60);
  await lift(phones[0]); await lift(phones[1]);

  const colours = [];
  for (const p of phones) {
    await expect(p.locator('#say')).toBeEmpty();
    await expect(p.locator('#tv')).toHaveText('Look at the TV screen!');
    await expect(p.locator('#tv')).toBeVisible();
    colours.push(await p.locator('#tv div').evaluate((el) => getComputedStyle(el).color));
  }
  expect(new Set(colours).size).toBe(4);
  expect(await pictures(phones[0])).toBe(0);
  for (const [i, p] of phones.entries()) await p.screenshot({ path: `test-results/phone-${i}.png` });
  await host.screenshot({ path: 'test-results/phones-game.png' });
  expect(errors).toEqual([]);
});

test('a phone that joins mid-stage plays at once, keeps its Link over a reload, and gives it up when it stays away', async ({ browser }) => {
  await startStage('0-1');
  await host.waitForTimeout(6000);
  const kinds = async () => (await views()).map((v) => v[0]);
  const phones = [];
  for (let i = 0; i < 3; i++) { phones.push(await join(browser)); await seated(phones[i], i); }
  await expect.poll(kinds).toEqual([1, 1, 1, 0]);
  const row = host.locator('#phonespanel li').nth(1);
  await host.locator('#phones').click();
  await hold(phones[1], 0.4, 0);
  await phones[1].reload();
  await seated(phones[1], 1);
  await expect(row).toContainText('Red');

  const before = await views();
  await hold(phones[2], 0, 0.4);
  await expect.poll(async () => (await views())[2][2]).not.toBe(before[2][2]);
  await phones[2].close();                             // let go: it stops
  await host.waitForTimeout(1000);
  const stopped = (await views())[2];
  await host.waitForTimeout(1000);
  expect((await views())[2]).toEqual(stopped);

  await phones[1].close();
  await expect(row).toContainText('lost');
  await expect(row).toContainText('free', { timeout: 15_000 });
  await expect.poll(kinds).toEqual([1, 0, 0, 0]);
  expect(errors).toEqual([]);
});

test('three phones that join before the title go through the menus into a new game', async ({ browser }) => {
  const phones = [];
  for (let i = 0; i < 3; i++) { phones.push(await join(browser)); await ready(phones[i]); }
  await host.goto('/?iso=local.iso&nosave=1&fast=1');
  const tap = async (phone, id, dx = 0.5) => {
    const r = await phone.locator(id).boundingBox();
    await phone.touchscreen.tap(r.x + r.width * dx, r.y + r.height / 2);
  };
  await expect(async () => {
    const { globals: G = {}, players } = await look(), mode = G['gGameRoot_8053AAF8->field_0x4c'];
    if (mode !== 7 || !players) {
      if (G['lbl_8053ADB0->mState'] === 7) await tap(phones[0], '#pad', 0.12);   // make a file on the card: to Yes
      if (mode) for (const p of phones) await tap(p, mode === 1 ? '#START' : '#A');
    }
    expect(mode).toBe(7);
    expect(G['gGameRoot_8053AAF8->mPlayerMask'] & 15).toBe(7);
  }).toPass({ timeout: 90_000, intervals: [600] });
  for (const [i, p] of phones.entries()) await seated(p, i);
  expect(errors).toEqual([]);
});

test('L with a direction makes a formation, for one phone and for two', async ({ browser }) => {
  await startStage('0-1');
  await host.waitForTimeout(6000);
  const phone = await join(browser);
  await seated(phone, 0);
  const formation = async () => (await look()).players[0].field_0x120c;
  const press = async (keys) => { await phone.evaluate((k) => ws.send('i ' + k), keys); await host.waitForTimeout(400); };
  for (let players = 1; players <= 2; players++) {
    if (players === 2) { await seated(await join(browser), 1); await expect.poll(async () => (await views())[1][0]).toBe(1); await host.waitForTimeout(500); }
    const loose = await formation();
    await press(512); await press(512 | 64); await press(0);   // L first: together, a linked GBA's L only gathers
    expect(await formation(), `${players} playing`).not.toBe(loose);
    await press(512); await press(0);                  // L alone: they follow again
    expect(await formation(), `${players} playing, gathered`).toBe(loose);
  }
  expect(errors).toEqual([]);
});

test('a phone and a controller in one game each move their own Link', async ({ browser }) => {
  await host.addInitScript(() => {
    window.held = { stick: 0, a: false };
    navigator.getGamepads = () => [{ id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard',
      axes: [held.stick, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: !i && held.a, value: +(!i && held.a) })) }];
  });
  await startStage('0-1');
  await host.waitForTimeout(6000);
  await host.evaluate(() => { held.a = true; });       // the controller is player 1's
  await host.waitForTimeout(300);
  await host.evaluate(() => { held.a = false; });
  const phone = await join(browser);
  await seated(phone, 1);
  await expect.poll(async () => (await views()).map((v) => v[0])).toEqual([1, 1, 0, 0]);
  const links = async () => (await look()).players.slice(0, 2).map((p) => p.mPos[0]);
  const [pad0, phone0] = await links();
  await hold(phone, 0.4, 0);
  await expect.poll(async () => (await links())[1]).toBeGreaterThan(phone0 + 30);
  expect(Math.abs((await links())[0] - pad0)).toBeLessThan(20);
  await lift(phone);
  await host.waitForTimeout(500);
  const [, phone1] = await links();
  await host.evaluate(() => { held.stick = -1; });
  await expect.poll(async () => (await links())[0]).toBeLessThan(pad0 - 30);
  await host.evaluate(() => { held.stick = 0; });
  expect(Math.abs((await links())[1] - phone1)).toBeLessThan(20);

  await host.locator('#coop button[title="P2 leaves"]').click();   // the phone then helps player 1
  await seated(phone, 0);
  expect(errors).toEqual([]);
});

test('a player in a cave sees it on their phone, and the game\'s screen stays clear', async ({ browser }) => {
  await startStage('1-2');
  await host.waitForTimeout(8000);
  const phones = [await join(browser), await join(browser)];
  await seated(phones[1], 1);
  const link = async () => {
    const [p] = (await look()).players;
    return { x: p.mPos[0], layer: p.mLayer_0x3b4 };
  };
  const outside = (await link()).layer;
  await hold(phones[0], 0, -0.4); await host.waitForTimeout(800); await lift(phones[0]);   // up to the cliff
  for (let i = 0; i < 60; i++) {                                     // the cave is at x 1216
    const dx = 1216 - (await link()).x;
    if (Math.abs(dx) < 6) break;
    await hold(phones[0], 0.4 * Math.sign(dx), 0); await host.waitForTimeout(60); await lift(phones[0]); await host.waitForTimeout(60);
  }
  await hold(phones[0], 0, -0.4);
  await expect.poll(async () => (await link()).layer, { timeout: 10_000 }).not.toBe(outside);
  await lift(phones[0]);
  await expect.poll(() => host.evaluate(() => !!fsaCoopViews.room(0)), { timeout: 10_000 }).toBe(true);
  await host.waitForTimeout(2000);
  // The phone's picture against the room's own: small, as JPEG blurs the edges.
  const small = (page, id) => page.evaluate((sel) => {
    const c = Object.assign(document.createElement('canvas'), { width: 12, height: 8 }), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(sel ? document.getElementById(sel) : fsaCoopViews.room(0), 0, 0, 12, 8);
    return [...g.getImageData(0, 0, 12, 8).data];
  }, id);
  const [a, b] = [await small(phones[0], 'view'), await small(host, '')];
  expect(new Set(b).size).toBeGreaterThan(8);
  expect(a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length).toBeLessThan(12);
  await expect(host.locator('.coopview').filter({ visible: true })).toHaveCount(0);
  // The rest of a GBA's screen, on this phone only.
  await expect(phones[0].locator('#tv')).toBeHidden();
  await expect(phones[1].locator('#tv')).toBeVisible();
  const { mLife_0xbfc: life, mMaxLife_0xbf8: most = 16 } = (await look()).players[0];
  await expect(phones[0].locator('#life')).toHaveAttribute('aria-label', `${life / 4} of ${most / 4} hearts`);
  await expect(phones[0].locator('#gems')).toHaveText(/^\d+$/);
  await expect(phones[0].locator('#item')).toBeVisible();
  await expect(phones[0].locator('#talk')).toBeHidden();
  // A conversation: the text comes on the phone, A turns the page and ends it.
  const talk = phones[0].locator('#talk'), pressA = async () => {
    const r = await phones[0].locator('#A').boundingBox();
    await phones[0].cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }] });
    await host.waitForTimeout(150); await lift(phones[0]);
  };
  await host.evaluate(() => Module._fsa_test_talker(0, 0x29e));
  await host.waitForTimeout(500);
  await hold(phones[0], 0, -0.4); await host.waitForTimeout(300); await lift(phones[0]);   // face him
  for (const text of [/^Curse that/, /^(?!Curse that)./, /^$/, /^Curse that/]) {   // two pages, away, and again
    await pressA();
    await expect(talk).toHaveText(text, { timeout: 10_000 });
    await host.waitForTimeout(300);
  }
  await expect(phones[1].locator('#talk')).toBeHidden();
  await phones[0].screenshot({ path: test.info().outputPath('cave-phone.png') });
  await host.screenshot({ path: test.info().outputPath('cave-game.png') });
  // A question, the cursor on its second answer; an item.
  await host.evaluate(() => {
    const at = 4096, codes = [0xffff, 0xffc1, 0x3100, 0x3080, 0x15c0, 0xfff0, 0xfe02, 0xfe20, 0x1420, 0x3440, 0x1420, 0xfe48, 0xfe60, 0x1420, 0x30e0, 0xfffe];
    HEAP32.set([6, 16, 1234, 4, 2, codes.length, ...codes], at >> 2);
    Module._fsa_phone_status = () => at;
  });
  await expect(phones[0].locator('#talk')).toHaveText('OK? Y ▶ N');
  await expect(phones[0].locator('#item')).toHaveAttribute('aria-label', 'Bow');
  await expect(phones[0].locator('#life')).toHaveAttribute('aria-label', '1.5 of 4 hearts');
  await expect(phones[0].locator('#gems')).toHaveText('1234');
  expect(errors).toEqual([]);
});

test('?players=4 starts four Links without phones, and a phone that joins later moves its own', async ({ browser }) => {
  await startStage('0-1&players=4');
  await host.waitForTimeout(6000);
  expect((await views()).map((v) => v[0])).toEqual([1, 1, 1, 1]);
  const phones = [];
  for (let i = 0; i < 2; i++) { phones.push(await join(browser)); await seated(phones[i], i); }
  const before = await views();
  await hold(phones[1], -0.4, 0);
  await expect.poll(async () => (await views())[1][1]).toBeLessThan(before[1][1] - 20);
  await lift(phones[1]);
  await expect(phones[1].locator('#say')).toBeEmpty();
  expect(errors).toEqual([]);
});

test('a phone stays awake without https, and says when it is put away', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const phone = await context.newPage();
  await phone.addInitScript(() => Object.defineProperty(navigator, 'wakeLock', { value: undefined }));   // as over http
  await phone.goto(url);
  await ready(phone);
  await phone.locator('#B').tap();
  await expect.poll(() => phone.evaluate(() => !!awake && !awake.paused && awake.currentTime > 0.3)).toBe(true);
  await host.evaluate(() => { window.why = []; window.fsaOtel = { phoneLost: (n, w) => why.push(w) }; });
  await phone.evaluate(() => {                         // a locked phone: hidden, and then its connection is cut
    Object.defineProperty(document, 'hidden', { value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await phone.waitForTimeout(300);
  await context.setOffline(true);
  await phone.evaluate(() => { const s = ws; s.onclose = null; clearInterval(1); window.WebSocket.prototype.send = () => {}; });
  await expect.poll(() => host.evaluate(() => why), { timeout: 15_000 }).toEqual(['hidden']);   // silent for 8 s
});

test('a phone far away gets the whole screen as video with sound, and pictures while that is broken', async ({ browser }) => {
  await startStage('0-1', 0);
  await host.locator('#canvas').click();               // lets the game make sound
  const phone = await join(browser);
  await seated(phone, 0);
  const video = phone.locator('#video'), tv = phone.locator('#tv');
  await expect(tv).toBeVisible();
  await phone.locator('#whole').tap();
  await expect(video).toBeVisible({ timeout: 15_000 });
  await expect(tv).toBeHidden();
  await expect.poll(() => pictures(phone)).toBe(0);
  await host.waitForTimeout(6000);                     // the stage's opening

  // The same picture as the game's screen, and still coming.
  const small = (page, sel) => page.evaluate(async (s) => {
    const from = document.querySelector(s);
    const c = Object.assign(document.createElement('canvas'), { width: 12, height: 9 }), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(from, 0, 0, 12, 9);
    return [...g.getImageData(0, 0, 12, 9).data];
  }, sel);
  expect(await phone.evaluate(() => video.videoWidth / video.videoHeight)).toBeCloseTo(4 / 3, 2);
  const seen = await small(phone, '#video');
  expect(new Set(seen).size).toBeGreaterThan(8);
  const png = await host.locator('#canvas').screenshot();
  const real = await phone.evaluate(async (b64) => {
    const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
    const c = Object.assign(document.createElement('canvas'), { width: 12, height: 9 }), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, 12, 9);
    return [...g.getImageData(0, 0, 12, 9).data];
  }, png.toString('base64'));
  expect(seen.reduce((sum, v, i) => sum + Math.abs(v - real[i]), 0) / seen.length).toBeLessThan(15);
  const frames = () => phone.evaluate(() => video.getVideoPlaybackQuality().totalVideoFrames);
  const from = await frames();
  await host.waitForTimeout(2000);
  expect(await frames() - from).toBeGreaterThan(30);
  expect(await phone.evaluate(async () => {            // the sound plays and is not silence
    const ctx = new AudioContext(), a = ctx.createAnalyser(), d = new Float32Array(a.fftSize);
    await ctx.resume();
    ctx.createMediaStreamSource(sound.srcObject).connect(a);
    let peak = 0;
    for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 60)); a.getFloatTimeDomainData(d); peak = Math.max(peak, ...d); }
    return !sound.paused && peak;
  })).toBeGreaterThan(0.005);
  await phone.screenshot({ path: test.info().outputPath('whole-phone.png') });
  const [x] = (await views())[0].slice(1);
  await hold(phone, 0.4, 0);                           // and the buttons still work
  await expect.poll(async () => (await views())[0][1]).toBeGreaterThan(x + 20);
  await lift(phone);

  await phone.evaluate(() => { pc.close(); video.hidden = true; });   // the connection breaks
  await expect.poll(() => pictures(phone), { timeout: 30_000 }).toBeGreaterThan(5);
  await expect(video).toBeVisible({ timeout: 60_000 });               // and comes back by itself
  await phone.reload();                                // it remembers what it wanted
  await expect(video).toBeVisible({ timeout: 15_000 });
  await phone.locator('#whole').tap();
  await expect(video).toBeHidden();
  await expect(tv).toBeVisible();
  await expect.poll(() => pictures(phone)).toBe(0);
  expect(errors).toEqual([]);
});

test('a phone that cannot get video sees the whole screen in pictures', async ({ browser }) => {
  await startStage('0-1');
  const phone = await join(browser);
  await phone.evaluate(() => { delete window.RTCPeerConnection; });
  await seated(phone, 0);
  await phone.locator('#whole').tap();
  // 4:3 in a 3:2 screen: black at the sides.
  await expect.poll(() => phone.evaluate(() => {
    const d = document.getElementById('view').getContext('2d').getImageData(0, 0, 480, 320).data;
    const lit = (x) => Array.from({ length: 320 }, (_, y) => d[(y * 480 + x) * 4 + 1]).filter((v) => v > 20).length;
    return lit(8) + lit(471) === 0 && lit(240) > 40;
  }), { timeout: 20_000 }).toBe(true);
  expect(errors).toEqual([]);
});

// A badly timed copy of the game's canvas is black. That shows at normal speed, hardly in fast mode.
test('the picture does not flicker', async ({ browser }) => {
  const phone = await join(browser);
  await phone.evaluate(() => { delete window.RTCPeerConnection; });
  await startStage('0-1', 0);
  await seated(phone, 0);
  await phone.locator('#whole').tap();
  await host.waitForTimeout(3000);
  expect(await phone.evaluate(async () => {
    const g = document.getElementById('view').getContext('2d');
    let black = 0;
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 30));
      const d = g.getImageData(0, 0, 480, 320).data;
      black += Array.from({ length: 200 }, (_, j) => d[j * 3072 + 1]).every((v) => v < 5);
    }
    return black;
  })).toBe(0);
  expect(errors).toEqual([]);
});

test('no control overlaps, notch or not, and each button sends its own key', async ({ browser }) => {
  const phone = await join(browser);
  await ready(phone);
  for (const [width, height, notch] of [[844, 390, 0], [844, 390, 59], [667, 325, 0], [390, 750, 0], [375, 600, 0]]) {
    await phone.setViewportSize({ width, height });
    await phone.evaluate((n) => { document.body.style.padding = `0 ${n}px`; }, notch);
    expect(await phone.evaluate(() => {
      const box = [...document.querySelectorAll('.k, #pad, #lcd, #whole, #who')].map((e) => [e.id, e.getBoundingClientRect()]);
      return box.flatMap(([a, p], i) => box.slice(i + 1)
        .filter(([, q]) => p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1).map(([b]) => a + '+' + b));
    }), `${width}x${height}, notch ${notch}`).toEqual([]);
  }
  const sent = await phone.evaluate(() => {
    const out = {}, send = ws.send;
    ws.send = (m) => { if (/^i [1-9]/.test(m)) out.last = +m.split(' ')[1]; };
    const keys = ['A', 'B', 'L', 'R', 'START', 'SELECT'].map((id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      const at = { pointerId: 9, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, bubbles: true };
      document.body.dispatchEvent(new PointerEvent('pointerdown', at));
      document.body.dispatchEvent(new PointerEvent('pointerup', at));
      return out.last;
    });
    ws.send = send;
    return keys;
  });
  expect(sent).toEqual([1, 2, 512, 256, 8, 4]);
});

// Its own server and browser: a certificate made for this test, for a name only this browser knows.
test('with a certificate the shown address is https and a phone joins over wss', async ({ playwright, baseURL }) => {
  const dir = mkdtempSync(path(tmpdir(), 'fsa-tls-')), cert = path(dir, 'cert.pem'), key = path(dir, 'key.pem');
  const port = Number(new URL(baseURL).port) + 10, root = path(import.meta.dirname, '../..');
  let server, browser;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=phones.test',
      '-addext', 'subjectAltName=DNS:phones.test', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    server = spawn('python3', ['tools/serve.py', '--port', port, '--phones', '--phones-bind', '127.0.0.1', '--phones-port', port + 50,
      '--phones-cert', cert, '--phones-key', key, '--phones-host', 'phones.test'].map(String), { cwd: root, stdio: 'inherit' });
    browser = await playwright.chromium.launch({ channel: 'chrome', args: ['--host-resolver-rules=MAP phones.test 127.0.0.1'] });
    const game = await browser.newPage();
    await expect(async () => { await game.goto(`http://127.0.0.1:${port}/`); }).toPass({ timeout: 10_000 });
    await game.locator('#phones').click();
    await expect(game.locator('#phonespanel .qr svg')).toBeVisible();
    const shown = await game.locator('#phonespanel a').textContent();
    expect(shown).toMatch(new RegExp(`^https://phones\\.test:${port + 50}/#\\w{6}$`));
    await expect(game.locator('#phonespanel .note')).toContainText('phones.test');   // no DNS record: it says so

    const phone = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    const socket = phone.waitForEvent('websocket');
    await phone.goto(shown);
    await ready(phone);
    expect((await socket).url()).toContain(`wss://phones.test:${port + 50}/join?`);
    expect(await phone.evaluate(() => isSecureContext)).toBe(true);
    await expect(game.locator('#phonespanel li').first()).toContainText('ready');
  } finally {
    await browser?.close();
    server?.kill();
    rmSync(dir, { recursive: true });
  }
});
