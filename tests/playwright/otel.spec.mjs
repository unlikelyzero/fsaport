// The page's telemetry (docs/OBSERVABILITY.md): only from serve.py --otel, and what it
// sends. Needs a build with `ninja otel`, but no disc: the game's part is
// played here, except in the last test, which is skipped without one.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';

let server, base, port, sent;
test.beforeAll(async ({ baseURL }) => {
  port = Number(new URL(baseURL).port) + 2;
  base = `http://127.0.0.1:${port}/`;
  server = spawn('python3', ['tools/serve.py', '--otel', '--port', port, '--dir', process.env.FSA_DIR || 'build/web',

    '--iso', process.env.FSA_ISO || '', '--phones', '--phones-bind', '127.0.0.1', '--phones-port', port + 50], { cwd: '../..', stdio: 'ignore' });
  await expect.poll(() => fetch(base).then((r) => r.ok, () => false)).toBe(true);
});
test.afterAll(() => server.kill());

// A collector that only this test sees: nothing reaches a real one.
test.beforeEach(async ({ context }) => {
  sent = { metrics: [], traces: [], logs: [] };
  await context.route('http://127.0.0.1:4318/**', (r) => {
    const what = new URL(r.request().url()).pathname.split('/').pop();
    if (r.request().method() === 'POST') sent[what].push(JSON.parse(r.request().postDataBuffer()));
    return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }, json: {} });
  });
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
  await expect.poll(() => [sent.metrics.length > 0, spans().length, sent.logs.length]).toEqual([true, 4, 1]);

  expect(attrs(sent.metrics[0].resourceMetrics[0].resource.attributes)).toMatchObject({ 'service.name': 'fsaport', 'service.version': expect.stringMatching(/^[0-9a-f]{32}$/) });
  const game = values('fsa.frame.game.duration').map((p) => [attrs(p.attributes)['fsa.stage'], p.count, p.sum]);
  expect(game).toEqual([['menu', 1, expect.closeTo(.003, 6)], ['2-1', 1, expect.closeTo(.06, 6)]]);
  expect(values('fsa.disc.read.duration')[0].count).toBe(2);

  const of = (name) => spans().find((s) => s.name === name);
  expect(spans().map((s) => s.name).sort()).toEqual(['disc.read', 'frame.slow', 'startup', 'startup.wasm']);
  expect(of('startup.wasm')).toMatchObject({ traceId: of('startup').traceId, parentSpanId: of('startup').spanId });
  expect(attrs(of('frame.slow').attributes)).toMatchObject({ 'fsa.stage': '2-1', 'fsa.draws': 800 });
  const [record] = sent.logs[0].resourceLogs[0].scopeLogs[0].logRecords;
  expect(attrs(record.attributes)).toMatchObject({ 'exception.type': 'TypeError', 'exception.message': 'boom', 'exception.stacktrace': expect.stringContaining('at ') });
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
    Module._fsa_phone_view = () => { HEAP32.set([0, 0, 0, 1000, 1000], 1024); return 4096; };
    Module.fsaCoopOn = true;
    window.fsaCoop = { phone: () => 1, state: () => ({ devices: [{ id: 'phone0', slot: 1 }] }) };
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
