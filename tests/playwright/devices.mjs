// Fake controllers and phones, for tests in which several people play.
//
// Both go in where the browser would hand them to the port, so all of the port's own code
// runs: a controller through navigator.getGamepads (fsa_pads.js, fsa_coop.js), a phone
// through touches on its real page and the relay (phone.html, serve.py, phones.js).
// Not covered: Chrome's own reading of real controllers, and Switch 2 over USB and Bluetooth.
import { parseMove } from './game.mjs';

// Before the page loads. Then window.fakePad(index, { x, y, down }) holds a standard controller's
// stick (up is -1) and buttons (by number). As in Chrome, the page sees a controller
// from its first use on. fakePad(index, null) unplugs it.
export const fakePads = (page) => page.addInitScript(() => {
  const pads = [];
  navigator.getGamepads = () => [...pads];
  const tell = (type, gamepad) => dispatchEvent(Object.assign(new Event(type), { gamepad }));
  window.fakePad = (index, held) => {
    const was = pads[index];
    if (!held) { pads[index] = null; if (was) tell('gamepaddisconnected', { ...was, connected: false }); return; }
    const { x = 0, y = 0, down = [] } = held;
    pads[index] = { id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index, connected: true, mapping: 'standard', axes: [x, y, 0, 0],
      buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), value: +down.includes(i) })) };
    if (!was) tell('gamepadconnected', pads[index]);
  };
});

const held = (move) => {
  const [way, ...buttons] = move.split(':')[0].split('+');
  return { x: way.includes('R') - way.includes('L'), y: way.includes('D') - way.includes('U'), buttons };
};

// Each device: set(move) holds what a move says ("UR+B:30"; its length is for the game)
// and returns once the page has it. set('.') lets go.
export class Pad {
  constructor(page, index) { this.page = page; this.index = index; }
  async set(move) {
    const { x, y, buttons } = held(move);
    const down = buttons.map((b) => ({ A: 0, B: 1, L: 6, R: 7, START: 9 })[b]);
    if (down.includes(undefined)) throw new Error('no such button on the controller: ' + move);
    await this.page.evaluate(([i, h]) => fakePad(i, h), [this.index, { x, y, down }]);
  }
}

// n: which of the four phones it is, in the order they joined.
export class Phone {
  constructor(page, host, n) { this.page = page; this.host = host; this.n = n; }
  static async join(browser, host, url, n) {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.addInitScript(() => { Element.prototype.requestFullscreen = undefined; });   // it would cover the game when watched
    const phone = new Phone(page, host, n);
    await page.goto(url);
    phone.cdp = await context.newCDPSession(page);
    phone.box = await page.evaluate(() => Object.fromEntries(['pad', 'A', 'B', 'L', 'R', 'START', 'SELECT'].map((id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return [id, { x: r.x + r.width / 2, y: r.y + r.height / 2, reach: r.width * 0.4 }];
    })));
    return phone;
  }
  async set(move) {
    const { x, y, buttons } = held(move), { pad } = this.box, points = [];
    if (x || y) points.push({ x: pad.x + x * pad.reach, y: pad.y + y * pad.reach, id: 0 });
    for (const b of buttons) {
      if (!this.box[b]) throw new Error('no such button on a phone: ' + move);
      points.push({ x: this.box[b].x, y: this.box[b].y, id: points.length + 1 });
    }
    await this.host.evaluate(() => {                    // note what the port is told, by phone
      const { phone } = fsaCoop;
      if (phone.last) return;
      const last = [];
      fsaCoop.phone = Object.assign((i, st) => { last[i] = st; return phone(i, st); }, { last });
    });
    if (this.down) await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    this.down = points.length > 0;
    if (points.length) await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points });
    // The game is paused in between moves, so the press must be there before it goes on.
    const want = { sx: 127 * x || 0, sy: -127 * y || 0, buttons: buttons.reduce((sum, b) => sum | { A: 0x100, B: 0x200, L: 0x40, R: 0x20, START: 0x1000, SELECT: 0x400 }[b], 0) };
    await this.host.waitForFunction(([n, w]) => {
      const st = fsaCoop.phone.last[n] ?? { sx: 0, sy: 0, buttons: 0 };
      return st.sx === w.sx && st.sy === w.sy && st.buttons === w.buttons;
    }, [this.n, want], { timeout: 10_000, polling: 5 });
  }
}

// The game as one player has it: what a Bot needs, with that player's own device.
export class Seat {
  constructor(game, device) { this.game = game; this.page = game.page; this.device = device; }
  async move(text) { await together(this.game, [[this, text]]); }
  look() { return this.game.look(); }
  state() { return this.game.look(); }                 // the last dump may be older than another player's move
}

// Several players at once, [seat, move] each, for as long as the first move says.
export async function together(game, moves) {
  // The page reads its devices once a frame it shows, the paused game far more often: have it look now.
  const set = async (all) => { await Promise.all(all); await game.page.evaluate(() => fsaCoop.poll()); };
  await set(moves.map(([seat, m]) => seat.device.set(m)));
  await game.move('.:' + parseMove(moves[0][1]).reads);
  await set(moves.map(([seat]) => seat.device.set('.')));
}
