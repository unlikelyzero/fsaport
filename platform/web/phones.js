// Phones as Game Boy Advances: the game page's side (docs/PHONE_GBA.md).
//
// tools/serve.py --phones relays between here and the phones (phone.html).
// A phone sends its ten keys as a GBA reports them. It is one more device on the
// co-op list (fsa_coop.js), which says whose Link it moves. As on the original, a phone
// says to look at the TV while its Link is there. In a house or cave it is sent the
// player's own screen, a new picture when it has shown the last, with the hearts, Force
// Gems, item and what is being said (fsa_phone_status). A phone that is not in the
// room asks for the whole screen instead: as video with sound (WebRTC), and as
// pictures without sound for as long as that has no connection.
(function () {
  'use strict';
  const KEY = { A: 1, B: 2, SELECT: 4, START: 8, RIGHT: 16, LEFT: 32, UP: 64, DOWN: 128, R: 256, L: 512 };
  const PAD = { A: 0x100, B: 0x200, X: 0x400, START: 0x1000, R: 0x20, L: 0x40 };
  const NAMES = ['Green', 'Red', 'Blue', 'Purple'];
  const TAP = 50;              // ms a press lasts at least: two pad reads and some
  const AWAY = 10000;          // ms before a phone that went quiet gives up its Link
  const VIEW_W = 480, VIEW_H = 320, FRAME = 30;   // twice a GBA's screen; ms between pictures at least

  const button = document.getElementById('phones');
  const canvas = document.getElementById('canvas');
  // n: the relay's number for the phone. here: connected now. plugged: still on the
  // co-op list. player: whose Link it moves, -1 before the game runs.
  const seats = [0, 1, 2, 3].map((n) => ({ n, here: false, plugged: false, player: -1, told: -1, keys: 0, since: {}, timer: 0, away: 0, ready: false, busy: false, hidden: false, hurry: -1, whole: false, pc: null, shown: '' }));
  let ws = null, url = '', far = '', warn = '', panel = null, last = 0;

  // A GBA has no stick: the pad walks. L with a direction makes a formation, L alone
  // gathers the Links, Select is X, as on a linked GBA. With several players the game
  // sees GBAs and does that itself; one alone is a controller, where it is the C-stick.
  function toPad(k) {
    const x = (k & KEY.RIGHT ? 127 : 0) - (k & KEY.LEFT ? 127 : 0), y = (k & KEY.UP ? 127 : 0) - (k & KEY.DOWN ? 127 : 0);
    const form = (k & KEY.L) && (x || y) && !(Module._fsa_coop_state() & 14);
    const l = (k & KEY.L) && !form, r = k & KEY.R;
    const buttons = (k & KEY.A ? PAD.A : 0) | (k & KEY.B ? PAD.B : 0) | (k & KEY.SELECT ? PAD.X : 0) |
      (k & KEY.START ? PAD.START : 0) | (l ? PAD.L : 0) | (r ? PAD.R : 0);
    const walk = { buttons, sx: x, sy: y, cx: 0, cy: 0, tl: l ? 255 : 0, tr: r ? 255 : 0 };
    return form ? { ...walk, sx: 0, sy: 0, cx: x, cy: y } : walk;
  }

  function apply(seat) {
    clearTimeout(seat.timer);
    if (!window.Module?.fsaCoopOn) { seat.timer = setTimeout(apply, 200, seat); return; }
    // A tap can start and end between two pad reads: keep it down a moment.
    const now = performance.now();
    let keys = seat.keys, wait = 0;
    for (const bit in seat.since) {
      const left = seat.since[bit] + TAP - now;
      if (left > 0) { keys |= +bit; wait = Math.max(wait, left); }
    }
    seat.player = fsaCoop.phone(seat.n, seat.plugged ? toPad(keys) : null);
    if (wait) seat.timer = setTimeout(apply, wait + 1, seat);
  }

  function setKeys(seat, keys) {
    const now = performance.now();
    for (let bit = 1; bit <= KEY.L; bit <<= 1) if (keys & bit & ~seat.keys) seat.since[bit] = now;
    if (keys !== seat.keys && window.Module?.calledRun) seat.hurry = Module._fsa_harness_reads();
    seat.keys = keys;
    apply(seat);
  }

  function onText(text) {
    if (text[0] === '{') { ({ url, far = '', warn = '' } = JSON.parse(text)); button.hidden = false; draw(); return; }
    const answer = /^([0-3]) (\{.*)$/.exec(text);
    if (answer) { onAnswer(seats[+answer[1]], answer[2]); return; }
    const refused = /^refused (\d{4})$/.exec(text);
    if (refused) { window.fsaOtel?.phoneRefused(+refused[1]); return; }
    const trouble = /^([0-3]) e (.{1,600})$/.exec(text);
    if (trouble) { window.fsaOtel?.phoneError(+trouble[1], trouble[2]); return; }
    const m = /^([0-3]) (join|leave(?: \w{1,8})?|whole [01]|hidden [01]|k(?: (\d{1,6}))?|p|i (\d{1,4})(?: (\d{1,9}))?)$/.exec(text);
    if (!m) return;
    const seat = seats[+m[1]];
    if (m[2] === 'join') {
      clearTimeout(seat.away);
      hangUp(seat);
      if (seat.lost) { window.fsaOtel?.phoneBack(seat.n, performance.now() - seat.lost); seat.lost = 0; } else if (!seat.here) window.fsaOtel?.phoneJoined(seat.n);
      Object.assign(seat, { here: true, whole: false, plugged: true, told: -1, shown: '', keys: 0, since: {}, ready: true, hidden: false, hurry: -1, sent: 0, press: null });
      apply(seat); draw();
    } else if (m[2].startsWith('leave')) {
      hangUp(seat);
      if (seat.here) { window.fsaOtel?.phoneLost(seat.n, seat.hidden && !/\d/.test(m[2]) ? 'hidden' : m[2].slice(6) || 'cut'); seat.lost = performance.now(); }
      Object.assign(seat, { here: false, keys: 0, since: {}, ready: false });
      apply(seat);             // let go of everything now, give the Link up if it stays away
      seat.away = setTimeout(() => { seat.plugged = false; apply(seat); draw(); }, AWAY);
      draw();
    } else if (m[2][0] === 'w') {
      seat.whole = m[2] === 'whole 1';
      if (!seat.whole) hangUp(seat);
    } else if (m[2][0] === 'h') {
      seat.hidden = m[2] === 'hidden 1';
    } else if (m[2][0] === 'k') {
      seat.ready = true;
      if (window.fsaOtel && seat.sent && seat.player >= 0) {
        fsaOtel.picture(seat.player, seat.sent);
        if (seat.press?.sent) { if (m[3]) fsaOtel.press(seat.player, seat.press, +m[3]); seat.press = null; }
      }
      seat.sent = 0;
    } else if (m[4]) {
      const keys = +m[4] & 1023;
      // Telemetry follows one press at a time, by the phone's own number for it.
      if (window.fsaOtel && m[5] && !seat.press && !live(seat) && keys & ~seat.keys && Module.calledRun) {
        seat.press = { n: +m[5], arrived: performance.now(), reads: Module._fsa_harness_reads(), taken: 0, sent: 0 };
      }
      setKeys(seat, keys);
    }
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

  // Reading a picture back from the graphics card and making a JPEG of it takes some
  // milliseconds, which the game would wait for: a worker does both.
  const encoder = new Worker(URL.createObjectURL(new Blob([`
    const c = new OffscreenCanvas(${VIEW_W}, ${VIEW_H}), g = c.getContext('2d');
    onmessage = async ({ data: [n, img, smooth] }) => {
      try {
        // Fit the piece in the screen, whatever its shape.
        const s = Math.min(c.width / img.width, c.height / img.height), w = img.width * s, h = img.height * s;
        g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
        g.imageSmoothingEnabled = smooth;
        g.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h);
        img.close();
        postMessage([n, await c.convertToBlob({ type: 'image/jpeg', quality: 0.7 })]);
      } catch (e) { postMessage([n, null]); }
    };`], { type: 'text/javascript' })));
  encoder.onmessage = ({ data: [n, blob] }) => {
    const seat = seats[n], press = seat.busy.press;
    seat.busy = false;
    if (!blob) { seat.ready = true; return; }
    if (!seat.here || !ws || ws.readyState !== 1) return;
    seat.sent = performance.now();
    if (press) { press.sent = seat.sent; ws.send(`${n} {"seen":${press.n}}`); }
    ws.send(new Blob([new Uint8Array([n]), blob]));
  };

  // The text a GBA is sent, 16 bits a character: its place in the disc's font, or a command.
  // Every two FExx place a choice, the cursor's spot; FBxx (colour) and FDxx take no room.
  const FONT = { 0: '+', 1: '(', 2: ')', 3: ':', 4: '%', 82: ',', 86: '-', 87: '↑', 88: '↓', 89: '→', 90: '←', 94: '?', 95: '!', 238: '.', 239: "'", 245: '"' };
  function gbaText(codes, cursor) {
    let text = '', choices = 0;
    for (const c of codes) {
      if (c === 0xfffe) break;
      if (c === 0xfff0) text += '\n';
      else if (c >> 8 === 0xfe) { if (choices++ % 2) text += (choices / 2 === cursor ? '▶' : '\u2003'); }
      else if (c < 0x4000) {
        const i = (c >> 10) * 16 + (c >> 5 & 15);
        text += FONT[i] ?? (i >= 176 && i < 186 ? String(i - 176) : i >= 186 && i < 212 ? String.fromCharCode(i - 121) : i >= 212 && i < 238 ? String.fromCharCode(i - 115) : ' ');
      }
    }
    return text.trimEnd();
  }

  // Where the player's own screen is: [picture, x, y, w, h] in thousandths, or null while
  // the Link is on the TV. A player alone has it in a window on the TV.
  function ownScreen(seat) {
    const room = window.fsaCoopViews?.room(seat.player);
    if (room) return [room, 0, 0, 1000, 1000];
    const p = Module._fsa_phone_view(Math.max(seat.player, 0)) >> 2;
    return HEAP32[p] === 2 ? [canvas, ...HEAP32.subarray(p + 1, p + 5)] : null;
  }

  // What the phone draws itself, told when it changes.
  function sendStatus(seat, own) {
    let status = seat.whole ? null : { tv: 1 };
    if (own) {
      const p = Module._fsa_phone_status(Math.max(seat.player, 0)) >> 2, [life, max, gems, item, cursor, n] = HEAP32.subarray(p, p + 6);
      status = { life, max, gems, item, text: gbaText(HEAP32.subarray(p + 6, p + 6 + n), cursor) };
    }
    const text = JSON.stringify({ status });
    if (text !== seat.shown && ws?.readyState === 1) ws.send(`${seat.n} ${seat.shown = text}`);
  }

  async function sendView(seat, own) {
    if (!own && !seat.whole) { seat.press = null; seat.hurry = -1; return; }
    if (!seat.ready || seat.busy) return;
    const [from, x, y, w, h] = own || [canvas, 0, 0, 1000, 1000], room = from !== canvas;
    const W = from.width / 1000, H = from.height / 1000;
    seat.ready = false; seat.hurry = -1;
    // The first picture since the game read the pad again can show the press.
    const press = seat.press && !seat.press.taken && Module._fsa_harness_reads() !== seat.press.reads ? seat.press : null;
    if (press) press.taken = performance.now();
    seat.busy = { press };
    try {
      const img = await createImageBitmap(from, Math.round(x * W), Math.round(y * H), Math.max(1, Math.round(w * W)), Math.max(1, Math.round(h * H)));
      encoder.postMessage([seat.n, img, !room], [img]);   // a GBA's own pixels stay sharp
    } catch { seat.busy = false; seat.ready = true; }     // the next frame tries again
  }

  //---- the whole screen, as video with sound ------------------------------
  const live = (seat) => seat.pc?.connectionState === 'connected';
  let sound = null;            // the game's sound as a stream, for every phone

  function hangUp(seat) {
    seat.pc?.close();
    seat.pc = seat.video = null;
  }

  async function call(seat) {
    const pc = seat.pc = new RTCPeerConnection();       // no servers: the phone reaches this computer or it does not
    seat.video = document.createElement('canvas');
    paintVideo(seat);
    // Two streams, or the browser holds the picture back to match the sound.
    const [track] = seat.video.captureStream().getVideoTracks();
    track.contentHint = 'motion';
    pc.addTrack(track, new MediaStream());
    const audio = Module.fsaAudio;
    audio?.create();
    if (audio?.ctx) {
      if (!sound) audio.out.connect(sound = audio.ctx.createMediaStreamDestination());
      pc.addTrack(sound.stream.getAudioTracks()[0], new MediaStream());
    }
    pc.onconnectionstatechange = () => {
      if (seat.pc !== pc) return;
      if (pc.connectionState === 'connected') window.fsaOtel?.video(seat, pc);
      if (pc.connectionState === 'failed') { window.fsaOtel?.phoneError(seat.n, 'its video connection failed'); hangUp(seat); }   // the next frame calls again
    };
    // All addresses in one message, so there is nothing to put in order.
    const gathered = new Promise((done) => { pc.onicecandidate = (e) => { if (!e.candidate) done(); }; });
    try {
      await pc.setLocalDescription();
      await gathered;
      if (seat.pc === pc && ws?.readyState === 1) ws.send(`${seat.n} ${JSON.stringify({ offer: pc.localDescription.sdp })}`);
    } catch (e) { if (seat.pc === pc) { console.warn('[phones] no video:', e); window.fsaOtel?.phoneError(seat.n, 'no video: ' + e); } }
  }

  async function onAnswer(seat, text) {
    try {
      const { answer } = JSON.parse(text);
      if (seat.pc?.signalingState === 'have-local-offer') await seat.pc.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch (e) { console.warn('[phones] a phone\'s answer does not work:', e); window.fsaOtel?.phoneError(seat.n, 'its video answer does not work: ' + e); }
  }

  // A player in a house or cave gets that, like the phones in the room.
  function paintVideo(seat) {
    const room = window.fsaCoopViews?.room(seat.player), c = seat.video, W = room ? 720 : 640;
    if (c.width !== W || c.height !== 480) { c.width = W; c.height = 480; }
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = !room;
    g.drawImage(room || canvas, 0, 0, W, 480);
  }

  //---- the panel ----------------------------------------------------------
  function draw() {
    const n = seats.filter((s) => s.here).length;
    button.textContent = n ? 'Phones ' + n : 'Phones';
    if (!panel) return;
    const link = panel.querySelector('a');
    panel.querySelector('.qr').innerHTML = url ? qrSvg(url) : '';
    link.textContent = link.href = url;
    panel.querySelector('.far').hidden = !far;
    panel.querySelector('code').textContent = far;
    panel.querySelector('.note').textContent = warn ||
      'A phone joins as the next free player. To move it to player 1, press × beside it in the list of players. Phones must be on the same Wi-Fi. If one cannot connect, allow incoming connections if this computer asks; guest networks often keep devices apart.';
    panel.querySelector('ol').innerHTML = seats.map((s) =>
      `<li class="p${s.player}">Phone ${s.n + 1} <span>${!s.plugged ? 'free' : !s.here ? 'lost, waiting…' : s.player < 0 ? 'ready' : NAMES[s.player]}</span></li>`).join('');
  }
  function toggle() {
    if (panel) { panel.remove(); panel = null; } else {
      panel = document.createElement('div');
      panel.id = 'phonespanel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Play with phones');
      panel.innerHTML = '<h2>Play with phones</h2><p>Scan with each phone\'s camera. The phone becomes that player\'s Game Boy Advance.</p>' +
        '<div class="qr"></div><a target="_blank" rel="noopener"></a><p class="far">For a player elsewhere, on your Tailscale network: <code></code></p><ol></ol><p class="note"></p>';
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
      for (const s of seats) if (s.here) onText(s.n + ' leave relay');
      if (e.code !== 4001) setTimeout(connect, 2000);   // 4001: another tab has the phones now
    };
  }

  // Players also change on the co-op list itself (a × there, Start on a phone).
  function tell() {
    let news = false;
    for (const s of seats) {
      if (!s.plugged) continue;
      if (window.Module?.fsaCoopOn) s.player = Math.max(fsaCoop.state().devices.find((d) => d.id === 'phone' + s.n)?.slot ?? -1, 0);
      if (s.player === s.told || !s.here || ws?.readyState !== 1) continue;
      ws.send(`${s.n} {"player":${s.told = s.player}}`);
      news = true;
    }
    if (news) draw();
  }

  fetch('phones').then((r) => {
    if (r.status !== 204) return;                       // this server has no phones
    button.addEventListener('click', toggle);
    connect();
    setInterval(tell, 200);
    afterFrame(() => {
      const now = performance.now();
      if (!Module.calledRun || !canvas.width) return;
      const due = now - last >= FRAME, reads = Module._fsa_harness_reads();
      if (due) last = now;
      for (const s of seats) {
        // What a press did is shown at once, not at the next turn.
        if (!s.here || !(due || (s.hurry >= 0 && reads !== s.hurry && !live(s)))) continue;
        const own = ownScreen(s);
        sendStatus(s, own);
        if (s.pc) paintVideo(s); else if (s.whole) call(s);
        if (!live(s)) sendView(s, own);
      }
    });
    setInterval(() => { if (ws.readyState === 1) ws.send('p'); }, 2000);
  }).catch(() => {});
})();
