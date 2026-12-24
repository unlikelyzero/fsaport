// Plays the port one move at a time: the game only runs while a move is being
// carried out, so what a move does depends on pad reads, not on wall-clock time.
//
// A move is "STICK[+BUTTON...]:READS": STICK is any of U D L R, or "." for
// centred; BUTTON is A B X Y Z L R START, or CU CD CL CR for the C-stick.
// "UR+B:30" holds up-right and B for 30 reads.
const BUTTONS = { Z: 0x10, A: 0x100, B: 0x200, X: 0x400, Y: 0x800, START: 0x1000 };
// Through the port's own keyboard map, which has to give L and R their analog pull.
const KEYS = { L: 'KeyZ', R: 'KeyC', CU: 'ArrowUp', CD: 'ArrowDown', CL: 'ArrowLeft', CR: 'ArrowRight' };

export function parseMove(text) {
  const m = /^([UDLR]{1,2}|\.)((?:\+[A-Z]+)*):(\d+)$/.exec(text);
  if (!m) throw new Error('bad move: ' + text);
  const has = (c) => m[1].includes(c);
  let buttons = 0;
  const keys = [];
  for (const b of m[2].split('+').slice(1)) {
    if (KEYS[b]) { keys.push(KEYS[b]); continue; }
    if (!BUTTONS[b]) throw new Error('bad button in ' + text);
    buttons |= BUTTONS[b];
  }
  return { x: 100 * (has('R') - has('L')), y: 100 * (has('U') - has('D')), buttons, keys, reads: Number(m[3]) };
}

export class Game {
  constructor(page) {
    this.page = page;
    this.errors = [];
    page.on('pageerror', (e) => this.errors.push(String(e)));
    page.on('console', (m) => {
      if (/^main: |\[page error\]|RuntimeError|\[aurora fatal\]/.test(m.text())) this.errors.push(m.text());
    });
  }

  // Load the page, run a harness script to its end (docs/HARNESS.md), then
  // take over the pad with the game paused.
  async start({ script, stage, save, hearts, players } = {}) {
    this.hearts = hearts;  // keep them full (fsa_test_heal)
    const q = new URLSearchParams({ iso: 'local.iso', coop: String(players || 0) });  // co-op reads its devices by the clock, not by the read
    if (!process.env.WATCH) q.set('fast', '1');
    if (!save) q.set('nosave', '1');
    if (script) q.set('script', script);
    if (stage) q.set('stage', stage);
    // Hold the game before its first retrace, as soon as its clock exists: a hold that
    // came later let through none or one read, by chance, and a route drifts from that.
    await this.page.addInitScript(() => {
      const caught = (o, key, then) => {
        let v;
        Object.defineProperty(o, key, { configurable: true, enumerable: true, get: () => v,
          set(to) { Object.defineProperty(o, key, { value: to, writable: true, configurable: true, enumerable: true }); then(to); } });
      };
      const play = window.play = { target: 0, end: null, state: null, done: null };
      caught(window, 'Module', (m) => caught(m, 'fsaClock', (clock) => {
        const deliver = clock.deliver;
        clock.deliver = function () {
          if (window.Module._fsa_harness_reads() < play.target) return deliver.call(this);
          this.owed = true;
          if (play.done) { play.done(); play.done = null; }
        };
      }));
    });
    await this.page.goto('/?' + q);
    await this.page.waitForFunction(() => window.Module?.fsaClock?.next > 0, null, { timeout: 60_000 });
    await this.page.evaluate((scripted) => {
      const diag = Module.fsaDiag;
      Module.fsaDiag = (name, line) => {
        if (name === 'state') play.state = line;
        if (name === 'sync' && /script_(end|timeout)/.test(line)) { play.end = line; play.target = 0; }
        diag(name, line);
      };
      if (scripted) play.target = Infinity;
    }, !!script);
    if (script) {
      await this.page.waitForFunction(() => play.end, null, { timeout: process.env.WATCH ? 900_000 : 240_000 });
      const end = await this.page.evaluate(() => play.end);
      if (!end.includes('script_end')) throw new Error('script did not finish: ' + end);
    }
    await this.page.evaluate(() => Module._fsa_harness_config(1));  // lockstep, live pad
  }

  async move(text) {
    const move = parseMove(text);
    for (const k of move.keys) await this.page.keyboard.down(k);
    await this.page.evaluate((m) => new Promise((done) => {
      if (m.hearts) Module._fsa_test_heal();
      Module._fsa_touch_set(m.buttons, m.x, m.y, 0, 0);
      play.target = Module._fsa_harness_reads() + m.reads;
      play.done = done;
    }), { ...move, hearts: this.hearts });
    for (const k of move.keys) await this.page.keyboard.up(k);
  }

  // The state as of now: slower than state(), for what moves fast.
  async look() {
    return JSON.parse(await this.page.evaluate(() => {
      const at = Module._fsa_harness_look();
      return new TextDecoder().decode(HEAPU8.slice(at, HEAPU8.indexOf(0, at)));
    }));
  }

  // The game's last state dump: one every 60 reads and at each scene change,
  // so up to 59 reads old (its "n" is the read it was taken at).
  async state() {
    return JSON.parse(await this.page.evaluate(() => play.state));
  }
}
