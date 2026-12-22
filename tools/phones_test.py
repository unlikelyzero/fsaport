"""python3 tools/phones_test.py: the relay (phones.py) with made-up phones, on 127.0.0.1."""
import base64, json, os, socket, struct, time, phones

class Client:
    def __init__(self, port, path):
        self.s = socket.create_connection(('127.0.0.1', port), 3)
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

hub = phones.start('127.0.0.1', 0, __file__)
host = hub.host = FakeHost()
join = lambda who, code=None: Client(hub.port, f'/join?{code or hub.code}.{who}')

assert join('x', 'WRONG1').recv() == ('close', 4003)
four = [join(f'phone{i}') for i in range(4)]
seats = [json.loads(c.recv())['player'] for c in four]
assert sorted(seats) == [0, 1, 2, 3]
assert join('fifth').recv() == ('close', 4004)
four[1].send('i 17')
host.wait(f'{seats[1]} i 17')
picture = os.urandom(70000)                       # every length form, both ways
hub.phones[seats[2]].send(picture)
assert four[2].recv() == picture
four[3].s.shutdown(socket.SHUT_RDWR)              # gone without a word
host.wait(f'{seats[3]} leave')
assert json.loads(join('phone3').recv())['player'] == seats[3]   # its own seat back
class Req:
    def __init__(self, **h): self.headers = h
assert phones.local_page(Req(Host='127.0.0.1:8790', Origin='http://127.0.0.1:8790'))
assert not phones.local_page(Req(Host='127.0.0.1:8790', Origin='https://example.com'))
assert not phones.local_page(Req(Host='evil.test:8790', Origin='http://evil.test:8790'))
for path in ('/local.iso', '/../serve.py', '/index.html'):
    s = socket.create_connection(('127.0.0.1', hub.port), 3)
    s.sendall(f'GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'.encode())
    assert b' 404 ' in s.recv(100), path
print('ok')
