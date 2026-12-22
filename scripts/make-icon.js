// Draws the app icon source: a picture frame, static on the left clearing to a whole picture on the right.
const zlib = require('zlib'), fs = require('fs'), path = require('path'), N = 1024, px = Buffer.alloc(N * N * 4);
let s = 9; const rnd = () => (s = Math.imul(s ^ s >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0, ((s ^ s >>> 13) >>> 0) / 2 ** 32);
const inside = (x, y, a, r) => { const d = v => Math.max(a + r - v, v - (N - 1 - a - r), 0); return Math.hypot(d(x), d(y)) <= r; };
const C = 64, noise = Array.from({ length: 256 }, rnd);
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  const p = (y * N + x) * 4; if (!inside(x, y, 24, 190)) continue; let c = [25, 25, 25];
  if (inside(x, y, 128, 90)) {
    const land = y > 610 - 150 * Math.sin((x - 100) / 300) ; c = land ? [35, 112, 205] : [132, 185, 243];
    const f = (x - 128) / 768, n = noise[((y / C | 0) * 16 + (x / C | 0)) % 256]; if (n > f * 1.9) { const g = 40 + noise[((y / C | 0) * 7 + (x / C | 0) * 13 + 5) % 256] * 210 | 0; c = [g, g, g]; }
  }
  px.set([...c, 255], p);
}
const crcT = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n >>> 0; }), crc = b => { let c = ~0; for (const v of b) c = crcT[(c ^ v) & 255] ^ c >>> 8; return ~c >>> 0; };
const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(d.length + 12); o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc(b), d.length + 8); return o; };
const h = Buffer.alloc(13); h.writeUInt32BE(N); h.writeUInt32BE(N, 4); h.set([8, 6], 8);
const raw = Buffer.concat(Array.from({ length: N }, (_, y) => Buffer.concat([Buffer.from([0]), px.subarray(y * N * 4, (y + 1) * N * 4)])));
fs.writeFileSync(path.join(__dirname, '../src-tauri/app-icon.png'), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
