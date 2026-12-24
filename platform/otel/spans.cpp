// Spans made inside the game with OpenTelemetry's C++ kit: the FSA_OTEL_CPP trial build
// (docs/OBSERVABILITY.md). The kit's own senders need threads and sockets, so finished
// spans go to the page, whose JavaScript kit sends them (otel.js, fsaSpan).
#include <emscripten.h>

#include <chrono>
#include <memory>

#include "opentelemetry/sdk/trace/exporter.h"
#include "opentelemetry/sdk/trace/simple_processor_factory.h"
#include "opentelemetry/sdk/trace/span_data.h"
#include "opentelemetry/sdk/trace/tracer_provider.h"
#include "opentelemetry/sdk/trace/tracer_provider_factory.h"
#include "opentelemetry/trace/tracer.h"

namespace sdk = opentelemetry::sdk;
namespace api = opentelemetry::trace;
namespace nostd = opentelemetry::nostd;

// start: ms since 1970. trace, span: hex, not terminated.
EM_JS(void, fsa_js_span, (const char* name, int length, double start, double ms, const char* trace, const char* span, int thread), {
  Module.fsaSpan(UTF8ToString(name, length), start, ms, UTF8ToString(trace, 32), UTF8ToString(span, 16), thread);
});
EM_JS(double, fsa_js_origin, (), { return performance.timeOrigin; });
EM_JS(int, fsa_js_recording, (), { return Module.fsaSpan ? 1 : 0; });

namespace {
class ToPage final : public sdk::trace::SpanExporter {
  std::unique_ptr<sdk::trace::Recordable> MakeRecordable() noexcept override {
    return std::make_unique<sdk::trace::SpanData>();
  }
  sdk::common::ExportResult Export(const nostd::span<std::unique_ptr<sdk::trace::Recordable>>& spans) noexcept override {
    for (auto& r : spans) {
      auto& s = static_cast<sdk::trace::SpanData&>(*r);
      char trace[32], span[16];
      s.GetTraceId().ToLowerBase16(trace);
      s.GetSpanId().ToLowerBase16(span);
      auto thread = s.GetAttributes().find("fsa.thread");
      fsa_js_span(s.GetName().data(), (int)s.GetName().size(), s.GetStartTime().time_since_epoch().count() / 1e6,
                  s.GetDuration().count() / 1e6, trace, span,
                  thread == s.GetAttributes().end() ? -1 : nostd::get<int32_t>(thread->second));
    }
    return sdk::common::ExportResult::kSuccess;
  }
  bool ForceFlush(std::chrono::microseconds) noexcept override { return true; }
  bool Shutdown(std::chrono::microseconds) noexcept override { return true; }
};

api::Tracer& tracer() {
  static auto provider = sdk::trace::TracerProviderFactory::Create(
      sdk::trace::SimpleSpanProcessorFactory::Create(std::unique_ptr<sdk::trace::SpanExporter>(new ToPage)));
  static auto t = provider->GetTracer("fsaport.game");
  return *t;
}
}  // namespace

// Above 0, `new` is malloc and not the game's heap (HostAllocScope in platform.h,
// which needs the game's headers).
extern "C" int fsa_host_alloc_depth;

// A thread waited. from, to: emscripten_get_now().
extern "C" void fsa_otel_wait(double from, double to, int thread) {
  if (!fsa_js_recording())
    return;
  struct Host {
    Host() { fsa_host_alloc_depth++; }
    ~Host() { fsa_host_alloc_depth--; }
  } host;
  // Not the kit's own clock: Date.now(), whole milliseconds, not the page's timeline.
  using std::chrono::nanoseconds;
  static const double origin = fsa_js_origin();
  api::StartSpanOptions start;
  start.start_system_time = opentelemetry::common::SystemTimestamp(nanoseconds((int64_t)((origin + from) * 1e6)));
  start.start_steady_time = opentelemetry::common::SteadyTimestamp(nanoseconds((int64_t)(from * 1e6)));
  api::EndSpanOptions end;
  end.end_steady_time = opentelemetry::common::SteadyTimestamp(nanoseconds((int64_t)(to * 1e6)));
  tracer().StartSpan("thread.wait", {{"fsa.thread", (int32_t)thread}}, start)->End(end);
}

// n waits of 10 ms, for the test and for timing this file (otel.spec.mjs).
extern "C" EMSCRIPTEN_KEEPALIVE void fsa_otel_test(int n) {
  for (int i = 0; i < n; i++)
    fsa_otel_wait(1000 + i, 1010 + i, 1);
}
