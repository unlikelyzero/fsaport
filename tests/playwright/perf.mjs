// What is slow in the game (docs/OBSERVABILITY.md): make perf [T="0-1 3-0"]
// Opens each stage, plays the same moves in it as fast as the computer can, and prints how
// long the frames took and which functions took the time. The same moves every run, so two
// builds can be compared: the last run's times are shown beside the new ones.
// PLAYERS=4: that many gamepads, each steering its own Link another way (docs/MULTIPLAYER.md).
// The stage "rooms" is 1-2 with all of them in the cave, where each has a screen of their own.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Game } from './game.mjs';

const STAGES = [0, 1, 2, 3, 4, 5, 6].flatMap((s) => [`${s}-0`, `${s}-1`, `${s}-3`]).concat('7-0', '7-2', '7-3');
const MOVES = ['R:60', 'U:60', '.+B:10', 'L:60', 'D:60', '.+B:10', 'UR:60', '.+A:10', 'DL:60', 'UL:60', '.+B:10', 'DR:60', '.:60'];
const LATE = 1000 / 60;                          // ms of work: more, and the frame is late at normal speed
const port = Number(process.env.FSA_PORT || 8870), dir = process.env.FSA_DIR || 'build/web', every = 10;
const players = +process.env.PLAYERS || 0;
const stages = process.argv.slice(2).length ? process.argv.slice(2) : players > 1 ? [...STAGES, 'rooms'] : STAGES;
const at = (list, part) => list.length ? list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * part))] : 0;

// One move for each player, through the page's own gamepad code.
const STANDARD = { A: 0, B: 1, X: 2, Y: 3, L: 6, R: 7, START: 9 };
async function together(page, game, moves) {
  await page.evaluate((all) => {
    all.forEach(({ x, y, down }, i) => {
      gamepads[i].axes = [x, -y, 0, 0];
      gamepads[i].buttons = Array.from({ length: 17 }, (_, b) => ({ pressed: down.includes(b), value: +down.includes(b) }));
    });
    fsaCoop.poll();
  }, moves.map((m) => {
    const [way, ...buttons] = m.split(':')[0].split('+');
    return { x: way.includes('R') - way.includes('L'), y: way.includes('U') - way.includes('D'), down: buttons.map((b) => STANDARD[b]) };
  }));
  await game.move('.:' + moves[0].split(':')[1]);
}
// Everyone to one spot, then on up through the door there.
async function enter(page, game, x, y) {
  for (let i = 0; i < 400; i++) {
    const s = await game.look();
    if (!s.players || s.players.every((p) => p.mLayer_0x3b4 >= 8)) return;
    await together(page, game, s.players.slice(0, players).map((p) => {
      if (p.mLayer_0x3b4 >= 8) return '.:6';
      const dx = x - p.mPos[0], dy = y - p.mPos[1];
      return ((Math.abs(dx) > 4 && dy < -40 || Math.abs(dx) <= 4 ? 'U' : '') + (Math.abs(dx) > 4 ? (dx > 0 ? 'R' : 'L') : '') || 'D') + ':6';
    }));
  }
  console.log('rooms: not everyone got in');
}

// --otel for the header that allows Chrome's profiler; with Grafana up it also records the run.
const server = spawn('python3', ['tools/serve.py', '--otel', '--port', port, '--dir', dir, '--iso', process.env.FSA_ISO], { cwd: '../..', stdio: 'ignore' });
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--mute-audio'] });
const result = {}, stacks = { play: new Map(), late: new Map() };
let frames = 0, lateFrames = 0;
try {
  for (let i = 0; !await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false); i++) {
    if (i > 50) throw new Error('no server on port ' + port);
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const stage of stages) {
    const page = await browser.newPage({ baseURL: `http://127.0.0.1:${port}`, viewport: { width: 800, height: 600 } });
    await page.addInitScript((sampleInterval) => {
      // From the start of the page: beginning costs several ms, which must not fall in a frame.
      window.perf = { frames: [], profiler: new Profiler({ sampleInterval, maxBufferSize: 60_000 }) };
      const wait = setInterval(() => {
        if (!window.Module?.fsaFrame) return;
        clearInterval(wait);
        const frame = Module.fsaFrame;
        Module.fsaFrame = (game, begin, end, draws, stage, ...rest) => {
          if (stage >= 0 || perf.frames.length) perf.frames.push([performance.now(), game, begin, end, draws]);
          return frame(game, begin, end, draws, stage, ...rest);
        };
      }, 5);
    }, every);
    if (players > 1) await page.addInitScript((n) => {
      window.gamepads = Array.from({ length: n }, (_, index) => ({ id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index, connected: true, mapping: 'standard',
        axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) }));
      navigator.getGamepads = () => gamepads;
    }, players);
    const game = new Game(page);
    await game.start({ stage: stage === 'rooms' ? '1-2' : stage, hearts: true, players });
    await page.evaluate(() => { play.target = 0; });
    await game.move('.:120');                    // arriving
    if (players > 1) {
      for (let p = 0; p < players; p++) for (const b of ['+START', '']) await together(page, game, Array.from({ length: players }, (_, i) => (i === p ? '.' + b : '.') + ':4'));
      const state = await page.evaluate(() => ({ in: Module._fsa_coop_state() & 15, slots: fsaCoop.state().slots }));
      if (state.in !== 2 ** players - 1 || state.slots.slice(0, players).some((s) => !s)) console.log(`${stage}: not everyone plays: ${JSON.stringify(state)}`);
      const rest = Array(players - 1).fill('.');         // player 1 reads what the stage opens with
      for (let i = 0; i < 12; i++) for (const m of ['.+A:4', '.:56']) await together(page, game, [m, ...rest]);
      if (stage === 'rooms') { await enter(page, game, 1216, 3496); await game.move('.:200'); }
    }
    const from = await page.evaluate(() => performance.now()), start = players > 1 && await game.look();
    const went = Array(players).fill(0);
    for (const [i, m] of MOVES.entries()) {
      if (players < 2) { await game.move(m); continue; }
      const reads = ':' + m.split(':')[1];
      await together(page, game, Array.from({ length: players }, (_, p) => MOVES[(i + 3 * p) % MOVES.length].split(':')[0] + reads));
      const now = (await game.look()).players;
      now?.slice(0, players).forEach((q, p) => { went[p] = Math.max(went[p], Math.hypot(q.mPos[0] - start.players[p].mPos[0], q.mPos[1] - start.players[p].mPos[1])); });
    }
    if (process.env.LOG && players > 1) console.log(`${stage}: how far each went: ${went.map(Math.round)}`);
    const { list, trace } = await page.evaluate(async () => ({ list: perf.frames, trace: await perf.profiler.stop() }));
    await page.close();
    if (!list.length) { console.log(`${stage}: no frames in the stage`); continue; }
    const work = (f) => f[1] + f[2] + f[3], played = list.filter((f) => f[0] >= from);
    const late = list.filter((f) => work(f) > LATE);
    result[stage] = { frames: played.length, typical: at(played.map(work), .5), slow: at(played.map(work), .95), worst: at(played.map(work), 1),
      game: at(played.map((f) => f[1]), .5), end: at(played.map((f) => f[3]), .5), draws: at(played.map((f) => f[4]), .5),
      late: late.length, longest: at(list.map(work), 1) };
    frames += played.length; lateFrames += late.length;
    for (const { timestamp: t, stackId } of trace.samples) {
      if (stackId === undefined) continue;
      const names = [];
      for (let s = trace.stacks[stackId]; s; s = trace.stacks[s.parentId]) names.push(trace.frames[s.frameId].name || '(anonymous)');
      const key = names.join('\n');
      const into = late.some((f) => t <= f[0] && t >= f[0] - work(f)) ? stacks.late : t >= from ? stacks.play : null;
      into?.set(key, (into.get(key) || 0) + 1);
    }
    if (process.env.LOG) {
      console.log(`${stage}: late frames, by their place in the stage:`);
      for (const f of late) {
        const seen = trace.samples.filter((s) => s.stackId !== undefined && s.timestamp <= f[0] && s.timestamp >= f[0] - work(f)).map((s) => {
          const names = [];
          for (let k = trace.stacks[s.stackId]; k && names.length < 7; k = trace.stacks[k.parentId]) names.push((trace.frames[k.frameId].name || '(anonymous)').split('(')[0]);
          return names.join(' < ');
        });
        console.log(`  #${list.indexOf(f)}: game ${f[1].toFixed(1)}, begin ${f[2].toFixed(1)}, end ${f[3].toFixed(1)} ms\n    ${seen.join('\n    ')}`);
      }
      const gaps = list.slice(1).map((f, i) => [f[0] - list[i][0], i + 1]).sort((a, b) => b[0] - a[0]).slice(0, 4);
      console.log('  longest gaps: ' + gaps.map(([ms, i]) => `${ms.toFixed(0)} ms before #${i}`).join(', '));
    }
    if (game.errors.length) console.log(`${stage}: ${game.errors[0].slice(0, 200)}`);
  }
} finally { await browser.close(); server.kill(); }

const folder = '../../build/perf/';
mkdirSync(folder, { recursive: true });
let before = {};
try { before = JSON.parse(readFileSync(folder + 'last.json')).result; } catch { /* the first run */ }
console.log('\nms of work a frame (16.7 is all there is at normal speed)\nstage  frames  typical (last run)  1 in 20    worst   draws   late: arriving and playing, longest');
for (const [stage, r] of Object.entries(result)) {
  console.log(`${stage.padEnd(6)} ${String(r.frames).padStart(5)} ${r.typical.toFixed(2).padStart(8)} ${(before[stage] ? `(${before[stage].typical.toFixed(2)})` : '').padEnd(10)} ${r.slow.toFixed(2).padStart(8)} ${r.worst.toFixed(1).padStart(8)} ${String(r.draws).padStart(7)} ${String(r.late).padStart(6)}, ${r.longest.toFixed(0)} ms`);
}
function top(title, seen, over) {
  const self = new Map(), total = new Map(), add = (m, k, n) => m.set(k, (m.get(k) || 0) + n);
  let all = 0;
  for (const [key, n] of seen) {
    const names = key.split('\n');
    all += n; add(self, names[0], n);
    for (const name of new Set(names)) add(total, name, n);
  }
  if (!all || !over) return;
  const rows = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, n]) => `${(100 * n / all).toFixed(1).padStart(6)}% ${(n * every / over).toFixed(2).padStart(6)} ms  ${k.slice(0, 120)}`).join('\n');
  console.log(`\n== ${title}: ${all} samples in ${over} frames; ms a frame\n-- the function itself\n${rows(self)}\n-- with what it calls\n${rows(total)}`);
}
top('playing', stacks.play, frames);
top('late frames', stacks.late, lateFrames);
const saved = JSON.stringify({ dir, result, stacks: Object.fromEntries(Object.entries(stacks).map(([k, m]) => [k, [...m]])) });
writeFileSync(folder + 'last.json', saved);
writeFileSync(`${folder}${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}.json`, saved);
