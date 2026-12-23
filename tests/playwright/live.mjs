// A paused game that takes commands, for working out a route (see README.md):
//   node live.mjs PORT BASEURL '{"stage":"0-1"}' ROUTEFILE
//   curl --data-raw '@1264,2204 hunt shot' 127.0.0.1:PORT
// Never recorded: shot map map8 where:KIND all reload quit, poke:X,Y (puts the Links there),
// and save:NAME load:NAME (go back to a kept moment).
// SHOW=1 opens a window to watch. Runs ROUTEFILE, then appends every command that works to it.
import { chromium } from '@playwright/test';
import { Game } from './game.mjs';
import { Bot } from './bot.mjs';
import http from 'node:http';
import fs from 'node:fs';
const [port, base, opts, route] = [Number(process.argv[2]), process.argv[3], JSON.parse(process.argv[4]), process.argv[5]];
const b = await chromium.launch({ channel: 'chrome', headless: !process.env.SHOW, args: ['--enable-unsafe-webgpu', '--mute-audio'] });
const page = await (await b.newContext({ viewport: { width: 800, height: 600 }, baseURL: base })).newPage();
// The bot has the pad to itself: real keys and controllers do nothing in the window.
await page.addInitScript(() => {
  window.blocked = {};
  const real = navigator.getGamepads.bind(navigator);
  navigator.getGamepads = () => { for (const p of real()) if (p) blocked[p.id] = 1; return []; };
  for (const t of ['keydown', 'keyup']) window.addEventListener(t, (e) => {
    if (window.botKeys) return;
    blocked[e.code] = (blocked[e.code] || 0) + 1; e.stopImmediatePropagation(); e.preventDefault();
  }, true);
});
for (const t of ['down', 'up']) {
  const press = page.keyboard[t].bind(page.keyboard);
  page.keyboard[t] = async (k) => { await page.evaluate(() => { window.botKeys = true; }); await press(k); await page.evaluate(() => { window.botKeys = false; }); };
}
const g = new Game(page), bot = new Bot(g);
await g.start(opts);
const words = (t) => t.split(/\s+/).filter(Boolean);
if (fs.existsSync(route)) {
  // A command that fails stops the replay there; the route keeps what came before it.
  const all = words(fs.readFileSync(route, 'utf8'));
  let i = 0;
  while (i < all.length && await bot.run(all[i]) !== false) i++;
  if (i < all.length) {
    console.log(`STOPPED at word ${i} of ${all.length}, ${all[i]}: ${bot.notes.splice(0).join('; ')}`);
    fs.copyFileSync(route, route + '.bak');
    fs.writeFileSync(route, all.slice(0, i).join(' ') + ' ');
  }
}
else { await bot.do('.:60'); await bot.align(); }
const SKIP = /LEAF|SWEV|TINB|GFBS|TBGN|SWDL|RANK|GBAO|LFGN|TINK|BGMN|SEV2|VWMD/;
const saves = {};
let before = new Set(), stage = '';
// A coloured block: whose it is (g r b p) and the one way it slides.
const block = (a) => a.mActorId === 'BCK2' ? '.grbp'[(a.mSpawnParam_0x90 >> 2) & 7] + '><v^'[a.mSpawnParam_0x90 & 3] : '';
const list = (s, layer) => s.actors.filter((a) => !SKIP.test(a.mActorId) && a.mLayer_0x4 === layer).map((a) => `${a.mActorId}@${a.mPos.slice(0, 2).map(Math.round)}${block(a)}`);
const group = (l) => Object.entries(Object.groupBy(l, (x) => x.slice(0, 4))).map(([k, v]) => k + (v.length > 6 && k !== 'BCK2' ? ' x' + v.length : ' ' + v.map((x) => x.slice(5)).join(' '))).join('; ');
const report = (all) => {
  const s = bot.s, G = s.globals, P = s.players?.[bot.who ?? 0];
  if (!P) return `n${s.n} mode ${G['gGameRoot_8053AAF8->field_0x4c']} (no players)`;
  const st = `${G['getGameView_802D6A9C()->mStage_0x4']}-${G['getGameView_802D6A9C()->mLevel_0x8']}/${P.mLayer_0x3b4}`;
  if (st !== stage) { before = new Set(); stage = st; }
  const now = new Set(list(s, P.mLayer_0x3b4)), plus = [...now].filter((x) => all || !before.has(x)), gone = [...before].filter((x) => !now.has(x));
  before = now;
  const links = s.players.map((p, i) => 'grbp'[i] + p.mPos.slice(0, 2).map(Math.round) + (p.mLeader_0xd60 < 0 ? '*' : '')).join(' ');
  return `n${s.n} m${G['gGameRoot_8053AAF8->field_0x4c']} ${st} @${P.mPos.slice(0, 2).map(Math.round)} hp${P.mLife_0xbfc} st${P.mState_0x1240} msg${G['lbl_8053AD78->mWindows[0]->field_0x24']}\n${links}\n+ ${group(plus)}\n- ${group(gone)}`;
};
// Waiting for the next state dump moves the game's clock too, so a route has to say so,
// or it runs early when played straight through.
const settle = () => { if (bot.pending) fs.appendFileSync(route, 'settle '); return bot.sync(); };
http.createServer(async (q, res) => {
  let t = '', out = [], all = false, failed = false;
  for await (const c of q) t += c;
  try {
    for (const w of words(t)) {
      if (failed && !/^(map|shot|all)/.test(w)) continue;
      if (w === 'quit') { res.end('bye\n'); await b.close(); process.exit(0); }
      else if (w === 'reload') { const { Bot: B } = await import('./bot.mjs?' + Date.now()); Object.setPrototypeOf(bot, B.prototype); }
      else if (w === 'all') all = true;
      else if (w.startsWith('poke:')) {  // scouting only, never recorded: put the Links elsewhere on this layer
        await settle();
        const [x, y] = w.slice(5).split(',').map(Number);
        out.push('poked ' + await page.evaluate(([from, x, y]) => {
          const f = new Float32Array(Module.HEAPU8.buffer); let n = 0;
          for (let i = 0; i < f.length - 2; i++) if (from.some(([a, b]) => Math.abs(f[i] - a) < .02 && Math.abs(f[i + 1] - b) < .02)) { f[i] = x; f[i + 1] = y; n++; }
          return n;
        }, [bot.s.players.map((p) => p.mPos), x, y]));
      }
      // Scouting: keep the paused game's memory under a name, and go back to it, route and all.
      else if (w.startsWith('save:')) {
        await settle();
        await page.evaluate((k) => { (window.saves ||= {})[k] = null; saves[k] = Module.HEAPU8.slice(); saves[k].gpu = { ...WebGPU.Internals.jsObjects }; }, w.slice(5));
        saves[w.slice(5)] = { pending: bot.pending, who: bot.who, route: fs.readFileSync(route, 'utf8') };
      } else if (w.startsWith('load:')) {
        const { route: r, ...at } = saves[w.slice(5)];
        await page.evaluate((k) => {
          Module.HEAPU8.set(saves[k]); Module.HEAPU8.fill(0, saves[k].length);
          Object.assign(WebGPU.Internals.jsObjects, saves[k].gpu);  // graphics handles let go of since
          play.target = Module._fsa_harness_reads();
          play.state = new TextDecoder().decode(HEAPU8.slice(Module._fsa_harness_look(), HEAPU8.indexOf(0, Module._fsa_harness_look())));
        }, w.slice(5));
        Object.assign(bot, at, { life: undefined, seen: new Map(), until: [] }); fs.writeFileSync(route, r); await bot.sync();
      }
      else if (w === 'blocked') out.push('blocked ' + await page.evaluate(() => JSON.stringify(window.blocked)));
      else if (w.startsWith('where:')) { await settle(); out.push(w.slice(6) + ' ' + bot.s.actors.filter((a) => a.mActorId === w.slice(6)).map((a) => a.mPos.map(Math.round) + '/' + a.mLayer_0x4 + ' hp' + a.mLife + ' p' + a.mSpawnParam_0x90).join('  ')); }
      else if (w === 'shot') { await settle(); await page.screenshot({ path: `${route}.png` }); }
      else if (w === 'map8') {
        await settle(); const m = await bot.map(bot.me.mLayer_0x3b4), [px, py] = bot.me.mPos;
        out.push(`map8 ${m.x},${m.y}`, ...m.rows.map((r, y) => String(m.y + y * 8) + ' ' + [...r].map((c, x) => Math.floor((px - m.x) / 8) === x && Math.floor((py - m.y) / 8) === y ? '@' : c).join('')));
      } else if (w === 'map') {
        await settle(); const m = await bot.map(bot.me.mLayer_0x3b4), [px, py] = bot.me.mPos;
        out.push(`map ${m.x},${m.y} /16`, ...m.rows.filter((_, y) => y % 2 === 0).map((r, y) => [...r].filter((_, x) => x % 2 === 0).map((c, x) => Math.floor((px - m.x) / 16) === x && Math.floor((py - m.y) / 16) === y ? '@' : c).join('')));
      } else {
        // A word that failed still pressed buttons and took time: the route keeps it as `word?`.
        failed = await bot.run(w) === false; if (failed) out.push('FAILED ' + w);
        fs.appendFileSync(route, w + (failed ? '? ' : ' '));
      }
    }
    await settle();
  } catch (e) { out.push('ERR ' + e.message.slice(0, 300)); }
  res.end([...out, ...bot.notes.splice(0), report(all), ...g.errors.slice(-2)].join('\n') + '\n');
}).listen(port, '127.0.0.1', () => console.log('READY'));
