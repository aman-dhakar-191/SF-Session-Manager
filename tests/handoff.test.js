// Run: node tests/handoff.test.js native-host/host.js
const assert = require('assert');
const http = require('http');
const { serveOnce } = require(require('path').resolve(process.argv[2] || 'native-host/host.js'));
function get(url, host) {
  return new Promise((res, rej) => {
    const u = new URL(url);
    const r = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname, method: 'GET', headers: host ? { Host: host } : {} }, resp => {
      let b = ''; resp.on('data', d => b += d); resp.on('end', () => res({ status: resp.statusCode, body: b, headers: resp.headers }));
    });
    r.on('error', rej); r.end();
  });
}
(async () => {
  // single use
  const h = await serveOnce('<p>SECRET-SID</p>', 2000);
  assert.match(h.url, /^http:\/\/127\.0\.0\.1:\d+\/launch\/[a-f0-9]{64}$/);
  const port = new URL(h.url).port;
  const wrong = await get(h.url.replace(/.$/, c => c === 'a' ? 'b' : 'a'));
  assert.equal(wrong.status, 404); assert(!wrong.body.includes('SECRET'));
  const badHost = await get(h.url, `localhost:${port}`);
  assert.equal(badHost.status, 404, 'wrong Host header refused');
  const fav = await get(`http://127.0.0.1:${port}/favicon.ico`);
  assert.equal(fav.status, 404);
  const first = await get(h.url);
  assert.equal(first.status, 200); assert(first.body.includes('SECRET-SID'));
  assert.equal(first.headers['cache-control'], 'no-store, max-age=0');
  assert.equal(first.headers['referrer-policy'], 'no-referrer');
  assert.equal(await h.done, 'claimed');
  await assert.rejects(get(h.url), 'server closed after first read');
  console.log('single use: ok');
  // expiry
  const t0 = Date.now();
  const e = await serveOnce('<p>SECRET-SID</p>', 300);
  assert.equal(await e.done, 'expired');
  assert(Date.now() - t0 < 1500);
  await assert.rejects(get(e.url), 'server closed after expiry');
  console.log('expiry: ok');
  // only on loopback
  const l = await serveOnce('x', 300);
  const os = require('os');
  const ext = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal);
  if (ext) await assert.rejects(new Promise((res, rej) => { const r = http.get({ host: ext.address, port: new URL(l.url).port, timeout: 800 }, res); r.on('error', rej); r.on('timeout', () => { r.destroy(new Error('timeout')); }); }));
  await l.done;
  console.log('loopback only: ok' + (ext ? '' : ' (no external interface to try)'));
})().catch(e => { console.error('FAIL', e); process.exit(1); });
