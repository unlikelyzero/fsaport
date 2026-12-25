# Observability: how it works

**Status: built, and checked with the real game, played by a test** (`make test-record`;
see "Not checked" for the rest). "Checked" means read in this repo's code or in the linked
documentation. "Estimate" and "to test" mean what they say.

## Using it

```sh
make disc ISO=path/to/your.iso     # once
make record
```

It builds the game and the telemetry (needs npm and uv), starts Grafana (needs Docker) and
serves with `tools/serve.py --otel`. Play at `http://127.0.0.1:8790/?iso=local.iso`
and look at `http://127.0.0.1:3000/d/fsaport`. **Every game from that server is recorded**; a
server without `--otel` serves a page with no telemetry in it at all. Numbers
arrive every 10 seconds.

- If Grafana is not running, the server says so when it starts, and **what is
  played then is lost**: nothing is kept on the side.
- Only this machine can reach Grafana, and the page sends to this machine only.
- Recordings live in the Docker volume `fsaport-otel_data`: numbers for a year,
  traces for about two weeks (Tempo's default). `make grafana-stop`
  keeps them; `docker compose -f tools/grafana/compose.yaml down --volumes` deletes them.
- The dashboard shows every game; **Played by** at the top narrows it to those played by
  a person, or by a test. The page knows by itself: `navigator.webdriver` is on under Playwright.
- The dashboard is `tools/grafana/dashboard.json`. A change made in Grafana is not
  written back: export it over that file.

## The short version

- **Observability** means being able to answer "why did it stutter just then?"
  from data the program already recorded, without adding a print and playing again.
- **OpenTelemetry (OTel)** is a shared format and vocabulary for that data, so
  any viewer can read it, plus kits that produce it.
- **Wasm cannot send anything by itself.** It asks JavaScript to.
- **The design:** the game tells the page about each finished frame; the page
  measures the rest, and OpenTelemetry's JavaScript kit adds it up and sends it.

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
 +------------------ Chrome tab ------------------+
 |  fsa.wasm (C++)                                |
 |   |   fsa_js_frame(ms..., stage, players)      |     platform/vi.cpp
 |   v                                            |
 |  fsa_otel.js                                   |     platform/otel/otel.js
 |   - disc, memory, GPU, phones, errors          |     + the JavaScript kit
 |   - adds up, batches                           |
 +-----|------------------------------------------+
       | POST http://127.0.0.1:4318/v1/{metrics,traces,logs}
       v
  tools/grafana: collector -> Prometheus, Tempo, Loki -> dashboard on :3000

 phone --Wi-Fi--> tools/phones.py --127.0.0.1--> page (phones.js)
   a phone sends no telemetry: it answers the page's question "how long did that take?"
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

- **The switch.** `serve.py --otel` puts `fsa_otel.js` in the page where
  `index.html` says `<!-- otel -->`. No address or link can turn it on.
- **The bundle.** `make telemetry` installs the pinned packages of
  `platform/otel/package-lock.json` and bundles them with `otel.js`: 121 KB, 34 KB
  compressed. A separate target, so that the game builds without npm.
- **Frames.** `platform_frame_end()` (`platform/vi.cpp`) calls `Module.fsaFrame`
  once a frame. Without telemetry that is one JS call that does nothing.
- **Spans** come from the browser's own `performance.measure('fsa:NAME')`, which
  `otel.js` listens to. The code that marks a step knows nothing about OTel, and
  the same step shows in a DevTools recording. To add one, call `performance.measure`.
- **GPU time.** `otel.js` wraps the browser's WebGPU calls, as `gputrace.js` does,
  and lets the passes of one command buffer in 30 frames write timestamps.
  Aurora is unchanged.
- **Which build.** The link puts a build id in `fsa.wasm` (`-Wl,--build-id`). It is
  `service.version`, so a crash can be matched to its source map.

## Options for getting telemetry out of wasm

| Option | Here | Why |
|---|---|---|
| A. OTLP/JSON written by hand | was used first | No dependency, but we owned the formatting. |
| **B. OTel JS SDK in the page** | **used** | It sees the page, the disc, phones and crashes, and batches and sends by itself. The cost: npm packages, senders still at version 0.x, and browser support that the project calls ["experimental"](https://github.com/open-telemetry/opentelemetry-js#readme). Its automatic instrumentation is left out. |
| C. OTel C++ SDK in the game | a trial build, off by default | For what only the game can see; see "Spans from inside the game". Its batch senders each start a `std::thread` and its HTTP client is curl, so finished spans go to the page, and B sends them. |
| D. [WASI OTel](https://github.com/WebAssembly/wasi-otel) | no | A phase 2 proposal for wasm components on servers, not for browsers. |

**One trap with B.** The official browser guide keeps track of the "current span"
with [Zone.js](https://opentelemetry.io/docs/languages/js/getting-started/browser/).
Zone.js follows JavaScript callbacks. This port switches between several wasm
stacks through promises, so the "current span" could easily be the wrong
thread's. `otel.js` names each parent span explicitly instead. The C++ kit keeps
its current span per OS thread, and all the game's threads share one.

**On `EM_JS` and `EM_ASM`.** Both are
[inline JavaScript called from C++](https://emscripten.org/docs/porting/connecting_cpp_and_javascript/Interacting-with-code.html).
The call is cheap; turning strings into JSON is not. Pass numbers, or count in
C++ and hand over a total once a second. Do not call out once per draw.

## What is measured

Durations are in seconds, as OTel asks. Everything about a frame carries `fsa.stage`
(`0-1`, or `menu`) and `fsa.players`.

| Question | Signal | Name |
|---|---|---|
| Is it smooth? | histogram | `fsa.frame.interval`: from the end of one frame to the end of the next |
| Is the game code slow, or the drawing? | histograms | `fsa.frame.game.duration`, `.begin.duration`, `.end.duration` (CPU, waits included) |
| Is the graphics card slow? | histogram | `fsa.gpu.frame.duration`: first pass begun to last pass ended, one frame in 30 |
| How much is drawn? | gauge | `fsa.frame.draws` |
| How busy is the thread switching? | counter | `fsa.jspi.suspends` |
| Does the disc hold it up? | histogram, counter | `fsa.disc.read.duration`, `fsa.disc.read.size` |
| Does the sound break up? | counter | `fsa.audio.underruns`: times the game was late with sound |
| Is wasm memory growing? | gauge | `fsa.wasm.memory.size`: starts at 256 MiB, limit 2 GiB, never shrinks |
| Do the phones keep up? | histograms, by `fsa.player` | `fsa.phone.picture.delay` (sent to shown; its count gives pictures a second; none while the phone says to look at the TV), `fsa.phone.press.delay` |
| Does the video reach a phone that shows the whole screen? | counters, gauge, by `fsa.phone` | `fsa.phone.video.frames`, `.lost` (packets), `.rtt` (the network, there and back); log `phone.video`: begins, ends |
| Which frames and reads were bad? | spans | `frame.slow`, over 50 ms; `disc.read`, over 100 ms |
| Which functions ran in a slow frame? | profile (Pyroscope), and the span | on `frame.slow`: `fsa.functions` (the five commonest, with their callers), `fsa.stack` (the commonest whole stack), `fsa.samples` |
| Why was starting slow? | trace | `startup` > `startup.wasm`, `startup.disc` |
| Where did a press spend its time? | trace | `phone.press` > `.game`, `.encode`, `.show` |
| Did it crash? | log | `exception.type`, `.message`, `.stacktrace` ([standard names](https://opentelemetry.io/docs/specs/semconv/exceptions/exceptions-logs/)) |
| Did the game complain, without stopping? | log | `game.error`: Aurora's errors, `PANIC`, `FATAL`, and the game code failing to load |
| Did it freeze? | log | `game.stuck`: no frame for 5 seconds with the page in view. Not if the whole page hangs: then nothing can report |
| Did a disc read fail? | log | `disc.error` |
| May it play sound? | log | `game.sound`: `running` once the browser lets it |
| Did a phone fail or drop out? | logs, with `fsa.phone` | `phone.error`; `phone.lost`, with why; `phone.back`, with how long it was away |
| What happened, and when? | logs, level INFO | `page.state` (open, hidden, back, closed), `page.gpu`, `game.disc`, `game.start`, `game.stage` (with the seconds spent in the last one), `game.players` (and their controllers), `game.save`, `game.gba`, `phone.joined` |
| Was a phone turned away? | log | `phone.refused`: a wrong code, or four in already |
| Who played? | on everything | `deployment.environment.name`: `play`, or `test` under Playwright |
| Is telemetry itself being cut short? | counter | `fsa.telemetry.dropped`: at most 60 such spans, 30 problems and 120 activities a minute are kept |

A percentile is a guess within a bucket (`FRAME` and `WAIT` in `otel.js`). One that stays
at 95% of the smallest bucket, 0.095 ms, only says "faster than 0.1 ms": disc reads from
memory do. To see such a time, divide the metric's `_sum` by its `_count`.

`make test-record` checks that each of these arrives in Grafana, three tests between
them: a real game, the things a short game does not bring about, and the server.

### Which functions ran in a slow frame

Chrome has a [profiler for pages](https://developer.mozilla.org/en-US/docs/Web/API/JS_Self-Profiling_API)
that notes every 10 ms which function runs. It sees wasm functions by name, because the
build keeps its name section (`--profiling-funcs`). It needs the header `Document-Policy:
js-profiling`, which only `serve.py --otel` sends. `otel.js` keeps the samples that fall
in slow frames and sends them to **Pyroscope**, Grafana's store for profiles, which is in
the same container (port 4040): the dashboard's flame graph. They go straight there and not
through the collector, because OpenTelemetry's JavaScript kit has no profiles yet.

- A 50 ms frame gets about five samples. One is a hint; trust what many frames agree on.
- `(no code)`: the page was waiting, or Chrome was busy with something of its own.
- A function the compiler merged into its caller shows as the caller.
- They arrive up to 10 s late, and frames from the last seconds before the page closes come
  without functions. A browser without the profiler sends the spans as before.
- For the file and line, take a function's offset from `fsa.stack`: `make symbol AT=0x5752ba`
  uses the source map of the build in `build/web`, so it must be the build that was played.
  The line is where the function begins. Library code has none.

### Asking from the terminal: `gcx`

[`gcx`](https://github.com/grafana/gcx) (`brew install gcx`) asks Grafana for what is recorded.
It is optional. **It reports its own use to Grafana Labs unless told not to**, so before its
first run put this in `~/.config/gcx/config.yaml`; our Grafana needs no login:

```yaml
version: 1
diagnostics: { telemetry: disabled }
stacks:
  fsaport: { grafana: { server: "http://127.0.0.1:3000", org-id: 1 } }
contexts:
  fsaport:
    stack: fsaport
    datasources: { prometheus: prometheus, loki: loki, tempo: tempo, pyroscope: pyroscope }
current-context: fsaport
```

```sh
gcx profiles query '{service_name="fsaport"}' --profile-type process_cpu:cpu:nanoseconds:cpu:nanoseconds --since 1h -o table
gcx traces query '{name="frame.slow"}' --since 1h -o table
gcx logs query '{service_name="fsaport"} | fsa_event="game.error"' --since 1h -o table
```

Add `deployment_environment_name="play"` to leave out the tests' games.

### What is slow in general: `make perf`

`tests/playwright/perf.mjs` opens each stage, plays the same moves in it as fast as the
computer can, and prints the milliseconds of work a frame took, and in which functions.
A frame at normal speed has 16.7. The moves are the same every time, so run it before and
after a change, with nothing else running: the last run's times are shown beside the new
ones, and every run is kept in `build/perf`. It counts the processor's work only, not the
graphics card's.
`LOG=1` also shows what ran in each late frame. `PLAYERS=4` plays with four gamepads, each
moving its own Link, and adds `rooms`: all four in a cave, each with a screen of their own.

Found on 24 December 2026 (M4 Pro):

- One player walking: 1.2 to 1.8 ms a frame in every stage, 0.3 to 0.7 ms on the graphics
  card. Four players: 0.8 to 2.1 ms. With a processor slowed six times, four players in
  6-0 get 60 frames a second (52 before the next two).
- Four in a cave took 2.4 ms and take 1.6: their screens were drawn a second time, for a
  comparison (`?gbashots=1`) that nobody had asked for.
- Every draw sent the graphics card 30 matrices to use three (docs/PORTING.md, "Changes
  to Aurora").
- A stage nobody had opened on this computer yet froze for up to 1.2 s, as its shaders
  compiled one by one. Side by side it is 0.2 to 0.3 s. When the system knows them
  already, that costs the opening frame about 20 ms more than before.
- Late are the first two frames of a stage, 35 to 50 ms, when the page has just been opened.
  Some 10 ms of that is Chrome compiling some 560 functions on their first use (a Chrome
  trace shows them as `wasm.CompileLazy`). The profiler cannot see this: it puts the
  time on whichever function runs next, such as the one that writes the log. Later
  stages in the same page open in 5 to 8 ms, so in play it happens once.
- `OSGetTime` worked out the time zone on every call: 8% of the busy time at normal speed.
  Now once. `make perf` did not show it, because its fast mode has a clock of its own.
- At normal speed a frame takes 4 to 5 ms and not 1.6: probably because the processor
  slows down when it is mostly idle. Compare fast runs with fast runs only.

Found in a real game the same day (eight minutes, a MacBook and two phones, on battery
with a build running beside it):

- 59 frames of 0.05 to 0.23 s. Most were spent waiting, probably for one new
  shader: 50 to 80 ms each when repeated here with shaders the Mac had not seen. Now only an
  opening scene waits (docs/PORTING.md, "Changes to Aurora").
- Making the phones' pictures held up every other frame: at its slower moments the end
  of a frame took 5 ms with two phones, against 2 without. A worker makes them now.
- From finger to picture 77 ms on average. On one computer it was 46 ms in the middle
  case and is 35: a press no longer waits its turn for a picture.
- Phones were cut off six times, three of them 35 to 45 s after joining: probably they locked
  themselves. They now keep their screen on, and `phone.lost` says `hidden` if one was put
  away. **Not yet confirmed on a real phone.**

Not measured: bosses, the loading before a stage's first frame, slower computers
(only Chrome's 4 and 6 times slowed processor).

### The server, this computer and Chrome

`make record` also records these (`tools/telemetry.py`, service `fsaport-server`), with
OpenTelemetry's Python kit, which `uv` fetches and keeps apart from the system's Python.
Without `uv`, or with `python3 tools/serve.py --otel`, only the page is recorded.

| Question | Signal | Name |
|---|---|---|
| Is the computer busy? | gauges, counters | `system.cpu.utilization`, `system.memory.utilization`, `system.swap.usage`, `system.disk.io`, `system.network.io`, `.errors`, `system.filesystem.usage` (free) |
| Is Chrome? | gauges, by `fsa.process` | `fsa.browser.cpu` (1 is one core), `fsa.browser.memory`: all of Chrome, not only the game's tab |
| Is the server? | counter, gauge | `process.cpu.time`, `fsa.server.memory.peak` |
| Does it answer, and how fast? | histogram, counter | `http.server.request.duration` by `http.route` and status, `fsa.server.sent` |
| Did it fail? | log | `exception` |
| What goes through the phones' relay? | counter, gauge | `fsa.relay.io` by phone and direction, `fsa.relay.phones` |
| Who came and went? | logs | `server.start`, `.stop`, `relay.page`, `relay.phone`, `relay.refused` |
| What does the page download? | histogram, counter, from the page | `fsa.page.download.duration`, `.size`, by `fsa.file` and status; the disc has its own |

`psutil` reads the computer and Chrome because a container cannot: on a Mac, Docker runs
in a virtual machine, and sees that machine's processors, memory and processes instead.

Playwright's tests start the same server and page, so `make test-record` records all this
too. Phones' network addresses are never recorded.

### What is left out of the logs

`LINES` in `otel.js` lists what is sent from the page's log; to send another kind of
line, add it there. The whole log is long, and has the disc's name in it. Button
presses are not logged one by one (`fsa.phone.press.delay` counts the phones'). Two
things are taken out of what is sent, because recordings get around, in screenshots and
exports:

- **Bytes.** Aurora dumps the drawing commands around an error in hex, and those can be
  the game's own data. Four or more bytes become `[33 bytes #9f3a1c07]`: the same bytes
  always give the same number, so a repeat can be told. The log on the page (its Log
  button) has the dump whole.
- **The phones' join code and a phone's stored id**, which `phone.html` cuts out before
  it reports an error to the game page.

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
- **Batching** is sending many records together: here numbers every 10 s, spans
  every 5 s, and all of it when the page is hidden. `sendBeacon` is limited to
  [64 KiB](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon),
  which is plenty for one document.
- **Cost.** 1.7 microseconds a frame for `Module.fsaFrame` (20,000 calls in Chrome
  on this Mac), of a budget of 16,700. GPU timing and phones come on top. The
  whole of it does not show in the game: in stage 0-1 a frame took 2.13 ms without and
  2.03 ms with, a difference that is noise. `make test-parts T="recording costs"` measures it.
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
| WebGPU timestamp queries | real GPU time | Used: `fsa.gpu.frame.duration`. Works on this Mac. Chrome [rounds results to 100 microseconds](https://developer.chrome.com/blog/new-in-webgpu-121) unless a developer flag is set. |
| `?gputrace=1` | which WebGPU calls were made | Already here. Not a timer. |

Emscripten's "toolchain profiler" (`EMPROFILE`) times the **compiler**, not the game.

## Where the data goes

**OTLP over HTTP** is a POST to `/v1/traces`, `/v1/metrics` or `/v1/logs`,
normally on port 4318. Browsers
[cannot use the gRPC version](https://opentelemetry.io/docs/languages/js/exporters/#usage-in-the-browser).

**CORS.** The page is at `:8790` and the collector at `:4318`. A different port is
a different origin, so the browser first asks the collector for permission. The
container's collector allows any `http://` page.

[otel-lgtm](https://github.com/grafana/docker-otel-lgtm) is one container with a
collector, Prometheus (numbers), Tempo (traces), Loki (logs) and Grafana. It is
meant for development, and takes about 0.6 GB of memory. For looking into one
recording without Docker, [otel-desktop-viewer](https://github.com/CtrlSpice/otel-desktop-viewer)
listens on the same port and can stand in for it.

## A press, from the phone to the picture

```
phone.press          |==============================|   the phone's own clock: finger to picture
  .game              |=========|                        the game reads the pad and draws
  .encode                      |=====|                  the picture is made
  .show                              |==============|   Wi-Fi, the phone draws it, its answer
```

A phone numbers its presses (`i KEYS N`). The page follows one press at a time: it
waits until the game has read the pad again, sends `{"seen":N}` ahead of the next
picture, and the phone answers `k MS`, the time since press N. A press while
the Link is on the TV brings no picture, so it is not followed.

**Why no `traceparent` and no spans from the phone:** its clock and the Mac's can
differ by more than the whole delay. The total is therefore timed on the phone
alone and the parts on the page alone. The press's way to the page cannot be seen
by itself; the total includes it, and the picture puts it at the end.

## Playwright

`otel.spec.mjs` tests all of it against a collector of its own; it needs a build
with `make telemetry` but no disc, except for the cost test. The other suites run
without telemetry.

Safe to fail a test on: a crash, or memory growing without end. **Do not** fail on
milliseconds. The suites run with `?fast=1`, which drops the 60 Hz pacing, so
`fsa.frame.interval` means little there (a recorded one carries `fsa.fast=true`). Compare
`fsa.frame.game.duration` between runs on the same machine.

Playwright's own "trace viewer" is a different thing with the same name.

## Spans from inside the game (trial)

```sh
make record-cpp
```

It builds in `build/otel-cpp`, and the first time downloads opentelemetry-cpp 1.30.0. The trial has one measurement: `thread.wait`, when the
thread that draws a frame waits 5 ms or more in the middle of it. That time is
otherwise hidden in `fsa.frame.game.duration`. `block_current()`
(`platform/os_thread.cpp`) times it and `platform/otel/spans.cpp` makes the span.

| | Normal build | Trial |
|---|---|---|
| `fsa.wasm` | 7,917,603 bytes | 8,152,115 (3% more) |
| the same, compressed | 2,734,784 bytes | 2,776,762 (1.5% more) |
| one span | | about 2.2 microseconds |

Two things to know before adding more:

- **Give spans their times.** The kit's own clock here is `Date.now()`, in whole
  milliseconds and not on the page's timeline.
- **Allocate outside the game's heaps.** The kit uses `new`, which JSystem replaces;
  `spans.cpp` switches to `malloc` around it.

Keep it if `thread.wait` explains slow frames in real play. If it does not, delete
`spans.cpp` and what `FSA_OTEL_CPP` guards.

## Risks

- **Leaking data.** The address it sends to is fixed, so no link can send telemetry
  elsewhere. Never record disc bytes, the phone join code,
  the phone's stored id, or the disc's file name.
- **Changing what is measured.** The cost test above is the check.
- **Background tabs.** Chrome pauses animation frames in a hidden tab. Coming
  back would look like one enormous frame, so `otel.js` starts over on
  `visibilitychange`.
- **Losing the last 10 seconds.** `otel.js` sends what it has when the page is hidden
  or closed. A tab that is killed loses them.
- **Too many labels.** Each different label value makes a new series. Player
  number and stage are fine. Disc offsets and frame numbers are not.

## Not checked

- A real `thread.wait`: none has happened yet. (A long game is checked: 23 minutes of
  stage 0-1, played by the bot, arrived with all of its 77,100 frames.)
- More than two real phones. Two were recorded over Wi-Fi in a real game ("Found in a real
  game" above); the tests use phone pages on the same machine.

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
