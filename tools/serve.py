#!/usr/bin/env python3
"""Serve build/web with HTTP Range support (the page reads the disc in blocks).

    python3 tools/serve.py [--port 8790] [--dir build/web] [--iso path/to/your.iso]

With --logs DIR the page's log is collected: it POSTs its lines to /log and
each page load lands in DIR/<time>-<id>.log (DIR/latest.log points at the
newest). Only for this machine's own test server.

With --iso the image is also served at /local.iso, for testing with
http://127.0.0.1:8790/?iso=local.iso. Local testing only: never expose a disc.

With --record-manifest a page opened with ?discrecord=1 POSTs the disc blocks
the game read to /disc-manifest, merged into disc-manifest.json in --dir; pages
then fetch those blocks up front and read the rest on demand. The manifest is
block numbers only, no disc data.

With --diag DIR the page's diagnostics streams (platform/diag.cpp) are kept:
each POST to /diag is "<run>\t<name>\n" then JSON lines, appended to
DIR/<run>/<name>.jsonl.

With --otel every game played from this server is recorded: the page gets
fsa_otel.js (make telemetry), which sends OpenTelemetry data to a
collector on this machine, port 4318 (docs/OBSERVABILITY.md, tools/grafana).
Started by `make record`, it also records itself and this computer (tools/telemetry.py).

With --phones, phones on the same network can join as controllers: the page
gets a Phones button with a QR code. They reach a second port (8900, or
--phones-port) that has the phone page only (tools/phones.py); this server,
with the disc, still answers this machine alone. That port speaks https with
--phones-cert FULLCHAIN.pem --phones-key KEY.pem --phones-host NAME, where NAME
is in the certificate and points to this machine (docs/PHONE_GBA.md)."""
import argparse, datetime, http.server, json, os, re, socket, threading

class Handler(http.server.SimpleHTTPRequestHandler):
    # Keep-alive, so the page's many range reads reuse their connections.
    protocol_version = 'HTTP/1.1'
    iso = None
    def translate_path(self, path):
        if self.iso and path.split('?')[0] == '/local.iso':
            return self.iso
        return super().translate_path(path)
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Accept-Ranges', 'bytes')
        super().end_headers()
    def guess_type(self, path):
        return 'application/wasm' if str(path).endswith('.wasm') else super().guess_type(path)
    hub = None
    otel = False
    def do_GET(self):
        if self.path == '/phones':
            if not self.hub:
                return self.send_error(404)
            if (self.headers.get('Upgrade') or '').lower() != 'websocket':
                self.send_response(204)  # the page asking whether there is one
                return self.end_headers()
            if not phones.local_page(self):
                return self.send_error(403)
            return self.hub.run_host(self)
        if self.otel and self.path.split('?')[0] in ('/', '/index.html'):
            with open('index.html', 'rb') as f:
                page = f.read().replace(b'<!-- otel -->', b'<script src="fsa_otel.js"></script>')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.send_header('Document-Policy', 'js-profiling')  # Chrome's profiler, for slow frames
            self.send_header('Content-Length', str(len(page)))
            self.end_headers()
            return self.wfile.write(page)
        rng = self.headers.get('Range')
        path = self.translate_path(self.path)
        m = re.match(r'bytes=(\d+)-(\d*)', rng or '')
        if not m or not os.path.isfile(path):
            return super().do_GET()
        size = os.path.getsize(path)
        start = int(m.group(1)); end = min(int(m.group(2) or size - 1), size - 1)
        if start > end:
            self.send_response(416)
            self.send_header('Content-Range', f'bytes */{size}')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        self.send_response(206)
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        self.send_header('Content-Length', str(end - start + 1))
        self.end_headers()
        with open(path, 'rb') as f:
            self.wfile.flush()
            self.connection.sendfile(f, start, end - start + 1)
    def copyfile(self, source, outputfile):
        # sendfile: the whole image goes out several times faster than
        # through copyfileobj's small buffer.
        outputfile.flush()
        self.connection.sendfile(source)
    def log_message(self, *a):
        pass

    logs = None
    lock = threading.Lock()
    files = {}
    record_manifest = False
    def post_manifest(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > 1 << 20:
            self.send_error(413)
            return
        try:
            got = json.loads(self.rfile.read(n))
            size, gid = int(got['size']), str(got['id'])[:16]
            block = int(got['block'])
            blocks = {int(b) for b in got['blocks']}
        except (ValueError, KeyError, TypeError):
            self.send_error(400)
            return
        with self.lock:
            old = None
            try:
                with open('disc-manifest.json') as f:
                    old = json.load(f)
            except (OSError, ValueError):
                pass
            if old and old.get('size') == size and old.get('id') == gid and old.get('block') == block:
                blocks |= set(old.get('blocks', []))
            out = {'id': gid, 'size': size, 'block': block, 'blocks': sorted(blocks)}
            with open('disc-manifest.json.tmp', 'w') as f:
                json.dump(out, f)
            os.replace('disc-manifest.json.tmp', 'disc-manifest.json')
        self.send_response(204)
        self.end_headers()

    diag = None
    def post_diag(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > 8 << 20:
            self.send_error(413)
            return
        body = self.rfile.read(n).decode('utf-8', 'replace')
        head, _, lines = body.partition('\n')
        run, _, name = head.partition('\t')
        run = re.sub(r'[^A-Za-z0-9-]', '', run)[:48] or 'anon'
        name = re.sub(r'[^A-Za-z0-9_-]', '', name)[:48] or 'misc'
        with self.lock:
            d = os.path.join(self.diag, run)
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, name + '.jsonl'), 'a') as f:
                f.write(lines if lines.endswith('\n') else lines + '\n')
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        if self.path.split('?')[0] == '/diag' and self.diag:
            self.post_diag()
            return
        if self.path.split('?')[0] == '/disc-manifest' and self.record_manifest:
            self.post_manifest()
            return
        if self.path.split('?')[0] != '/log' or not self.logs:
            self.send_error(404)
            return
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > 1 << 20:
            self.send_error(413)
            return
        body = self.rfile.read(n).decode('utf-8', 'replace')
        sid, _, text = body.partition('\n')
        sid = re.sub(r'[^A-Za-z0-9-]', '', sid)[:32] or 'anon'
        with self.lock:
            name = self.files.get(sid)
            if name is None:
                stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
                name = self.files[sid] = os.path.join(self.logs, f'{stamp}-{sid}.log')
                latest = os.path.join(self.logs, 'latest.log')
                try:
                    os.remove(latest)
                except FileNotFoundError:
                    pass
                os.symlink(os.path.basename(name), latest)
            with open(name, 'a') as f:
                f.write(text if text.endswith('\n') else text + '\n')
        self.send_response(204)
        self.end_headers()

ap = argparse.ArgumentParser()
ap.add_argument('--port', type=int, default=8790)
ap.add_argument('--dir', default='build/web')
ap.add_argument('--iso')
ap.add_argument('--logs')
ap.add_argument('--record-manifest', action='store_true')
ap.add_argument('--diag')
ap.add_argument('--otel', action='store_true')
ap.add_argument('--phones', action='store_true')
ap.add_argument('--phones-port', type=int, default=8900)
ap.add_argument('--phones-bind', default='0.0.0.0')
ap.add_argument('--phones-cert')
ap.add_argument('--phones-key')
ap.add_argument('--phones-host')
a = ap.parse_args()
tls = (a.phones_cert, a.phones_key, a.phones_host)
if any(tls) and not (a.phones and all(tls)):
    ap.error('--phones-cert, --phones-key and --phones-host go together, with --phones')
tls = (os.path.abspath(tls[0]), os.path.abspath(tls[1]), tls[2]) if any(tls) else None
if a.diag:
    Handler.diag = os.path.abspath(a.diag)
    os.makedirs(Handler.diag, exist_ok=True)
Handler.record_manifest = a.record_manifest
Handler.iso = os.path.abspath(a.iso) if a.iso else None
if a.logs:
    Handler.logs = os.path.abspath(a.logs)
    os.makedirs(Handler.logs, exist_ok=True)
os.chdir(a.dir)
if a.otel:
    if not os.path.exists('fsa_otel.js'):
        ap.error(f'--otel needs fsa_otel.js in {a.dir}: make telemetry BUILD={a.dir}')
    Handler.otel = True
    try:
        socket.create_connection(('127.0.0.1', 4318), 1).close()
        print('otel: recording; dashboard at http://127.0.0.1:3000/d/fsaport', flush=True)
    except OSError:
        print('otel: NOTHING IS BEING RECORDED until Grafana runs:\n'
              '      make grafana', flush=True)
if a.phones:
    import phones
    Handler.hub = phones.start(a.phones_bind, a.phones_port, os.path.abspath('phone.html'), tls)
    print('phones:', Handler.hub.url(), flush=True)
    if tls:
        print('phones: certificate valid until', Handler.hub.until, flush=True)
    if Handler.hub.warning():
        print('phones:', Handler.hub.warning(), flush=True)
if a.otel:
    try:
        import telemetry
    except ImportError as e:
        print(f'otel: only the page is recorded, not this server or computer ({e}): use make record', flush=True)
    else:
        telemetry.start(Handler, a.phones and phones, Handler.hub, a.port)
try:
    http.server.ThreadingHTTPServer(('127.0.0.1', a.port), Handler).serve_forever()
except KeyboardInterrupt:
    pass
