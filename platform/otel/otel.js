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
import { BatchSpanProcessor, RandomIdGenerator, TracerProvider } from '@opentelemetry/sdk-trace';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';

const TO = 'http://127.0.0.1:4318/v1/', FLAMES = 'http://127.0.0.1:4040/ingest';     // Grafana's Pyroscope
const WHO = navigator.webdriver ? 'test' : 'play';                                    // Playwright, or a person
const SLOW_FRAME = 50, SLOW_READ = 100;          // ms: longer ones get a span
const SPANS_A_MINUTE = 60, LOGS_A_MINUTE = 30, EVENTS_A_MINUTE = 120;   // slow frames and reads, presses; problems; activity. More are only counted
const STUCK = 5000;                              // ms without a frame
const SAMPLE = 10, COLLECT = 10000, KEEP = 60000;  // ms: between two looks at the running code; between two collections; the longest without one
const GPU_EVERY = 30;                            // frames between two GPU timings
const FRAME = [.0001, .0002, .0003, .0005, .0007, .001, .002, .004, .006, .008, .012, .016, .017, .018, .02, .025, .034, .05, .1, .25, 1];
const WAIT = [.0001, .0002, .0003, .0005, .001, .002, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5];

//---- the kit ----------------------------------------------------------------
async function build() {                         // which build a stack belongs to (docs/PORTING.md)
  while (!Module.fsaBuild) await new Promise((r) => setTimeout(r, 100));
  return Module.fsaBuild;
}
const resource = resourceFromAttributes({
  'service.name': 'fsaport',
  'service.instance.id': diag.run,               // one per page load, named by its time (index.html)
  'service.version': build(),
  'deployment.environment.name': WHO,
  'fsa.fast': new URLSearchParams(location.search).get('fast') === '1',
});
const meters = new MeterProvider({ resource, readers: [
  new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter({ url: TO + 'metrics' }), exportIntervalMillis: 10000 })] });
// A span from the game (spans.cpp) keeps the ids it got there.
const random = new RandomIdGenerator();
let given = null;
const idGenerator = { generateTraceId: () => given?.trace || random.generateTraceId(), generateSpanId: () => given?.span || random.generateSpanId() };
const tracers = new TracerProvider({ resource, idGenerator, spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: TO + 'traces' }) })] });
const loggers = new LoggerProvider({ resource, processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: TO + 'logs' }) })] });
const meter = meters.getMeter('fsaport'), tracer = tracers.getTracer('fsaport'), logger = loggers.getLogger('fsaport');
const flush = () => Promise.allSettled([meters.forceFlush(), tracers.forceFlush(), loggers.forceFlush()]);

//---- metrics ----------------------------------------------------------------
const histogram = (name, bounds) => meter.createHistogram(name, { unit: 's', advice: { explicitBucketBoundaries: bounds } });
const interval = histogram('fsa.frame.interval', FRAME), game = histogram('fsa.frame.game.duration', FRAME);
const begin = histogram('fsa.frame.begin.duration', FRAME), end = histogram('fsa.frame.end.duration', FRAME);
const gpu = histogram('fsa.gpu.frame.duration', FRAME);
const reads = histogram('fsa.disc.read.duration', WAIT), picture = histogram('fsa.phone.picture.delay', WAIT), pressed = histogram('fsa.phone.press.delay', WAIT);
const read = meter.createCounter('fsa.disc.read.size', { unit: 'By' }), dropped = meter.createCounter('fsa.telemetry.dropped', { unit: '{record}' });
const draws = meter.createGauge('fsa.frame.draws', { unit: '{draw}' });
meter.createObservableCounter('fsa.jspi.suspends', { unit: '{suspend}' }).addCallback((r) => r.observe(Module.fsaSched?.suspends || 0));
meter.createObservableCounter('fsa.audio.underruns', { unit: '{gap}' }).addCallback((r) => r.observe(Module.fsaAudio?.underruns || 0));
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
function limit(aMinute) {
  let minute = -1, left = 0;
  return () => {
    const now = Math.floor(performance.now() / 60000);
    if (now !== minute) { minute = now; left = aMinute; }
    if (left) { left--; return true; }
    dropped.add(1);
    return false;
  };
}
const room = limit(SPANS_A_MINUTE), logRoom = limit(LOGS_A_MINUTE), eventRoom = limit(EVENTS_A_MINUTE);
// What the page downloads. Not the disc, which has its own numbers, nor what is sent from here.
const download = histogram('fsa.page.download.duration', WAIT), downloaded = meter.createCounter('fsa.page.download.size', { unit: 'By' });
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    const url = new URL(e.name, location);
    if (url.origin !== location.origin || url.pathname === '/local.iso') continue;
    const file = { 'fsa.file': url.pathname, 'http.response.status_code': e.responseStatus || 0 };
    download.record(e.duration / 1000, file); downloaded.add(e.transferSize, file);
  }
}).observe({ type: 'resource', buffered: true });
const startup = span('startup', 0);              // ends with the first frame
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    if (!e.name.startsWith('fsa:')) continue;
    performance.clearMeasures(e.name);
    const name = e.name.slice(4), part = name.startsWith('startup.');
    if (name === 'frame.slow' && profiler) { slow.push(e); continue; }     // sent by collect()
    if (part || room()) span(name, e.startTime, e.startTime + e.duration, e.detail || {}, part && startup);
  }
}).observe({ type: 'measure', buffered: true });

//---- which functions ran in slow frames ------------------------------------------
// Chrome's own profiler looks every SAMPLE ms, with wasm's function names; serve.py
// --otel sends the header that allows it. It gives its samples only when it stops, so
// slow frames wait here for theirs. Without it their spans go out as they are.
const slow = [];                                 // measures
let profiler = null, begun = 0;
function profile() {
  begun = performance.now();
  try { profiler = new Profiler({ sampleInterval: SAMPLE, maxBufferSize: 2 * KEEP / SAMPLE }); } catch { profiler = null; }
}
const sendSlow = (e, more) => { if (room()) span('frame.slow', e.startTime, e.startTime + e.duration, { ...e.detail, ...more }); };
async function collect() {
  if (!profiler || !(slow.length || performance.now() - begun > KEEP)) return;
  const old = profiler, n = slow.length;
  profile();                                     // before the old one stops, or Chrome starts over with the names
  const got = await old.stop().catch(() => null);
  const flames = new Map();                      // by stage: stack, how often
  for (const e of slow.splice(0, n)) sendSlow(e, got && running(got, e, flames));
  for (const [stage, stacks] of flames) {
    const labels = Object.entries({ service_instance_id: diag.run, deployment_environment_name: WHO, fsa_stage: stage }).map(([k, v]) => `${k}=${v}`).join();
    const now = Date.now() / 1000, q = new URLSearchParams({ name: `fsaport{${labels}}`, from: Math.floor(now - COLLECT / 1000), until: Math.floor(now),
      format: 'folded', sampleRate: Math.round(1000 / old.sampleInterval), spyName: 'browser' });
    // The kit has no profiles yet. no-cors: Pyroscope takes this, but does not answer to pages.
    fetch(`${FLAMES}?${q}`, { method: 'POST', mode: 'no-cors', body: [...stacks].map(([s, count]) => `${s} ${count}\n`).join('') }).catch(() => {});
  }
}
// ponytail: a frame that is under way when the profilers change loses its first samples.
function running({ samples, stacks, frames }, e, flames) {
  const seen = new Map();                        // stack: how often
  let all = 0;
  for (const s of samples) {
    if (s.timestamp < e.startTime || s.timestamp > e.startTime + e.duration) continue;
    const k = s.stackId ?? `(${s.marker || 'no code'})`;
    seen.set(k, (seen.get(k) || 0) + 1); all++;
  }
  if (!all) return {};
  const chain = (k) => {                         // the running function first, then its callers
    if (typeof k === 'string') return [{ name: k }];
    const list = [];
    for (let s = stacks[k]; s; s = stacks[s.parentId]) list.push(frames[s.frameId]);
    return list;
  };
  const by = new Map(), stage = e.detail['fsa.stage'], flame = flames.get(stage) || flames.set(stage, new Map()).get(stage);
  for (const [k, count] of seen) {
    const names = chain(k).map((f) => f.name || '(anonymous)'), folded = names.toReversed().join(';');
    flame.set(folded, (flame.get(folded) || 0) + count);
    const line = names.slice(0, 4).join(' < ');
    by.set(line, (by.get(line) || 0) + count);
  }
  const most = (m) => [...m].sort((a, b) => b[1] - a[1]);
  return { 'fsa.samples': all,
    'fsa.functions': most(by).slice(0, 5).map(([line, count]) => `${Math.round(100 * count / all)}% ${line}`).join('\n'),
    // A wasm function's place is its offset in fsa.wasm: `make symbol AT=0x...`.
    'fsa.stack': chain(most(seen)[0][0]).map((f) => `${f.name || '(anonymous)'}${f.line === 1 && f.column ? ' 0x' + f.column.toString(16) : ''}`).join('\n') };
}
setInterval(collect, COLLECT);

//---- logs: what goes wrong, and what happens ------------------------------------
// Four or more bytes written in hex can be the game's own data: they become their
// number and a fingerprint, the same for the same bytes. The page's log has them whole.
const mask = (text) => text.replace(/(?<![0-9a-z])(?:[ ,]*\[?(?:0x)?[0-9a-f]{2}\]?(?![0-9a-z])){4,}/gi, (hex) => {
  const bytes = hex.match(/[0-9a-f]{2}(?![0-9a-z])/gi);
  let h = 0x811c9dc5;                            // FNV-1a
  for (const b of bytes) h = Math.imul(h ^ parseInt(b, 16), 0x01000193) >>> 0;
  return ` [${bytes.length} bytes #${h.toString(16).padStart(8, '0')}]`;
});
function problem(eventName, severityText, text, attributes = {}) {
  if (!(severityText === 'INFO' ? eventRoom : logRoom)()) return;
  logger.emit({ severityNumber: SeverityNumber[severityText], severityText, eventName, body: mask(text).slice(0, 1000),
    attributes: { ...where, 'fsa.event': eventName, ...attributes } });     // the name again: Loki does not keep eventName
}
const event = (name, text, attributes) => problem(name, 'INFO', text, attributes);
// The lines of the page's log that are sent; the first that fits counts. A list, because
// the rest is long and has the disc's name in it. Crashes come by themselves.
const LINES = [
  [/^\[aurora error\] aurora::card: Failed to open file/, 'game.save', 'INFO'],   // no save yet
  [/^(\[aurora (error|fatal)\]|\[page\] game code|PANIC |FATAL: |\[save\] .*failed)/, 'game.error', 'ERROR'],
  [/^\[disc\] refused/, 'game.disc', 'WARN'],
  [/^\[fsaport\] starting the game/, 'game.start', 'INFO'],
  [/^\[stage\] /, 'game.stage', 'INFO'],
  [/^\[save\] /, 'game.save', 'INFO'],
  [/^\[coop\] /, 'game.players', 'INFO'],            // players and their controllers
  [/^\[audio\] AudioContext/, 'game.sound', 'INFO'],   // running: the browser lets it play
  [/^\[gba\] .*plugged/, 'game.gba', 'INFO'],
  [/^\[page\] (frozen|resumed)/, 'page.state', 'INFO'],
];
const PHONE_LOST = { 1001: 'its page was closed or hidden', hidden: 'its screen locked, or another app was opened', silent: 'nothing heard from it for 8 seconds', cut: 'the connection broke', relay: 'the game page lost the server' };
function crash(error) {
  if (!logRoom()) return;
  const e = error instanceof Error ? error : { name: typeof error, message: String(error), stack: '' };
  logger.emit({ severityNumber: SeverityNumber.ERROR, severityText: 'ERROR', eventName: 'exception', body: `${e.name}: ${e.message}`,
    attributes: { 'exception.type': e.name, 'exception.message': e.message, 'exception.stacktrace': e.stack || '', ...where, 'fsa.event': 'exception' } });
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
    event('page.gpu', `Drawing on ${this.info?.vendor || 'an unknown GPU'} ${this.info?.architecture || ''}`.trim());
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

// The FSA_OTEL_CPP trial build only (spans.cpp). start: ms since 1970.
Module.fsaSpan = (name, start, ms, traceId, spanId, thread) => {
  if (!room()) return;
  const from = start - performance.timeOrigin;
  given = { trace: traceId, span: spanId };
  try { span(name, from, from + ms, { ...where, 'fsa.thread': thread }); } finally { given = null; }
};

//---- what the game and the page report -----------------------------------------
let last = 0, frames = 0, since = performance.now();
// platform/vi.cpp, at the end of each frame drawn. stage is -1 outside the stages.
Module.fsaFrame = (gameMs, beginMs, endMs, drawCalls, stage, level, players) => {
  const now = performance.now(), name = stage < 0 ? 'menu' : `${stage}-${level}`;
  if (where['fsa.stage'] !== name || where['fsa.players'] !== players) {
    const from = where, stay = (now - since) / 1000;
    where = { 'fsa.stage': name, 'fsa.players': players };
    if (from['fsa.stage'] !== name) {
      event('game.stage', `Now in ${name}, after ${stay.toFixed(1)} s in ${from['fsa.stage']}`, { 'fsa.from': from['fsa.stage'], 'fsa.seconds': stay });
      since = now;
    }
    if (from['fsa.players'] !== players) event('game.players', `${players} player${players > 1 ? 's' : ''} now, ${from['fsa.players']} before`);
  }
  game.record(gameMs / 1000, where); begin.record(beginMs / 1000, where); end.record(endMs / 1000, where);
  draws.record(drawCalls, where);
  if (last) {
    interval.record((now - last) / 1000, where);
    if (now - last > SLOW_FRAME) {
      performance.measure('fsa:frame.slow', { start: last, end: now,
        detail: { ...where, 'fsa.game_ms': gameMs, 'fsa.begin_ms': beginMs, 'fsa.end_ms': endMs, 'fsa.draws': drawCalls } });
    }
  }
  if (!frames++) { startup.end(at(now)); profile(); }
  if (frames % GPU_EVERY === 0) arm = true;
  last = now;
};
// A hidden tab draws nothing: that is not a slow frame. The kit sends waiting spans
// and logs by itself when the page is hidden, but not metrics.
document.addEventListener('visibilitychange', () => {
  last = 0;
  event('page.state', document.hidden ? 'The page is hidden' : 'The page is back');
  if (document.hidden) collect().then(flush);
});
addEventListener('pagehide', () => { event('page.state', `The page is closed, after ${frames} frames`); slow.splice(0).forEach((e) => sendSlow(e)); flush(); });
// The game writes its memory card without a word: look at the files' time.
let card = 0;
setInterval(() => {
  if (!Module.calledRun || !window.FS) return;
  let newest = 0;
  const walk = (path) => {
    const { mode, mtime } = FS.stat(path);
    if (FS.isDir(mode)) FS.readdir(path).filter((n) => n[0] !== '.').forEach((n) => walk(`${path}/${n}`));
    else newest = Math.max(newest, +mtime);
  };
  try { walk('/save'); } catch { return; }             // no card yet
  if (card && newest > card) event('game.save', 'The game wrote to its memory card');
  card = newest || 1;
}, 2000);

// A frame that never ends has no span: say so while the page still runs.
let stuck = false;
setInterval(() => {
  const still = last && performance.now() - last > STUCK;
  if (still && !stuck) problem('game.stuck', 'ERROR', `No frame for ${STUCK / 1000} seconds`);
  stuck = still;
}, 1000);

// Phones that get the whole screen as video. Asked for now and then, not when metrics are
// sent: the last sending, as the page closes, cannot wait for an answer.
const videos = new Map();                        // by the phone's number: { pc, sent, lost, rtt }
setInterval(async () => {
  for (const [n, v] of videos) {
    if (v.pc.connectionState !== 'connected') { videos.delete(n); event('phone.video', `Phone ${n + 1}: video ended`, { 'fsa.phone': n + 1 }); continue; }
    for (const s of (await v.pc.getStats()).values()) {
      if (s.kind !== 'video') continue;
      if (s.type === 'outbound-rtp') v.sent = s.framesSent;
      if (s.type === 'remote-inbound-rtp') { v.lost = s.packetsLost; v.rtt = s.roundTripTime; }
    }
  }
}, 2000);
const ofVideo = (what) => (r) => { for (const [n, v] of videos) if (v[what] !== undefined) r.observe(v[what], { 'fsa.phone': n + 1 }); };
meter.createObservableCounter('fsa.phone.video.frames', { unit: '{frame}' }).addCallback(ofVideo('sent'));
meter.createObservableCounter('fsa.phone.video.lost', { unit: '{packet}' }).addCallback(ofVideo('lost'));
meter.createObservableGauge('fsa.phone.video.rtt', { unit: 's' }).addCallback(ofVideo('rtt'));

window.fsaOtel = {
  video(seat, pc) { videos.set(seat.n, { pc }); event('phone.video', `Phone ${seat.n + 1} gets video`, { 'fsa.phone': seat.n + 1 }); },
  crash,
  line(text) { const l = LINES.find(([is]) => is.test(text)); if (l) problem(l[1], l[2], text); },     // index.html, log()
  // phones.js. n: the phone's number, from 0.
  phoneError(n, text) { problem('phone.error', 'ERROR', `Phone ${n + 1}: ${text}`, { 'fsa.phone': n + 1 }); },
  phoneLost(n, why) { problem('phone.lost', 'WARN', `Phone ${n + 1} lost: ${PHONE_LOST[why] || 'closed, code ' + why}`, { 'fsa.phone': n + 1, 'fsa.why': why }); },
  phoneJoined(n) { event('phone.joined', `Phone ${n + 1} joined`, { 'fsa.phone': n + 1 }); },
  phoneRefused(code) { problem('phone.refused', 'WARN', `A phone was refused: ${code === 4003 ? 'wrong or old code' : 'four are in already'}`); },
  phoneBack(n, ms) { problem('phone.back', 'INFO', `Phone ${n + 1} back after ${(ms / 1000).toFixed(1)} s`, { 'fsa.phone': n + 1, 'fsa.away_ms': Math.round(ms) }); },
  // Times the disc's reads (index.html, startWith).
  disc(disc) {
    event('game.disc', `Disc opened, ${Math.round((disc.size || 0) / 1048576)} MB`);
    const inner = disc.read.bind(disc);
    disc.read = async (offset, length) => {
      const t = performance.now();
      let got;
      try { got = await inner(offset, length); } catch (e) {
        problem('disc.error', 'ERROR', `A disc read failed: ${e}`, { 'fsa.offset': offset, 'fsa.length': length });
        throw e;
      }
      const now = performance.now();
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
event('page.state', 'The page is open', { 'user_agent.original': navigator.userAgent });
fsaLog('[otel] on, to ' + TO);
