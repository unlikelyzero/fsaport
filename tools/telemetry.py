"""What tools/serve.py --otel records about itself, the phones' relay, this computer and
Chrome, with OpenTelemetry's Python kit (docs/OBSERVABILITY.md). `make record` brings the
kit (otel-requirements.txt); without it serve.py runs all the same and only the page records.

psutil is for what the collector's container cannot see: on a Mac, Docker runs in a virtual
machine, and measures that. This process itself needs only the standard library.
"""
import atexit, datetime, logging, os, re, resource, shutil, signal, sys, time

import psutil
from opentelemetry.exporter.otlp.proto.http.log_exporter import OTLPLogExporter
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.instrumentation.system_metrics import SystemMetricsInstrumentor
from opentelemetry.logs import SeverityNumber
from opentelemetry.metrics import Observation
from opentelemetry.sdk.logs import LoggerProvider
from opentelemetry.sdk.logs.export import BatchLogRecordProcessor
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.resources import Resource

# Said here, not left to OTEL_EXPORTER_OTLP_ENDPOINT: that may be set for another program,
# and point elsewhere. The tests set FSA_OTEL_*.
TO = os.environ.get('FSA_OTEL_TO', 'http://127.0.0.1:4318') + '/v1/'
os.environ['NO_PROXY'] = os.environ['no_proxy'] = '127.0.0.1'
logging.getLogger('opentelemetry').setLevel(logging.CRITICAL)  # no collector: serve.py has said so

WAIT = [.0005, .001, .002, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5]
BROWSER = re.compile(r'Google Chrome|Chromium|chrome|Microsoft Edge')
kinds = {}  # process id -> what Chrome started it for

def start(handler, phones, hub, port):
    about = Resource.create({
        'service.name': 'fsaport-server',
        'service.instance.id': datetime.datetime.now().strftime('%Y%m%d-%H%M%S-') + str(port),
        'deployment.environment.name': os.environ.get('FSA_OTEL_WHO', 'play'),
    })
    meters = MeterProvider([PeriodicExportingMetricReader(OTLPMetricExporter(endpoint=TO + 'metrics', timeout=2), export_interval_millis=10000)], about)
    loggers = LoggerProvider(resource=about)
    loggers.add_log_record_processor(BatchLogRecordProcessor(OTLPLogExporter(endpoint=TO + 'logs', timeout=2)))
    meter, logger = meters.get_meter('fsaport'), loggers.get_logger('fsaport')

    def event(name, text, level='INFO', **more):
        logger.emit(timestamp=time.time_ns(), severity_number=SeverityNumber[level], severity_text=level, body=text,
                    event_name=name, attributes={'fsa.event': name, **more})

    def gauge(name, unit, read, kind=meter.create_observable_gauge):
        kind(name, [lambda _: [Observation(v, a) for v, a in read()]], unit)
    counter = meter.create_observable_counter

    #---- this computer, and Chrome ---------------------------------------------
    SystemMetricsInstrumentor(config={
        'system.cpu.utilization': ['user', 'system'], 'system.memory.utilization': ['used'], 'system.swap.usage': ['used'],
        'system.disk.io': ['read', 'write'], 'system.network.io': ['transmit', 'receive'], 'system.network.errors': ['transmit', 'receive'],
    }).instrument(meter_provider=meters)
    gauge('system.filesystem.usage', 'By', lambda: [(shutil.disk_usage('.').free, {'state': 'free'})])
    cpu, memory = {}, {}
    def chrome():
        cpu.clear(); memory.clear()
        for p in psutil.process_iter(['name']):      # keeps its objects, so cpu_percent has a last time
            if not BROWSER.match(p.info['name'] or ''):
                continue
            try:
                if p.pid not in kinds:
                    kinds[p.pid] = next((a[7:] for a in p.cmdline() if a.startswith('--type=')), 'browser')
                kind = kinds[p.pid]
                cpu[kind] = cpu.get(kind, 0) + p.cpu_percent() / 100
                memory[kind] = memory.get(kind, 0) + p.memory_info().rss
            except psutil.Error:
                pass                                 # it has just ended
        return [(v, {'fsa.process': k}) for k, v in cpu.items()]
    gauge('fsa.browser.cpu', '{cpu}', chrome)        # 1: one core busy
    gauge('fsa.browser.memory', 'By', lambda: [(v, {'fsa.process': k}) for k, v in memory.items()])   # just read, above

    #---- this server -------------------------------------------------------------
    gauge('process.cpu.time', 's', lambda: [(time.process_time(), {})], counter)
    peak = 1 if sys.platform == 'darwin' else 1024   # its unit differs
    gauge('fsa.server.memory.peak', 'By', lambda: [(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * peak, {})])
    took = meter.create_histogram('http.server.request.duration', 's', explicit_bucket_boundaries_advisory=WAIT)
    size = meter.create_counter('fsa.server.sent', 'By')

    def watch(verb):
        do = getattr(handler, 'do_' + verb)
        def timed(self):
            self.status, self.length, t = 0, 0, time.perf_counter()
            try:
                do(self)
            except ConnectionError:
                raise                                # the browser changed its mind
            except Exception as e:
                self.status = 500
                logger.emit(timestamp=time.time_ns(), severity_number=SeverityNumber.ERROR, severity_text='ERROR', body=f'{type(e).__name__}: {e}',
                            event_name='exception', attributes={'fsa.event': 'exception'}, exception=e)
                raise
            finally:
                if self.status != 101:               # a socket, open as long as the game
                    path = self.path.split('?')[0]
                    route = {'http.route': path if self.status < 400 else '(refused)', 'http.request.method': verb, 'http.response.status_code': self.status}
                    took.record(time.perf_counter() - t, route)
                    if verb == 'GET':
                        size.add(self.length, {'http.route': route['http.route']})
        setattr(handler, 'do_' + verb, timed)
    for verb in ('GET', 'HEAD', 'POST'):
        watch(verb)
    say, head = handler.send_response, handler.send_header
    def send_response(self, code, *a):
        self.status = int(code)
        say(self, code, *a)
    def send_header(self, name, value):
        if name == 'Content-Length':
            self.length = int(value)
        head(self, name, value)
    handler.send_response, handler.send_header = send_response, send_header

    #---- the phones' relay ---------------------------------------------------------
    if hub:
        # Listens in from here, so phones.py knows nothing of this. Everything a phone says
        # goes through tell_host, with its seat in front.
        passed = meter.create_counter('fsa.relay.io', 'By')
        tell, send, run = hub.tell_host, phones.Socket.send, hub.run_host
        def tell_host(text):
            seat, _, what = text.partition(' ')
            if seat == 'refused':
                event('relay.refused', 'A phone was refused: ' + {'4003': 'wrong or old code'}.get(what, 'four are in already'), 'WARN')
            else:
                phone = {'fsa.phone': int(seat) + 1}
                if what == 'join' or what.startswith('leave'):
                    event('relay.phone', f'Phone {int(seat) + 1} ' + ('connected' if what == 'join' else f'gone: {what[6:]}'), **phone)
                passed.add(len(what), {**phone, 'direction': 'from_phone'})
            tell(text)
        def socket_send(self, data, op=None):
            if self in hub.phones:
                passed.add(len(data), {'fsa.phone': hub.phones.index(self) + 1, 'direction': 'to_phone'})
            send(self, data, op)
        def run_host(request):
            event('relay.page', 'A game page connected')
            try:
                run(request)
            finally:
                event('relay.page', 'A game page is gone')
        hub.tell_host, hub.run_host, phones.Socket.send = tell_host, run_host, socket_send
        gauge('fsa.relay.phones', '{phone}', lambda: [(sum(p is not None for p in hub.phones), {})])

    event('server.start', 'The server started' + (', with phones' if hub else ''))
    def stop():
        event('server.stop', 'The server stopped')
        loggers.shutdown()
        meters.shutdown(timeout_millis=3000)
    atexit.register(stop)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # or atexit is skipped
