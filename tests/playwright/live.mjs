// A paused game that takes commands, for working out a route (see README.md):
//   node live.mjs PORT BASEURL '{"stage":"0-1"}' ROUTEFILE
//   curl --data-raw '@1264,2204 hunt shot' 127.0.0.1:PORT
// Replays ROUTEFILE, then appends every move it makes to it.
import { chromium } from '@playwright/test';
import { Game } from './game.mjs';
import { Bot } from './bot.mjs';
import http from 'node:http';
import fs from 'node:fs';
const [port, base, opts, route] = [Number(process.argv[2]), process.argv[3], JSON.parse(process.argv[4]), process.argv[5]];
const b = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--mute-audio'] });
const page = await (await b.newContext({ viewport: { width: 800, height: 600 }, baseURL: base })).newPage();
const g = new Game(page), bot = new Bot(g);
await g.start(opts);
const words = (t) => t.split(/\s+/).filter(Boolean);
if (fs.existsSync(route)) for (const m of words(fs.readFileSync(route, 'utf8'))) await g.move(m);
await bot.align();
const SKIP = /LEAF|SWEV|TINB|GFBS|TBGN|SWDL|RANK|GBAO|LFGN|TINK|BGMN|SEV2|VWMD/;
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
let saved = 0;
http.createServer(async (q, res) => {
  let t = '', out = [], all = false, failed = false;
  for await (const c of q) t += c;
  try {
    for (const w of words(t)) {
      if (failed && !/^(map|shot|all)/.test(w)) continue;
      if (w[0] === '@') failed = !await bot.walk(...w.slice(1).split(',').map(Number));
      else if (w.startsWith('push:')) failed = !await bot.push(...w.slice(5).split(',').map(Number));
      else if (w.startsWith('solo:')) await bot.solo('grbp'.indexOf(w[5]));
      else if (w === 'together') await bot.together();
      else if (w.startsWith('hunt')) await bot.hunt(Number(w.split(':')[1] || 8));
      else if (w.startsWith('burn')) await bot.fight(Number(w.split(':')[1] || 70), Number(w.split(':')[2] || 6), true);
      else if (w.startsWith('fight')) await bot.fight(Number(w.split(':')[1] || 70));
      else if (w === 'quit') { res.end('bye\n'); await b.close(); process.exit(0); }
      else if (w === 'say') await bot.say();
      else if (w === 'reload') { const { Bot: B } = await import('./bot.mjs?' + Date.now()); Object.setPrototypeOf(bot, B.prototype); }
      else if (w.startsWith('collect')) await bot.collect(Number(w.split(':')[1] || 160));
      else if (w === 'all') all = true;
      else if (w.startsWith('where:')) { await bot.sync(); out.push(w.slice(6) + ' ' + bot.s.actors.filter((a) => a.mActorId === w.slice(6)).map((a) => a.mPos.map(Math.round) + '/' + a.mLayer_0x4 + ' hp' + a.mLife + ' p' + a.mSpawnParam_0x90).join('  ')); }
      else if (w === 'shot') { await bot.sync(); await page.screenshot({ path: `${route}.png` }); }
      else if (w === 'map8') {
        await bot.sync(); const m = await bot.map(bot.me.mLayer_0x3b4), [px, py] = bot.me.mPos;
        out.push(`map8 ${m.x},${m.y}`, ...m.rows.map((r, y) => String(m.y + y * 8) + ' ' + [...r].map((c, x) => Math.floor((px - m.x) / 8) === x && Math.floor((py - m.y) / 8) === y ? '@' : c).join('')));
      } else if (w === 'map') {
        await bot.sync(); const m = await bot.map(bot.me.mLayer_0x3b4), [px, py] = bot.me.mPos;
        out.push(`map ${m.x},${m.y} /16`, ...m.rows.filter((_, y) => y % 2 === 0).map((r, y) => [...r].filter((_, x) => x % 2 === 0).map((c, x) => Math.floor((px - m.x) / 16) === x && Math.floor((py - m.y) / 16) === y ? '@' : c).join('')));
      } else await bot.do(w);
    }
    await bot.sync();
  } catch (e) { out.push('ERR ' + e.message.slice(0, 300)); }
  fs.appendFileSync(route, bot.log.slice(saved).map((m) => m + ' ').join('')); saved = bot.log.length;
  res.end([...out, ...bot.notes.splice(0), report(all), ...g.errors.slice(-2)].join('\n') + '\n');
}).listen(port, '127.0.0.1', () => console.log('READY'));
