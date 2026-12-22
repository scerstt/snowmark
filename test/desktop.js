// node test/desktop.js [screenshot folder]: launches the built app and drives it through its debugging port.
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), root = path.join(__dirname, '..'), port = 9379, shots = process.argv[2];
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const t0 = Date.now(), profile = fs.mkdtempSync(path.join(require('os').tmpdir(), 'snowmark-test-')); // its own profile, so an open Snowmark window doesn't interfere
  const app = spawn(path.join(root, 'target/release/snowmark.exe'), { env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port } });
  let code = 1;
  try {
    let page; for (let i = 0; i < 60 && !page; i++) { await wait(250); try { page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page' && /tauri/.test(p.url)); } catch {} }
    if (!page) throw new Error('the app did not start'); console.log('window up after', Date.now() - t0, 'ms at', page.url);
    const ws = new WebSocket(page.webSocketDebuggerUrl), waits = {}, problems = []; let id = 0; await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) waits[m.id](m); else if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text); };
    const send = (method, params = {}) => new Promise(r => { waits[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
    const run = async expression => { const m = await send('Runtime.evaluate', { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true }); if (m.result.exceptionDetails) throw new Error(m.result.exceptionDetails.exception.description); return m.result.result.value; };
    const shot = async (name, clip) => { if (shots) fs.writeFileSync(path.join(shots, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
    await send('Runtime.enable'); await send('Log.enable'); await run(`while(document.readyState!=='complete')await new Promise(r=>setTimeout(r,50))`);
    const demo = await run(`const w=ms=>new Promise(r=>setTimeout(r,ms)); $('demo').click(); while(sources.some(s=>s.state==='opening'))await w(50); const t=performance.now(); $('go').click(); await w(200); while(busy)await w(50); const ms=performance.now()-t; await w(900); return {ms:Math.round(ms),bridge:!!window.__TAURI__,hash:location.hash,headline:$('headline').textContent,scores:result.st.per.map(p=>+p.mean.toFixed(1)),offsets:result.list.map(s=>s.offset)}`);
    console.log('demo', JSON.stringify(demo)); await shot('app-results.png'); await run(`$('back').click()`); await wait(300); await shot('app-setup.png');
    const src = fs.readFileSync(path.join(__dirname, 'formats.js'), 'utf8').replace(/const sys = await fetch.*\n/, '\n');
    const files = await run(`const m=await import(URL.createObjectURL(new Blob([${JSON.stringify(src)}],{type:'text/javascript'}))); return await m.run()`);
    console.log('raw frames', files.truth); for (const r of files.rows) console.log(' ', r.file.padEnd(22), r.error || `${r.frames} frames, score ${r.score} (${r.frozen} frozen, ${r.copies} repeated, ${r.unfrozen} without frozen), ${r.codec}`);
    console.log('one file on its own:', files.soloMs, 'ms per frame');
    const hevc = await run(`return (await VideoDecoder.isConfigSupported({codec:'hvc1.1.6.L120.B0',codedWidth:1280,codedHeight:720})).supported`); console.log('H.265 decoding on this PC:', hevc);
    const ok = demo.bridge && demo.hash === '#results' && demo.scores[0] > demo.scores[1] && demo.scores[1] > demo.scores[2] && files.rows.every(r => /^(junk|xvid)/.test(r.file) ? r.error : /^(recorded|fragmented)/.test(r.file) ? r.frames && !r.frozen /* recorded live, so frames may be missing */ : Math.abs(r.score - files.truth) < 4) && !problems.length;
    console.log(problems.length ? 'page errors: ' + problems.join('\n') : 'no page errors'); console.log(ok ? 'desktop app ok' : 'FAILED'); code = ok ? 0 : 1;
  } catch (e) { console.log('FAILED', e); }
  app.kill(); await wait(500); try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {} // only the test's own temporary profile
  process.exit(code);
})();
