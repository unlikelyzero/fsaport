// The page's telemetry (docs/OBSERVABILITY.md): only from serve.py --otel, and what it
// sends. Needs a build with `make telemetry`, but no disc: the game's part is
// played here, except in two tests, which are skipped without one.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

let server, base, port, sent;
test.beforeAll(async ({ baseURL }) => {
  port = Number(new URL(baseURL).port) + 2;
  base = `http://127.0.0.1:${port}/`;
  server = spawn('python3', ['tools/serve.py', '--otel', '--port', port, '--dir', process.env.FSA_DIR || 'build/web',

    '--iso', process.env.FSA_ISO || '', '--phones', '--phones-bind', '127.0.0.1', '--phones-port', port + 50], { cwd: '../..', stdio: 'ignore' });
  await expect.poll(() => fetch(base).then((r) => r.ok, () => false)).toBe(true);
});
test.afterAll(() => server.kill());

// A collector that only this test sees: nothing reaches a real one. Not context.route(),
// which misses what a page sends as it closes. Each test has its own path, so that such
// late words do not count for the next.
const collector = createServer(async (q, r) => {
  const [, test, , what] = q.url.split('/');
  let body = '';
  for await (const part of q) body += part;
  if (q.method === 'POST' && +test === tests) sent[what].push(JSON.parse(body));
  r.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }).end('{}');
});
let tests = 0;
test.beforeAll(() => new Promise((done) => collector.listen(0, '127.0.0.1', done)));
test.afterAll(() => { collector.closeAllConnections(); collector.close(); });
test.beforeEach(async ({ context }, { title }) => {
  sent = { metrics: [], traces: [], logs: [] };
  tests++;
  if (title.includes('arrives in Grafana')) return;
  await context.addInitScript((to) => {
    const { fetch } = window;
    window.fetch = (url, how) => fetch(typeof url === 'string' ? url.replace('http://127.0.0.1:4318', to) : url, how);
  }, `http://127.0.0.1:${collector.address().port}/${tests}`);
});
const attrs = (list) => Object.fromEntries(list.map((a) => [a.key, Object.values(a.value)[0]]));
const spans = () => sent.traces.flatMap((t) => t.resourceSpans).flatMap((r) => r.scopeSpans).flatMap((s) => s.spans);
const points = (name) => (sent.metrics.at(-1)?.resourceMetrics[0].scopeMetrics[0].metrics.find((m) => m.name === name) || {});
const values = (name) => { const m = points(name); return (m.histogram || m.sum || m.gauge)?.dataPoints || []; };
async function open(page) {
  await page.goto(base);
  await page.waitForFunction(() => window.Module?.fsaBuild && window.fsaOtel);
}
const flush = (page) => page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

test('only a server started with --otel puts it in the page', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => [typeof window.fsaOtel, typeof Module.fsaFrame])).toEqual(['undefined', 'undefined']);
  await open(page);
});

test('frames and disc reads become histograms by stage, slow ones spans, errors logs', async ({ page }) => {
  await open(page);
  await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const disc = { read: async (offset, length) => { await wait(offset); return new Uint8Array(length); } };
    fsaOtel.disc(disc);
    await disc.read(0, 10); await disc.read(150, 20);
    Module.fsaFrame(3, .2, 1, 700, -1, 0, 1);
    await wait(80);                                    // one slow frame
    Module.fsaFrame(60, .2, 1, 800, 2, 1, 3);
    setTimeout(() => { throw new TypeError('boom'); });
    await wait(50);
  });
  await flush(page);
  await expect.poll(() => [sent.metrics.length > 0, spans().length, problems().length]).toEqual([true, 4, 1]);

  expect(attrs(sent.metrics[0].resourceMetrics[0].resource.attributes)).toMatchObject({ 'service.name': 'fsaport', 'service.version': expect.stringMatching(/^[0-9a-f]{32}$/) });
  const game = values('fsa.frame.game.duration').map((p) => [attrs(p.attributes)['fsa.stage'], p.count, p.sum]);
  expect(game).toEqual([['menu', 1, expect.closeTo(.003, 6)], ['2-1', 1, expect.closeTo(.06, 6)]]);
  expect(values('fsa.disc.read.duration')[0].count).toBe(2);

  const of = (name) => spans().find((s) => s.name === name);
  expect(spans().map((s) => s.name).sort()).toEqual(['disc.read', 'frame.slow', 'startup', 'startup.wasm']);
  expect(of('startup.wasm')).toMatchObject({ traceId: of('startup').traceId, parentSpanId: of('startup').spanId });
  expect(attrs(of('frame.slow').attributes)).toMatchObject({ 'fsa.stage': '2-1', 'fsa.draws': 800 });
  expect(problems()[0]).toMatchObject({ 'exception.type': 'TypeError', 'exception.message': 'boom', 'exception.stacktrace': expect.stringContaining('at ') });
});

// Two frames with 150 ms of a function that can be named between them.
async function slowFrame(page) {
  // A file of the page's own: Chrome's profiler leaves out what Playwright puts in or calls.
  await page.route('**/slow.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `
    function countsToMany(until) { let n = 0; while (performance.now() < until) n++; return n; }
    Module.fsaFrame(1, 1, 1, 1, 0, 1, 1);
    setTimeout(() => {                                 // the profiler has begun
      Module.fsaFrame(1, 1, 1, 1, 0, 1, 1);
      countsToMany(performance.now() + 150);
      Module.fsaFrame(1, 1, 1, 1, 0, 1, 1);
      window.slowDone = true;
    }, 1000);` }));
  await page.addScriptTag({ url: '/slow.js' });
  await page.waitForFunction(() => window.slowDone);
}

test('a slow frame says which functions ran in it', async ({ page }) => {
  const flames = [];
  await page.route('http://127.0.0.1:4040/**', (r) => { flames.push(r.request().postData()); r.fulfill({ body: '' }); });
  await open(page);
  await slowFrame(page);
  await page.evaluate(() => {                          // hidden: collected at once, not after 10 s
    Object.defineProperty(document, 'hidden', { value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const named = () => spans().filter((s) => s.name === 'frame.slow').map((s) => attrs(s.attributes)['fsa.functions'] || '');
  await expect.poll(() => named().join()).toMatch(/\d+% countsToMany/);
  await expect.poll(() => flames.join()).toMatch(/countsToMany \d+\n/);
  // Nothing of it, and no permission for it, in a page that is not recorded.
  await page.goto('/');
  expect(await page.evaluate(() => { try { new Profiler({ sampleInterval: 10, maxBufferSize: 10 }); return 'runs'; } catch { return 'refused'; } })).toBe('refused');
});

const logs = () => sent.logs.flatMap((l) => l.resourceLogs).flatMap((r) => r.scopeLogs).flatMap((s) => s.logRecords)
  .map((l) => ({ name: l.eventName, text: l.body.stringValue, level: l.severityText, ...attrs(l.attributes) }));
const problems = () => logs().filter((l) => l.level !== 'INFO'), activity = () => logs().filter((l) => l.level === 'INFO').map((l) => [l.name, l.text]);

test('the game\'s own errors are sent, without its data, and the rest of the log is not', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    for (const line of ['[aurora info] gx: all is well', '[disc] reading My Disc.iso on demand', '[page error] boom',
      '[aurora error] aurora::card: Failed to open file: gc4sword',       // only says that there is no save yet
      '[aurora error] card: Failed to create file: save.gci',
      '[aurora error] gx:   hex dump (pos 3-9): 61 02 00[10] 03 ff 7a',
      '[aurora error] gx:   hex dump around draw cmd (pos 13-19): 61 02 00[10] 03 ff 7a',
      '[aurora fatal] gpu: Failed to create device: Error', 'PANIC a.cpp:12: no heap']) fsaLog(line);
  });
  await flush(page);
  await expect.poll(() => problems().length).toBe(5);
  expect(problems().every((l) => l.name === 'game.error' && l.level === 'ERROR' && l['fsa.stage'] === 'menu')).toBe(true);
  const text = problems().map((l) => l.text);
  expect(text[0]).toBe('[aurora error] card: Failed to create file: save.gci');
  expect(text[1]).toMatch(/hex dump \(pos 3-9\): \[7 bytes #[0-9a-f]{8}\]$/);
  expect(text[2].split(': ').pop()).toBe(text[1].split(': ').pop());   // the same bytes, the same fingerprint
  expect(await page.locator('#log').textContent()).toContain('61 02 00[10] 03 ff 7a');
  // Playwright drives this browser, so the dashboard can leave its games out.
  expect(attrs(sent.logs[0].resourceLogs[0].resource.attributes)).toMatchObject({ 'deployment.environment.name': 'test' });
  await page.evaluate(() => { for (let i = 0; i < 200; i++) fsaLog('[aurora error] number ' + i); });
  await flush(page);
  await expect.poll(() => problems().length).toBeGreaterThan(5);
  expect(problems().length).toBeLessThanOrEqual(60);       // 30 a minute, and a minute may turn
});

test('a phone that fails or drops out is reported, without its code or its id', async ({ page, browser }) => {
  await open(page);
  await page.locator('#phones').click();
  const { hash } = new URL(await page.locator('#phonespanel a').textContent());
  const phone = await (await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true })).newPage();
  await phone.goto(`http://127.0.0.1:${port + 50}/${hash}`);
  await expect(phone.locator('#say')).toHaveText('Waiting for the game…');
  const id = await phone.evaluate(() => {
    setTimeout(() => { throw new Error(`cannot reach /join?${location.hash.slice(1)}.${me}`); });
    return me;
  });
  await expect(page.locator('#phones')).toHaveText('Phones 1');
  await phone.waitForTimeout(300);
  await phone.reload();
  await expect(phone.locator('#say')).toHaveText('Waiting for the game…');
  await phone.waitForTimeout(300);
  await flush(page);
  await phone.context().close();
  await expect.poll(() => logs().map((l) => l.name).filter((n) => n.startsWith('phone.'))).toEqual(['phone.joined', 'phone.error', 'phone.lost', 'phone.back']);
  const [, error, lost, back] = logs().filter((l) => l.name.startsWith('phone.'));
  expect(error.text).toContain('Phone 1: Error: cannot reach /join?….…');
  expect(lost).toMatchObject({ level: 'WARN', 'fsa.why': '1001', 'fsa.phone': expect.anything() });
  expect(back.text).toMatch(/^Phone 1 back after \d+\.\d s$/);
  expect(JSON.stringify(sent)).not.toContain(hash.slice(1));
  expect(JSON.stringify(sent)).not.toContain(id);
});

test('what happens in a game is logged, in order', async ({ page }) => {
  await open(page);
  await page.evaluate(async () => {
    fsaOtel.disc({ size: 5 << 20, read: async () => new Uint8Array(1) });
    fsaLog('[fsaport] starting the game');
    fsaLog('[coop] gamepad is P2 (Red)');
    for (const [stage, level, players] of [[-1, 0, 1], [0, 1, 1], [0, 1, 2], [0, 1, 2], [-1, 0, 2]]) Module.fsaFrame(1, 1, 1, 1, stage, level, players);
  });
  await flush(page);
  await expect.poll(() => activity().map(([name]) => name)).toEqual(['page.state', 'game.disc', 'game.start', 'game.players',
    'game.stage', 'game.players', 'game.stage', 'page.state']);
  const text = activity().map(([, t]) => t);
  expect(text[1]).toBe('Disc opened, 5 MB');
  expect(text[4]).toMatch(/^Now in 0-1, after \d+\.\d s in menu$/);
  expect(text[5]).toBe('2 players now, 1 before');
  expect(text.at(-1)).toBe('The page is closed, after 5 frames');
});

test('a flood of slow frames is cut short, and says so', async ({ page }) => {
  await open(page);
  await page.evaluate(async () => {
    for (let i = 0; i < 500; i++) performance.measure('fsa:flood', { start: 0, end: 60 });
    await new Promise((r) => setTimeout(r, 50));
  });
  await flush(page);
  await expect.poll(() => values('fsa.telemetry.dropped')[0]?.asDouble ?? +values('fsa.telemetry.dropped')[0]?.asInt).toBeGreaterThanOrEqual(440);
  expect(spans().filter((s) => s.name === 'flood').length).toBeLessThanOrEqual(60);
});

// Stands in for the game: draws on the canvas with WebGPU and reads the pads each frame.
async function draw(page) {
  await page.evaluate(async () => {
    let reads = 0;
    Module.calledRun = true;
    Module._fsa_harness_reads = () => reads;
    Module._fsa_phone_view = () => { HEAP32.set([2, 0, 0, 1000, 1000], 1024); return 4096; };   // indoors: phones get pictures
    Module._fsa_phone_status = () => { HEAP32.set([16, 16, 0, 0, 0, 0], 1032); return 4128; };
    Module.fsaCoopOn = true;
    window.fsaCoop = { phone: () => 1, state: () => ({ devices: [0, 1, 2, 3].map((n) => ({ id: 'phone' + n, slot: 1 })) }) };
    const canvas = document.getElementById('canvas');
    canvas.width = 640; canvas.height = 480;
    const device = await (await navigator.gpu.requestAdapter()).requestDevice(), context = canvas.getContext('webgpu');
    window.timed = device.features.has('timestamp-query');
    device.addEventListener('uncapturederror', (e) => { throw e.error; });
    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
    const frame = () => {
      reads++;
      const encoder = device.createCommandEncoder();
      for (let i = 0; i < 3; i++) {
        encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 1, 0, 1] }] }).end();
      }
      device.queue.submit([encoder.finish()]);
      Module.fsaFrame(3, .2, 1, 3, 0, 1, 2);
      requestAnimationFrame(frame);
    };
    frame();
  });
}

test('the GPU is timed, without upsetting WebGPU', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await open(page); await draw(page);
  await page.waitForTimeout(3000);
  await flush(page);
  test.skip(!await page.evaluate(() => timed), 'this GPU has no timestamp-query');
  await expect.poll(() => values('fsa.gpu.frame.duration')[0]?.count).toBeGreaterThan(1);
  expect(values('fsa.gpu.frame.duration')[0].sum).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('a press is followed from the phone to the picture that shows it', async ({ page, browser }) => {
  await open(page);
  await page.locator('#phones').click();
  const { hash } = new URL(await page.locator('#phonespanel a').textContent());
  const phone = await (await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true })).newPage();
  await phone.goto(`http://127.0.0.1:${port + 50}/${hash}`);
  await expect(phone.locator('#say')).toHaveText('Waiting for the game…');
  await draw(page);
  await expect(phone.locator('#say')).toBeEmpty();     // pictures come
  await phone.locator('#pad').click({ position: { x: 5, y: 60 } });
  await page.waitForTimeout(1000);
  await flush(page);
  await phone.context().close();
  await expect.poll(() => spans().filter((s) => s.name.startsWith('phone.')).map((s) => s.name).sort())
    .toEqual(['phone.press', 'phone.press.encode', 'phone.press.game', 'phone.press.show']);
  const root = spans().find((s) => s.name === 'phone.press'), parts = spans().filter((s) => s.parentSpanId === root.spanId);
  expect(parts).toHaveLength(3);
  expect(attrs(root.attributes)).toMatchObject({ 'fsa.player': 2, 'fsa.stage': '0-1' });
  const ms = (s) => Number(BigInt(s.endTimeUnixNano) - BigInt(s.startTimeUnixNano)) / 1e6;
  expect(parts.every((s) => ms(s) >= 0)).toBe(true);
  expect(Math.abs(ms(root) - parts.reduce((n, s) => n + ms(s), 0))).toBeLessThan(15);   // two clocks agree
  await expect.poll(() => values('fsa.phone.picture.delay').map((p) => [attrs(p.attributes)['fsa.player'], p.count > 5])).toEqual([[2, true]]);
  expect(values('fsa.phone.press.delay')[0].count).toBe(1);
});

// The [vi] log line has the game's own times, recorded or not. Prints both; no limit,
// because milliseconds differ between machines.
test('what recording costs in the game', async ({ page }) => {
  test.skip(!process.env.FSA_ISO, 'needs a disc');
  const took = { off: [], on: [] };
  let into = null;
  page.on('console', (m) => {
    const v = /game ([\d.]+) ms\/frame, aurora_begin ([\d.]+) ms, aurora_end ([\d.]+) ms/.exec(m.text());
    if (v && into) into.push(+v[1] + +v[2] + +v[3]);
  });
  for (const how of ['off', 'on', 'on', 'off']) {      // so that a slow drift touches both
    into = null;
    await page.goto(`${how === 'on' ? base : '/'}?iso=local.iso&nosave=1&coop=0&stage=0-1`);
    await page.waitForFunction(() => Module.calledRun && HEAP32[Module._fsa_phone_view(0) >> 2] === 1, null, { timeout: 60_000 });
    await page.waitForTimeout(3000);                   // past the opening
    into = took[how];
    await page.waitForTimeout(12000);
  }
  const middle = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  expect(took.on.length).toBeGreaterThan(10);
  expect(took.off.length).toBeGreaterThan(10);
  console.log(`ms a frame: ${middle(took.off)} not recorded, ${middle(took.on)} recorded`);
});

// The whole way: the real game at normal speed with a phone in it, into the Grafana that
// `make grafana` runs. It stays there, to look at like any other game.
test('a real game arrives in Grafana', async ({ page, browser }) => {
  test.skip(!process.env.FSA_ISO, 'needs a disc');
  const grafana = 'http://127.0.0.1:3000/api/';
  test.skip(!await fetch(grafana + 'health').then((r) => r.ok, () => false), 'needs `make grafana`');
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await open(page);
  await page.locator('#phones').click();
  const { hash } = new URL(await page.locator('#phonespanel a').textContent());
  const phone = await (await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true })).newPage();
  await phone.goto(`http://127.0.0.1:${port + 50}/${hash}`);
  await expect(phone.locator('#say')).toHaveText('Waiting for the game…');
  await phone.evaluate(() => { delete window.RTCPeerConnection; });
  await phone.locator('#whole').click();               // pictures all the time, not only in a house
  await page.goto(`${base}?iso=local.iso&nosave=1&stage=0-1`);
  await page.waitForFunction(() => window.fsaOtel && Module.fsaFrame);
  await page.evaluate(() => {
    const frame = Module.fsaFrame;
    window.frames_ = 0;
    Module.fsaFrame = (...a) => { frames_++; return frame(...a); };
  });
  await page.waitForFunction(() => Module.calledRun && HEAP32[Module._fsa_phone_view(0) >> 2] === 1, null, { timeout: 60_000 });
  await expect(phone.locator('#say')).toBeEmpty();
  for (let i = 0; i < 20; i++) {
    await phone.locator('#pad').click({ position: { x: 5 + (i % 2) * 90, y: 60 } });
    await page.keyboard.press(i % 2 ? 'KeyA' : 'KeyD', { delay: 700 });
    await page.waitForTimeout(300);
  }
  const [run, frames] = await page.evaluate(() => [diag.run, frames_]);
  await page.goto('about:blank');                      // leaving sends the rest
  await phone.context().close();
  console.log(`game ${run}: ${frames} frames`);
  expect(errors).toEqual([]);
  expect(frames).toBeGreaterThan(600);

  const ask = async (path) => (await fetch(grafana + 'datasources/proxy/uid/' + path)).json();
  const sum = async (metric, also = '') => {
    const q = `sum(last_over_time(${metric}{service_instance_id="${run}",${also}}[10m]))`;
    return Number((await ask('prometheus/api/v1/query?query=' + encodeURIComponent(q))).data.result[0]?.value[1] ?? 0);
  };
  const wait = { timeout: 30_000 };
  // Every frame, give or take those drawn before the count began and after it was read.
  await expect.poll(async () => Math.abs(await sum('fsa_frame_game_duration_seconds_count') - frames), wait).toBeLessThan(60);
  for (const m of ['fsa_gpu_frame_duration_seconds_count', 'fsa_disc_read_size_bytes_total', 'fsa_phone_picture_delay_seconds_count',
    'fsa_phone_press_delay_seconds_count', 'fsa_jspi_suspends_total', 'fsa_wasm_memory_size_bytes']) {
    await expect.poll(() => sum(m), { ...wait, message: m }).toBeGreaterThan(0);
  }
  await expect.poll(() => sum('fsa_frame_interval_seconds_count', 'fsa_stage="0-1",deployment_environment_name="test"'), wait).toBeGreaterThan(600);
  const loki = `loki/loki/api/v1/query_range?limit=200&start=${Date.now() - 600_000}000000&query=` + encodeURIComponent(`{service_name="fsaport"} | service_instance_id="${run}"`);
  const told = async () => (await ask(loki)).data.result.flatMap((r) => r.values.map(([at, text]) => ({ at, text }))).sort((a, b) => (a.at < b.at ? -1 : 1)).map((l) => l.text);
  await expect.poll(async () => (await told()).join('\n'), wait).toMatch(/page is open[^]*Disc opened[^]*starting the game[^]*Now in 0-1[^]*page is closed/);
  if (process.env.LOG) console.log((await told()).join('\n'));
  for (const name of ['startup', 'phone.press']) {
    const q = encodeURIComponent(`{resource.service.instance.id="${run}" && name="${name}"}`);
    await expect.poll(async () => (await ask('tempo/api/search?q=' + q)).traces?.length ?? 0, { ...wait, message: name }).toBeGreaterThan(0);
  }
});

// The rest of what is measured: what a short game does not bring about by itself. The phone,
// the refusals and the crash are real; the lines of the game's log are written here.
test('every other kind of signal arrives in Grafana', async ({ page, browser }) => {
  const grafana = 'http://127.0.0.1:3000/api/';
  test.skip(!await fetch(grafana + 'health').then((r) => r.ok, () => false), 'needs `make grafana`');
  await open(page);
  await page.locator('#phones').click();
  const { hash } = new URL(await page.locator('#phonespanel a').textContent());
  const phone = await (await browser.newContext()).newPage(), stranger = await (await browser.newContext()).newPage();
  await stranger.goto(`http://127.0.0.1:${port + 50}/#WRONG1`);
  await phone.goto(`http://127.0.0.1:${port + 50}/${hash}`);
  await expect(phone.locator('#say')).toHaveText('Waiting for the game…');
  await phone.evaluate(() => { setTimeout(() => { throw new Error('planned'); }); });
  await phone.waitForTimeout(300);
  await phone.reload();
  await expect(phone.locator('#say')).toHaveText('Waiting for the game…');
  await page.locator('#file').setInputFiles({ name: 'not-a-disc.iso', mimeType: 'application/octet-stream', buffer: Buffer.alloc(4096) });
  await expect(page.locator('#discerr')).toBeVisible();
  await slowFrame(page);
  await draw(page);
  await phone.locator('#whole').click();
  await expect(phone.locator('#video')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(5000);                     // the network's delay is known only after a while
  await page.evaluate(() => { window.requestAnimationFrame = () => 0; });      // the game hangs
  await page.waitForTimeout(7000);
  const run = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const line of ['[aurora error] planned', '[gba] port 0: GBA plugged in (local peer)']) fsaLog(line);
    const disc = { size: 1, read: async () => { await wait(150); return new Uint8Array(1); } };
    fsaOtel.disc(disc); await disc.read(0, 1);
    const broken = { size: 1, read: async () => { throw new Error('planned'); } };
    fsaOtel.disc(broken); await broken.read(0, 1).catch(() => {});
    Module.fsaFrame(1, 1, 1, 1, 0, 1, 1); await wait(80); Module.fsaFrame(1, 1, 1, 1, 0, 1, 1);
    Module.fsaSpan('thread.wait', Date.now() - 10, 10, 'a'.repeat(32), 'b'.repeat(16), 1);
    Module.fsaAudio.underruns = 3;
    setTimeout(() => { throw new Error('planned'); });
    await wait(300);
    for (let i = 0; i < 100; i++) fsaLog('[aurora error] planned ' + i);    // more than are kept
    return diag.run;
  });
  await page.goto('about:blank');
  await phone.context().close(); await stranger.context().close();
  console.log('signals of ' + run);

  const ask = async (path, q) => (await fetch(`${grafana}datasources/proxy/uid/${path}${encodeURIComponent(q)}`)).json();
  const wait = { timeout: 30_000 }, start = `${Date.now() - 600_000}000000`;
  await expect.poll(async () => (await ask(`loki/loki/api/v1/query_range?limit=500&start=${start}&query=`,
    `{service_name="fsaport"} | service_instance_id="${run}"`)).data.result.map((r) => r.stream.fsa_event), wait)
    .toEqual(expect.arrayContaining(['exception', 'game.error', 'game.disc', 'game.gba', 'game.stage', 'game.sound', 'game.stuck', 'disc.error', 'phone.video', 'page.state',
      'phone.joined', 'phone.refused', 'phone.error', 'phone.lost', 'phone.back']));
  for (const name of ['startup.wasm', 'frame.slow', 'disc.read', 'thread.wait']) {
    await expect.poll(async () => (await ask('tempo/api/search?q=', `{resource.service.instance.id="${run}" && name="${name}"}`)).traces?.length ?? 0,
      { ...wait, message: name }).toBeGreaterThan(0);
  }
  await expect.poll(async () => (await ask(`pyroscope/pyroscope/render?from=now-10m&until=now&format=json&query=`,
    `process_cpu:cpu:nanoseconds:cpu:nanoseconds{service_name="fsaport",service_instance_id="${run}"}`)).flamebearer?.names || [], wait).toContain('countsToMany');
  for (const [name, least] of [['fsa_audio_underruns_total', 3], ['fsa_telemetry_dropped_total', 70],
    ['fsa_phone_video_frames_total', 30], ['fsa_phone_video_lost_total', 0], ['fsa_phone_video_rtt_seconds', 0]]) {
    await expect.poll(async () => Number((await ask('prometheus/api/v1/query?query=', `last_over_time(${name}{service_instance_id="${run}"}[10m])`))
      .data.result[0]?.value[1] ?? -1), { ...wait, message: name }).toBeGreaterThanOrEqual(least);
  }
});

// tools/telemetry.py: started as `make record` starts it, with Python's kit.
test('the server, this computer and Chrome: arrives in Grafana', async ({ page, browser }) => {
  const grafana = 'http://127.0.0.1:3000/api/', at = port + 100;
  test.skip(!await fetch(grafana + 'health').then((r) => r.ok, () => false), 'needs `make grafana`');
  const mine = spawn('uv', ['run', '-q', '--no-project', '--with-requirements', 'tools/otel-requirements.txt', 'python3', 'tools/serve.py', '--otel',
    '--port', at, '--dir', process.env.FSA_DIR || 'build/web', '--phones', '--phones-bind', '127.0.0.1', '--phones-port', at + 50],
  { cwd: '../..', stdio: 'ignore', env: { ...process.env, FSA_OTEL_WHO: 'test' } });
  const here = `http://127.0.0.1:${at}/`;
  try {
    await expect.poll(() => fetch(here).then((r) => r.ok, () => false), { timeout: 30_000 }).toBe(true);
    await page.goto(here);
    await page.waitForFunction(() => window.Module?.fsaBuild && window.fsaOtel);
    await page.locator('#phones').click();
    const { hash } = new URL(await page.locator('#phonespanel a').first().textContent());
    const phone = await (await browser.newContext()).newPage(), stranger = await (await browser.newContext()).newPage();
    await stranger.goto(`http://127.0.0.1:${at + 50}/#WRONG1`);
    await phone.goto(`http://127.0.0.1:${at + 50}/${hash}`);
    await expect(phone.locator('#say')).toHaveText('Waiting for the game…');
    expect((await fetch(here + 'nothing')).status).toBe(404);
    await fetch(here + '%00').catch(() => {});         // Python's own server trips over this one
    await page.waitForTimeout(12_000);                 // two readings, 10 s apart: CPU is what changed between them
    await phone.context().close(); await stranger.context().close();
    await page.goto('about:blank');
    await page.waitForTimeout(300);
  } finally { mine.kill(); }

  const ask = async (path, q) => (await fetch(`${grafana}datasources/proxy/uid/${path}${encodeURIComponent(q)}`)).json();
  const wait = { timeout: 30_000 }, run = `service_instance_id=~".*-${at}"`;
  const events = async () => (await ask(`loki/loki/api/v1/query_range?limit=500&start=${Date.now() - 90_000}000000&query=`,
    `{service_name="fsaport-server"} | ${run}`)).data.result;
  await expect.poll(async () => (await events()).map((r) => r.stream.fsa_event), wait).toEqual(expect.arrayContaining(
    ['server.start', 'relay.page', 'relay.phone', 'relay.refused', 'exception', 'server.stop']));
  expect(JSON.stringify(await events())).not.toContain('WRONG1');
  for (const what of ['system_cpu_utilization_ratio', 'system_memory_utilization_ratio', 'system_disk_io_bytes_total', 'system_network_io_bytes_total',
    'system_filesystem_usage_bytes', 'fsa_browser_cpu{fsa_process="renderer",', 'fsa_browser_memory_bytes{fsa_process="gpu-process",',
    'process_cpu_time_seconds_total', 'fsa_server_memory_peak_bytes', 'http_server_request_duration_seconds_count{http_route="/fsa.wasm",',
    'http_server_request_duration_seconds_count{http_response_status_code="404",', 'fsa_server_sent_bytes_total', 'fsa_relay_io_bytes_total{direction="from_phone",']) {
    const q = `sum(last_over_time(${what.includes('{') ? what : what + '{'}${run}}[2m]))`;
    await expect.poll(async () => Number((await ask('prometheus/api/v1/query?query=', q)).data.result[0]?.value[1] ?? 0), { ...wait, message: what }).toBeGreaterThan(0);
  }
  const q = 'sum(last_over_time(fsa_page_download_size_bytes_total{fsa_file="/fsa.wasm",deployment_environment_name="test"}[2m]))';
  await expect.poll(async () => Number((await ask('prometheus/api/v1/query?query=', q)).data.result[0]?.value[1] ?? 0), wait).toBeGreaterThan(1e6);
});

test('a wait in the game becomes a span with the ids it got there', async ({ page }) => {
  await open(page);
  const has = await page.evaluate(() => typeof Module._fsa_otel_test === 'function');
  test.skip(!has, 'a build with -DFSA_OTEL_CPP=ON only');
  const us = await page.evaluate(() => {
    Module._fsa_otel_test(1);
    const n = 5000, t = performance.now();
    Module._fsa_otel_test(n);
    return (performance.now() - t) * 1000 / n;
  });
  console.log(`${us.toFixed(1)} us a span`);
  await flush(page);
  await expect.poll(() => spans().filter((s) => s.name === 'thread.wait').length).toBeGreaterThan(0);
  const s = spans().find((x) => x.name === 'thread.wait');
  expect(s.traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(Number(BigInt(s.endTimeUnixNano) - BigInt(s.startTimeUnixNano)) / 1e6).toBeCloseTo(10, 1);
  expect(Math.abs(Number(BigInt(s.startTimeUnixNano) / 1000000n) - Date.now())).toBeLessThan(60_000);
});
