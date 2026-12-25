"""python3 tools/phones_test.py: the relay (phones.py) with made-up phones, on 127.0.0.1,
plain and then with a throwaway certificate (needs the openssl command)."""
import base64, json, os, socket, ssl, struct, subprocess, tempfile, threading, time, phones

trust = None                                      # a client's TLS context, in the second round
def connect(port):
    s = socket.create_connection(('127.0.0.1', port), 3)
    return trust.wrap_socket(s, server_hostname='phones.test') if trust else s

class Client:
    def __init__(self, port, path):
        self.s = connect(port)
        self.f = self.s.makefile('rb')
        self.s.sendall(f'GET {path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {base64.b64encode(os.urandom(16)).decode()}\r\n\r\n'.encode())
        assert b'101' in self.f.readline()
        while self.f.readline().strip():
            pass
    def send(self, data):
        op, data = (1, data.encode()) if isinstance(data, str) else (2, data)
        mask, n = os.urandom(4), len(data)
        head = bytes([128 | op]) + (bytes([128 | n]) if n < 126 else struct.pack('>BH', 254, n) if n < 65536 else struct.pack('>BQ', 255, n))
        self.s.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))
    def recv(self):
        a, n = self.f.read(2)
        n = struct.unpack('>H', self.f.read(2))[0] if n == 126 else struct.unpack('>Q', self.f.read(8))[0] if n == 127 else n
        data = self.f.read(n)
        return ('close', struct.unpack('>H', data[:2])[0]) if a & 15 == 8 else data.decode() if a & 15 == 1 else data

class FakeHost:
    def __init__(self):
        self.got = []
    def send(self, text):
        self.got.append(text)
    def wait(self, text):
        end = time.time() + 3
        while text not in self.got:
            assert time.time() < end, (text, self.got)
            time.sleep(0.01)

def check(tls=None):
    hub = phones.start('127.0.0.1', 0, __file__, tls)
    host = hub.host = FakeHost()
    join = lambda who, code=None: Client(hub.port, f'/join?{code or hub.code}.{who}')

    assert join('x', 'WRONG1').recv() == ('close', 4003)
    host.wait('refused 4003')
    four = [join(f'phone{i}') for i in range(4)]
    seats = [json.loads(c.recv())['seat'] for c in four]
    assert sorted(seats) == [0, 1, 2, 3]
    four[0].send('x' * 20000)                     # as long as a WebRTC answer, and more
    host.wait(f'{seats[0]} ' + 'x' * 20000)
    assert join('fifth').recv() == ('close', 4004)
    host.wait('refused 4004')
    four[1].send('i 17')
    host.wait(f'{seats[1]} i 17')
    picture = os.urandom(70000)                   # every length form, both ways
    hub.phones[seats[2]].send(picture)
    assert four[2].recv() == picture
    socket.socket.shutdown(four[3].s, socket.SHUT_RDWR)       # gone without a word
    host.wait(f'{seats[3]} leave cut')
    assert json.loads(join('phone3').recv()) == {'seat': seats[3], 'at': '127.0.0.1'}   # its own seat back
    for path in ('/local.iso', '/../serve.py', '/index.html'):
        s = connect(hub.port)
        s.sendall(f'GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'.encode())
        assert b' 404 ' in s.recv(100), path
    # Both ways at once: the relay sends from one thread and reads in another.
    n, big = 300, os.urandom(40000)
    phone = hub.phones[seats[2]]
    threading.Thread(target=lambda: [phone.send(big) for _ in range(n)]).start()
    for i in range(n):
        assert four[2].recv() == big
        four[2].send(f'i {i}')
    host.wait(f'{seats[2]} i {n - 1}')
    return hub

class Req:
    def __init__(self, **h): self.headers = h
assert phones.local_page(Req(Host='127.0.0.1:8790', Origin='http://127.0.0.1:8790'))
assert not phones.local_page(Req(Host='127.0.0.1:8790', Origin='https://example.com'))
assert not phones.local_page(Req(Host='evil.test:8790', Origin='http://evil.test:8790'))

assert check().url().startswith('http://')

def refused(*tls):
    try:
        phones.start('127.0.0.1', 0, __file__, tls)
    except SystemExit as e:
        return str(e)
with tempfile.TemporaryDirectory() as d:
    cert, key = d + '/cert.pem', d + '/key.pem'
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=phones.test',
                    '-addext', 'subjectAltName=DNS:phones.test', '-keyout', key, '-out', cert], check=True, capture_output=True)
    trust = ssl.create_default_context(cafile=cert)
    hub = check((cert, key, 'phones.test'))
    assert hub.url() == f'https://phones.test:{hub.port}/#{hub.code}'
    # Neither a client that says nothing nor one that speaks http keeps others out.
    silent = socket.create_connection(('127.0.0.1', hub.port), 3)
    plain = socket.create_connection(('127.0.0.1', hub.port), 3)
    plain.sendall(b'GET / HTTP/1.1\r\nHost: x\r\n\r\n')
    try:
        assert not plain.recv(100).startswith(b'HTTP')
    except ConnectionResetError:
        pass
    assert connect(hub.port).version() >= 'TLSv1.2'
    assert 'does not work for other.test' in refused(cert, key, 'other.test')
    assert 'at most' in refused(cert, key, 'a' * 40 + '.test')
    assert 'cannot use' in refused(cert, cert, 'phones.test')

# What the panel says when the name does not lead here.
ips = {'192.0.2.1': '192.168.1.7', '100.100.100.100': '192.168.1.7'}   # no Tailscale: the same way out
phones.lan_ip = lambda to='192.0.2.1': ips[to]
named, found = phones.Hub(8900, 'phones.test'), []
def lookup(*a):
    if not found: raise socket.gaierror
    return [(0, 0, 0, '', (ip, 0)) for ip in found]
phones.socket.getaddrinfo = lookup
assert 'no address' in named.warning()
found = ['10.0.0.2']
assert 'points to 10.0.0.2' in named.warning()
found = ['192.168.1.7']
assert named.warning() == ''
assert phones.Hub(8900).warning() == ''

# The second address, for a player elsewhere: only with Tailscale, and not beside a certificate.
hub = phones.Hub(8900)
assert hub.far() == ''
ips['100.100.100.100'] = '10.8.0.2'               # another VPN
assert hub.far() == ''
ips['100.100.100.100'] = '100.101.102.103'
assert hub.far() == f'http://100.101.102.103:8900/#{hub.code}' and '192.168.1.7' in hub.url()
assert named.far() == ''
found = ['100.101.102.103']                       # a name that leads there is right too
assert named.warning() == ''
ips['192.0.2.1'] = '100.101.102.103'              # the network's own address is of that kind
assert hub.far() == ''
print('ok')

# The game page hears of a new address while it runs.
ips.update({'192.0.2.1': '192.168.1.7', '100.100.100.100': '192.168.1.7'})
phones.FOLLOW_S, host = 0.01, FakeHost()
hub.host = host
sent = hub.tell_address(host)
threading.Thread(target=hub.follow_address, args=(host, sent), daemon=True).start()
time.sleep(0.1)
assert len(host.got) == 1                         # the same address is not sent again
ips.update({'192.0.2.1': '10.0.0.9', '100.100.100.100': '10.0.0.9'})
host.wait(json.dumps({'url': f'http://10.0.0.9:8900/#{hub.code}', 'far': ''}))
