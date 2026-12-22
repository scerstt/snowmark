// The Rust engine and the original JavaScript one (kept as a reference) behind the same interface.
const Rust = require('../ui/js/engine.js')(require('../ui/js/engine.wasm.js')), Js = require('./reference.js')();
exports.TYPES = Js.TYPES;
exports.rust = () => { const s = Rust.createSession(); return { push: (img, w, h, t) => s.push(img, t), finish: () => { const r = s.finish(true); s.free(); return r; } }; };
exports.reference = () => {
  const s = Js.createStream();
  return { push: (img, w, h, t) => s.push(Js.prepare(img, w, h), t), finish: () => {
    const o = Js.finalize(s.recs), th = new Float32Array(o.length * 108); s.recs.forEach((x, i) => th.set(x.thumb, i * 108));
    return { t: Float64Array.from(o, x => x.t), score: Float32Array.from(o, x => x.score), detail: Float32Array.from(o, x => x.detail), flags: Uint8Array.from(o, x => x.blank | x.frozen << 1 | x.noColour << 2 | x.dup << 3), parts: Js.TYPES.map((_, k) => Float32Array.from(o, x => x.parts[k])), thumbs: th };
  } };
};
