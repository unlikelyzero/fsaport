"""Phones as controllers: the part of tools/serve.py --phones that phones reach.

Two listeners meet here. The game page (served to this machine only) opens
ws://127.0.0.1:PORT/phones; phones open http://THIS-MACHINE:8900/ and a
WebSocket back to it with the code from the game page's QR code. This listener
has the phone page and that socket and nothing else: no files, no disc.

Phone -> game: the phone's text, with its player number put in front ("2 ...").
Game -> phone: binary messages, first byte the player number, rest a picture.
"""
import base64, hashlib, hmac, http.server, json, os, secrets, socket, struct, threading

GUID = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'  # no 0/O, 1/I/L

class Closed(Exception):
    pass

class Socket:
    """One WebSocket, server side (RFC 6455; no extensions)."""
    def __init__(self, handler, limit):
        key = (handler.headers.get('Sec-WebSocket-Key') or '').encode()
        accept = base64.b64encode(hashlib.sha1(key + GUID).digest()).decode()
        handler.send_response(101)
        handler.send_header('Upgrade', 'websocket')
        handler.send_header('Connection', 'Upgrade')
        handler.send_header('Sec-WebSocket-Accept', accept)
        handler.end_headers()
        handler.wfile.flush()
        handler.close_connection = True
        self.r, self.c, self.limit, self.lock = handler.rfile, handler.connection, limit, threading.Lock()
        self.c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        # A phone that went away without a word is noticed by its silence (the
        # page says something every 2 s), and one that stops reading by the send.
        self.c.settimeout(8)

    def send(self, data, op=None):
        op = op or (1 if isinstance(data, str) else 2)
        data = data.encode() if isinstance(data, str) else data
        n = len(data)
        head = bytes([0x80 | op]) + (bytes([n]) if n < 126 else struct.pack('>BH', 126, n) if n < 65536 else struct.pack('>BQ', 127, n))
        try:
            with self.lock:
                self.c.sendall(head + data)
        except OSError:
            self.kill()

    def kill(self):
        try:
            self.c.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    def close(self, code, why):
        self.send(struct.pack('>H', code) + why.encode(), 8)

    def _read(self, n):
        try:
            data = self.r.read(n)
        except (OSError, ValueError):
            raise Closed
        if len(data) < n:
            raise Closed
        return data

    def recv(self):
        """The next message, str or bytes; raises Closed."""
        parts, kind = [], 0
        while True:
            a, b = self._read(2)
            n = b & 127
            if n == 126:
                n = struct.unpack('>H', self._read(2))[0]
            elif n == 127:
                n = struct.unpack('>Q', self._read(8))[0]
            if not b & 128 or n + sum(map(len, parts)) > self.limit:
                raise Closed  # browsers always mask; nothing here is that long
            mask, data = self._read(4), self._read(n)
            data = (int.from_bytes(data, 'big') ^ int.from_bytes((mask * (n // 4 + 1))[:n], 'big')).to_bytes(n, 'big')
            op = a & 15
            if op == 8:
                raise Closed
            if op == 9:
                self.send(data, 10)
            if op > 2:
                continue
            kind = op or kind
            parts.append(data)
            if a & 128:
                data = b''.join(parts)
                return data.decode('utf-8', 'replace') if kind == 1 else data

class Hub:
    def __init__(self, port):
        self.code = ''.join(secrets.choice(ALPHABET) for _ in range(6))
        self.port, self.lock = port, threading.Lock()
        self.host, self.phones, self.seats = None, [None] * 4, [None] * 4  # seats: who sat there last

    def url(self):
        # The address other machines see: which interface a packet would leave by (none is sent).
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(('192.0.2.1', 9))
            ip = s.getsockname()[0]
        except OSError:
            ip = '127.0.0.1'
        finally:
            s.close()
        return f'http://{ip}:{self.port}/#{self.code}'

    def tell_host(self, text):
        host = self.host
        if host:
            host.send(text)

    def run_host(self, handler):
        """The game page's socket. The newest page wins."""
        ws = Socket(handler, 1 << 20)
        with self.lock:
            old, self.host = self.host, ws
            here = [i for i, p in enumerate(self.phones) if p]
        if old:
            old.close(4001, 'another game page took over')
        ws.send(json.dumps({'url': self.url()}))
        for i in here:
            ws.send(f'{i} join')
        try:
            while True:
                m = ws.recv()
                if isinstance(m, bytes) and m and m[0] < 4:
                    phone = self.phones[m[0]]
                    if phone:
                        phone.send(m[1:])
        except Closed:
            pass
        with self.lock:
            if self.host is ws:
                self.host = None

    def run_phone(self, handler, code, who):
        ws = Socket(handler, 512)
        if not hmac.compare_digest(code.encode(), self.code.encode()):
            return ws.close(4003, 'wrong code')
        with self.lock:
            # Its own seat again, else a seat nobody has had, else any empty one.
            free = [i for i in range(4) if self.phones[i] is None]
            seat = next((i for i in range(4) if who and self.seats[i] == who), None)
            if seat is None:
                seat = next((i for i in free if self.seats[i] is None), free[0] if free else None)
            if seat is not None:
                old, self.phones[seat], self.seats[seat] = self.phones[seat], ws, who
        if seat is None:
            return ws.close(4004, 'four players already')
        if old:
            old.close(4001, 'opened somewhere else')
        ws.send(json.dumps({'player': seat}))
        self.tell_host(f'{seat} join')
        try:
            while True:
                m = ws.recv()
                if isinstance(m, str):
                    self.tell_host(f'{seat} {m}')
        except Closed:
            pass
        with self.lock:
            gone = self.phones[seat] is ws
            if gone:
                self.phones[seat] = None
        if gone:
            self.tell_host(f'{seat} leave')

def local_page(handler):
    """Whether a request came from the game page itself: another site open in
    the same browser could also open a socket to 127.0.0.1."""
    host = handler.headers.get('Host') or ''
    return host.rsplit(':', 1)[0] in ('127.0.0.1', 'localhost') and handler.headers.get('Origin') == 'http://' + host

def start(bind, port, page_path):
    class PhoneHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        timeout = 30
        def do_GET(self):
            path, _, query = self.path.partition('?')
            if path == '/join' and (self.headers.get('Upgrade') or '').lower() == 'websocket':
                code, _, who = query.partition('.')
                return hub.run_phone(self, code[:16], who[:40])
            if path != '/':
                return self.send_error(404)
            with open(page_path, 'rb') as f:
                body = f.read()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            self.wfile.write(body)
        def log_message(self, *a):
            pass
    server = http.server.ThreadingHTTPServer((bind, port), PhoneHandler)
    hub = Hub(server.server_address[1])
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return hub
