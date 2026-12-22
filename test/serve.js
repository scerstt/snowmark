// Development server only: the interface also runs straight from ui/index.html.
const http = require('http'), fs = require('fs'), path = require('path'), root = path.join(__dirname, '..', 'ui');
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4' };
http.createServer((q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'), base = u.startsWith('/test/') ? path.join(root, '..') : root, f = path.join(base, u);
  if (!f.startsWith(base + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': T[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(f).pipe(s);
}).listen(process.env.PORT || 5178, '127.0.0.1');
