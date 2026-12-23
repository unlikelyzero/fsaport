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
  // One word of a route: a move, or a command (README.md). False when it fails;
  // `word?` may fail.
  async run(word) {
    if (word.endsWith('?')) { await this.run(word.slice(0, -1)); return true; }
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
      if (!/^\d/.test(what)) {  // KIND: one is here; !KIND: none is left
        if (s.actors.some((a) => a.mActorId === what.replace('!', '') && a.mLayer_0x4 === me.mLayer_0x3b4) !== what.startsWith('!')) return true;
        continue;
      }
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
    if (name === 'settle') { await this.sync(); return true; }
    if (name === 'push') return this.push(...at);
    if (name === 'posts') return this.posts(at);
    if (name === 'claws') return this.claws(...arg.split(','));
    if (name === 'solo') return this.solo('grbp'.indexOf(arg));
    if (name === 'fight') return this.fight(at[0] || 70);
    if (name === 'burn') return this.fight(at[0] || 70, 12, true);
    if (name === 'shove') return this.shove(...at);
    if (name === 'nudge') return this.nudge(...at);
    if (name === 'swing') return this.swing(arg);
    if (name === 'flank') return this.flank(arg);
    if (name === 'rush') return this.rush(...arg.split(','));
    if (name === 'volley') return this.volley(...at.map((n) => n || undefined));
    if (name === 'swim') return this.swim(...at);
    if (name === 'snipe') return this.snipe(...arg.split(','));
    if (name === 'sortie') return this.sortie(...arg.split(','));
    if (name === 'dive') return this.dive(...arg.split(',').map(Number));
    if (name === 'cut') return this.cut(...at);
    if (name === 'blast') return this.blast(arg);
    if (name === 'race') return this.race(...at);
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
    if (this.s.globals[MSG]) return;  // reading: `say` counts the pages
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
  // Each Link on his own spot, green first: x,y,x,y,x,y,x,y. One on his way may shove
  // another off, so look again until all four stand.
  async posts(at) {
    const off = (i) => Math.hypot(this.s.players[i].mPos[0] - at[2 * i], this.s.players[i].mPos[1] - at[2 * i + 1]) > 6;
    for (let k = 0; k < 6; k++) {
      await this.sync();
      const away = [0, 1, 2, 3].filter(off);
      if (!away.length) return true;
      this.posting = true;
      try { for (const i of away) if (await this.solo(i) !== false) await this.walk(at[2 * i], at[2 * i + 1]); } finally { this.posting = false; }
    }
    this.notes.push('they do not all stand');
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
      try { if (await this.walk(item[1], item[2])) got++; } catch (e) {
        if (!(e instanceof Loop)) throw e;
        await this.do('.:400');  // the swords' power scene holds the Links still
        this.seen = new Map();
      }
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
  // Swing on the spot until no more of a kind come, in a doorway or a row: in a row (C-stick right) the
  // four swords make a wall that a troop of soldiers runs into.
  async swing(kind, limit = 1500) {
    for (let i = 0, quiet = 0; i < limit && quiet < 60; i++) {
      await this.do('.+B:3', '.:11');
      this.s = await this.game.look();
      if (!this.me || this.me.mLife_0xbfc <= 0) return false;
      const left = this.s.actors.filter((a) => a.mActorId === kind && a.mLayer_0x4 === this.me.mLayer_0x3b4);
      if (!left.length) return true;
      quiet = left.some((a) => this.s.players.some((p) => Math.hypot(a.mPos[0] - p.mPos[0], a.mPos[1] - p.mPos[1]) < 48)) ? 0 : quiet + 1;
    }
    this.notes.push(kind + ' left, but none comes');
    return true;
  }
  // Beat one without a shield that swings something round (SLR3's ball): straight at
  // it and stay there, inside the swing, where each cut also stops it for a moment.
  // A wide foe (the big AMOS) hurts to touch: reach is how near to go.
  async rush(kind, reach = 30, looks = 600) {
    let last;
    for (let k = 0; k < looks; k++) {
      this.s = await this.game.look();
      if (!this.me || this.me.mLife_0xbfc <= 0) { this.notes.push('Link is down'); return false; }
      const far0 = (a) => Math.hypot(a.mPos[0] - this.me.mPos[0], a.mPos[1] - this.me.mPos[1]);
      const foe = this.s.actors.filter((a) => a.mActorId === kind && (a.mLife < 10000 || kind === 'ESRY') && a.mLayer_0x4 === this.me.mLayer_0x3b4)
        .sort((a, b) => far0(a) - far0(b))[0];  // ESRY: big Force Gems that hop away
      if (!foe) { this.notes.push(`${kind} beaten after ${k} looks`); return last !== undefined; }
      if (foe.mLife !== last) this.notes.push(`${kind} life ${last = foe.mLife}, look ${k}, own ${this.me.mLife_0xbfc}`);
      const x = foe.mPos[0] - this.me.mPos[0], y = foe.mPos[1] - this.me.mPos[1], across = Math.abs(x) > Math.abs(y);
      const d = across ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U'), off = across ? y : x, far = across ? Math.abs(x) : Math.abs(y);
      const side = Math.abs(off) > 9 ? (across ? (y > 0 ? 'D' : 'U') : (x > 0 ? 'R' : 'L')) : '';
      if (far < reach && !side) await this.do(d + ':1', d + '+B:3', d + ':5');
      else await this.do((far > reach - 10 ? d : '') + side + ':3');
    }
    return false;
  }
  // Phantom Ganon: strike his ball back at him, over and over, until it knocks
  // him to the ground; then cut him while he lies there. His actors share one
  // name: setup value 0 is he, 1 his doubles, 10 the ball, 11 and 12 sparks.
  async volley(hx = 768, hy = 320, looks = 6000) {
    let last = [], seen = false, down = false;
    for (let k = 0; k < looks; k++) {
      this.s = await this.game.look();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      const me = this.me;
      if (!me || me.mLife_0xbfc <= 0) { this.notes.push(`Link is down after ${k} looks`); return false; }
      const [px, py] = me.mPos, all = this.s.actors.filter((a) => a.mActorId === 'FGAN'), kind = (a) => a.mSpawnParam_0x90 & 15;
      const boss = all.find((a) => kind(a) === 0);
      if (!boss) { if (seen) { this.notes.push(`Ganon beaten after ${k} looks`); return true; } await this.do('.:5'); continue; }
      seen = true;
      const toward = (x, y) => Math.abs(x) > Math.abs(y) ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U');
      if (boss.mPos[2] < 2) {
        if (!down) this.notes.push(`Ganon down, look ${k}, own ${me.mLife_0xbfc}`);
        down = true;
        const x = boss.mPos[0] - px, y = boss.mPos[1] - py;
        if (Math.abs(x) < 30 && Math.abs(y) < 34) await this.do(toward(x, y) + '+B:3', '.:5');
        else await this.do((y > 12 ? 'D' : y < -12 ? 'U' : '') + (x > 12 ? 'R' : x < -12 ? 'L' : '') + ':3');
        continue;
      }
      down = false;
      const shots = all.filter((a) => kind(a) >= 10).map((a) => ({ x: a.mPos[0] - px, y: a.mPos[1] - py, at: a.mPos }));
      for (const b of shots) {
        const was = last.find((o) => Math.hypot(o[0] - b.at[0], o[1] - b.at[1]) < 40);
        b.far = Math.hypot(b.x, b.y);
        b.near = was ? Math.hypot(was[0] - px, was[1] - py) - b.far : 0;
        // How far its line passes from Link, and to which side.
        const vx = was ? b.at[0] - was[0] : 0, vy = was ? b.at[1] - was[1] : 0, v = Math.hypot(vx, vy) || 1, t = -(b.x * vx + b.y * vy) / v / v;
        [b.v, b.mx, b.my] = [v / 2, b.x + vx * t, b.y + vy * t];
      }
      last = shots.map((b) => b.at);
      const b = shots.filter((o) => o.near > 0).sort((p, q) => p.far - q.far)[0];
      if (b && b.far > 30 + 7 * b.v && Math.hypot(b.mx, b.my) > 5) {
        await this.do(((b.my > 3 ? 'D' : b.my < -3 ? 'U' : '') + (b.mx > 3 ? 'R' : b.mx < -3 ? 'L' : '')) + ':2');
        continue;
      }
      if (b && b.far < 30 + 7 * b.v) { await this.do(toward(b.x, b.y) + '+B:3', '.:4'); continue; }
      const bx = px - boss.mPos[0], by = py - boss.mPos[1];
      // Near him he slashes instead of throwing.
      if (!b && Math.hypot(bx, by) < 76) { await this.do((by < 0 && py > 140 ? 'U' : py < 336 ? 'D' : '') + (bx < 0 ? (px > 632 ? 'L' : 'R') : (px < 900 ? 'R' : 'L')) + ':3'); continue; }
      const x = hx - px, y = hy - py;
      if (!b && Math.hypot(x, y) > 12) await this.do((y > 6 ? 'D' : y < -6 ? 'U' : '') + (x > 6 ? 'R' : x < -6 ? 'L' : '') + ':3');
      else await this.do('.:2');
    }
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
  // Swim straight to x,y, on top or under water, with a stroke (A) as often as one counts.
  // Holds until he can move; ends early if he leaves the water.
  async swim(tx, ty) {
    for (let k = 0, stroke = 9; k < 200; k++, stroke++) {
      this.s = await this.game.look();
      if (k && ![39, 74, 75].includes(this.me.mState_0x1240)) break;
      const [px, py] = this.me.mPos, x = tx - px, y = ty - py;
      if (Math.hypot(x, y) < 7) return true;
      const way = (y > 4 ? 'D' : y < -4 ? 'U' : '') + (x > 4 ? 'R' : x < -4 ? 'L' : '');
      if (stroke >= 8 && Math.hypot(x, y) > 24) { stroke = 0; await this.do(way + '+A:3', way + ':1'); } else await this.do(way + ':4');
    }
    this.notes.push(`swim ended at ${this.me.mPos.slice(0, 2).map(Math.round)}, state ${this.me.mState_0x1240}`);
    return false;
  }
  // Shoot foes in the water round a small island with the charged slingshot of
  // level 2, which fires ahead and to both sides: step to where one is in line,
  // face it, charge. Knocked into the water, he swims straight back to x,y.
  async snipe(kind, hx, hy, half = 20, limit = 120) {
    [hx, hy, half] = [hx, hy, half].map(Number);
    const tries = new Map(), toward = (x, y) => (y > 3 ? 'D' : y < -3 ? 'U' : '') + (x > 3 ? 'R' : x < -3 ? 'L' : '');
    let left;
    for (let k = 0; k < limit * 12; k++) {
      this.s = await this.game.look();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      const me = this.me;
      if (!me || me.mLife_0xbfc <= 0) { this.notes.push('Link is down'); return false; }
      const foes = this.s.actors.filter((a) => a.mActorId === kind);
      if (foes.length !== left) this.notes.push(`${kind} x${left = foes.length}, look ${k}, own ${me.mLife_0xbfc}`);
      if (!left) return true;
      const [px, py] = me.mPos;
      if (Math.abs(px - hx) > half + 3 || Math.abs(py - hy) > half + 3) { await this.do((toward(hx - px, hy - py) || '.') + ':4'); continue; }
      // From where on the island is each in line, and which way does he face there?
      const spots = [], steps = [px - hx, py - hy, ...Array.from({ length: half / 2 + 1 }, (_, i) => 4 * i - half)];
      for (const sx of steps) for (const sy of steps) for (const a of foes) {
        const gx = hx + sx, gy = hy + sy, x = a.mPos[0] - gx, y = a.mPos[1] - gy, off = Math.abs(Math.abs(x) - Math.abs(y));
        if (Math.abs(sx) > half || Math.abs(sy) > half) continue;
        if (Math.abs(x) < 9 || off < 11) spots.push({ gx, gy, way: y > 0 ? 'D' : 'U', id: a.mPos.join() });
        else if (Math.abs(y) < 9) spots.push({ gx, gy, way: x > 0 ? 'R' : 'L', id: a.mPos.join() });
      }
      const cost = (o) => (tries.get(o.id) ?? 0) * 40 + Math.abs(o.gx - px) + Math.abs(o.gy - py);
      const o = spots.sort((a, b) => cost(a) - cost(b))[0];
      if (!o) { this.notes.push('none in line'); return false; }
      if (Math.abs(o.gx - px) > 5 || Math.abs(o.gy - py) > 5) { await this.do(toward(o.gx - px, o.gy - py) + ':3'); continue; }
      tries.set(o.id, (tries.get(o.id) ?? 0) + 1);
      await this.do(o.way + ':2', '.+A:54', '.:6');
    }
    this.notes.push(`${left} ${kind} left`);
    return false;
  }
  // Manhandla: a core with four claws round it. Only the Link of its colour can
  // cut a claw, and a wrong cut brings them all back. He goes for his claw from
  // outside and strikes when it is the only one near. A cut stops it for a moment.
  async claws(kind, limit = 1500) {
    const cut = new Set();
    let was, still = 0, seen = false, who;
    for (let k = 0; k < limit; k++) {
      this.s = await this.game.look();
      const all = this.s.actors.filter((a) => a.mActorId === kind), core = all.find((a) => !(a.mSpawnParam_0x90 & 15));
      if (!core) { this.notes.push(`${kind} gone after ${k} looks`); return seen; }
      seen = true;
      if (cut.size === 4) { await this.do('.:10'); continue; }
      const far = (i) => Math.hypot(this.s.players[i].mPos[0] - core.mPos[0], this.s.players[i].mPos[1] - core.mPos[1]);
      const next = [0, 1, 2, 3].filter((i) => !cut.has(i)).sort((a, b) => far(a) - far(b))[0];
      if (who === undefined || cut.has(who) || far(next) < 60 && far(who) > 100) who = next;
      const me = this.s.players[who];
      if (!me || me.mLife_0xbfc <= 0) { this.notes.push(`${'grbp'[who]} is down`); return false; }
      if (this.who !== who || this.s.players[0].field_0x120c !== 4) { if (!await this.solo(who)) return false; was = null; continue; }
      const claw = all.find((a) => (a.mSpawnParam_0x90 & 15) === who + 1);
      if (!claw) { cut.add(who); was = null; continue; }
      const n = this.s.n, [cx, cy] = claw.mPos, [px, py] = me.mPos;
      const [vx, vy] = was && n > was[2] && n < was[2] + 30 ? [(cx - was[0]) / (n - was[2]), (cy - was[1]) / (n - was[2])] : [0, 0];
      const swung = was?.[3];
      still = was && Math.hypot(vx, vy) < 0.05 ? still + 1 : 0;
      was = [cx, cy, n, swung && still < 3];
      if (swung && still === 2) {
        await this.do((py > core.mPos[1] + 10 ? 'D' : py < core.mPos[1] - 10 ? 'U' : '') + (px > core.mPos[0] ? 'R' : 'L') + ':34');
        this.s = await this.game.look();
        if (this.s.actors.some((a) => a.mActorId === 'OKTM')) { this.notes.push(`wrong claw, look ${k}`); cut.clear(); }
        else { cut.add(who); this.notes.push(`${'grbp'[who]} cut his claw, look ${k}, own ${me.mLife_0xbfc}`); }
        was = null; still = 0; continue;
      }
      const ox = cx - core.mPos[0], oy = cy - core.mPos[1], o = Math.hypot(ox, oy) || 1;
      const ax = cx + vx * 8, ay = cy + vy * 8, x = ax - px, y = ay - py, across = Math.abs(x) > Math.abs(y);
      const others = all.filter((a) => a !== claw && a !== core && !cut.has((a.mSpawnParam_0x90 & 15) - 1)).map((a) => Math.hypot(a.mPos[0] - px, a.mPos[1] - py));
      const reach = Math.max(Math.abs(x), Math.abs(y));
      const live = all.filter((a) => a === core || !cut.has((a.mSpawnParam_0x90 & 15) - 1));
      if (reach < 34 && Math.min(Math.abs(x), Math.abs(y)) < 11 && Math.min(99, ...others) > reach + 12) {
        await this.do((across ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U')) + '+B:3', '.:6'); was[3] = true; continue;
      }
      if (live.some((a) => Math.max(Math.abs(a.mPos[0] - px), Math.abs(a.mPos[1] - py)) < (a === core ? 48 : 24))) {
        const dx = px - core.mPos[0], dy = py - core.mPos[1];
        await this.do(((dy > 8 ? 'D' : dy < -8 ? 'U' : '') + (dx > 8 ? 'R' : dx < -8 ? 'L' : '') || 'D') + ':3'); continue;
      }
      const gx = ax + ox / o * 30 - px, gy = ay + oy / o * 30 - py;
      await this.do(((gy > 3 ? 'D' : gy < -3 ? 'U' : '') + (gx > 3 ? 'R' : gx < -3 ? 'L' : '') || '.') + ':3');
    }
    this.notes.push('claws left');
    return false;
  }
  // Swim about under water for the gems on the sea bed. A dive lasts five seconds
  // (B ends it; left to run out, he must rest for 1.5) and hides him from a giant bomb, which goes off `fuse`
  // frames after it lands, or `first` frames from now if it lies there already.
  async dive(first = 520, fuse = 600, limit = 3000) {
    let blast, left, under = -999, was;
    const missed = new Map();
    for (let k = 0; k < limit; k++) {
      this.s = await this.game.look();
      const me = this.me, n = this.s.n;
      if (!me || me.mLife_0xbfc <= 0) { this.notes.push(`Link is down at ${n}, blast due ${blast}, dived ${under}`); return false; }
      const bomb = this.s.actors.find((a) => a.mActorId === 'BBMB' && a.mPos[2] <= 0);
      if (bomb && !blast) blast = n + (k ? fuse : first);
      if (!bomb && blast) { this.notes.push(`blast by ${n}, due ${blast}`); blast = 0; }
      const swims = me.mState_0x1240 === 74;
      if (!swims) under = -999;
      if (swims && under < 0) { await this.do('.+B:4', '.:8'); under = n; continue; }
      if (swims && (n - under > 250 || blast && blast - n < 100 && blast - n > 50 && under + 280 < blast + 80)) { await this.do('.+B:4', '.:12', '.+B:4', '.:8'); under = n + 16; continue; }
      const [px, py] = me.mPos, id = (a) => a.mPos.map(Math.round).join(), far = (a) => Math.hypot(a.mPos[0] - px, a.mPos[1] - py) + (missed.get(id(a)) ?? 0) * 60;
      const gems = this.s.actors.filter((a) => a.mActorId === 'RUPY' && a.mLayer_0x4 === me.mLayer_0x3b4 && (missed.get(id(a)) ?? 0) < 4).sort((a, b) => far(a) - far(b));
      if (gems.length !== left) this.notes.push(`${left = gems.length} gems, look ${k}, own ${me.mLife_0xbfc}`);
      if (!left) { if (!bomb) return true; await this.do('.:4'); continue; }
      // Swimming, he drifts on: aim with where that takes him.
      const x = gems[0].mPos[0] - px, y = gems[0].mPos[1] - py, [vx, vy] = was && n > was[2] ? [(px - was[0]) / (n - was[2]), (py - was[1]) / (n - was[2])] : [0, 0];
      const ax = x - vx * 14, ay = y - vy * 14;
      was = [px, py, n];
      if (Math.abs(x) < 5 && Math.abs(y) < 5) { missed.set(id(gems[0]), (missed.get(id(gems[0])) ?? 0) + 1); await this.do('.:10'); }
      else await this.do(((ay > 3 ? 'D' : ay < -3 ? 'U' : '') + (ax > 3 ? 'R' : ax < -3 ? 'L' : '') || '.') + ':3');
    }
    return false;
  }
  // The pink Octoroks all fire at once, every 400 frames, each up, down, left or
  // right towards Link. Fight in between. Just before a volley, step to where
  // shots can come from one side only, and hold the shield that way.
  async sortie(kind, limit = 4000) {
    let left, fired = -400, up = false;
    for (let k = 0; k < limit; k++) {
      this.s = await this.game.look();
      const me = this.me;
      if (!me || me.mLife_0xbfc <= 0) { this.notes.push('Link is down'); return false; }
      const foes = this.s.actors.filter((a) => a.mActorId === kind), rocks = this.s.actors.filter((a) => a.mActorId === 'OKTM');
      if (foes.length !== left) this.notes.push(`${kind} x${left = foes.length}, look ${k}, own ${me.mLife_0xbfc}`);
      if (!left) return true;
      const [px, py] = me.mPos, since = this.s.n - fired;
      if (rocks.length && since > 200) fired = this.s.n;
      const way = (x, y) => Math.abs(x) > Math.abs(y) ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U');
      if (since > 340 && since < 440 || rocks.length && since > 200 || since < 70 || rocks.some((a) => Math.hypot(a.mPos[0] - px, a.mPos[1] - py) < 90)) {
        const from = (gx, gy) => foes.map((a) => [a.mPos[0] - gx, a.mPos[1] - gy]).filter(([x, y]) => Math.min(Math.abs(x), Math.abs(y)) < 14).map(([x, y]) => way(x, y));
        const spots = [];
        for (let dx = -40; dx <= 40; dx += 4) for (let dy = -40; dy <= 40; dy += 4) {
          const ways = from(px + dx, py + dy), sides = new Set(ways);
          spots.push({ dx, dy, face: ways[0], cost: (sides.size > 1 ? 1000 * sides.size : 0) + (sides.size ? 30 : 0) + Math.abs(dx) + Math.abs(dy) });
        }
        const o = spots.sort((a, b) => a.cost - b.cost)[0];
        if (since < 385 && since > 200 && (Math.abs(o.dx) > 4 || Math.abs(o.dy) > 4)) await this.do((o.dy > 3 ? 'D' : o.dy < -3 ? 'U' : '') + (o.dx > 3 ? 'R' : o.dx < -3 ? 'L' : '') + ':3');
        else { const f = from(px, py)[0]; if (!up && f) await this.do(f + ':1'); up = true; await this.do('.:3'); }
        continue;
      }
      up = false;
      const [x, y] = foes.map((a) => [a.mPos[0] - px, a.mPos[1] - py]).sort((m, n) => Math.hypot(...m) - Math.hypot(...n))[0];
      if (Math.max(Math.abs(x), Math.abs(y)) < 34 && Math.min(Math.abs(x), Math.abs(y)) < 18) await this.do(way(x, y) + '+B:3', '.:5');
      else if (Math.hypot(x, y) > 90) { if (!await this.walk(px + x, py + y, 1)) await this.do('.:2'); }
      else await this.do((y > 9 ? 'D' : y < -9 ? 'U' : '') + (x > 9 ? 'R' : x < -9 ? 'L' : '') + ':4');
    }
    this.notes.push(`${left} ${kind} left`);
    return false;
  }
  // Against the clock: straight from corner to corner (x,y,x,y,...) without
  // stopping, cutting only what is in the way.
  async race(...at) {
    const all = at.map(Number);
    for (let i = 0; i < all.length; i += 2) {
      for (let k = 0, stuck = 0; ; k++) {
        this.s = await this.game.look();
        const [px, py] = this.me.mPos, x = all[i] - px, y = all[i + 1] - py;
        if (Math.max(Math.abs(x), Math.abs(y)) < 5) break;
        if (k > 200 || stuck > 6) { this.notes.push(`stuck at ${[px, py].map(Math.round)} for ${all[i]},${all[i + 1]}`); return false; }
        const way = (y > 3 ? 'D' : y < -3 ? 'U' : '') + (x > 3 ? 'R' : x < -3 ? 'L' : '');
        await this.do(way + ':' + Math.max(1, Math.min(6, Math.floor(Math.max(Math.abs(x), Math.abs(y)) / 1.5))));
        this.s = await this.game.look();
        if (Math.hypot(this.me.mPos[0] - px, this.me.mPos[1] - py) > 1) { stuck = 0; continue; }
        stuck++;
        await this.do((Math.abs(x) > Math.abs(y) ? (x > 0 ? 'R' : 'L') : (y > 0 ? 'D' : 'U')) + '+B:3', '.:9');
      }
    }
    return true;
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
  // In shelter: wait until a bomb of that kind has landed and gone off.
  async blast(kind, looks = 500) {
    for (let k = 0, seen = false; k < looks; k++) {
      this.s = await this.game.look();
      const here = this.s.actors.some((a) => a.mActorId === kind);
      if (seen && !here) { await this.do('.:40'); return true; }
      seen ||= here;
      await this.do('.:4');
    }
    this.notes.push(`${kind} never went off`);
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
    let last, tries = 0, gone = 0;
    for (let k = 0; k < looks; k++) {
      this.s = await this.game.look();
      if (this.s.globals[MSG]) { await this.say(); continue; }
      const me = this.me, [px, py] = me.mPos, here = this.s.actors.filter((a) => a.mLayer_0x4 === me.mLayer_0x3b4);
      if (me.mLife_0xbfc <= 0) { this.notes.push('Link is down'); return false; }
      const foe = here.find((a) => a.mActorId === kind);
      // Off through a Moon Gate: he will be back. Wait beside it.
      if (!foe && gone++ < 300 && this.s.actors.some((a) => a.mActorId === kind)) {
        const gate = here.find((a) => a.mActorId === 'CIRC') || here.find((a) => a.mActorId === 'WARP');
        if (gate && Math.abs(Math.hypot(gate.mPos[0] - px, gate.mPos[1] - py) - 36) > 8) { await this.sync(); await this.walk(gate.mPos[0] + 36, gate.mPos[1], 2); }
        await this.do('L:1', '.:5'); continue;
      }
      if (foe) gone = 0;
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
      // Taking up posts, keep off the Links who already stand on theirs.
      const mates = this.posting ? this.s.players.filter((_, i) => i !== this.who).map((p) => cell(...p.mPos)) : [];
      const thorny = (x, y) => mates.some(([mx, my]) => Math.abs(mx - x) < 2 && Math.abs(my - y) < 3) || plants.some(([ax, ay]) => Math.hypot(m.x + x * CELL + 4 - ax, m.y + y * CELL + 4 - ay) < 22);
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
