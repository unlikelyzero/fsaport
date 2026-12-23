// The page's telemetry (docs/OBSERVABILITY.md): valid OTLP/JSON, and only when asked for.
// Needs a build, but no disc: the game's calls are made by hand.
import { test, expect } from '@playwright/test';

// Opens the page with fsaDiag's lines kept in window.sent instead of posted.
async function open(page, query) {
  await page.goto('/' + query);
  await page.waitForFunction(() => window.Module?.fsaBuild && window.fsaDiag);
  await page.evaluate(() => {
    window.sent = {};
    window.fsaDiag = (name, line) => (sent[name] ||= []).push(JSON.parse(line));
  });
}
const hide = (page) => page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
const attrs = (list) => Object.fromEntries(list.map((a) => [a.key, Object.values(a.value)[0]]));

test('nothing is measured unless asked, nor sent off this machine', async ({ page }) => {
  for (const q of ['', '?otel=0', '?otel=http://example.com:4318', '?otel=http://127.0.0.1.example.com', '?otel=junk']) {
    await page.goto('/' + q);
    expect(await page.evaluate(() => [typeof window.fsaOtel, typeof Module.fsaFrame]), q).toEqual(['undefined', 'undefined']);
  }
});

test('frames and disc reads become histograms, slow ones spans, errors logs', async ({ page }) => {
  await open(page, '?otel=1');
  await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const disc = fsaOtel.disc({ read: async (offset, length) => { await wait(offset); return new Uint8Array(length); } });
    await disc.read(0, 10); await disc.read(150, 20);
    Module.fsaFrame(3, .2, 1, 700);
    await wait(80);                                    // one slow frame
    Module.fsaFrame(60, .2, 1, 800);
    setTimeout(() => { throw new TypeError('boom'); });
    await wait(50);
  });
  await hide(page);
  const sent = await page.evaluate(() => sent);

  const { resource, scopeMetrics } = sent['otlp-metrics'].at(-1).resourceMetrics[0];
  expect(attrs(resource.attributes)).toMatchObject({ 'service.name': 'fsaport', 'service.version': expect.stringMatching(/^[0-9a-f]{32}$/) });
  const m = Object.fromEntries(scopeMetrics[0].metrics.map((x) => [x.name, (x.histogram || x.sum || x.gauge).dataPoints[0]]));
  expect(m['fsa.frame.game.duration']).toMatchObject({ count: '2', sum: expect.closeTo(.063, 6) });
  expect(m['fsa.frame.interval'].count).toBe('1');
  for (const p of Object.values(m)) if (p.bucketCounts) {
    expect(p.bucketCounts.length).toBe(p.explicitBounds.length + 1);
    expect(p.bucketCounts.reduce((a, b) => a + +b, 0)).toBe(+p.count);
  }
  expect([m['fsa.disc.read.duration'].count, m['fsa.disc.read.size'].asInt, m['fsa.frame.draws'].asInt]).toEqual(['2', '30', '800']);
  expect(Math.abs(Number(BigInt(m['fsa.frame.interval'].timeUnixNano) / 1000000n) - Date.now())).toBeLessThan(60_000);

  const spans = sent['otlp-traces'].flatMap((t) => t.resourceSpans[0].scopeSpans[0].spans);
  const of = (name) => spans.find((s) => s.name === name);
  expect(spans.map((s) => s.name).sort()).toEqual(['disc.read', 'frame.slow', 'startup', 'startup.wasm']);
  expect(of('startup.wasm')).toMatchObject({ traceId: of('startup').traceId, parentSpanId: of('startup').spanId });
  expect(of('startup').traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(attrs(of('disc.read').attributes)).toMatchObject({ 'fsa.offset': '150', 'fsa.length': '20' });

  const [record] = sent['otlp-logs'][0].resourceLogs[0].scopeLogs[0].logRecords;
  expect(attrs(record.attributes)).toMatchObject({ 'exception.type': 'TypeError', 'exception.message': 'boom', 'exception.stacktrace': expect.stringContaining('at ') });
});

test('a flood of slow frames is cut short, and says so', async ({ page }) => {
  await open(page, '?otel=1');
  await page.evaluate(async () => {
    for (let i = 0; i < 500; i++) performance.measure('fsa:flood', { start: 0, end: 60 });
    await new Promise((r) => setTimeout(r, 50));
  });
  await hide(page);
  const { n, dropped } = await page.evaluate(() => ({
    n: sent['otlp-traces'].flatMap((t) => t.resourceSpans[0].scopeSpans[0].spans).length,
    dropped: +sent['otlp-metrics'].at(-1).resourceMetrics[0].scopeMetrics[0].metrics.find((m) => m.name === 'fsa.telemetry.dropped').sum.dataPoints[0].asInt,
  }));
  expect(n).toBeLessThanOrEqual(60);
  expect(n + dropped).toBeGreaterThanOrEqual(500);
});

test('?otel=http://127.0.0.1:PORT posts to a viewer', async ({ page }) => {
  const got = page.waitForRequest('http://127.0.0.1:4318/v1/metrics');
  await page.route('http://127.0.0.1:4318/**', (r) => r.fulfill({ status: 200, body: '{}' }));
  await open(page, '?otel=http://127.0.0.1:4318');
  await hide(page);
  const r = await got;
  expect(r.headers()['content-type']).toBe('application/json');
  expect(r.postDataJSON().resourceMetrics).toHaveLength(1);
});
