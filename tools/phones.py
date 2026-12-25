"""Phones as controllers: the part of tools/serve.py --phones that phones reach.

Two listeners meet here. The game page (served to this machine only) opens
ws://127.0.0.1:PORT/phones; phones open http://THIS-MACHINE:8900/ and a
WebSocket back to it with the code from the game page's QR code. This listener
has the phone page and that socket and nothing else: no files, no disc.
With a certificate it is https:// and wss:// instead (docs/PHONE_GBA.md).

A phone has a seat, 0 to 3, and keeps it; which player it is, the game page says.
Phone -> game: the phone's text, with its seat put in front ("2 ...").
Game -> phone: the same, or binary: first byte the seat, rest a picture.
A phone that wants the whole screen with sound gets it by WebRTC, straight from
the game page; only the two messages that set that up pass through here.
"""
import base64, hashlib, hmac, http.server, ipaddress, json, re, secrets, select, socket, ssl, struct, threading, time

GUID = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'  # no 0/O, 1/I/L

class Closed(Exception):
    """Its text says why: the browser's close code, `silent`, or `cut`."""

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
        self.c, self.buf, self.limit, self.lock = handler.connection, bytearray(), limit, threading.Lock()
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
            # Not SSLSocket's own, which goes back to sending in the clear.
            socket.socket.shutdown(self.c, socket.SHUT_RDWR)
        except OSError:
            pass

    def close(self, code, why):
        self.send(struct.pack('>H', code) + why.encode(), 8)

    def _read(self, n):
        # Another thread may be sending, and OpenSSL must not read and write one
        # connection at once: read under the lock without waiting, wait without it.
        while len(self.buf) < n:
            try:
                with self.lock:
                    self.c.settimeout(0)
                    try:
                        data = self.c.recv(65536)
                    finally:
                        self.c.settimeout(8)
            except (ssl.SSLWantReadError, BlockingIOError):
                if select.select([self.c], [], [], 8)[0]:
                    continue
                raise Closed('silent')
            except OSError:
                raise Closed('cut')
            if not data:
                raise Closed('cut')
            self.buf += data
        data = bytes(self.buf[:n])
        del self.buf[:n]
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
                raise Closed('cut')  # browsers always mask; nothing here is that long
            mask, data = self._read(4), self._read(n)
            data = (int.from_bytes(data, 'big') ^ int.from_bytes((mask * (n // 4 + 1))[:n], 'big')).to_bytes(n, 'big')
            op = a & 15
            if op == 8:
                raise Closed(str(int.from_bytes(data[:2], 'big')) if data else '1005')
            if op == 9:
                self.send(data, 10)
            if op > 2:
                continue
            kind = op or kind
            parts.append(data)
            if a & 128:
                data = b''.join(parts)
                return data.decode('utf-8', 'replace') if kind == 1 else data

FOLLOW_S = 3

def lan_ip(to='192.0.2.1'):
    # The address other machines see: which interface a packet would leave by (none is sent).
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect((to, 9))
            return s.getsockname()[0]
        except OSError:
            return '127.0.0.1'

def tailscale_ip():
    """This computer's address on its Tailscale network, or ''."""
    ip = lan_ip('100.100.100.100')  # Tailscale's own DNS server, the same everywhere
    # Without Tailscale that is the ordinary address, which some networks also take from 100.64.0.0/10.
    return ip if ip != lan_ip() and ipaddress.ip_address(ip) in ipaddress.ip_network('100.64.0.0/10') else ''

class Hub:
    def __init__(self, port, name=None):
        self.name = name  # the certificate's, with TLS
        self.code = ''.join(secrets.choice(ALPHABET) for _ in range(6))
        self.port, self.lock = port, threading.Lock()
        self.host, self.phones, self.seats = None, [None] * 4, [None] * 4  # seats: who sat there last

    def url(self):
        return f'{"https" if self.name else "http"}://{self.name or lan_ip()}:{self.port}/#{self.code}'

    def far(self):
        """The address for a player elsewhere on the same Tailscale network, or ''."""
        ip = '' if self.name else tailscale_ip()  # a certificate is for its name only
        return ip and f'http://{ip}:{self.port}/#{self.code}'

    def warning(self):
        """Why phones will not get here, if that shows from this side; else ''."""
        ip = lan_ip()
        if ip.startswith('127.'):
            return 'This computer is not on a network, so phones cannot reach it.'
        if not self.name:
            return ''
        try:
            found = sorted({a[4][0] for a in socket.getaddrinfo(self.name, None, socket.AF_INET)})
        except OSError:
            return f'{self.name} has no address here. Its DNS record should be {ip}; if it is, this network blocks names for private addresses.'
        return '' if found in ([ip], [tailscale_ip()]) else f'{self.name} points to {", ".join(found)}, but this computer is {ip}. Change its DNS record.'

    def tell_host(self, text):
        host = self.host
        if host:
            host.send(text)

    def tell_address(self, ws):
        news = {'url': self.url(), 'far': self.far()}
        ws.send(json.dumps(news))
        warn = self.warning()  # after the address: looking the name up can take a while
        if warn:
            ws.send(json.dumps({**news, 'warn': warn}))
        return news['url'], news['far'], lan_ip()

    def follow_address(self, ws, sent):
        # This computer may join another network while the game runs.
        while self.host is ws:
            time.sleep(FOLLOW_S)
            if self.host is ws and sent != (self.url(), self.far(), lan_ip()):
                sent = self.tell_address(ws)

    def run_host(self, handler):
        """The game page's socket. The newest page wins."""
        ws = Socket(handler, 1 << 20)
        with self.lock:
            old, self.host = self.host, ws
            here = [i for i, p in enumerate(self.phones) if p]
        if old:
            old.close(4001, 'another game page took over')
        sent = self.tell_address(ws)
        threading.Thread(target=self.follow_address, args=(ws, sent), daemon=True).start()
        for i in here:
            ws.send(f'{i} join')
        try:
            while True:
                m = ws.recv()
                text = isinstance(m, str)
                seat = '0123'.find(m[0]) if text and m[1:2] == ' ' else 4 if text or not m else m[0]
                phone = self.phones[seat] if 0 <= seat < 4 else None
                if phone:
                    phone.send(m[2:] if text else m[1:])
        except Closed:
            pass
        with self.lock:
            if self.host is ws:
                self.host = None

    def run_phone(self, handler, code, who):
        ws = Socket(handler, 1 << 16)  # a WebRTC answer is some thousand bytes
        if not hmac.compare_digest(code.encode(), self.code.encode()):
            self.tell_host('refused 4003')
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
            self.tell_host('refused 4004')
            return ws.close(4004, 'four phones already')
        if old:
            old.close(4001, 'opened somewhere else')
        # Which of this computer's addresses the phone reached: its video goes there too.
        ws.send(json.dumps({'seat': seat, 'at': ws.c.getsockname()[0]}))
        self.tell_host(f'{seat} join')
        try:
            while True:
                m = ws.recv()
                if isinstance(m, str):
                    self.tell_host(f'{seat} {m}')
        except Closed as e:
            why = e
            ws.kill()  # before the handler closes it, with a picture perhaps on its way
        with self.lock:
            gone = self.phones[seat] is ws
            if gone:
                self.phones[seat] = None
        if gone:
            self.tell_host(f'{seat} leave {why}')

def local_page(handler):
    """Whether a request came from the game page itself: another site open in
    the same browser could also open a socket to 127.0.0.1."""
    host = handler.headers.get('Host') or ''
    return host.rsplit(':', 1)[0] in ('127.0.0.1', 'localhost') and handler.headers.get('Origin') == 'http://' + host

def start(bind, port, page_path, tls=None):
    """tls: (certificate chain file, key file, host name), or None for plain http."""
    class PhoneHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        timeout = 30
        def handle(self):
            try:
                super().handle()
            except OSError:
                pass  # went away, or did not speak TLS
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
    hub = Hub(server.server_address[1], tls and tls[2])
    if tls:
        cert, key, name = tls
        room = 53 - len(hub.url()) + len(name)  # what the page's QR code holds
        if not re.fullmatch(r'[A-Za-z0-9.-]+', name) or len(name) > room:
            raise SystemExit(f'phones: {name!r} is not a host name of at most {room} characters')
        try:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
        except OSError as e:
            raise SystemExit(f'phones: cannot use {cert} with {key}: {e}')
        # The handshake waits for the connection's own thread: here, one silent
        # client would keep everyone else out.
        server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if tls:
        # Join once as a phone would, to find a wrong name or an old certificate now.
        client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        client.load_verify_locations(cert)
        client.verify_flags |= 0x80000  # VERIFY_X509_PARTIAL_CHAIN; Python 3.9 has no name for it
        try:
            with socket.create_connection(server.server_address, 5) as s, client.wrap_socket(s, server_hostname=name) as c:
                hub.until = c.getpeercert()['notAfter']
        except ssl.SSLCertVerificationError as e:
            raise SystemExit(f'phones: {cert} does not work for {name}: {e.verify_message}')
    return hub
