/* Loads the Rust scoring engine (engine/, compiled to WebAssembly) and wraps its exports. */
function EngineFactory(base64) {
  const bin = atob(base64), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const x = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
  // Views are made fresh each time: the memory moves when it grows.
  const copy = (T, ptr, n) => new T(x.memory.buffer, ptr, n).slice();
  function createSession() {
    const s = x.session_new();
    return {
      get count() { return x.session_count(s); },
      push(rgba, t) { const scale = rgba.length === 640 * 480 * 4 ? 2 : 1; new Uint8Array(x.memory.buffer, x.session_input(s), rgba.length).set(rgba); x.session_push(s, t, scale); },
      map(i) { const p = x.session_map(s, i); return p ? copy(Uint8Array, p, 1200) : null; },
      finish(freezeIsLoss, gain = 1) {
        const n = x.session_finish(s, freezeIsLoss ? 1 : 0, gain), col = (T, k, m = 1) => copy(T, x.session_column(s, k), n * m);
        return { t: col(Float64Array, 0), score: col(Float32Array, 1), detail: col(Float32Array, 2), flags: col(Uint8Array, 3), thumbs: col(Float32Array, 4, 108), parts: [5, 6, 7, 8, 9].map(k => col(Float32Array, k)) };
      },
      free() { x.session_free(s); },
    };
  }
  function activeArea(samples) {
    const size = samples.length * 19200 * 4, p = x.scratch(size), o = x.scratch(32);
    samples.forEach((s, i) => new Float32Array(x.memory.buffer, p + i * 19200 * 4, 19200).set(s));
    x.find_active_area(p, samples.length, o); const [a, b, w, h] = copy(Float64Array, o, 4); x.scratch_free(p, size); x.scratch_free(o, 32);
    return { x: a, y: b, w, h };
  }
  return { createSession, activeArea };
}
if (typeof module !== 'undefined') module.exports = EngineFactory;
