// Plays by intent on top of Game: walk somewhere, fight, read a message. Finds
// its way on the game's own collision map, so nobody has to look at the screen.
// Everything it does is moves; `log` keeps them, to replay as a route.
const MSG = 'lbl_8053AD78->mWindows[0]->field_0x24';
const FOES = /^(OKTA|PUKU|ZASL|NZMI|MOZO)$/;
const LOOT = /^(RUPY|HART)$/;  // Force Gems, hearts
const CELL = 8, N = 64;

// Shortest 8-way path on a grid of blocked(cx, cy); [] when there is none.
export function findPath(blocked, from, to) {
  const id = (x, y) => y * N + x, prev = new Map([[id(...from), null]]);
  const cost = new Map([[id(...from), 0]]), open = [[0, ...from]];
  while (open.length) {
    open.sort((a, b) => b[0] - a[0]);
    const [, x, y] = open.pop();
    if (x === to[0] && y === to[1]) {
      const path = [];
      for (let k = id(x, y); k !== null; k = prev.get(k)) path.unshift([k % N, Math.floor(k / N)]);
      return path;
    }
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const nx = x + dx, ny = y + dy;
      if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= N || ny >= N || blocked(nx, ny)) continue;
      if (dx && dy && (blocked(x + dx, y) || blocked(x, y + dy))) continue;
      const c = cost.get(id(x, y)) + (dx && dy ? 1.42 : 1);
      if (c >= (cost.get(id(nx, ny)) ?? Infinity)) continue;
      cost.set(id(nx, ny), c); prev.set(id(nx, ny), id(x, y));
      open.push([c + Math.hypot(to[0] - nx, to[1] - ny), nx, ny]);
    }
  }
  return [];
}

export class Bot {
  constructor(game) { this.game = game; this.who = 0; this.log = []; this.pending = 0; this.notes = []; }

  async do(...moves) {
    for (const m of moves) {
      await this.game.move(m);
      this.log.push(m);
      this.pending = (this.pending + Number(m.split(':')[1])) % 60;
    }
  }
  // State dumps come every 60 reads: idle up to the next one, then read it.
  async sync() {
    if (this.pending) await this.do('.:' + (60 - this.pending));
    this.s = await this.game.state();
    return this.s;
  }
  // Line up with the dumps (after the start script, whose length is anything).
  async align() {
    const n = (await this.game.state()).n;
    for (let i = 0; i < 60 && (await this.game.state()).n === n; i++) await this.do('.:1');
    this.pending = 0;
    return this.sync();
  }
  // The Link being steered: green with the others behind him, or one alone (solo).
  get me() { return this.s.players[this.who ?? 0]; }
  // X steers one Link alone, green first; each further tap is the next one's turn.
  async solo(who) {
    await this.together();
    for (let i = 0; i < 12; i++) {
      const g = this.s.players[0];
      if (g.field_0x120c === 4 && g.mGroupTurn_0x1224 === who) { this.who = who; return true; }
      await this.do('.+X:4', '.:26'); await this.sync();
    }
    this.notes.push('cannot steer ' + 'grbp'[who]);
    return false;
  }
  // Y, then wait until the others have come.
  async together() {
    for (let i = 0; i < 6; i++) {
      const [x, y] = this.s.players[this.who].mPos;
      if (this.s.players[0].field_0x120c !== 4 && this.s.players.every((p) => Math.hypot(p.mPos[0] - x, p.mPos[1] - y) < 60)) break;
      await this.do('.+Y:4', '.:56'); await this.sync();
    }
    this.who = 0;
  }
  // Slide the coloured block at x,y its one way, with the Link of its colour.
  async push(x, y) {
    await this.sync();
    const at = () => this.s.actors.find((a) => a.mActorId === 'BCK2' && a.mSerial === block?.mSerial);
    const block = this.s.actors.find((a) => a.mActorId === 'BCK2' && Math.hypot(a.mPos[0] - x, a.mPos[1] - y) < 9);
    if (!block) { this.notes.push(`no block at ${x},${y}`); return false; }
    const v = block.mSpawnParam_0x90, who = Math.max(0, ((v >> 2) & 7) - 1), dir = 'RLDU'[v & 3], [dx, dy] = [[1, 0], [-1, 0], [0, 1], [0, -1]][v & 3];
    const stand = [x - 16 * dx, y - 16 * dy];
    if (!await this.walk(...stand)) return false;
    if (!await this.solo(who)) return false;
    for (let i = 0; i < 3; i++) {
      if (!await this.walk(...stand)) break;
      await this.do(dir + ':60'); await this.sync();
      if (Math.hypot(at().mPos[0] - x, at().mPos[1] - y) > 12) { await this.together(); return true; }
    }
    this.notes.push(`block ${x},${y} did not move`);
    await this.together();
    return false;
  }
  foes(range = 130) {
    const [px, py] = this.me.mPos;
    return this.s.actors.filter((a) => FOES.test(a.mActorId) && a.mLayer_0x4 === this.me.mLayer_0x3b4)
      .map((a) => [a.mPos[0] - px, a.mPos[1] - py])
      .filter(([x, y]) => Math.max(Math.abs(x), Math.abs(y)) < range).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  }
  async say() {
    for (let i = 0; i < 40; i++) {
      await this.do('.:120'); await this.sync();
      if (!this.s.globals[MSG]) return this.notes.push(`read ${i} pages`);
      await this.do('.+A:3');
    }
    throw new Error('message does not end');
  }
  // Fire the held item at what is near; needs a ranged item.
  async hunt(shots = 8) {
    for (let k = 0; k < shots; k++) {
      await this.sync();
      if (this.s.globals[MSG]) await this.say();
      const foe = this.foes()[0];
      if (!foe) return this.notes.push(`clear after ${k} shots`);
      const [x, y] = foe, across = Math.abs(x) > Math.abs(y), off = across ? y : x;
      if (Math.abs(off) > 6) await this.do((across ? (y > 0 ? 'D' : 'U') : (x > 0 ? 'R' : 'L')) + ':' + Math.min(40, Math.round(Math.abs(off) / 1.5)));
      await this.do((across ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U')) + ':3', '.+A:6');
    }
    this.notes.push('foes left');
  }
  // Pick up what lies around, shooting first at whatever comes near.
  async collect(range = 160, limit = 60) {
    const skip = new Set();
    let got = 0;
    for (let i = 0; i < limit; i++) {
      await this.sync();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      if (this.foes(90).length) await this.hunt(4);
      const [px, py] = this.me.mPos;
      const item = this.s.actors.filter((a) => LOOT.test(a.mActorId) && a.mLayer_0x4 === this.me.mLayer_0x3b4 && !skip.has(a.mPos.slice(0, 2).join()))
        .map((a) => [Math.hypot(a.mPos[0] - px, a.mPos[1] - py), ...a.mPos]).filter(([d]) => d < range).sort((a, b) => a[0] - b[0])[0];
      if (!item) break;
      skip.add(item.slice(1, 3).join());
      if (await this.walk(item[1], item[2])) got++;
    }
    this.notes.push(`visited ${got} pickups`);
  }
  // The same with the sword: step up to what is near and swing.
  async fight(range = 70, rounds = 12, item = false) {
    for (let k = 0; k < rounds; k++) {
      await this.sync();
      if (this.s.globals[MSG]) await this.say();
      const foe = this.foes(range)[0];
      if (!foe) return;
      const [x, y] = foe, across = Math.abs(x) > Math.abs(y);
      const step = (d, pos, neg) => Math.abs(d) > 6 ? [(d > 0 ? pos : neg) + ':' + Math.min(30, Math.round(Math.abs(d) / 1.5))] : [];
      const near = (d) => Math.sign(d) * Math.max(0, Math.abs(d) - 20);
      await this.do(...(across ? step(y, 'D', 'U') : step(x, 'R', 'L')), ...(across ? step(near(x), 'R', 'L') : step(near(y), 'D', 'U')));
      const d = across ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U');
      if (item) { await this.do(d + ':3', '.+A:6', '.:16'); continue; }   // the lantern: one swing, look again
      for (let i = 0; i < 3; i++) await this.do(d + '+B:3', '.:7');
    }
    this.notes.push('foes left');
  }
  async map(layer) {
    const [head, ...rows] = (await this.game.page.evaluate((l) => Module.UTF8ToString(Module._fsa_harness_map(l)), layer)).split('\n');
    const [x, y] = head.split(' ').map(Number);
    return { x, y, rows };
  }
  async walk(tx, ty) {
    const learned = new Set();
    let stuck = 0;
    for (let tries = 0; tries < 25; tries++) {
      await this.sync();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      if (this.s.actors.some((a) => /ZASL|NZMI/.test(a.mActorId)) && this.foes(40).length) { await this.fight(60, 4); await this.sync(); }
      const [px, py] = this.me.mPos;
      if (Math.hypot(tx - px, ty - py) < 5) return true;
      const m = await this.map(this.me.mLayer_0x3b4);
      const cell = (x, y) => [Math.floor((x - m.x) / CELL), Math.floor((y - m.y) / CELL)];
      const from = cell(px, py), to = cell(tx, ty);
      const fires = this.s.actors.filter((a) => a.mActorId === 'FLME').map((a) => cell(...a.mPos));
      const blocks = this.s.actors.filter((a) => a.mActorId === 'BCK2').map((a) => cell(a.mPos[0] - 4, a.mPos[1] - 4));
      const solid = (x, y) => m.rows[y]?.[x] !== '.' || blocks.some(([bx, by]) => (x === bx || x === bx + 1) && (y === by || y === by + 1)) || fires.some(([fx, fy]) => Math.hypot(fx - x, fy - y) < 8);
      // Link is about two cells wide: his cell and the one on either side.
      // Only where that finds no way, any gap he is in the middle of.
      const blocked = (wide) => (x, y) => !(x === to[0] && y === to[1]) && (learned.has(x + ',' + y) || solid(x, y) || (wide && (solid(x - 1, y) || solid(x + 1, y))));
      let path = findPath(blocked(true), from, to);
      if (!path.length) path = findPath(blocked(false), from, to);
      if (!path.length) { this.notes.push(`no path to ${tx},${ty} from ${px | 0},${py | 0}`); return false; }
      const pts = path.slice(1, -1).map(([x, y]) => [m.x + x * CELL + 4, m.y + y * CELL + 4]).concat([[tx, ty]]);
      // Merge steps in one direction; stop at 60 reads to look again.
      let x = px, y = py, budget = 60;
      const steps = [];
      for (const [nx, ny] of pts) {
        for (let guard = 0; guard < 40 && budget > 0 && Math.max(Math.abs(nx - x), Math.abs(ny - y)) > 1.5; guard++) {
          const h = nx - x > 1 ? 1 : nx - x < -1 ? -1 : 0, v = ny - y > 1 ? 1 : ny - y < -1 ? -1 : 0;
          const d = (v < 0 ? 'U' : v > 0 ? 'D' : '') + (h < 0 ? 'L' : h > 0 ? 'R' : ''), sp = h && v ? 1.06 : 1.5;
          if (steps.at(-1)?.[0] === d) steps.at(-1)[1]++; else steps.push([d, 1]);
          x += h * sp; y += v * sp; budget--;
        }
      }
      if (!steps.length) return true;
      await this.do(...steps.map(([d, n]) => d + ':' + n));
      await this.sync();
      const [ax, ay] = this.me.mPos;
      // Something the map does not show (a stone, a person): go round it.
      if (Math.hypot(ax - px, ay - py) < 4) {
        if (Math.hypot(tx - ax, ty - ay) < 10) return true;  // against a wall: as near as he gets
        if (++stuck > 6) break;
        learned.add(path.slice(1, 2).join());
      }
    }
    this.notes.push(`gave up at ${this.me.mPos.slice(0, 2).map(Math.round)} for ${tx},${ty}`);
    return false;
  }
}
