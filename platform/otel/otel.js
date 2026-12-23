// The page's telemetry, with OpenTelemetry's JavaScript kit (docs/OBSERVABILITY.md).
// tools/serve.py --otel puts the bundle of this file (fsa_otel.js) in the page, before
// fsa.js; no other page has it. It sends to a collector on this machine and nowhere else.
//
// Spans come from the browser's own performance.measure('fsa:NAME'), so DevTools shows
// the same ones. Parents are named explicitly: the kit's idea of "the current span"
// cannot follow the game's threads.
import { ROOT_CONTEXT, SeverityNumber, trace } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';

const TO = 'http://127.0.0.1:4318/v1/';
const SLOW_FRAME = 50, SLOW_READ = 100;          // ms: longer ones get a span
const SPANS_A_MINUTE = 60;                       // of slow frames and reads, and presses; more are only counted
const GPU_EVERY = 30;                            // frames between two GPU timings
const FRAME = [.001, .002, .004, .006, .008, .012, .016, .017, .018, .02, .025, .034, .05, .1, .25, 1];
const WAIT = [.0005, .001, .002, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5];

//---- the kit ----------------------------------------------------------------
async function build() {                         // which build a stack belongs to (docs/PORTING.md)
  while (!Module.fsaBuild) await new Promise((r) => setTimeout(r, 100));
  return Module.fsaBuild;
}
const resource = resourceFromAttributes({
  'service.name': 'fsaport',
  'service.instance.id': diag.run,               // one per page load, named by its time (index.html)
  'service.version': build(),
  'fsa.fast': new URLSearchParams(location.search).get('fast') === '1',
});
const meters = new MeterProvider({ resource, readers: [
  new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter({ url: TO + 'metrics' }), exportIntervalMillis: 10000 })] });
const tracers = new TracerProvider({ resource, spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: TO + 'traces' }) })] });
const loggers = new LoggerProvider({ resource, processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: TO + 'logs' }) })] });
const meter = meters.getMeter('fsaport'), tracer = tracers.getTracer('fsaport'), logger = loggers.getLogger('fsaport');
const flush = () => Promise.allSettled([meters.forceFlush(), tracers.forceFlush(), loggers.forceFlush()]);

//---- metrics ----------------------------------------------------------------
const histogram = (name, bounds) => meter.createHistogram(name, { unit: 's', advice: { explicitBucketBoundaries: bounds } });
const interval = histogram('fsa.frame.interval', FRAME), game = histogram('fsa.frame.game.duration', FRAME);
const begin = histogram('fsa.frame.begin.duration', FRAME), end = histogram('fsa.frame.end.duration', FRAME);
const gpu = histogram('fsa.gpu.frame.duration', FRAME);
const reads = histogram('fsa.disc.read.duration', WAIT), picture = histogram('fsa.phone.picture.delay', WAIT), pressed = histogram('fsa.phone.press.delay', WAIT);
const read = meter.createCounter('fsa.disc.read.size', { unit: 'By' }), dropped = meter.createCounter('fsa.telemetry.dropped', { unit: '{span}' });
const draws = meter.createGauge('fsa.frame.draws', { unit: '{draw}' });
meter.createObservableCounter('fsa.jspi.suspends', { unit: '{suspend}' }).addCallback((r) => r.observe(Module.fsaSched?.suspends || 0));
meter.createObservableGauge('fsa.wasm.memory.size', { unit: 'By' }).addCallback((r) => { if (window.HEAPU8) r.observe(HEAPU8.byteLength); });
dropped.add(0);
// Where the game is: on every frame and everything measured since.
let where = { 'fsa.stage': 'menu', 'fsa.players': 1 };

//---- spans ------------------------------------------------------------------
const at = (ms) => performance.timeOrigin + ms;
function span(name, from, to, attributes, parent) {
  const s = tracer.startSpan(name, { startTime: at(from), attributes, root: !parent }, parent ? trace.setSpan(ROOT_CONTEXT, parent) : ROOT_CONTEXT);
  if (to !== undefined) s.end(at(to));
  return s;
}
let minute = -1, left = 0;
function room() {
  const now = Math.floor(performance.now() / 60000);
  if (now !== minute) { minute = now; left = SPANS_A_MINUTE; }
  if (left) { left--; return true; }
  dropped.add(1);
  return false;
}
const startup = span('startup', 0);              // ends with the first frame
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    if (!e.name.startsWith('fsa:')) continue;
    performance.clearMeasures(e.name);
    const name = e.name.slice(4), part = name.startsWith('startup.');
    if (part || room()) span(name, e.startTime, e.startTime + e.duration, e.detail || {}, part && startup);
  }
}).observe({ type: 'measure', buffered: true });

//---- errors -----------------------------------------------------------------
function crash(error) {
  const e = error instanceof Error ? error : { name: typeof error, message: String(error), stack: '' };
  logger.emit({ severityNumber: SeverityNumber.ERROR, severityText: 'ERROR', eventName: 'exception', body: `${e.name}: ${e.message}`,
    attributes: { 'exception.type': e.name, 'exception.message': e.message, 'exception.stacktrace': e.stack || '', ...where } });
  flush();
}
addEventListener('error', (e) => crash(e.error || e.message));
addEventListener('unhandledrejection', (e) => crash(e.reason));

//---- GPU time -----------------------------------------------------------------
// Every GPU_EVERY frames, the passes of one command buffer write when they began and
// ended. Done here, on the browser's own calls, so Aurora needs no change.
let arm = false, sample = null;
if (window.GPUAdapter) {
  const MAX = 64;                                // passes; later ones are left out
  const wrap = (proto, name, make) => { proto[name] = make(proto[name]); };
  let device = null, set, resolved, readable;
  wrap(GPUAdapter.prototype, 'requestDevice', (request) => async function (d = {}) {
    if (!this.features.has('timestamp-query')) return request.call(this, d);
    const got = await request.call(this, { ...d, requiredFeatures: [...(d.requiredFeatures || []), 'timestamp-query'] });
    set = got.createQuerySet({ type: 'timestamp', count: 2 * MAX });
    resolved = got.createBuffer({ size: 16 * MAX, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    readable = got.createBuffer({ size: 16 * MAX, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    sample = null;
    return device = got;
  });
  wrap(GPUCommandEncoder.prototype, 'beginRenderPass', (pass) => function (d) {
    if (arm && device && !sample) { arm = false; sample = { encoder: this, n: 0, buffer: null }; }
    if (sample?.encoder !== this || sample.n === MAX || d.timestampWrites) return pass.call(this, d);
    const i = 2 * sample.n++;
    return pass.call(this, { ...d, timestampWrites: { querySet: set, beginningOfPassWriteIndex: i, endOfPassWriteIndex: i + 1 } });
  });
  wrap(GPUCommandEncoder.prototype, 'finish', (finish) => function (d) {
    const mine = sample?.encoder === this;
    if (mine) {
      this.resolveQuerySet(set, 0, 2 * sample.n, resolved, 0);
      this.copyBufferToBuffer(resolved, 0, readable, 0, 16 * sample.n);
    }
    const buffer = finish.call(this, d);
    if (mine) sample.buffer = buffer;
    return buffer;
  });
  wrap(GPUQueue.prototype, 'submit', (submit) => function (buffers) {
    submit.call(this, buffers);
    if (!sample?.buffer || ![...buffers].includes(sample.buffer)) return;
    const { n } = sample, then = where, from = readable;
    sample.buffer = null;
    from.mapAsync(GPUMapMode.READ, 0, 16 * n).then(() => {
      const t = new BigUint64Array(from.getMappedRange(0, 16 * n));
      let first = t[0], last = t[1];
      for (const x of t) { if (x < first) first = x; if (x > last) last = x; }
      from.unmap();
      if (last > first) gpu.record(Number(last - first) / 1e9, then);
      sample = null;
    }).catch(() => {});                          // the device is gone: no more timings
  });
}

//---- what the game and the page report -----------------------------------------
let last = 0, frames = 0;
// platform/vi.cpp, at the end of each frame drawn. stage is -1 outside the stages.
Module.fsaFrame = (gameMs, beginMs, endMs, drawCalls, stage, level, players) => {
  const now = performance.now(), name = stage < 0 ? 'menu' : `${stage}-${level}`;
  if (where['fsa.stage'] !== name || where['fsa.players'] !== players) where = { 'fsa.stage': name, 'fsa.players': players };
  game.record(gameMs / 1000, where); begin.record(beginMs / 1000, where); end.record(endMs / 1000, where);
  draws.record(drawCalls, where);
  if (last) {
    interval.record((now - last) / 1000, where);
    if (now - last > SLOW_FRAME) {
      performance.measure('fsa:frame.slow', { start: last, end: now,
        detail: { ...where, 'fsa.game_ms': gameMs, 'fsa.begin_ms': beginMs, 'fsa.end_ms': endMs, 'fsa.draws': drawCalls } });
    }
  }
  if (!frames++) startup.end(at(now));
  if (frames % GPU_EVERY === 0) arm = true;
  last = now;
};
// A hidden tab draws nothing: that is not a slow frame. The kit sends waiting spans
// and logs by itself when the page is hidden, but not metrics.
document.addEventListener('visibilitychange', () => { last = 0; if (document.hidden) flush(); });
addEventListener('pagehide', flush);

window.fsaOtel = {
  crash,
  // Times the disc's reads (index.html, startWith).
  disc(disc) {
    const inner = disc.read.bind(disc);
    disc.read = async (offset, length) => {
      const t = performance.now(), got = await inner(offset, length), now = performance.now();
      reads.record((now - t) / 1000, where); read.add(got.length, where);
      if (now - t > SLOW_READ) performance.measure('fsa:disc.read', { start: t, end: now, detail: { ...where, 'fsa.offset': offset, 'fsa.length': length } });
      return got;
    };
  },
  // phones.js: a picture was sent at `sent`, and the phone says it shows it.
  picture(player, sent) { picture.record((performance.now() - sent) / 1000, { 'fsa.player': player + 1 }); },
  // phones.js: one press followed until the phone shows the first picture drawn after
  // it. `total` is the phone's own clock, from finger to picture; the rest is ours.
  // The press's own way here cannot be timed (two clocks), but the total includes it.
  press(player, { arrived, taken, sent }, total) {
    const now = performance.now(), who = { 'fsa.player': player + 1 };
    pressed.record(total / 1000, who);
    if (!room()) return;
    const root = span('phone.press', now - total, undefined, { ...who, ...where });
    span('phone.press.game', arrived, taken, {}, root);        // the game reads it and draws
    span('phone.press.encode', taken, sent, {}, root);         // the picture is made
    span('phone.press.show', sent, now, {}, root);             // Wi-Fi, the phone draws, its answer
    root.end(at(now));
  },
};
fsaLog('[otel] on, to ' + TO);
