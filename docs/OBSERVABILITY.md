# Observability: how it works

**Status: built, except the phones, GPU time and the joined-up trace** (see "What
is left"). `platform/web/otel.js` measures the game when the page is opened with
`?otel=1`. "Checked" means read in this repo's code or in the linked
documentation. "Estimate" and "to test" mean what they say.

## Using it

```sh
python3 tools/serve.py --dir build/web --iso path/to/your.iso --diag logs/otel
```

Open `http://127.0.0.1:8790/?iso=local.iso&otel=1` and play. Each page load makes
a folder `logs/otel/<run>/` with `otlp-metrics.jsonl`, `otlp-traces.jsonl` and, if
something broke, `otlp-logs.jsonl`. Drop them on a viewer (see "Where the data
goes"). To watch live, start a viewer and use `&otel=http://127.0.0.1:4318`; only
addresses on this machine are accepted.

It is off twice over: nothing is measured without `?otel`, and nothing is stored
without `--diag` or a viewer.

## The short version

- **Observability** means being able to answer "why did it stutter just then?"
  from data the program already recorded, without adding a print and playing again.
- **OpenTelemetry (OTel)** is a shared format and vocabulary for that data, so
  any viewer can read it. The part this port needs is the format, OTLP, which can
  be plain JSON sent by an HTTP POST.
- **Wasm cannot send anything by itself.** It asks JavaScript to. The port
  already does this: `fsa_diag()` in C++ hands a line to the page, the page
  batches the lines, and `tools/serve.py --diag DIR` writes them to a file.
- **The design:** keep that pipe and let it carry OTLP. The game reports each
  finished frame to a small page script, which adds up the numbers and writes one
  line every 10 seconds. No SDK and no new dependency.

## How it works

### Three kinds of data

| Signal | What it is | Example here | Cost |
|---|---|---|---|
| **Metric** | a number added up over time | "in the last 10 s, 590 frames took 16-17 ms and 4 took over 33 ms" | the same however many frames there are |
| **Log** | one event, with details | "the game aborted: `unreachable`, with this stack" | one record per event |
| **Trace** | a tree of timed steps (**spans**) for one piece of work | "loading this stage took 900 ms: 6 disc reads, the longest 400 ms" | one record per step |

Metrics say **that** something is wrong, traces say **where**, and logs say **what**.

A **histogram** is the most useful metric for a game. It counts how many frames
fell in each time range. An average hides stutter: 599 frames at 16.7 ms and one
at 300 ms average 17.2 ms, which looks fine and feels bad.

### The path the data takes

```
 WHERE THINGS HAPPEN                                        WHERE YOU LOOK

 +------------------ Chrome tab ------------------+
 |  fsa.wasm (C++)                                |
 |   | calls an imported JS function              |
 |   |   fsa_js_frame(ms...)      platform/vi.cpp |
 |   v                                            |
 |  page JavaScript                               |
 |   - measures disc reads, memory      (otel.js) |
 |   - adds them up in memory (histograms)        |
 |   - every 10 s: one OTLP/JSON document         |
 +-----|-----------------------------------|------+
       | ?otel=1: POST /diag               | ?otel=http://127.0.0.1:4318
       v  (same origin)                    v         (other origin: CORS)
  tools/serve.py --diag DIR          local viewer (a Collector and a UI in one)
       |                                   ^
       v                                   |
  DIR/<run>/otlp-metrics.jsonl ---- open the file in it

 phone --Wi-Fi--> tools/phones.py --127.0.0.1--> page JavaScript
   phones send no telemetry, and the page does not time them yet
```

### What wasm can and cannot do

A wasm module can compute and touch its own memory. Everything else is a
function the host gives it ([wasm security model](https://webassembly.org/docs/security/)).

| Need | In this build (checked) |
|---|---|
| Read a clock | `emscripten_get_now()`, an imported call that reads `performance.now()`. Chrome rounds it to [100 microseconds](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now) here, because the page is not cross-origin isolated. Fine for a 16.7 ms frame, useless for one small function. |
| Send over the network | No TCP or UDP from a browser. [Emscripten's networking guide](https://emscripten.org/docs/porting/networking.html) says to use JS APIs, WebSockets, or a proxy that imitates sockets. |
| Background thread | Not in this build. [Pthreads](https://emscripten.org/docs/porting/pthreads.html) need shared memory and the COOP/COEP headers, which `serve.py` does not send. |
| Wait for something | [JSPI](https://emscripten.org/docs/porting/asyncify.html), which Emscripten still calls experimental. Wasm stops at an async import and continues when its promise resolves. The port uses it for thread switches, idling and disc reads (`platform/os_thread.cpp`, `platform/dvd.cpp`). |

JSPI has one consequence for measuring. A timer started before a suspend and
stopped after it includes the **waiting**. The "game ms/frame" number in the
`[vi]` log (`platform/vi.cpp`) is elapsed time, not CPU time.

## The parts

- **The pipe** (it was here before). `window.fsaDiag` (`platform/web/index.html`) ->
  `POST /diag` -> `DIR/<run>/<name>.jsonl`. It batches every 2 s and stops if the
  server answers 404. Every page load has a run id.
- **Frames.** `platform_frame_end()` (`platform/vi.cpp`) calls `Module.fsaFrame`
  once a frame with four numbers. Without `?otel` that is one JS call that does nothing.
- **Suspends.** `Module.fsaSched.suspends` (`platform/web/fsa_sched.js`) is a plain
  count, read when a document is written.
- **Spans** come from the browser's own `performance.measure('fsa:NAME')`, which
  `otel.js` listens to. The code that marks a step knows nothing about OTel, and
  the same step shows in a DevTools recording. To add one, call `performance.measure`.
- **Which build.** The link puts a build id in `fsa.wasm` (`-Wl,--build-id`). It is
  `service.version` in every document, so a crash can be matched to its source map.

## Options for getting telemetry out of wasm

| Option | Practical here? | Why |
|---|---|---|
| **A. Measure in JS, call out from C++ where needed, write OTLP/JSON by hand** | **Yes, this is what is built** | Uses the existing pipe. OTLP/JSON is a [documented, stable format](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding). The cost is that we own the formatting. |
| B. OTel JS SDK in the page | Possible, not worth it yet | Needs npm packages and a bundler; `platform/web` has neither. The project says browser instrumentation is ["experimental and mostly unspecified"](https://github.com/open-telemetry/opentelemetry-js#readme). It cannot see inside wasm, so we would still write every measurement. |
| C. OTel C++ SDK compiled with Emscripten | No | Its [batch span processor](https://github.com/open-telemetry/opentelemetry-cpp/blob/main/sdk/src/trace/batch_span_processor.cc) and [periodic metric reader](https://github.com/open-telemetry/opentelemetry-cpp/blob/main/sdk/src/metrics/export/periodic_exporting_metric_reader.cc) each start a `std::thread`, and its bundled HTTP client is curl. Emscripten is not on its [tested platform list](https://github.com/open-telemetry/opentelemetry-cpp#supported-development-platforms). It would need a custom exporter that calls JS anyway. |
| D. [WASI OTel](https://github.com/WebAssembly/wasi-otel) | No | A phase 2 proposal for wasm components on servers, not for browsers. |

**One trap with B.** The official browser guide keeps track of the "current span"
with [Zone.js](https://opentelemetry.io/docs/languages/js/getting-started/browser/).
Zone.js follows JavaScript callbacks. This port switches between several wasm
stacks through promises, so the "current span" could easily be the wrong
thread's (to test). Passing each parent span explicitly avoids the question.

**On `EM_JS` and `EM_ASM`.** Both are
[inline JavaScript called from C++](https://emscripten.org/docs/porting/connecting_cpp_and_javascript/Interacting-with-code.html).
The call is cheap; turning strings into JSON is not. Pass numbers, or count in
C++ and hand over a total once a second. Do not call out once per draw.

## What is measured

Durations are in seconds, as OTel asks.

| Question | Signal | Name |
|---|---|---|
| Is it smooth? | histogram | `fsa.frame.interval`: from the end of one frame to the end of the next |
| Is the game code slow, or the drawing? | histograms | `fsa.frame.game.duration`, `.begin.duration`, `.end.duration` (`end` includes the WebGPU submit; it is CPU time, **not** GPU time) |
| How much is drawn? | gauge | `fsa.frame.draws` |
| How busy is the thread switching? | counter | `fsa.jspi.suspends` |
| Does the disc hold it up? | histogram, counter | `fsa.disc.read.duration`, `fsa.disc.read.size` |
| Is wasm memory growing? | gauge | `fsa.wasm.memory.size`: starts at 256 MiB, limit 2 GiB, never shrinks |
| Which frames were bad? | span | `frame.slow`, over 50 ms, with that frame's times |
| Which reads were slow? | span | `disc.read`, over 100 ms |
| Why was starting slow? | trace | `startup` > `startup.wasm`, `startup.disc` |
| Did it crash? | log | `exception.type`, `.message`, `.stacktrace` ([standard names](https://opentelemetry.io/docs/specs/semconv/exceptions/exceptions-logs/)) |
| Is telemetry itself being cut short? | counter | `fsa.telemetry.dropped`: at most 60 spans and logs a minute are kept |

**Not yet:** whether the phones keep up.
The phone delay can be measured with **no protocol change**: the page sends a
picture, and the phone answers `k` once it has drawn it. The time between the two
is a full round trip on one clock.

### Why not a span per frame

60 frames a second is 216,000 spans an hour for each thing timed. One small span
is about 214 bytes of JSON (measured), so that is **about 46 MB an hour**, nearly
all of it saying "this frame was fine". A histogram answers the same question in
a fixed size. A trace viewer is also built for finding one interesting request,
not for scrolling through 216,000 identical ones.

Use spans for things that are **rare and have parts**: startup, a stage load, a
slow disc read. A frame gets a span **only when it was slow**, with a limit per minute.

### Sampling, batching, overhead

- **Sampling** is keeping only some traces. [Head sampling](https://opentelemetry.io/docs/concepts/sampling/)
  decides at the start; tail sampling decides at the end, so it can keep only the
  slow ones. In one page, "decide at the end" is just an `if`.
  Metrics are added up, not sampled.
- **Batching** is sending many records together: here one document every 10 s and
  one when the page is hidden. `sendBeacon` is limited to
  [64 KiB](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon),
  which is plenty for one document.
- **Cost.** A small Node test on this Mac gave about
  3 ns to add a value to a histogram. A document takes microseconds to encode and
  is a few KB, so 1 to 2 MB an hour. That test ran in a tight loop, not in
  the game, so expect somewhat more. The frame budget is 16,700 microseconds.
- For scale, the `FSA_DIAG` build, which counts every function call, takes stage 1
  from 3.47 to 4.52 ms a frame (`docs/DIAGNOSTICS.md`).

## Tools that are not OpenTelemetry

OTel is for "what happened over the last hour". For "what is this one frame
doing", these are better, and most need no code.

| Tool | Use it for | State here |
|---|---|---|
| Chrome DevTools, Performance panel | which functions take the time | Works now; `--profiling-funcs` gives names. Chrome [runs wasm in a slower tier while debugging](https://developer.chrome.com/docs/devtools/wasm), so use this panel's recording and not timers read with DevTools open. |
| `performance.measure`, `console.timeStamp` | your own labelled bars in that recording | `otel.js` uses `measure` for its spans, and clears them. Chrome can draw them as [custom tracks](https://developer.chrome.com/docs/devtools/performance/extension). |
| DevTools Memory panel | leaks in JS objects | Shows wasm memory as one block. For the inside, use `?allocprobe=1`. |
| Name section, `--emit-symbol-map` | names in stacks | [`--profiling-funcs`](https://emscripten.org/docs/tools_reference/emcc.html) already keeps names. A symbol map moves them to a side file. |
| Source map, `-gsource-map` | file and line in stacks | On in the normal build: `fsa.wasm.map`, a separate 3.4 MB file that leaves the optimised code alone. DevTools reads it by itself. |
| [`emsymbolizer`](https://github.com/emscripten-core/emscripten/blob/5.0.6/tools/emsymbolizer.py) (comes with emsdk) | turn `0x3cb690` into a line | `cd build/web && emsymbolizer fsa.wasm 0x3cb690`. Use the build the stack came from. SDL and the C library have no line information. |
| DWARF, `-DFSA_DEBUG_LINES=ON` | inlined callers too | Links at `-O1`, so its offsets do not match a normal build. Only the endian trap needs it. |
| WebGPU timestamp queries | real GPU time per pass | Not available yet: Aurora asks only for texture compression (`extern/aurora/lib/webgpu/gpu.cpp`), and the device must request `timestamp-query`. Chrome [rounds results to 100 microseconds](https://developer.chrome.com/blog/new-in-webgpu-121) unless a developer flag is set. |
| `?gputrace=1` | which WebGPU calls were made | Already here. Not a timer. |

Emscripten's "toolchain profiler" (`EMPROFILE`) times the **compiler**, not the game.

## Where the data goes

**OTLP over HTTP** is a POST to `/v1/traces`, `/v1/metrics` or `/v1/logs`,
normally on port 4318. Browsers
[cannot use the gRPC version](https://opentelemetry.io/docs/languages/js/exporters/#usage-in-the-browser).

**CORS.** The page is at `http://127.0.0.1:8790` and a viewer at `:4318`. A
different port is a different origin, so the browser first asks the viewer for
permission, and the viewer must name the page's origin. Posting to `serve.py`
avoids this, because it is the same origin.

**A Collector** receives telemetry, then filters it and passes it on. It earns its
place with several programs or several destinations. One game and one viewer do
not need a separate one.

| Local viewer | Shows | Install | Notes |
|---|---|---|---|
| **[otel-desktop-viewer](https://github.com/CtrlSpice/otel-desktop-viewer)** (suggested) | traces, metrics, logs | Homebrew cask, no Docker | [Opens OTLP JSONL files](https://github.com/CtrlSpice/otel-desktop-viewer/blob/main/docs/telemetry-files.md), which is what `?otel=1` makes. Listens on localhost. Its source accepts any browser origin. Keeps data on disk, 2 GB at most by default. |
| [Aspire dashboard](https://aspire.dev/dashboard/standalone/) | traces, metrics, logs | Docker, or its CLI | Good live view. [CORS must be set](https://aspire.dev/dashboard/enable-browser-telemetry/) with `DASHBOARD__OTLP__CORS__ALLOWEDORIGINS`. |
| [Grafana otel-lgtm](https://github.com/grafana/docker-otel-lgtm) | everything, with dashboards | Docker | Several servers in one container. Best for comparing weeks of runs; too much for a first look. |

[otel-tui](https://github.com/ymtdzzz/otel-tui) is a fourth choice in the
terminal. It listens on every network interface unless given `--host 127.0.0.1`.
Jaeger is centred on traces, and metrics come first here.

## One trace across phone, relay, page and wasm

A trace joins up when every part uses the same **trace id** and names its
**parent span**. The standard text for this is
[`traceparent`](https://www.w3.org/TR/trace-context/): `00-<trace id>-<span id>-01`.
HTTP carries it in a header. A WebSocket message has no headers, so it would go
in the message itself.

```
button press (phone)                         |=|
  relay forwards it (tools/phones.py)          |=|
    page gives it to the game (phones.js)         |=|
      game reads the pad, draws the frame            |======|
        page encodes the picture                            |===|
          phone shows it                                        |====|
```

What it would take:

- **Phone:** send `i 5 <traceparent>` instead of `i 5`, for a few presses only.
- **Relay:** nothing. It puts the player number in front and passes the text on.
  A phone message may be 512 bytes, and this is about 60.
- **Page:** the strict pattern in `onText` has to allow the extra part.
- **Wasm:** no trace id needed. The page knows when it called `_fsa_phone_set`,
  and `_fsa_harness_reads()` shows when the game next read the pad.
- **Phone telemetry goes through the page.** A phone cannot reach a viewer on the
  Mac's localhost, and opening that viewer to the Wi-Fi would be worse.

**The catch is clocks.** The phone's clock and the Mac's can differ by more than
the whole delay being measured, so spans from both may appear out of order. Use
round trips timed on one clock for numbers, and the joined trace only to see the
order of steps. Do the round-trip metric first; it may be all that is needed.

## Playwright

`game.start({ otel: true })` turns measuring on, and `game.metrics()` returns the
numbers so far as OTLP/JSON, with no server or viewer. `fast.spec.mjs` attaches
them to its report as `metrics.json`. `otel.spec.mjs` tests `otel.js` itself and
needs a build but no disc.

Safe to fail a test on: a crash, or memory growing without end. **Do not** fail on
milliseconds. The suites run with `?fast=1`, which drops the 60 Hz pacing, so
`fsa.frame.interval` means little there (such runs carry `fsa.fast=true`). Compare
`fsa.frame.game.duration` between runs on the same machine.

Playwright's own "trace viewer" is a different thing with the same name.

## What is left

| What | Size (estimate) | Do it when |
|---|---|---|
| Phone round trip and picture rate, in `phones.js` | about 20 lines | that file's other unfinished work is in |
| `metrics.json` for the `legit` suite | 2 lines | the same, for `legit.spec.mjs` |
| GPU timestamps; the joined phone trace | larger, touches Aurora | a real question needs it |

OTLP/JSON details that are easy to get wrong
([spec](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding)): ids are
hex, not base64; 64-bit numbers such as times and counts are strings; enum values
are numbers; keys are lowerCamelCase.

## Risks

- **Leaking data.** `?otel=` accepts addresses on this machine only, or a crafted link
  could send telemetry elsewhere. Never record disc bytes, the phone join code,
  the phone's stored id, or the disc's file name.
- **Changing what is measured.** To check, compare the game time in the `[vi]` log
  lines with and without `?otel=1`.
- **Background tabs.** Chrome pauses animation frames in a hidden tab. Coming
  back would look like one enormous frame, so `otel.js` starts over on
  `visibilitychange`.
- **Losing the last line.** `index.html` flushes on `pagehide` and `visibilitychange`
  with listeners added before ours, so a line written by a later listener misses
  the flush. `otel.js` listens in the capture phase, which runs first.
- **Too many labels.** Each different label value makes a new series. Player
  number and stage are fine. Disc offsets and frame numbers are not.

## Not checked

- `otel.spec.mjs` makes the game's calls by hand. A real game has not been played
  with `?otel=1` yet, so its overhead in play is not measured either.
- No viewer was installed. Opening our files in one, and CORS, are taken from
  documentation and source.
- `timestamp-query` was not tried on this Mac's GPU.

## Sources

- OpenTelemetry: [OTLP](https://opentelemetry.io/docs/specs/otlp/),
  [browser guide](https://opentelemetry.io/docs/languages/js/getting-started/browser/),
  [JS exporters and CORS](https://opentelemetry.io/docs/languages/js/exporters/),
  [sampling](https://opentelemetry.io/docs/concepts/sampling/),
  [metrics SDK](https://opentelemetry.io/docs/specs/otel/metrics/sdk/),
  [exception logs](https://opentelemetry.io/docs/specs/semconv/exceptions/exceptions-logs/),
  [Collector HTTP and CORS settings](https://github.com/open-telemetry/opentelemetry-collector/blob/main/config/confighttp/README.md),
  [browser packages (experimental)](https://github.com/open-telemetry/opentelemetry-browser)
- Emscripten (read at the 5.0.6 tag):
  [Asyncify and JSPI](https://emscripten.org/docs/porting/asyncify.html),
  [pthreads](https://emscripten.org/docs/porting/pthreads.html),
  [networking](https://emscripten.org/docs/porting/networking.html),
  [calling JS from C++](https://emscripten.org/docs/porting/connecting_cpp_and_javascript/Interacting-with-code.html),
  [emcc flags](https://emscripten.org/docs/tools_reference/emcc.html),
  [debugging and profiling](https://emscripten.org/docs/porting/Debugging.html)
- Browser: [wasm in DevTools](https://developer.chrome.com/docs/devtools/wasm),
  [custom performance tracks](https://developer.chrome.com/docs/devtools/performance/extension),
  [WebGPU timestamp queries](https://developer.chrome.com/blog/new-in-webgpu-121),
  [WebGPU specification](https://www.w3.org/TR/webgpu/),
  [performance.now](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now),
  [sendBeacon](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon),
  [W3C Trace Context](https://www.w3.org/TR/trace-context/)
