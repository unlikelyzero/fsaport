// Phones as Game Boy Advances: the game page's side (docs/PHONE_GBA.md).
//
// tools/serve.py --phones relays between here and the phones (phone.html).
// A phone sends its ten keys as a GBA reports them; they go to the game as a
// controller in that player's port. Each phone is sent its player's part of
// the picture (fsa_phone_view), a new one when it has shown the last.
(function () {
  'use strict';
  const KEY = { A: 1, B: 2, SELECT: 4, START: 8, RIGHT: 16, LEFT: 32, UP: 64, DOWN: 128, R: 256, L: 512 };
  const PAD = { A: 0x100, B: 0x200, X: 0x400, START: 0x1000, R: 0x20, L: 0x40 };
  const NAMES = ['Green', 'Red', 'Blue', 'Purple'];
  const TAP = 50;              // ms a press lasts at least: two pad reads and some
  const AWAY = 10000;          // ms before a phone that went quiet gives up its place in the next stage
  const VIEW_W = 480, VIEW_H = 320, FRAME = 30;   // twice a GBA's screen; ms between pictures at least

  const button = document.getElementById('phones');
  const canvas = document.getElementById('canvas');
  // ?players=4 starts a stage with four Links before their phones are in; a phone
  // that joins later takes its Link over. Player 1 always plays, by keyboard too.
  const PLAYERS = +new URLSearchParams(location.search).get('players') || 0;
  const starts = (port) => port > 0 && port < PLAYERS;
  // here: connected now. plugged: the game still sees a controller.
  const seats = [0, 1, 2, 3].map((port) => ({ port, here: false, plugged: starts(port), keys: 0, since: {}, timer: 0, away: 0, ready: false, busy: false }));
  let ws = null, url = '', panel = null, last = 0;

  // A GBA has no stick: the pad walks. L with a direction makes a formation
  // (the C-stick), L alone gathers the Links, Select is X, as on a linked GBA.
  function toPad(k) {
    const x = (k & KEY.RIGHT ? 127 : 0) - (k & KEY.LEFT ? 127 : 0), y = (k & KEY.UP ? 127 : 0) - (k & KEY.DOWN ? 127 : 0);
    const form = (k & KEY.L) && (x || y);
    const l = (k & KEY.L) && !form, r = k & KEY.R;
    const buttons = (k & KEY.A ? PAD.A : 0) | (k & KEY.B ? PAD.B : 0) | (k & KEY.SELECT ? PAD.X : 0) |
      (k & KEY.START ? PAD.START : 0) | (l ? PAD.L : 0) | (r ? PAD.R : 0);
    return form ? [buttons, 0, 0, x, y, 0, r ? 255 : 0] : [buttons, x, y, 0, 0, l ? 255 : 0, r ? 255 : 0];
  }

  function apply(seat) {
    clearTimeout(seat.timer);
    if (!window.Module?.calledRun) { seat.timer = setTimeout(apply, 200, seat); return; }
    // A tap can start and end between two pad reads: keep it down a moment.
    const now = performance.now();
    let keys = seat.keys, wait = 0;
    for (const bit in seat.since) {
      const left = seat.since[bit] + TAP - now;
      if (left > 0) { keys |= +bit; wait = Math.max(wait, left); }
    }
    Module._fsa_phone_set(seat.port, seat.plugged ? 1 : 0, ...toPad(keys));
    if (wait) seat.timer = setTimeout(apply, wait + 1, seat);
  }

  function setKeys(seat, keys) {
    const now = performance.now();
    for (let bit = 1; bit <= KEY.L; bit <<= 1) if (keys & bit & ~seat.keys) seat.since[bit] = now;
    seat.keys = keys;
    apply(seat);
  }

  function onText(text) {
    if (text[0] === '{') { url = JSON.parse(text).url; button.hidden = false; draw(); return; }
    const m = /^([0-3]) (join|leave|k|p|i (\d{1,4}))$/.exec(text);
    if (!m) return;
    const seat = seats[+m[1]];
    if (m[2] === 'join') {
      clearTimeout(seat.away);
      Object.assign(seat, { here: true, plugged: true, keys: 0, since: {}, ready: true });
      apply(seat); draw();
    } else if (m[2] === 'leave') {
      Object.assign(seat, { here: false, keys: 0, since: {}, ready: false });
      apply(seat);             // let go of everything now, unplug if it stays away
      seat.away = setTimeout(() => { seat.plugged = starts(seat.port); apply(seat); draw(); }, AWAY);
      draw();
    } else if (m[2] === 'k') seat.ready = true;
    else if (m[3]) setKeys(seat, +m[3] & 1023);
  }

  //---- pictures -----------------------------------------------------------
  // The canvas can be read only between the game's submit of a finished frame and
  // the end of that task. At any other time, a browser frame included, it may be blank.
  function afterFrame(fn) {
    const context = GPUCanvasContext.prototype, queue = GPUQueue.prototype;
    const { getCurrentTexture } = context, { submit } = queue;
    let drawing = false;
    context.getCurrentTexture = function () { drawing = true; return getCurrentTexture.call(this); };
    queue.submit = function (buffers) {
      submit.call(this, buffers);
      if (drawing) { drawing = false; fn(); }
    };
  }

  function sendView(seat) {
    if (!seat.ready || seat.busy || !Module.calledRun || !canvas.width) return;
    const p = Module._fsa_phone_view(seat.port) >> 2, [, x, y, w, h] = HEAP32.subarray(p, p + 5);
    const W = canvas.width / 1000, H = canvas.height / 1000;
    const c = seat.canvas || (seat.canvas = Object.assign(document.createElement('canvas'), { width: VIEW_W, height: VIEW_H }));
    const g = c.getContext('2d');
    // Fit the piece in the screen, whatever its shape.
    const s = Math.min(VIEW_W / (w * W), VIEW_H / (h * H)), dw = w * W * s, dh = h * H * s;
    g.fillStyle = '#000'; g.fillRect(0, 0, VIEW_W, VIEW_H);
    g.drawImage(canvas, x * W, y * H, w * W, h * H, (VIEW_W - dw) / 2, (VIEW_H - dh) / 2, dw, dh);
    seat.ready = false; seat.busy = true;
    c.toBlob((blob) => {
      seat.busy = false;
      if (blob && seat.here && ws && ws.readyState === 1) ws.send(new Blob([new Uint8Array([seat.port]), blob]));
    }, 'image/jpeg', 0.7);
  }

  //---- the panel ----------------------------------------------------------
  function draw() {
    const n = seats.filter((s) => s.here).length;
    button.textContent = n ? 'Phones ' + n : 'Phones';
    if (!panel) return;
    const link = panel.querySelector('a');
    panel.querySelector('.qr').innerHTML = url ? qrSvg(url) : '';
    link.textContent = link.href = url;
    panel.querySelector('.note').textContent = /\/\/127\./.test(url)
      ? 'This computer is not on a network, so phones cannot reach it.'
      : 'Players 2 to 4 join when the next stage starts. Phones must be on the same Wi-Fi. If one cannot connect, allow incoming connections if this computer asks; guest networks often keep devices apart.';
    panel.querySelector('ol').innerHTML = seats.map((s) =>
      `<li class="p${s.port}">${NAMES[s.port]} <span>${s.here ? 'playing' : starts(s.port) ? 'waiting for a phone' : s.plugged ? 'lost, waiting…' : 'free'}</span></li>`).join('');
  }
  function toggle() {
    if (panel) { panel.remove(); panel = null; } else {
      panel = document.createElement('div');
      panel.id = 'phonespanel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Play with phones');
      panel.innerHTML = '<h2>Play with phones</h2><p>Scan with each phone\'s camera. The phone becomes that player\'s Game Boy Advance.</p>' +
        '<div class="qr"></div><a target="_blank" rel="noopener"></a><ol></ol><p class="note"></p>';
      document.body.append(panel);
    }
    button.setAttribute('aria-expanded', String(!!panel));
    draw();
  }

  //---- QR code: version 3, level L, byte mode, mask 0: up to 53 characters --
  function qr(text) {
    const N = 29, bytes = new TextEncoder().encode(text);
    if (bytes.length > 53) throw new Error('too long for the QR code');
    const bin = (b) => b.toString(2).padStart(8, '0');
    const bits = '0100' + bin(bytes.length) + [...bytes].map(bin).join('') + '0000';   // whole bytes: 4 + 8 + 4
    const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
    for (let i = 0; data.length < 55; i++) data.push(i % 2 ? 17 : 236);
    // Reed-Solomon, 15 bytes, over GF(256) with 0x11d
    const mul = (a, b) => { let r = 0; for (; b; b >>= 1) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 128 ? 0x11d : 0); } return r; };
    let gen = [1];
    for (let i = 0, root = 1; i < 15; i++, root = mul(root, 2)) gen = [...gen, 0].map((c, j) => c ^ (j ? mul(gen[j - 1], root) : 0));
    const rem = [...data, ...Array(15).fill(0)];
    for (let i = 0; i < 55; i++) { const f = rem[i]; gen.forEach((g, j) => { rem[i + j] ^= mul(g, f); }); }
    const all = [...data, ...rem.slice(55)];
    const m = Array.from({ length: N }, () => Array(N).fill(null));
    const set = (x, y, v) => { if (x >= 0 && y >= 0 && x < N && y < N) m[y][x] = v ? 1 : 0; };
    for (const [cx, cy] of [[3, 3], [N - 4, 3], [3, N - 4]]) {
      for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
        const d = Math.max(Math.abs(x), Math.abs(y));
        set(cx + x, cy + y, d !== 2 && d !== 4);
      }
    }
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(22 + x, 22 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
    for (let i = 8; i < N - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
    const format = 0b111011111000100, f = (i) => (format >> i) & 1;   // level L, mask 0
    for (let i = 0; i < 6; i++) set(8, i, f(i));
    set(8, 7, f(6)); set(8, 8, f(7)); set(7, 8, f(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, f(i));
    for (let i = 0; i < 8; i++) set(N - 1 - i, 8, f(i));
    for (let i = 8; i < 15; i++) set(8, N - 15 + i, f(i));
    set(8, N - 8, 1);
    let i = 0;
    for (let right = N - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < N; v++) for (let j = 0; j < 2; j++) {
        const x = right - j, y = ((right + 1) & 2) === 0 ? N - 1 - v : v;
        if (m[y][x] !== null) continue;
        m[y][x] = (i < 560 ? (all[i >> 3] >> (7 - (i & 7))) & 1 : 0) ^ ((x + y) % 2 === 0 ? 1 : 0);
        i++;
      }
    }
    return m;
  }
  function qrSvg(text) {
    const d = qr(text).map((row, y) => row.map((v, x) => (v ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('')).join('');
    return `<svg viewBox="0 0 37 37" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#fff" d="M0 0h37v37H0z"/><path d="${d}"/></svg>`;
  }

  function connect() {
    ws = new WebSocket(location.origin.replace('http', 'ws') + '/phones');
    ws.onmessage = (e) => { if (typeof e.data === 'string') onText(e.data); };
    ws.onclose = (e) => {
      for (const s of seats) if (s.here) onText(s.port + ' leave');
      if (e.code !== 4001) setTimeout(connect, 2000);   // 4001: another tab has the phones now
    };
  }

  for (const s of seats) if (s.plugged) apply(s);

  fetch('phones').then((r) => {
    if (r.status !== 204) return;                       // this server has no phones
    button.addEventListener('click', toggle);
    connect();
    afterFrame(() => {
      const now = performance.now();
      if (now - last < FRAME) return;
      last = now;
      for (const s of seats) if (s.here) sendView(s);
    });
    setInterval(() => { if (ws.readyState === 1) ws.send('p'); }, 2000);
  }).catch(() => {});
})();
