// Plays by intent on top of Game: walk somewhere, fight, read a message. Finds
// its way on the game's own collision map, so nobody has to look at the screen.
// Everything it does is moves; `log` keeps them, to replay as a route.
const MSG = 'lbl_8053AD78->mWindows[0]->field_0x24';
// What a sword beats: soldiers are SLR1 to SLR4. The names are cases in tu_801F9484.cpp.
const FOES = /^(OKTA|PUKU|ZASL|NZMI|MOZO|KETH|SLK2|SLR[1-4]|BEEE|FAGN|GDMN|HINO|MIRA|PEAC|POPO|RIVR|ROPE|STAL|TKTA|TNDR|WIZR|ZORA)$/;
const LOOT = /^(RUPY|HART)$/;  // Force Gems, hearts
const CELL = 8, N = 64;
const LOOP = 16;  // looks at an unchanged scene (each at least a second of play) before a command gives up
class Loop extends Error {}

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
  // One word of a route: a move, or a command (README.md). False when it fails.
  async run(word) {
    const [name, kind] = word.split(':');
    if (name === 'done') { this.until?.pop(); return true; }
    if (name === 'until') { (this.until ??= []).push(kind); return true; }
    if (await this.reached() || await this.attempt(word) !== false) return true;
    // Failed: because the stage is won, or what `until` waits for came, or Link fell?
    this.s = await this.game.look();
    if (!this.me) {  // won: on to the map; lost: game over
      this.won = this.s.globals['gGameRoot_8053AAF8->field_0x4c'] === 6;
      this.notes.push(this.won ? 'the stage is won' : 'game over');
      return this.won;
    }
    if (await this.reached()) return true;
    return this.me.mLife_0xbfc <= 0 && await this.revive() && await this.attempt(word) !== false;
  }
  async attempt(word) {
    this.seen = new Map();
    try { return await this.command(word); } catch (e) {
      // With no Links on the stage any more, a move breaks off anywhere: `run` sorts it out.
      if (!(e instanceof Loop) && this.s?.players && (await this.game.look()).players) throw e;
      this.notes.push(`${word}: ${e.message}`);
      return false;
    } finally { this.seen = null; }
  }
  // `until:KIND ... done` skips the rest of those words once one of that kind is
  // around, `until:x,y ... done` once there is a way there. They nest.
  async reached() {
    if (!this.until?.length || !this.s) return false;
    const s = await this.game.look(), me = s.players?.[this.who];
    if (!me) return false;
    for (const what of this.until) {
      if (!/^\d/.test(what)) { if (s.actors.some((a) => a.mActorId === what && a.mLayer_0x4 === me.mLayer_0x3b4)) return true; continue; }
      const m = await this.map(me.mLayer_0x3b4), cell = ([x, y]) => [Math.floor((x - m.x) / CELL), Math.floor((y - m.y) / CELL)];
      if (findPath((x, y) => m.rows[y]?.[x] !== '.', cell(me.mPos), cell(what.split(',').map(Number))).length) return true;
    }
    return false;
  }
  // The game gets the Links up again if they carry a fairy.
  async revive() {
    for (let i = 0; i < 12; i++) {
      await this.do('.+A:3', '.:117');
      this.s = await this.game.look();
      if (this.me?.mLife_0xbfc > 0 && !this.me.mState_0x1240) {
        this.life = this.me.mLife_0xbfc; this.who = 0;
        this.notes.push('up again with a fairy');
        return true;
      }
    }
    return false;
  }
  async command(word) {
    // A route may open with bare moves, timed from the start; look only after them.
    if (!this.s && !/^([UDLR]{1,2}|\.)[+:]/.test(word)) await this.align();
    const [name, arg = ''] = word[0] === '@' ? ['@', word.slice(1)] : word.split(':'), at = arg.split(',').map(Number);
    if (name === '@') return this.walk(...at);
    if (name === 'push') return this.push(...at);
    if (name === 'solo') return this.solo('grbp'.indexOf(arg));
    if (name === 'fight') return this.fight(at[0] || 70);
    if (name === 'burn') return this.fight(at[0] || 70, 12, true);
    if (name === 'shove') return this.shove(...at);
    if (name === 'nudge') return this.nudge(...at);
    if (name === 'swing') return this.swing(arg);
    if (name === 'flank') return this.flank(arg);
    if (name === 'cut') return this.cut(...at);
    if (name === 'guard') return this.guard(at[0] || 4);
    if (name === 'mow') return this.mow(arg);
    if (name === 'chase') return this.chase(arg);
    if (name === 'carry') return this.carry(...at);
    if (name === 'lift') return this.lift(arg);
    if (name === 'swat') return this.swat(...at.map((n) => n || undefined));
    if (name === 'hunt') return this.hunt(at[0] || 8);
    if (name === 'collect') return this.collect(at[0] || 160);
    if (name === 'together' || name === 'say' || name === 'loose') return this[name]();
    return this.do(word);
  }
  // A whole route (routes/*.txt).
  async play(route) {
    for (const [i, word] of route.trim().split(/\s+/).entries()) {
      if (this.won) break;
      if (await this.run(word) === false) throw new Error(`word ${i}, ${word}, failed: ${this.notes.slice(-25).join('; ')}`);
    }
    if (!this.s) await this.align();
    return this.sync();
  }
  // State dumps come every 60 reads: idle up to the next one, then read it.
  async sync() {
    if (this.pending) await this.do('.:' + (60 - this.pending));
    this.s = await this.game.state();
    this.watch();
    return this.s;
  }
  // Going in circles: one command keeps finding Link in the same spot, with the
  // foes (their place and life) and pickups around him as before.
  watch() {
    const me = this.s.players?.[this.who];
    if (!me || !this.seen) return;
    // Note each hit; a Link who is down cannot go on.
    if (this.life > me.mLife_0xbfc) {
      const by = this.s.actors.filter((a) => a.mLayer_0x4 === me.mLayer_0x3b4).sort((a, b) => Math.hypot(a.mPos[0] - me.mPos[0], a.mPos[1] - me.mPos[1]) - Math.hypot(b.mPos[0] - me.mPos[0], b.mPos[1] - me.mPos[1])).slice(0, 3).map((a) => a.mActorId);
      this.notes.push(`hit at ${me.mPos.slice(0, 2).map(Math.round)}: life ${this.life} > ${me.mLife_0xbfc}, near ${by}`);
    }
    this.life = me.mLife_0xbfc;
    if (this.life <= 0) throw new Loop('Link is down');
    const near = this.s.actors.filter((a) => a.mLayer_0x4 === me.mLayer_0x3b4);
    const spot = me.mPos.slice(0, 2).map((v) => Math.round(v / 16) * 16);
    const key = [spot, me.mLayer_0x3b4, near.filter((a) => FOES.test(a.mActorId)).map((a) => [a.mLife, ...a.mPos.slice(0, 2).map((v) => Math.round(v / 16))]), near.filter((a) => LOOT.test(a.mActorId)).length].join();
    const n = (this.seen.get(key) || 0) + 1;
    this.seen.set(key, n);
    if (n >= LOOP) throw new Loop(`going in circles near ${spot}`);
  }
  // Line up with the dumps (after the start script, whose length is anything).
  async align() {
    const n = (await this.game.state()).n;
    for (let i = 0; i < 60 && (await this.game.state()).n === n; i++) await this.do('.:1');
    this.pending = 0;
    return this.sync();
  }
  // The Link being steered: green with the others behind him, or one alone (solo).
  get me() { return this.s.players?.[this.who ?? 0]; }
  // X steers one Link alone, green first; each further tap is the next one's turn.
  async solo(who) {
    if (this.s.players[0].field_0x120c !== 4) await this.together();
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
  // Pick up the nearest thing of a kind (a key, a pot): go to it, face it, R.
  async lift(kind) {
    for (let i = 0; i < 10; i++) {
      await this.sync();
      const [px, py] = this.me.mPos;
      const thing = this.s.actors.filter((a) => a.mActorId === kind && a.mLayer_0x4 === this.me.mLayer_0x3b4)
        .sort((a, b) => Math.hypot(a.mPos[0] - px, a.mPos[1] - py) - Math.hypot(b.mPos[0] - px, b.mPos[1] - py))[0];
      if (!thing) { this.notes.push('no ' + kind); return false; }
      const [x, y, z] = thing.mPos;
      if (z > 4 && Math.hypot(x - px, y - py) < 12) return true;
      // From the nearest side, and from another one each time that fails: fireballs keep
      // the same beat as the bot, and would knock Link away at the same step forever.
      const [sx, sy, face] = [[14, 0, 'L'], [-14, 0, 'R'], [0, 14, 'U'], [0, -14, 'D']]
        .sort((a, b) => Math.hypot(x + a[0] - px, y + a[1] - py) - Math.hypot(x + b[0] - px, y + b[1] - py))[i % 4];
      const ex = x + sx - px, ey = y + sy - py;
      if (i % 2 === 0 && Math.max(Math.abs(ex), Math.abs(ey)) < 60) {  // close: dash in on another beat, with no look in between
        const go = (v, d) => Math.abs(v) < 2 ? [] : [d + ':' + Math.round(Math.abs(v) / 1.5)];
        await this.do('.:' + (1 + 7 * i), ...go(ey, ey > 0 ? 'D' : 'U'), ...go(ex, ex > 0 ? 'R' : 'L'));
      } else if (!await this.walk(x + sx, y + sy)) continue;
      await this.do(face + ':4', '.+R:6', '.:50');
    }
    this.notes.push('cannot lift ' + kind);
    return false;
  }
  // Carry the key somewhere, picking it up again each time it is knocked away.
  async carry(tx, ty) {
    for (let i = 0; i < 40; i++) {
      if (!await this.lift('KEY0')) return false;
      const [px, py] = this.me.mPos;
      if (Math.hypot(tx - px, ty - py) < 8) return true;
      await this.walk(tx, ty, 1);
    }
    this.notes.push(`cannot carry the key to ${tx},${ty}`);
    return false;
  }
  foes(range = 130) {
    const [px, py] = this.me.mPos;
    return this.s.actors.filter((a) => FOES.test(a.mActorId) && a.mLayer_0x4 === this.me.mLayer_0x3b4)
      .map((a) => [a.mPos[0] - px, a.mPos[1] - py])
      .filter(([x, y]) => Math.max(Math.abs(x), Math.abs(y)) < range).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
  }
  // Push the big block (BLCK) nearest to tx,ty along its row or column until it is there,
  // side by side: two Links for one 32 wide, four for 64.
  async shove(tx, ty) {
    for (let i = 0; i < 6; i++) {
      await this.sync();
      const far = (a) => Math.hypot(a.mPos[0] - tx, a.mPos[1] - ty);
      const b = this.s.actors.filter((a) => a.mActorId === 'BLCK' && (Math.abs(a.mPos[0] - tx) < 2 || Math.abs(a.mPos[1] - ty) < 2)).sort((m, n) => far(m) - far(n))[0];
      if (!b) break;
      if (far(b) < 2) return true;
      const [x, y] = b.mPos, down = Math.abs(x - tx) < 2, wide = (b.mSpawnParam_0x90 & 15) === 11 ? 32 : 16;
      const sign = Math.sign(down ? ty - y : tx - x);
      if (down) await this.walk(x - wide + 8, y - 27 * sign); else await this.walk(x - 34 * sign, y - 8);
      if (!down) {  // exactly level, so that the second one fits below
        await this.sync();
        const off = Math.round((y - 9 - this.me.mPos[1]) / 1.5);
        if (off) await this.do((off > 0 ? 'D:' : 'U:') + Math.abs(off));
      }
      await this.do('.:20', down ? '.+CR:6' : '.+CD:6', '.:54', (down ? (sign > 0 ? 'D' : 'U') : (sign > 0 ? 'R' : 'L')) + ':120', '.:20');
      await this.loose();
    }
    this.notes.push(`cannot shove a block to ${tx},${ty}`);
    return false;
  }
  // Out of a formation. Y opens its menu instead when there was none: B closes that.
  async loose() {
    await this.do('.+Y:4', '.:56'); await this.sync();
    if (this.s.actors.some((a) => a.mActorId === 'FORM')) await this.do('.+B:4', '.:56');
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
  // Swing on the spot until no more of a kind come: in a row (C-stick right) the
  // four swords make a wall that a troop of soldiers runs into.
  async swing(kind) {
    for (let i = 0; i < 120; i++) {
      await this.do('.+B:3', '.:11');
      this.s = await this.game.look();
      if (!this.s.players) return false;
      if (!this.s.actors.some((a) => a.mActorId === kind && a.mLayer_0x4 === this.me.mLayer_0x3b4)) return true;
    }
    this.notes.push(kind + ' left');
    return false;
  }
  // Beat one with a shield (SLR4): circle round to its back, outside its reach, then
  // step in and cut. It turns only now and then (mDir: 0 right, 1 left, 2 down, 3 up).
  async flank(kind, looks = 900) {
    const m = await this.map(this.me.mLayer_0x3b4);
    const open = (x, y) => m.rows[Math.floor((y - m.y) / CELL)]?.[Math.floor((x - m.x) / CELL)] === '.';
    const WAYS = [['R', 1, 0], ['L', -1, 0], ['D', 0, 1], ['U', 0, -1], ['DR', .7, .7], ['DL', -.7, .7], ['UR', .7, -.7], ['UL', -.7, -.7]];
    let last, own, was = [0, 0];
    for (let k = 0; k < looks; k++) {
      this.s = await this.game.look();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      if (this.me.mLife_0xbfc <= 0) { this.notes.push('Link is down'); return false; }
      const foe = this.s.actors.filter((a) => a.mActorId === kind && a.mLife < 10000).sort((a, b) => a.mLife - b.mLife)[0];
      if (!foe) { this.notes.push(`${kind} ${last === undefined ? 'is not here' : 'beaten after ' + k + ' looks'}`); return last !== undefined; }
      if (foe.mLife !== last) this.notes.push(`${kind} life ${last = foe.mLife}, look ${k}, own ${this.me.mLife_0xbfc}`);
      const [px, py] = this.me.mPos, [fx, fy] = foe.mPos, [bx, by] = [[-1, 0], [1, 0], [0, -1], [0, 1]][foe.mDir_0x98];
      const x = px - fx, y = py - fy, behind = x * bx + y * by, aside = Math.abs(x * by) + Math.abs(y * bx);
      // He stands still to draw his sword: the time to run round him.
      const drawing = Math.hypot(fx - was[0], fy - was[1]) < .5;
      was = [fx, fy];
      if (own > this.me.mLife_0xbfc) this.notes.push(`hit in look ${k}, ${Math.round(behind)} behind, ${Math.round(aside)} aside, drawing ${drawing}`);
      own = this.me.mLife_0xbfc;
      if (behind > 6 && aside < 14 && behind < 30) {
        await this.do((bx > 0 ? 'L' : bx < 0 ? 'R' : by > 0 ? 'U' : 'D') + ':1', '.+B:3', '.:7');
        continue;
      }
      // Where to: his back; round him by the corner next to it while he is in the way.
      const at = Math.atan2(y, x), back = Math.atan2(by, bx);
      let turn = back - at; turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      const near = Math.abs(turn) < .5, a = at + (near ? turn : Math.sign(turn) * .6), d = near ? 22 : drawing ? 48 : 72;
      const out = Math.hypot(x, y) < 20;  // touching him: away first
      const gx = out ? fx + x * 9 + bx * 20 : fx + Math.cos(a) * d, gy = out ? fy + y * 9 + by * 20 : fy + Math.sin(a) * d;
      const [way] = WAYS.filter(([, dx, dy]) => open(px + dx * 9, py + dy * 9))
        .sort((p, q) => Math.hypot(px + p[1] * 9 - gx, py + p[2] * 9 - gy) - Math.hypot(px + q[1] * 9 - gx, py + q[2] * 9 - gy))[0] ?? ['.'];
      await this.do(way + ':5');
    }
    this.notes.push(`${kind} left`);
    return false;
  }
  // Straight along the longer way to x,y, cutting the bushes in between.
  async cut(tx, ty) {
    let best = Infinity, stuck = 0;
    while (stuck < 6) {
      this.s = await this.game.look();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      const [px, py] = this.me.mPos, x = tx - px, y = ty - py, far = Math.max(Math.abs(x), Math.abs(y));
      if (far < 6) return true;
      if (far < best - 3) { best = far; stuck = 0; } else stuck++;
      // First into line, then on.
      const across = Math.abs(x) > Math.abs(y), off = across ? y : x;
      if (Math.abs(off) > 4) await this.do((across ? (off > 0 ? 'D' : 'U') : (off > 0 ? 'R' : 'L')) + ':' + Math.ceil(Math.abs(off) / 1.5));
      const d = across ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U');
      await this.do(d + ':2', '.+B:3', '.:12', d + ':' + Math.min(12, Math.ceil(far / 1.5)));
    }
    this.notes.push(`cannot cut through to ${tx},${ty}`);
    return false;
  }
  // The last few steps, to the unit: `walk` stops within 5, too far off to aim.
  // The first read of a tap only turns him.
  async nudge(tx, ty) {
    for (let i = 0; i < 8; i++) {
      this.s = await this.game.look();
      const [px, py] = this.me.mPos, x = Math.round((tx - px) / 1.5), y = Math.round((ty - py) / 1.5);
      if (!x && !y) return true;
      await this.do(...(x ? [(x > 0 ? 'R:' : 'L:') + (Math.abs(x) + 1), '.:2'] : []), ...(y ? [(y > 0 ? 'D:' : 'U:') + (Math.abs(y) + 1)] : []), '.:4');
    }
    this.notes.push(`cannot nudge to ${tx},${ty}`);
    return false;
  }
  // Stand still and cut what comes within reach, until nothing has for `quiet` looks.
  // Swings carry him a little, so he goes back to his spot after each fight: a
  // long one used to end on a trick floor.
  async guard(quiet = 4, reach = 44) {
    await this.sync();
    const [hx, hy] = this.me.mPos;
    for (let idle = 0, k = 0; idle < quiet * 5 && k < 900; k++) {
      this.s = await this.game.look();
      if (this.me.mLife_0xbfc <= 0) { this.notes.push('Link is down'); return; }
      const foe = this.foes(80)[0];
      if (!foe || Math.hypot(...foe) > reach) {
        const [px, py] = this.me.mPos;
        if (Math.hypot(px - hx, py - hy) > 8) await this.walk(hx, hy, 2);
        idle++; await this.do('.:4'); continue;
      }
      idle = 0;
      const [x, y] = foe, d = Math.abs(x) > Math.abs(y) ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U');
      await this.do(d + ':1', '.+B:3', '.:7');
    }
  }
  // Beat every one of a kind that comes to Link (MOZO hop at him): step near the
  // closest, then let them come.
  async mow(kind, limit = 30) {
    for (let i = 0; i < limit; i++) {
      await this.guard(1);
      const [px, py] = this.me.mPos, far = ([x, y]) => Math.hypot(x - px, y - py);
      const all = this.s.actors.filter((a) => a.mActorId === kind && a.mLayer_0x4 === this.me.mLayer_0x3b4).map((a) => a.mPos).sort((a, b) => far(a) - far(b));
      if (!all.length) return true;
      const [x, y] = all[0], k = 42 / far(all[0]);
      if (k < 1) await this.walk(x + (px - x) * k, y + (py - y) * k, 1);
    }
    this.notes.push(kind + ' left');
    return false;
  }
  // Run down one that flees, keeping out of bomb blasts, until it is gone. Looks
  // again every few steps: it is somewhere else a second later. A Shadow Link of a
  // colour is hurt only by the Link of that colour, which the state does not tell:
  // when one's swings do nothing, the next one tries.
  async chase(kind, looks = 1500) {
    let last, tries = 0;
    for (let k = 0; k < looks; k++) {
      this.s = await this.game.look();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      const me = this.me, [px, py] = me.mPos, here = this.s.actors.filter((a) => a.mLayer_0x4 === me.mLayer_0x3b4);
      if (me.mLife_0xbfc <= 0) { this.notes.push('Link is down'); return false; }
      const foe = here.find((a) => a.mActorId === kind);
      if (!foe && this.who) await this.together();
      if (!foe) { this.notes.push(`${kind} ${last === undefined ? 'is not here' : 'beaten after ' + k + ' looks'}`); return last !== undefined; }
      if (foe.mLife !== last) { this.notes.push(`${kind} life ${last = foe.mLife}, look ${k}, ${'grbp'[this.who]}`); tries = 0; }
      if (tries >= 6) { tries = 0; await this.sync(); if (!await this.solo((this.who + 1) % 4)) return false; continue; }
      const x = foe.mPos[0] - px, y = foe.mPos[1] - py, across = Math.abs(x) > Math.abs(y), off = across ? y : x;
      const d = across ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U');
      const bomb = here.find((a) => /^(HBMB|BOMB)$/.test(a.mActorId) && Math.hypot(a.mPos[0] - px, a.mPos[1] - py) < 56);
      if (bomb) await this.do((bomb.mPos[1] > py ? 'U' : 'D') + (bomb.mPos[0] > px ? 'L' : 'R') + ':12');
      else if (Math.hypot(x, y) < 34) { tries++; await this.do(d + '+B:3', '.:7'); }
      else if (Math.abs(off) < 10 && Math.hypot(x, y) < 150) await this.do(d + ':2', '.+A:4', '.:8', d + ':6');
      else if (Math.hypot(x, y) < 90) await this.do((y > 6 ? 'D' : y < -6 ? 'U' : '') + (x > 6 ? 'R' : x < -6 ? 'L' : '') + ':8');
      else {
        await this.sync();
        // Up on a ledge there is no way to him: line up below and shoot.
        const quiet = this.notes.length;
        for (const down of [0, 64, 80, 96, 112, 128]) {
          if (await this.walk(foe.mPos[0], foe.mPos[1] + down, 1) || !/^no path/.test(this.notes.at(-1))) break;
          this.notes.length = quiet;
        }
      }
    }
    this.notes.push(kind + ' is left');
    return false;
  }
  // Hold a spot: swing at what flies in and shoot the held item at what stays away,
  // until fewer than `leave` are left on the screen.
  async swat(rounds = 60, leave = 1) {
    await this.sync();
    const [, hy] = this.me.mPos;
    let life = this.me.mLife_0xbfc, count = 0, since = 0;
    for (let k = 0; k < rounds * 12 && k - since < 150; k++) {  // no use shooting at what it cannot hit
      this.s = await this.game.look();
      const [px, py] = this.me.mPos, now = this.me.mLife_0xbfc;
      if (now < life) this.notes.push(`hit at ${px | 0},${py | 0}: life ${life} > ${now}`);
      life = now;
      if (life <= 0) { this.notes.push('Link is down'); return false; }
      const foes = this.foes(1000);
      if (foes.length < leave) return;
      if (foes.length !== count) { count = foes.length; since = k; }
      const [x, y] = foes[0], near = Math.hypot(x, y);
      const d = Math.abs(x) > Math.abs(y) ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U');
      if (near < 40) { await this.do(d + ':1', '.+B:3', '.:7'); continue; }
      // Swings carry him forward: step back before the next ones wake.
      if (Math.abs(py - hy) > 6) { await this.do((py > hy ? 'U' : 'D') + ':4'); continue; }
      if (near < 72) { await this.do('.:3'); continue; }
      // Step under (or over) the one nearest in line, then shoot.
      const [fx, fy] = foes.reduce((m, f) => Math.abs(f[0]) < Math.abs(m[0]) ? f : m);
      if (Math.abs(fx) > 6) await this.do((fx > 0 ? 'R' : 'L') + ':' + Math.min(10, Math.ceil(Math.abs(fx) / 1.5)));
      else await this.do((fy > 0 ? 'D' : 'U') + ':2', '.+A:6', '.:14');
    }
    this.notes.push(`${this.foes(1000).length} foes left`);
  }
  async map(layer) {
    const [head, ...rows] = (await this.game.page.evaluate((l) => Module.UTF8ToString(Module._fsa_harness_map(l)), layer)).split('\n');
    const [x, y] = head.split(' ').map(Number);
    return { x, y, rows };
  }
  async walk(tx, ty, legs = 25) {
    const learned = new Set();
    let stuck = 0;
    for (let tries = 0; tries < legs; tries++) {
      await this.sync();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      if (this.s.actors.some((a) => /ZASL|NZMI/.test(a.mActorId)) && this.foes(40).length) { await this.fight(60, 4); await this.sync(); }
      if (!this.guarding && this.s.actors.some((a) => /SLR[1-4]/.test(a.mActorId)) && this.foes(70).length) {
        this.guarding = true;  // guard walks back to its spot itself
        try { await this.guard(2, 40); } finally { this.guarding = false; }
        await this.sync();
      }
      const [px, py] = this.me.mPos;
      if (Math.hypot(tx - px, ty - py) < 5) return true;
      const m = await this.map(this.me.mLayer_0x3b4);
      const cell = (x, y) => [Math.floor((x - m.x) / CELL), Math.floor((y - m.y) / CELL)];
      const from = cell(px, py), to = cell(tx, ty);
      const fires = this.s.actors.filter((a) => a.mActorId === 'FLME').map((a) => cell(...a.mPos));
      const blocks = this.s.actors.filter((a) => a.mActorId === 'BCK2').map((a) => cell(a.mPos[0] - 4, a.mPos[1] - 4));
      // Trick floors drop whoever steps on them; the actor stands at the middle.
      // Open ones show as walls, 64 square with the actor at the corner: keep off their edges.
      const floors = this.s.actors.filter((a) => a.mActorId === 'TFLR' && a.mLayer_0x4 === this.me.mLayer_0x3b4).map((a) => cell(...a.mPos));
      const edge = (x, y) => floors.some(([fx, fy]) => m.rows[fy + 3]?.slice(fx, fx + 8) === '########' && x >= fx - 1 && x <= fx + 8 && y >= fy - 1 && y <= fy + 8);
      const traps = floors.filter(([fx, fy]) => m.rows.slice(fy - 4, fy + 4).reduce((n, r) => n + [...r.slice(fx - 4, fx + 4)].filter((c) => c === '#').length, 0) < 12);
      const solid = (x, y) => m.rows[y]?.[x] !== '.' || edge(x, y) || traps.some(([fx, fy]) => Math.abs(fx - x) < 5 && Math.abs(fy - y) < 5) || blocks.some(([bx, by]) => (x === bx || x === bx + 1) && (y === by || y === by + 1)) ;
      // Plants stand still and hurt to touch.
      const plants = this.s.actors.filter((a) => a.mActorId === 'MOZO' && a.mLayer_0x4 === this.me.mLayer_0x3b4).map((a) => a.mPos);
      const thorny = (x, y) => plants.some(([ax, ay]) => Math.hypot(m.x + x * CELL + 4 - ax, m.y + y * CELL + 4 - ay) < 22);
      const hot = (x, y) => fires.some(([fx, fy]) => Math.hypot(fx - x, fy - y) < 8);
      // Link is about two cells wide: his cell and the one on either side.
      // Only where that finds no way, any gap he is in the middle of.
      const blocked = (wide, fire = true) => (x, y) => !(x === to[0] && y === to[1]) && (learned.has(x + ',' + y) || solid(x, y) || thorny(x, y) || (fire && hot(x, y)) || (wide && (solid(x - 1, y) || solid(x + 1, y))));
      let path = findPath(blocked(true), from, to);
      if (!path.length) path = findPath(blocked(false), from, to);
      if (!path.length) path = findPath(blocked(false, false), from, to);  // a ring of flames is still listed once it is out
      if (!path.length) { this.notes.push(`no path to ${tx},${ty} from ${px | 0},${py | 0}`); return false; }
      if (path.length > 4 && Math.hypot(tx - px, ty - py) < 10) return true;  // a long way round for a few pixels: near enough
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
    if (legs > 1) this.notes.push(`gave up at ${this.me.mPos.slice(0, 2).map(Math.round)} for ${tx},${ty}`);
    return false;
  }
}
