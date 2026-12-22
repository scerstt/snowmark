'use strict';
const $ = id => document.getElementById(id), Cmp = CompareFactory(), TYPES = ['static', 'streaks', 'tearing', 'colour', 'lost'];
const LABEL = { static: 'Static and grain', streaks: 'Streaks', tearing: 'Tearing, bars and roll', colour: 'Colour noise or loss', lost: 'Lost, frozen or missing' };
const BANDS = ['Intact, 95% or more', 'Light damage, 80 to 95%', 'Rough, 50 to 80%', 'Broken, under 50%'];
const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k !== null && k !== undefined)); return e; };
const pct = v => v.toFixed(1) + '%', sec = t => { const s = Math.max(0, t); return Math.floor(s / 60) + ':' + (s % 60).toFixed(2).padStart(5, '0'); };
const workerURL = URL.createObjectURL(new Blob([['const ENGINE_WASM = "' + ENGINE_WASM + '";', EngineFactory, DemuxFactory, SimFactory, WorkerMain].map(String).join('\n') + '\nWorkerMain();'], { type: 'text/javascript' }));

let sources = [], result = null, cursor = 0, hover = null, busy = false, nextId = 1, viewReq = 0;

// ---- a source: one worker, one file ------------------------------------------
class Source {
  constructor(name, file, demo) {
    this.id = nextId++; this.name = name; this.file = file; this.demo = demo; this.state = 'opening'; this.offset = 0; this.rate = 1; this.steps = null; this.gain = 1; this.useCrop = true; this.waits = {}; this.req = 0;
    this.worker = new Worker(workerURL);
    this.worker.onmessage = e => this.on(e.data);
    this.worker.onerror = e => { this.on({ type: 'error', message: 'The analyzer stopped unexpectedly: ' + e.message }); };
    this.ui(); this.worker.postMessage(demo !== undefined ? { type: 'open', demo } : { type: 'open', file });
  }
  ui() {
    this.thumb = el('canvas', { width: 240, height: 160 });
    this.input = el('input', { type: 'text', value: this.name, ariaLabel: 'Source name', oninput: () => { this.name = this.input.value.trim() || 'Unnamed source'; if (result) renderNames(); } });
    this.meta = el('div', { className: 'meta', textContent: 'Opening…' }); this.bar = el('i'); this.prog = el('div', { className: 'prog', hidden: true }, this.bar);
    this.cropBox = el('label', { hidden: true }, el('input', { type: 'checkbox', checked: true, onchange: e => { this.useCrop = e.target.checked; this.r = null; } }), el('span', { textContent: 'Trim black bars' }));
    this.del = el('button', { className: 'quiet', textContent: 'Remove', onclick: () => remove(this) });
    this.row = el('div', { className: 'src' }, this.thumb, el('div', {}, this.input, this.meta, this.prog), el('div', { className: 'side actions' }, this.cropBox, this.del));
    $('list').append(this.row);
  }
  on(m) {
    if (m.type === 'opened') { this.setInfo(m.info, m.thumb); }
    else if (m.type === 'progress') this.progress(m.n / m.total, m.n);
    else if (m.type === 'done') { this.r = m.r; this.damaged = m.damaged; this.resolve('analyze'); }
    else if (m.type === 'stopped') this.resolve('analyze');
    else if (m.type === 'frame') this.resolve('frame' + m.req, m);
    else if (m.type === 'error') { if (m.during === 'frame') this.resolve('frame' + m.req, { bitmap: null, map: null }); else this.fail(m.message); }
  }
  setInfo(info, thumb) {
    this.info = info; this.state = 'ready';
    const c = this.thumb.getContext('2d'), k = Math.min(240 / thumb.width, 160 / thumb.height); c.drawImage(thumb, (240 - thumb.width * k) / 2, (160 - thumb.height * k) / 2, thumb.width * k, thumb.height * k); thumb.close();
    this.describe(); refresh();
  }
  describe(extra) {
    const i = this.info; this.meta.className = 'meta';
    this.meta.textContent = [sec(i.duration).replace(/\.\d+$/, ''), `${i.width}×${i.height}`, i.fps.toFixed(i.fps % 1 > 0.05 && i.fps % 1 < 0.95 ? 2 : 0) + ' fps', i.frames.toLocaleString() + ' frames', i.container + (i.codec !== i.container ? ' ' + i.codec : '')].join(' · ') + (extra ? ' · ' + extra : '');
    this.cropBox.hidden = i.crop.w === 1 && i.crop.h === 1;
  }
  fail(msg) { this.state = 'error'; this.meta.className = 'meta err'; this.meta.textContent = msg; this.prog.hidden = true; for (const k in this.waits) this.resolve(k, { bitmap: null, map: null }); refresh(); }
  progress(f, n) {
    this.prog.hidden = false; this.bar.style.width = (100 * f).toFixed(1) + '%';
    const el = (performance.now() - this.t0) / 1000, left = el / f * (1 - f);
    this.describe(el > 2 && f < 1 ? `${Math.round(100 * f)}%, about ${left > 90 ? Math.round(left / 60) + ' min' : Math.ceil(left) + ' s'} left` : `${Math.round(100 * f)}%`);
  }
  wait(k) { return new Promise(r => { this.waits[k] = r; }); }
  resolve(k, v) { const w = this.waits[k]; delete this.waits[k]; if (w) w(v); }
  get crop() { return this.useCrop ? this.info.crop : { x: 0, y: 0, w: 1, h: 1 }; }
  async analyze(opts) {
    this.gain = 1; const key = JSON.stringify(this.crop); this.t0 = performance.now();
    const p = this.wait('analyze');
    if (this.r && this.key === key) this.worker.postMessage({ type: 'finalize', opts });
    else { this.r = null; this.key = key; this.worker.postMessage({ type: 'analyze', crop: this.crop, opts }); }
    await p; this.prog.hidden = true;
    if (this.state !== 'error') this.describe(this.damaged ? `${this.damaged.toLocaleString()} damaged frame${this.damaged > 1 ? "s" : ""} skipped` : '');
  }
  // Re-judges the stored analysis at a different gain; no need to decode again.
  async rescale(gain) { if (Math.abs(gain - this.gain) < 0.005) return; this.gain = gain; const p = this.wait('analyze'); this.worker.postMessage({ type: 'finalize', opts: { freezeIsLoss: result.freeze, gain } }); await p; }
  async frame(i) {
    const req = ++this.req, p = this.wait('frame' + req); this.worker.postMessage({ type: 'frame', i, req }); return p;
  }
  close() { this.worker.terminate(); this.row.remove(); }
}

// ---- setup -------------------------------------------------------------------
function addFiles(files) { for (const f of files) sources.push(new Source(f.name.replace(/\.[^.]+$/, ''), f)); refresh(); }
function remove(s) { s.close(); sources = sources.filter(x => x !== s); result = null; refresh(); }
function refresh() {
  const ready = sources.filter(s => s.state === 'ready').length, opening = sources.some(s => s.state === 'opening');
  $('go').disabled = busy || opening || !ready; $('seeResults').hidden = busy || !result; for (const s of sources) s.del.disabled = busy;
  if (!busy) $('status').textContent = ready === 1 && !opening ? 'One source is ready. Add another to compare, or run it alone to get its score.' : '';
}
$('add').onclick = $('drop').onclick = () => $('file').click();
$('same').onchange = () => { $('loose').hidden = $('same').checked; };
$('file').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('demo').onclick = () => { SimFactory().DEMO.forEach((d, k) => sources.push(new Source(d.name, null, k))); refresh(); };
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('over'); addFiles(e.dataTransfer.files); });

$('go').onclick = async () => {
  busy = true; result = null; refresh();
  try {
    const todo = sources.filter(s => s.state === 'ready'), opts = { freezeIsLoss: $('freeze').checked };
    $('status').textContent = 'Scoring every frame…';
    // Each worker keeps a core busy; leave some for decoding and the rest of the machine.
    const queue = todo.slice(), lanes = Math.max(1, Math.min(6, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    await Promise.all(Array.from({ length: lanes }, async () => { while (queue.length) await queue.shift().analyze(opts); }));
    const list = todo.filter(s => s.r && s.state === 'ready');
    if (!list.length) { $('status').textContent = 'None of the sources could be scored.'; return; }
    const synced = $('same').checked && list.length > 1;
    $('status').textContent = synced ? 'Lining the recordings up…' : ''; await new Promise(r => setTimeout(r, 30));
    const fit = synced ? Cmp.lineUp(list.map(s => s.r)) : null;
    list.forEach((s, i) => { s.offset = 0; s.rate = 1; s.steps = null; s.sync = fit && fit.syncs[i]; if (s.sync && s.sync.ok) { s.offset = s.sync.offset; s.rate = s.sync.rate; s.steps = s.sync.steps || null; } });
    result = { list, synced, ref: list[fit ? fit.ref : 0], freeze: opts.freezeIsLoss }; await levelSources(); resetRange(); openView(true); build(); compute(); jumpGap(); $('status').textContent = '';
  } catch (e) { $('status').textContent = 'The comparison failed: ' + e.message; console.error(e); } finally { busy = false; const t = $('status').textContent; refresh(); if (t) $('status').textContent = t; }
};

// ---- pages: sources, and the results dashboard ---
function showView() {
  const dash = location.hash === '#results' && !!result; $('results').hidden = !dash; $('setup').hidden = document.querySelector('header').hidden = dash; $('tip').hidden = true;
  if (dash && result.st) drawStrips(); scrollTo(0, 0); if (dash) $('headline').focus({ preventScroll: true });
}
function openView(dash) { history.pushState(null, '', dash ? '#results' : '#'); showView(); }
addEventListener('popstate', showView); $('back').onclick = () => openView(false); $('seeResults').onclick = () => openView(true);

// A flatter or softer picture also hides its static. Judge every source as if it rendered detail as strongly as the time reference.
async function levelSources() {
  const { ref } = result, rest = result.list.filter(s => s !== ref); ref.look = null; await ref.rescale(1);
  await Promise.all(rest.map(async s => { await s.rescale(1); s.look = result.synced && s.sync.ok ? Cmp.rendering(ref, s) : null; await s.rescale(s.look ? s.look.gain : 1); }));
}
const clarity = s => s.look ? s.look.detail || 1 : 1; // fine detail relative to the time reference

// ---- results -------------------------------------------------------------------
const endOf = s => s.r.t[s.r.t.length - 1] + 1 / s.info.fps;
const toRef = Cmp.toRef; // a source's own time on the reference's clock
const isRanked = s => !s.sync || s.sync.ok; // a recording that couldn't be lined up would be judged on different moments
const ranked = () => result.list.filter(isRanked);
const spanOf = s => ({ from: toRef(s, 0), to: toRef(s, endOf(s)) });
function bounds() { // on the reference's clock
  const L = ranked(); if (!result.synced) { result.overlap = true; return [0, Math.max(...L.map(endOf))]; }
  const c = result.cover = Cmp.coverage(L.map(spanOf)); result.overlap = c.to > c.from;
  return result.overlap ? [c.from, c.to] : [Math.min(...L.map(s => spanOf(s).from)), Math.max(...L.map(s => spanOf(s).to))];
}
function resetRange() {
  const [a, b] = bounds(), spans = result.synced ? ranked().map(spanOf) : [{ from: a, to: b }]; result.from = a; result.to = b;
  result.view = [Math.min(...spans.map(s => s.from)), Math.max(...spans.map(s => s.to))]; result.limits = [a, b]; showRange(); // the strips show every recording in full
}
// Moves the in or out point, keeping it inside the shared section and at least a moment away from the other one.
function moveMark(which, t) {
  const [a, b] = result.limits, least = Math.min(0.5, b - a);
  if (which === 'in') result.from = Math.max(a, Math.min(result.to - least, t)); else result.to = Math.min(b, Math.max(result.from + least, t));
  showRange(); drawStrips(); if (!moveMark.timer) moveMark.timer = setTimeout(() => { moveMark.timer = 0; if (result && result.st) compute(); }, 60); // rescoring every pixel would stutter
}
const inView = t => Math.min(result.view[1], Math.max(result.view[0], t));
function showRange() {
  $('from').value = result.from.toFixed(2); $('to').value = result.to.toFixed(2);
  const [lo, hi] = result.view, [a, b] = result.limits;
  if (result.marks) for (const [k, t] of [['in', result.from], ['out', result.to]]) { const m = result.marks[k]; m.style.left = (t - lo) / (hi - lo) * 100 + '%'; m.setAttribute('aria-valuemin', a.toFixed(1)); m.setAttribute('aria-valuemax', b.toFixed(1)); m.setAttribute('aria-valuenow', t.toFixed(2)); m.setAttribute('aria-valuetext', sec(t)); }
  if (result.marks) { result.marks.bar.style.left = (result.from - lo) / (hi - lo) * 100 + '%'; result.marks.bar.style.right = (hi - result.to) / (hi - lo) * 100 + '%'; result.marks.label.textContent = 'Comparing ' + dur(result.to - result.from); }
}
function buildMarks() {
  const track = el('div', { className: 'track' }), bar = el('i'), label = el('div', { className: 'name' }), marks = { bar, label };
  const timeAt = e => { const r = track.getBoundingClientRect(), [lo, hi] = result.view; return lo + (e.clientX - r.left) / r.width * (hi - lo); };
  for (const k of ['in', 'out']) {
    const m = marks[k] = el('div', { className: 'mark ' + k, tabIndex: 0, textContent: k === 'in' ? 'In' : 'Out', title: 'Drag to change what is compared' }); let grab = null;
    m.setAttribute('role', 'slider'); m.setAttribute('aria-label', k === 'in' ? 'Start of the comparison' : 'End of the comparison');
    const at = () => k === 'in' ? result.from : result.to;
    m.onpointerdown = e => { if (e.button) return; m.setPointerCapture(e.pointerId); grab = at() - timeAt(e); m.focus({ preventScroll: true }); e.preventDefault(); };
    m.onpointermove = e => { if (grab !== null) moveMark(k, timeAt(e) + grab); };
    m.onpointerup = m.onpointercancel = () => { grab = null; };
    m.onkeydown = e => { const d = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[e.key]; if (d) moveMark(k, at() + d * (e.shiftKey ? 1 : 0.1)); else if (e.key === 'Home' || e.key === 'End') moveMark(k, result.limits[e.key === 'Home' ? 0 : 1]); else return; e.preventDefault(); };
  }
  track.append(bar, marks.in, marks.out); result.marks = marks; return el('div', { className: 'strip marks' }, label, track);
}
$('all').onclick = () => { resetRange(); compute(); };
$('from').onchange = $('to').onchange = () => { const [a, b] = bounds(), f = +$('from').value, t = +$('to').value; if (t > f) { result.from = Math.max(a, f); result.to = Math.min(b, t); if (result.to <= result.from) { result.from = a; result.to = b; } } showRange(); compute(); };

function build() {
  const { list, synced } = result; $('strips').replaceChildren(); $('views').replaceChildren(); $('all').textContent = synced ? 'Whole shared section' : 'Whole recording';
  $('strips').append(buildMarks()); showRange();
  list.forEach((s, i) => {
    const sync = !synced ? null : s === result.ref ? el('div', { className: 'sync', textContent: 'Time reference' }) :
      el('div', { className: 'sync' }, el('label', {}, 'Offset ', el('input', { type: 'number', step: '0.01', value: s.sync.ok ? s.offset.toFixed(2) : '', placeholder: 'Not set', onchange: async e => { if (e.target.value === '' || !isFinite(e.target.value)) { e.target.value = s.sync.ok ? s.offset.toFixed(2) : ''; return; } s.offset = +e.target.value; s.rate = 1; s.steps = null; s.sync = { ok: true, manual: true }; note(); await levelSources(); resetRange(); compute(); show(); } }), ' s'), el('div', { className: 'note' }));
    const c = el('canvas', { tabIndex: 0, ariaLabel: 'Integrity over time' }); s.nameEls = [el('span')]; s.stripScore = el('b');
    const row = el('div', { className: 'strip' }, el('div', {}, el('div', { className: 'name' }, s.nameEls[0], s.stripScore), sync), c); $('strips').append(row); s.strip = c;
    const note = () => { const n = row.querySelector('.note'); if (n) { n.className = 'note' + (s.sync.ok ? '' : ' bad'); n.textContent = s.sync.manual ? 'Set by hand' : s.sync.ok ? 'Matched automatically' + (s.rate !== 1 || s.steps ? ', timing corrected' : '') : '⚠ No match, so not ranked. Set the offset to include it.'; } row.classList.toggle('out', !isRanked(s)); }; note();
    const at = e => { const b = c.getBoundingClientRect(); const [lo, hi] = result.view; return lo + Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)) * (hi - lo); };
    c.onpointermove = e => { hover = at(e); drawStrips(); tip(e, sec(hover) + '\n' + list.map(x => `${x.name}: ${isRanked(x) ? scoreAt(x, hover) : 'not lined up'}`).join('\n')); };
    c.onpointerleave = () => { hover = null; $('tip').hidden = true; drawStrips(); };
    c.onclick = e => { cursor = at(e); show(); }; c.onkeydown = e => { if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1); else return; e.preventDefault(); };
    s.vName = el('b'); s.vScore = el('span'); s.vNote = el('small'); s.vCanvas = el('canvas', { width: 640, height: 480 }); s.nameEls.push(s.vName);
    $('views').append(el('div', { className: 'view' }, el('div', { className: 'top' }, s.vName, s.vScore), s.vCanvas, s.vNote));
  });
  $('qLegend').replaceChildren(...BANDS.map((t, k) => el('span', {}, el('i', { style: `background:var(--q${k})` }), t)));
  $('legend').replaceChildren(...TYPES.map((t, k) => el('span', {}, el('i', { style: `background:var(--s${k})` }), LABEL[t])));
}
function renderNames() { for (const s of result.list) for (const n of s.nameEls) n.textContent = s.name; if (result.st) summary(); }
function tip(e, text) { const t = $('tip'); t.textContent = text; t.hidden = false; const w = t.offsetWidth, h = t.offsetHeight; t.style.left = Math.min(innerWidth - w - 8, e.clientX + 14) + 'px'; t.style.top = (e.clientY + h + 24 > innerHeight ? e.clientY - h - 12 : e.clientY + 16) + 'px'; }
const idxAt = (s, t) => { const x = Cmp.toOwn(s, t); return Cmp.skipped(s, t) || x < -0.05 || x > endOf(s) + 0.05 ? -1 : Cmp.nearest(s.r.t, x); };
const scoreAt = (s, t) => { const i = idxAt(s, t); return i < 0 ? 'no footage' : pct(s.r.score[i]); };

function compute() { result.st = Cmp.stats(ranked(), result.synced, result.from, result.to, result.freeze); cursor = inView(cursor); ranked().forEach((s, i) => { s.stripScore.textContent = result.st.per[i] ? pct(result.st.per[i].mean) : ''; }); renderNames(); drawStrips(); }

function summary() {
  const { list, st, synced, ref } = result, order = ranked().map((s, i) => ({ s, p: st.per[i] })).filter(x => x.p).sort((a, b) => b.p.mean - a.p.mean);
  if (!order.length) { $('headline').textContent = 'No footage in this range'; $('sub').textContent = ''; for (const id of ['fair', 'table', 'tiles', 'quality', 'breakdown', 'reports']) $(id).replaceChildren(); return; }
  const [a, b] = order, gap = b ? a.p.mean - b.p.mean : 0, unmatched = list.filter(s => !isRanked(s)), versus = b && result.overlap;
  $('headline').textContent = unmatched.length && !b ? 'These recordings couldn\'t be lined up' : b && !versus ? 'These recordings don\'t all overlap' : !b ? `${a.s.name}: ${pct(a.p.mean)} of the picture intact` : gap < 1 ? `Too close to call: ${a.s.name} and ${b.s.name}` : !synced ? `${a.s.name} scored highest on its own flight` : isSoft(a.s) ? `${a.s.name} scored highest, but its picture is softer` : `${a.s.name} has the most complete picture`;
  let t = !versus ? '' : gap < 1 ? `They average ${pct(a.p.mean)} and ${pct(b.p.mean)} intact, less than 1% apart. ` : `On average ${pct(a.p.mean)} of its picture is intact, compared with ${pct(b.p.mean)} for ${b.s.name}. `;
  fairness(order, unmatched);
  if (unmatched.length) t += `${names(unmatched.map(s => s.name))} couldn't be lined up with ${ref.name}, so ${unmatched.length > 1 ? 'they aren\'t' : 'it isn\'t'} ranked. Set the offset by hand under Integrity over time to include ${unmatched.length > 1 ? 'them' : 'it'}.`;
  if (!result.overlap) t += ' There is no moment that every source recorded, so the scores below come from different parts of the flight.';
  $('sub').textContent = t.trim();
  const cols = [['Source'], ['Snowmark score', 'Average share of the picture free of interference. 100% is a perfect frame.'], ...(synced && versus ? [['Moments won', 'Share of moments where this source scored at least 2% higher than every other']] : []), ['Intact frames', 'Frames scoring 95% or more'], ['Broken frames', 'Frames scoring under 50%'], ['Worst 5% of frames', '5% of frames score at or below this'], ['Longest breakup', 'Longest unbroken stretch under 50%'], ['Signal lost', 'Blank or frozen picture, or footage missing from the recording'], ['Detail', 'Fine detail that persists between frames. A low value next to other sources means a softer picture, which can hide static. Same-flight scores are corrected for this.']];
  const head = el('tr', {}, ...cols.map(([n, d]) => el('th', { textContent: n, title: d || '' })));
  const body = order.map(({ s, p }, i) => el('tr', { className: i ? '' : 'top' }, el('td', { textContent: s.name }),
    el('td', { className: 'big' }, el('span', { className: 'meter' }, el('i', { style: `width:${p.mean}%` })), pct(p.mean)),
    ...[...(synced && versus ? [pct(p.wins)] : []), pct(p.intact), pct(p.broken), pct(p.worst), p.longest.toFixed(2) + ' s', pct(p.lost), p.detail.toFixed(1)].map(v => el('td', { textContent: v }))));
  $('table').replaceChildren(el('thead', {}, head), el('tbody', {}, ...body, ...unmatched.map(s => el('tr', { className: 'out' }, el('td', { textContent: s.name }), el('td', { colSpan: cols.length - 1, textContent: 'Not ranked: couldn\'t be lined up with the others' })))));
  const steady = order.slice().sort((x, y) => x.p.longest - y.p.longest)[0], frames = order.reduce((n, x) => n + x.p.frames, 0);
  const tile = (label, value, note) => el('div', { className: 'tile' }, el('span', { textContent: label }), el('b', { textContent: value }), el('small', { textContent: note }));
  $('tiles').replaceChildren(tile('Best Snowmark score', pct(a.p.mean), a.s.name), ...(versus ? [tile('Lead over second place', pct(gap), `${pct(a.p.mean)} against ${pct(b.p.mean)} for ${b.s.name}`)] : []),
    tile('Steadiest picture', steady.p.longest.toFixed(2) + ' s', 'Longest breakup, ' + steady.s.name),
    tile('Frames scored', frames.toLocaleString(), `${(result.to - result.from).toFixed(1)} s across ${order.length} source${order.length > 1 ? 's' : ''}`));
  $('quality').replaceChildren(...order.map(({ s, p }) => el('div', { className: 'stack' }, el('div', { className: 'name', textContent: s.name }), el('div', { className: 'track full' },
    ...p.bands.map((v, k) => v < 0.05 ? null : el('i', { style: `flex:${v} 0 0;background:var(--q${k})`, onpointermove: e => tip(e, `${s.name}\n${BANDS[k]}: ${pct(v)} of frames`), onpointerleave: () => { $('tip').hidden = true; } }))))));
  $('reports').replaceChildren(...order.map(({ s, p }, i) => {
    const kinds = p.parts.map((v, k) => [LABEL[TYPES[k]].toLowerCase(), v]).filter(x => x[1] >= 0.5).sort((x, y) => y[1] - x[1]);
    const go = (text, at) => el('button', { className: 'quiet', textContent: text, onclick: () => { cursor = Math.min(result.to, Math.max(result.from, at)); show(); $('framesBar').scrollIntoView({ block: 'start' }); } });
    const say = [kinds.length ? `Most damage came from ${kinds[0][0]} (${pct(kinds[0][1])} of the picture on average)${kinds[1] ? `, then ${kinds[1][0]} (${pct(kinds[1][1])})` : ''}.` : 'Next to no interference.',
      p.longest ? `The picture stayed under 50% for up to ${p.longest.toFixed(2)} s at a time, and ${pct(p.broken)} of frames were broken.` : 'The picture never dropped below 50%.',
      p.lost >= 0.05 ? `The signal was lost or frozen for ${pct(p.lost)} of frames.` : ''].join(' ');
    return el('div', { className: 'report' }, el('div', { className: 'top' }, el('b', { textContent: `${i + 1}. ${s.name}` }), el('span', { textContent: pct(p.mean) })), el('p', { textContent: say }),
      el('div', { className: 'actions' }, go(`Worst frame (${pct(p.lowest)})`, p.lowestAt), p.longest ? go('Longest breakup', p.longestAt + p.longest / 2) : null));
  }));
  const max = Math.max(5, ...order.map(x => 100 - x.p.mean));
  $('breakdown').replaceChildren(...order.map(({ s, p }) => el('div', { className: 'stack' }, el('div', { className: 'name', textContent: s.name }), el('div', { className: 'track' },
    ...p.parts.map((v, k) => v < 0.05 ? null : el('i', { style: `width:${v / max * 82}%;background:var(--s${k})`, onpointermove: e => tip(e, `${s.name}\n${LABEL[TYPES[k]]}: ${pct(v)}`), onpointerleave: () => { $('tip').hidden = true; } })), el('span', { textContent: pct(100 - p.mean) })))));
}

const names = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const dur = t => { const s = Math.round(t); return t < 59.95 ? t.toFixed(1) + ' s' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const isSoft = s => result.synced && clarity(s) < 0.75 * Math.max(...ranked().map(clarity));

// Says plainly how far this comparison can be trusted, and what was corrected to make it fair.
function fairness(order, unmatched) {
  const { synced, cover } = result, list = ranked(), notes = [], add = (kind, text) => notes.push([kind, text]), box = $('fair'); box.hidden = result.list.length < 2; if (box.hidden) return;
  const ref = result.ref.name;
  if (!synced) add('warn', 'These were compared as separate flights. Range, obstacles and scenery all change the score, so this can\'t show which source is better. For that, record the same flight on every source at the same time.');
  if (synced && unmatched.length) add('warn', `${names(unmatched.map(s => s.name))} didn't match ${ref} and ${unmatched.length > 1 ? 'are' : 'is'} left out of the ranking. ${unmatched.length > 1 ? 'They' : 'It'} may be from another flight, or share too little of this one.`);
  if (synced && list.length > 1 && !result.overlap) add('warn', 'There is no moment that every recording covers, so these scores can\'t be compared.');
  if (synced && list.length > 1 && result.overlap) {
    const length = cover.to - cover.from, count = list.length === 2 ? 'both' : `all ${list.length}`, part = result.to - result.from;
    const hand = list.filter(s => s.sync && s.sync.manual);
    if (hand.length) add('warn', `${names(hand.map(s => s.name))} ${hand.length > 1 ? 'were' : 'was'} lined up by hand. Check that the frames below show the same moment.`);
    add('ok', `${hand.length ? '' : 'Same flight, matched frame by frame. '}Compared the ${dur(length)} that ${count} recordings share${length - part > 0.05 ? `, narrowed to ${dur(part)} by the In and Out markers` : ''}.`);
    const spare = list.map(s => { const { from, to } = spanOf(s), a = cover.from - from, b = to - cover.to, bits = [a >= 0.5 ? `the first ${dur(a)}` : '', b >= 0.5 ? `the last ${dur(b)}` : ''].filter(Boolean); return bits.length ? `${bits.join(' and ')} of ${s.name}` : ''; }).filter(Boolean);
    if (spare.length) add('ok', `Not used, because not every recording covers it: ${spare.join('; ')}.`);
    if (cover.limit) { const who = cover.limit.who.map(i => list[i].name), many = who.length > 1; add('warn', `${names(who)} ${many ? 'cut' : 'cuts'} this comparison short. Without ${many ? 'them' : 'it'}, the others share ${dur(cover.limit.length)}.`); }
  }
  if (synced) {
    const drift = list.filter(s => s.rate !== 1), level = list.filter(s => s.look && Math.abs(s.look.gain - 1) >= 0.05), blind = list.filter(s => s !== result.ref && !s.look), soft = order.filter(x => isSoft(x.s));
    if (drift.length) add('ok', `Clock drift corrected for ${names(drift.map(s => `${s.name} (${((s.rate - 1) * 100).toFixed(2)}%)`))}.`);
    const jumpy = list.filter(s => s.steps); if (jumpy.length) add('ok', `Brought back into step after a recorder paused: ${names(jumpy.map(s => `${s.name} (${s.steps.length - 1} time${s.steps.length > 2 ? 's' : ''})`))}.`);
    if (level.length) add('ok', `Sharpness and contrast evened out, because a soft or flat picture hides static: ${names(level.map(s => `${s.name} shows ${Math.round(Math.abs(s.look.gain - 1) * 100)}% ${s.look.gain < 1 ? 'less' : 'more'} ${s.look.detail ? 'fine detail' : 'contrast'} than ${ref}`))}.`);
    if (blind.length) add('warn', `Too few clean moments to compare the sharpness of ${names(blind.map(s => s.name))} with ${ref}.`);
    if (soft.length) add('warn', `${names(soft.map(x => x.s.name))} ${soft.length > 1 ? 'have' : 'has'} a noticeably softer picture. The correction can't recover everything blur hides, so the score may still flatter ${soft.length > 1 ? 'them' : 'it'} by up to about 8%.`);
  }
  const gaps = order.filter(x => x.p.missing >= 0.25); if (gaps.length) add(result.freeze ? 'ok' : 'warn', `Missing footage counted as lost picture: ${names(gaps.map(x => `${x.p.missing.toFixed(1)} s in ${x.s.name}`))}.`);
  const sizes = new Set(list.map(s => s.info.height)); if (sizes.size > 1) add('warn', 'The recordings have different resolutions, which can shift scores by a few percent. Use matching settings where you can.');
  box.replaceChildren(el('h3', { textContent: 'Is this a fair comparison?' }), ...notes.map(([k, t]) => el('p', { className: k }, el('b', { textContent: k === 'ok' ? '✓' : '⚠', ariaLabel: k === 'ok' ? 'Good' : 'Caution' }), el('span', { textContent: t }))));
}

const MARK = '#ffc53d';
function drawStrips() {
  const { list, view: [from, to] } = result, css = getComputedStyle(document.documentElement), blue = css.getPropertyValue('--blue'), red = css.getPropertyValue('--critical');
  for (const s of list) {
    const c = s.strip, w = c.clientWidth, h = 74, k = devicePixelRatio || 1; if (!w) continue; if (c.width !== Math.round(w * k)) { c.width = Math.round(w * k); c.height = h * k; }
    const g = c.getContext('2d'); g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h);
    const X = t => (t - from) / (to - from) * w, Y = v => h - 5 - v / 100 * (h - 10), n = Math.ceil(w / 2), sum = new Float64Array(n), cnt = new Uint32Array(n), lo = new Float32Array(n).fill(101), hi = new Float32Array(n).fill(-1), lost = new Uint8Array(n), r = s.r;
    g.fillStyle = '#303030'; for (const v of [0, 50, 100]) g.fillRect(0, Math.round(Y(v)), w, 1);
    for (let i = 0; i < r.t.length; i++) { const b = Math.floor(X(toRef(s, r.t[i])) / 2);
      if (result.freeze && i && toRef(s, r.t[i]) - toRef(s, r.t[i - 1]) > Cmp.GAP) for (let q = Math.max(0, Math.floor(X(toRef(s, r.t[i - 1])) / 2) + 1); q < Math.min(n, b); q++) { lost[q] = 1; cnt[q] = 1; lo[q] = hi[q] = 0; }
      if (b < 0 || b >= n) continue; const v = r.score[i]; sum[b] += v; cnt[b]++; lo[b] = Math.min(lo[b], v); hi[b] = Math.max(hi[b], v); if (r.flags[i] & 3) lost[b] = 1; }
    const pts = []; for (let b = 0; b < n; b++) if (cnt[b]) pts.push([b * 2 + 1, sum[b] / cnt[b], lo[b], hi[b]]);
    g.fillStyle = red; for (let b = 0; b < n; b++) if (lost[b]) g.fillRect(b * 2, h - 5, 2, 5);
    g.globalAlpha = 0.28; g.fillStyle = blue; g.beginPath(); pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], Y(p[3]))); for (let i = pts.length - 1; i >= 0; i--) g.lineTo(pts[i][0], Y(pts[i][2])); g.fill(); g.globalAlpha = 1;
    g.strokeStyle = blue; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath(); pts.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], Y(p[1]))); g.stroke();
    // Everything outside the in and out points is dimmed. What not every recording covers is also hatched: it can't be compared.
    const dim = (t0, t1, hatch) => { const x0 = Math.max(0, X(t0)), x1 = Math.min(w, X(t1)); if (x1 - x0 < 0.5) return; if (!hatch) { g.fillStyle = 'rgba(18,18,18,0.72)'; g.fillRect(x0, 0, x1 - x0, h); return; }
      g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0, h); g.clip(); g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 1; g.beginPath(); for (let x = x0 - h; x < x1; x += 9) { g.moveTo(x, h); g.lineTo(x + h, 0); } g.stroke(); g.restore(); };
    dim(from, result.from); dim(result.to, to); dim(from, result.limits[0], true); dim(result.limits[1], to, true);
    g.fillStyle = MARK; for (const t of [result.from, result.to]) g.fillRect(Math.min(w - 2, Math.max(0, Math.round(X(t)) - 1)), 0, 2, h);
    if (hover !== null) { g.fillStyle = '#a6a6a6'; g.fillRect(Math.round(X(hover)), 0, 1, h); }
    g.fillStyle = '#efefef'; g.fillRect(Math.round(X(cursor)) - 1, 0, 2, h);
  }
}
addEventListener('resize', () => { if (result) drawStrips(); });

async function show() {
  const { list } = result, req = ++viewReq; drawStrips(); $('moment').textContent = 'At ' + sec(cursor);
  await Promise.all(list.map(async s => {
    const i = idxAt(s, cursor); s.view = null;
    if (!isRanked(s)) { s.vScore.textContent = ''; s.vNote.textContent = 'Not lined up, so there is no matching moment to show'; paint(s); return; }
    if (i < 0) { s.vScore.textContent = ''; s.vNote.textContent = 'No footage at this moment'; paint(s); return; }
    s.vScore.textContent = pct(s.r.score[i]); const f = s.r.flags[i], top = TYPES.map((t, k) => [LABEL[t], 100 * s.r.parts[k][i]]).filter(x => x[1] >= 1).sort((a, b) => b[1] - a[1]);
    s.vNote.textContent = f & 1 ? 'No signal' : f & 2 ? 'Picture frozen' : top.length ? top.map(x => `${x[0]} ${x[1].toFixed(0)}%`).join(', ') : 'No visible interference';
    if (s.loading) { s.again = i; return; } // while scrubbing, only fetch the newest request
    s.loading = true; let m, want = i; do { s.again = undefined; m = await s.frame(want); if (s.again !== undefined) want = s.again; } while (s.again !== undefined); s.loading = false;
    if (!result || !result.list.includes(s)) return;
    s.view = m; paint(s); if (!m.bitmap && req === viewReq) s.vNote.textContent = 'This frame could not be decoded for display';
  }));
}
function paint(s) {
  const c = s.vCanvas, g = c.getContext('2d'), m = s.view; if (!m || !m.bitmap) { g.clearRect(0, 0, c.width, c.height); return; }
  c.width = m.bitmap.width; c.height = m.bitmap.height; g.drawImage(m.bitmap, 0, 0);
  if ($('heat').checked && m.map) for (let i = 0; i < 1200; i++) { const v = m.map[i] / 255; if (v < 0.04) continue; g.fillStyle = `rgba(255,60,60,${0.15 + v * 0.55})`; const x = i % 40, y = Math.floor(i / 40); g.fillRect(x * c.width / 40, y * c.height / 30, c.width / 40, c.height / 30); }
}
// Recorders store the same analog picture as 4:3, 5:4 or stretched to widescreen, so the file's own shape means nothing.
const setShape = v => { $('shape').value = v; $('views').style.setProperty('--shape', v); };
$('shape').onchange = e => { setShape(e.target.value); try { localStorage.shape = e.target.value; } catch {} };
setShape((() => { try { return localStorage.shape === '16 / 9' ? '16 / 9' : '4 / 3'; } catch { return '4 / 3'; } })());
$('heat').onchange = () => result.list.forEach(paint);
const step = d => { cursor = inView(cursor + d / Math.max(...result.list.map(s => s.info.fps))); show(); };
$('prev').onclick = () => step(-1); $('next').onclick = () => step(1);
function jumpGap() { const { st } = result; let best = -1, at = 0; for (let i = 0; i < st.times.length; i++) { let a = -1, b = 101; for (const r of st.rows) if (!isNaN(r[i])) { a = Math.max(a, r[i]); b = Math.min(b, r[i]); } const v = st.rows.length > 1 ? a - b : 100 - b; if (v > best) { best = v; at = st.times[i]; } } cursor = at; show(); }
$('gap').onclick = jumpGap;

// ---- export ---------------------------------------------------------------------
async function save(name, rows) {
  // Leading = + - @ would run as a formula in a spreadsheet.
  const cell = v => { v = String(v); if (/^[=+\-@\t]/.test(v) && isNaN(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const text = '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n');
  if (window.__TAURI__) { // desktop app: a normal save dialog
    try { await window.__TAURI__.core.invoke('save_csv', { name, text }); } catch (e) { alert('The file could not be saved: ' + e); }
    return;
  }
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('csv1').onclick = () => save('comparison-summary.csv', [['Source', 'Integrity %', 'Median %', 'Worst 5% of frames %', 'Moments won %', 'Intact frames %', 'Broken frames %', 'Signal lost %', 'Longest breakup s', 'Detail', ...TYPES.map(t => LABEL[t] + ' %'), 'Frames', 'Offset s', 'Clock rate', 'Fine detail vs reference', 'Compared from s', 'Compared to s'],
  ...ranked().map((s, i) => [s, result.st.per[i]]).filter(x => x[1]).map(([s, p]) => [s.name, ...[p.mean, p.median, p.worst].map(v => v.toFixed(2)), result.synced ? p.wins.toFixed(2) : '', ...[p.intact, p.broken, p.lost, p.longest, p.detail, ...p.parts].map(v => v.toFixed(2)), p.frames, s.offset.toFixed(3), s.rate.toFixed(5), s.look && s.look.detail ? s.look.detail.toFixed(3) : '', result.from.toFixed(2), result.to.toFixed(2)]), ...result.list.filter(s => !isRanked(s)).map(s => [s.name, 'Not ranked: could not be lined up'])]);
$('csv2').onclick = () => { const { st } = result, list = ranked(); save('comparison-frames.csv', [['Time s', ...list.map(s => s.name + ' integrity %')], ...Array.from(st.times, (t, i) => [t.toFixed(3), ...st.rows.map(r => isNaN(r[i]) ? '' : r[i].toFixed(2))])]); };

// The desktop app knows its own version; opened in a browser there is none to show.
if (window.__TAURI__) window.__TAURI__.app.getVersion().then(v => { $('version').textContent = 'v' + v; }).catch(() => {});
