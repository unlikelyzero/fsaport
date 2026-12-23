// Telemetry in OpenTelemetry's format (docs/OBSERVABILITY.md). Off unless asked for:
//   ?otel=1                       to the server the page came from (tools/serve.py --diag DIR)
//   ?otel=http://127.0.0.1:4318   straight to a viewer on this machine
//
// Metrics are added up here and sent every 10 s. Spans come from the browser's own
// performance.measure('fsa:NAME'), so DevTools shows the same ones. Loaded before fsa.js.
(function () {
  'use strict';
  const to = new URLSearchParams(location.search).get('otel');
  if (!to || to === '0') return;
  let live = '';
  if (to !== '1') {
    // This machine only: a link must not be able to send telemetry anywhere else.
    const u = URL.canParse(to) ? new URL(to) : null;
    if (!u || u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
      log(`[otel] off: ${to} is not an http address on this machine`);
      return;
    }
    live = u.origin;
  }
  const EVERY = 10000, SLOW_FRAME = 50, SLOW_READ = 100;   // ms
  const RECORDS_A_MINUTE = 60;                             // spans, and logs: more are only counted
  const FRAME = [.002, .004, .006, .008, .012, .016, .017, .018, .02, .025, .034, .05, .1, .25, 1];
  const READ = [.0005, .001, .002, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5];

  const time = (ms) => String(BigInt(Math.round((performance.timeOrigin + ms) * 1000)) * 1000n);
  const id = (bytes) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
  const attrs = (o) => Object.entries(o).map(([key, v]) => ({ key,
    value: typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } }));
  const start = time(0);
  const about = () => ({ attributes: attrs({ 'service.name': 'fsaport', 'service.instance.id': diag.run,
    'fsa.fast': new URLSearchParams(location.search).get('fast') === '1', ...(Module.fsaBuild && { 'service.version': Module.fsaBuild }) }) });
  const scope = { name: 'fsaport' };

  //---- metrics --------------------------------------------------------------
  function histogram(name, bounds) {
    const counts = new Array(bounds.length + 1).fill(0);
    let sum = 0, count = 0;
    return {
      add(ms) {
        const s = ms / 1000;
        let i = 0;
        while (i < bounds.length && s > bounds[i]) i++;
        counts[i]++; count++; sum += s;
      },
      metric: (now) => ({ name, unit: 's', histogram: { aggregationTemporality: 2, dataPoints: [{
        startTimeUnixNano: start, timeUnixNano: now, count: String(count), sum, bucketCounts: counts.map(String), explicitBounds: bounds }] } }),
    };
  }
  const interval = histogram('fsa.frame.interval', FRAME), game = histogram('fsa.frame.game.duration', FRAME);
  const begin = histogram('fsa.frame.begin.duration', FRAME), end = histogram('fsa.frame.end.duration', FRAME);
  const reads = histogram('fsa.disc.read.duration', READ);
  let draws = 0, bytes = 0, dropped = 0;
  const sum = (name, unit, value) => (now) => ({ name, unit, sum: { aggregationTemporality: 2, isMonotonic: true,
    dataPoints: [{ startTimeUnixNano: start, timeUnixNano: now, asInt: String(value()) }] } });
  const gauge = (name, unit, value) => (now) => ({ name, unit, gauge: { dataPoints: [{ timeUnixNano: now, asInt: String(value()) }] } });
  const all = [
    ...[interval, game, begin, end, reads].map((h) => h.metric),
    sum('fsa.jspi.suspends', '{suspend}', () => Module.fsaSched?.suspends || 0),
    sum('fsa.disc.read.size', 'By', () => bytes),
    sum('fsa.telemetry.dropped', '{record}', () => dropped),
    gauge('fsa.frame.draws', '{draw}', () => draws),
    gauge('fsa.wasm.memory.size', 'By', () => (typeof HEAPU8 === 'undefined' || !HEAPU8 ? 0 : HEAPU8.byteLength)),
  ];
  const metrics = () => {
    const now = time(performance.now());
    return { resourceMetrics: [{ resource: about(), scopeMetrics: [{ scope, metrics: all.map((m) => m(now)) }] }] };
  };

  //---- spans and logs --------------------------------------------------------
  let spans = [], logs = [], minute = -1, left = 0, scheduled = 0;
  function room() {
    const now = Math.floor(performance.now() / 60000);
    if (now !== minute) { minute = now; left = RECORDS_A_MINUTE; }
    if (left) { left--; return true; }
    dropped++;
    return false;
  }
  // 'fsa:startup' and its parts, 'fsa:startup.PART', are one trace; any other span is its own.
  const startup = { traceId: id(16), spanId: id(8) };
  function measured(entries) {
    for (const e of entries) {
      if (!e.name.startsWith('fsa:')) continue;
      performance.clearMeasures(e.name);
      if (!room()) continue;
      const name = e.name.slice(4);
      const where = name === 'startup' ? startup : name.startsWith('startup.')
        ? { traceId: startup.traceId, spanId: id(8), parentSpanId: startup.spanId } : { traceId: id(16), spanId: id(8) };
      spans.push({ ...where, name, kind: 1, startTimeUnixNano: time(e.startTime), endTimeUnixNano: time(e.startTime + e.duration),
        attributes: attrs(e.detail || {}) });
    }
  }
  const observer = new PerformanceObserver((list) => measured(list.getEntries()));
  observer.observe({ type: 'measure', buffered: true });

  function crash(error) {
    if (!room()) return;
    const now = time(performance.now()), isError = error instanceof Error;
    logs.push({ timeUnixNano: now, observedTimeUnixNano: now, severityNumber: 17, severityText: 'ERROR', eventName: 'exception',
      attributes: attrs({ 'exception.type': isError ? error.name : typeof error, 'exception.message': isError ? error.message : String(error),
        'exception.stacktrace': isError && error.stack || '' }) });
    clearTimeout(scheduled);
    scheduled = setTimeout(flush, 250);
  }
  addEventListener('error', (e) => crash(e.error || e.message));
  addEventListener('unhandledrejection', (e) => crash(e.reason));

  //---- sending ---------------------------------------------------------------
  function send(signal, body) {
    const line = JSON.stringify(body);
    if (!live) { window.fsaDiag('otlp-' + signal, line); return; }
    fetch(`${live}/v1/${signal}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: line, keepalive: line.length < 60000 })
      .catch(() => {});
  }
  function flush() {
    measured(observer.takeRecords());
    send('metrics', metrics());
    if (spans.length) send('traces', { resourceSpans: [{ resource: about(), scopeSpans: [{ scope, spans }] }] });
    if (logs.length) send('logs', { resourceLogs: [{ resource: about(), scopeLogs: [{ scope, logRecords: logs }] }] });
    spans = []; logs = [];
  }
  setInterval(flush, EVERY);

  //---- what the game reports ---------------------------------------------------
  let last = 0, started = false;
  // platform/vi.cpp, at the end of each frame drawn
  Module.fsaFrame = (gameMs, beginMs, endMs, drawCalls) => {
    const now = performance.now();
    game.add(gameMs); begin.add(beginMs); end.add(endMs);
    draws = drawCalls;
    if (last) {
      interval.add(now - last);
      if (now - last > SLOW_FRAME) {
        performance.measure('fsa:frame.slow', { start: last, end: now,
          detail: { 'fsa.game_ms': gameMs, 'fsa.begin_ms': beginMs, 'fsa.end_ms': endMs, 'fsa.draws': drawCalls } });
      }
    } else if (!started) { started = true; performance.measure('fsa:startup', { start: 0, end: now }); }
    last = now;
  };
  // A hidden tab draws nothing: that is not a slow frame. Before index.html's own
  // listeners (capture), which send what is waiting.
  addEventListener('visibilitychange', () => { last = 0; if (document.hidden) flush(); }, true);
  addEventListener('pagehide', flush, true);

  window.fsaOtel = {
    metrics, crash,
    // Times the disc's reads (index.html, startWith).
    disc(disc) {
      const read = disc.read.bind(disc);
      disc.read = async (offset, length) => {
        const t = performance.now();
        const got = await read(offset, length);
        const now = performance.now();
        reads.add(now - t); bytes += got.length;
        if (now - t > SLOW_READ) performance.measure('fsa:disc.read', { start: t, end: now, detail: { 'fsa.offset': offset, 'fsa.length': length } });
        return got;
      };
      return disc;
    },
  };
  log(`[otel] on, to ${live || 'tools/serve.py --diag'}`);
})();
