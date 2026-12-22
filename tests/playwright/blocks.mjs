// Which coloured blocks to push, in order, so that Link can stand at every goal
// (a chest's is 16 below it). Asks a paused game (live.mjs); prints `push:` commands for it.
//   node blocks.mjs PORT 1768,1996 2000,2220
const [port, ...spots] = process.argv.slice(2);
const out = await (await fetch(`http://127.0.0.1:${port}`, { method: 'POST', body: 'together all map8' })).text();
const lines = out.split('\n'), [X, Y] = /map8 (-?\d+),(-?\d+)/.exec(out).slice(1).map(Number);
const rows = lines.slice(1, 65).map((l) => l.slice(l.indexOf(' ') + 1)), W = 32;
const wall = (c, r) => c < 0 || r < 0 || c >= W || r >= W || [0, 1].some((i) => [0, 1].some((j) => (rows[r * 2 + j]?.[c * 2 + i] ?? '#') === '#'));
const D = { '>': 1, '<': -1, v: W, '^': -W };
const cell = (x, y) => Math.floor((y - Y) / 16) * W + Math.floor((x - X) / 16);
const blocks = [...out.matchAll(/(\d+),(\d+)([.grbp])([><v^])/g)].map((m) => ({ at: cell(+m[1], +m[2]), who: m[3], dir: D[m[4]], name: m[0] }));
const solid = new Uint8Array(W * W); for (let i = 0; i < W * W; i++) solid[i] = wall(i % W, Math.floor(i / W));
for (const m of out.matchAll(/(?:TKRA|SWTH|PNPC)((?: \d+,\d+)+)/g)) for (const p of m[1].trim().split(' ')) solid[cell(...p.split(',').map(Number))] = 1;
const goals = spots.map((g) => cell(...g.split(',').map(Number)));
const me = /@(\d+),(\d+)/.exec(out); const start = cell(+me[1], +me[2]);
const flood = (from, occ) => { const s = new Uint8Array(W * W), q = [from]; s[from] = 1; while (q.length) { const i = q.pop(); for (const d of [1, -1, W, -W]) { const j = i + d; if (!s[j] && !solid[j] && !occ.has(j)) { s[j] = 1; q.push(j); } } } return s; };
// best-first on goals reached, then pushes
let best = null; const seen = new Set(), open = [{ mask: 0, moves: [], got: 0 }];
const pop = (x) => { let n = 0; while (x) { n += x & 1; x >>= 1; } return n; };
for (let n = 0; open.length && n < 300000; n++) {
  open.sort((a, b) => a.score - b.score); const s = open.shift();
  const occ = new Set(blocks.map((b, i) => b.at + (s.mask >> i & 1 ? b.dir : 0)));
  const f = flood(start, occ); let got = 0; goals.forEach((g, i) => { if (f[g]) got |= 1 << i; });
  s.got |= got;
  if (!best || pop(s.got) > pop(best.got) || (pop(s.got) === pop(best.got) && s.moves.length < best.moves.length)) { best = s; if (pop(s.got) === goals.length) break; }
  blocks.forEach((b, i) => {
    if (s.mask >> i & 1) return; const to = b.at + b.dir, from = b.at - b.dir;
    if (solid[to] || occ.has(to) || !f[from]) return;
    const mask = s.mask | 1 << i; if (seen.has(mask)) return; seen.add(mask);
    open.push({ mask, moves: [...s.moves, i], got: s.got, score: s.moves.length + 1 - 6 * pop(s.got) });
  });
  if (open.length > 5000) open.length = 5000;
}
goals.forEach((_, i) => { if (!(best.got >> i & 1)) console.log('cannot reach', spots[i]); });
console.log(best.moves.map((i) => 'push:' + /\d+,\d+/.exec(blocks[i].name)[0]).join(' '));
