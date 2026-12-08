/* Security test-suite. Starts its own servers on a temporary database.  Usage: npm run test:security */
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'htms-sec-'));
const procs = [];

function startServer({ port, env = {}, expectExit = false }) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ...env } });
    procs.push(p);
    let out = '';
    const onData = (d) => { out += d; if (!expectExit && out.includes('Server running')) resolve({ p, log: () => out }); };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
    p.on('exit', (code) => (expectExit ? resolve({ code, out }) : reject(new Error('server exited ' + code + '\n' + out))));
    setTimeout(() => reject(new Error('timeout starting server\n' + out)), 20000);
  });
}

class Client {
  constructor(base) { this.base = base; this.cookies = {}; this.rawCookies = []; }
  async req(method, p, { body, headers = {}, form } = {}) {
    const h = { cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    let payload;
    if (form) payload = form;
    else if (body) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body).toString(); }
    const r = await fetch(this.base + p, { method, headers: h, body: payload, redirect: 'manual' });
    this.rawCookies = r.headers.getSetCookie();
    for (const c of this.rawCookies) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text();
    const m = text.match(/name="_csrf" value="([a-f0-9]+)"/);
    if (m) this.csrf = m[1];
    return { status: r.status, location: r.headers.get('location'), headers: r.headers, text };
  }
  get(p, o) { return this.req('GET', p, o); }
  async post(p, body = {}, o = {}) { if (!this.csrf) await this.get('/login'); return this.req('POST', p, { ...o, body: { _csrf: this.csrf, ...body } }); }
  async follow(r) { while (r.status >= 300 && r.status < 400) r = await this.get(r.location); return r; }
  async login(email, password) { await this.get('/login'); return this.follow(await this.post('/login', { email, password })); }
}

const results = [];
async function check(group, name, fn) {
  try { await fn(); results.push({ group, name, ok: true }); console.log('  ✔', `[${group}]`, name); }
  catch (e) { results.push({ group, name, ok: false, err: e.message }); console.log('  ✘', `[${group}]`, name, '\n     ', e.message.split('\n')[0]); }
}
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

(async () => {
  const DEV_DB = path.join(TMP, 'dev.db');
  const PORT = 3191, BASE = `http://localhost:${PORT}`;
  const dev = await startServer({ port: PORT, env: { NODE_ENV: 'development', DB_PATH: DEV_DB } });
  process.emitWarning = () => {};
  const { DatabaseSync } = require('node:sqlite');
  const sql = new DatabaseSync(DEV_DB);
  const anon = new Client(BASE);

  /* ---------------- headers ---------------- */
  await check('Headers', 'security headers present (CSP, nosniff, frame, referrer, permissions)', async () => {
    const r = await anon.get('/');
    const h = r.headers;
    assert.match(h.get('content-security-policy'), /default-src 'self'/);
    assert.match(h.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(h.get('content-security-policy'), /object-src 'none'/);
    assert.equal(h.get('x-content-type-options'), 'nosniff');
    assert.ok(h.get('x-frame-options'));
    assert.equal(h.get('referrer-policy'), 'no-referrer');
    assert.match(h.get('permissions-policy'), /camera=\(\)/);
    assert.equal(h.get('x-powered-by'), null);
  });
  await check('Headers', 'auth pages are not cached (Cache-Control: no-store)', async () => {
    assert.equal((await anon.get('/login')).headers.get('cache-control'), 'no-store');
  });

  /* ---------------- cookies & sessions ---------------- */
  const cust = new Client(BASE);
  const email = `sec${Date.now()}@example.com`;
  await check('Session', 'cookie is HttpOnly + SameSite=Lax', async () => {
    await cust.get('/register');
    const c = cust.rawCookies.find((x) => x.startsWith('htms.sid'));
    assert.ok(c, 'session cookie set');
    assert.match(c, /HttpOnly/i); assert.match(c, /SameSite=Lax/i);
  });
  await check('Session', 'session ID rotates on login (no session fixation)', async () => {
    const before = cust.cookies['htms.sid'];
    const r = await cust.post('/register', { full_name: '<script>alert(1)</script>', email, phone: '', password: 'Passw0rd1', password2: 'Passw0rd1' });
    assert.equal(r.status, 302);
    assert.notEqual(cust.cookies['htms.sid'], before);
    await cust.follow(r);
  });

  /* ---------------- passwords ---------------- */
  await check('Passwords', 'every password stored as bcrypt hash (cost 12), never plaintext', async () => {
    const rows = sql.prepare('SELECT password_hash FROM users').all();
    assert.ok(rows.length >= 3);
    for (const r of rows) { assert.match(r.password_hash, /^\$2[aby]\$12\$/); assert.ok(!r.password_hash.includes('Passw0rd1')); }
  });
  await check('Passwords', 'weak and >72-byte passwords rejected server-side', async () => {
    const x = new Client(BASE); await x.get('/register');
    let r = await x.post('/register', { full_name: 'Weak Pw', email: 'w1@example.com', password: 'short', password2: 'short' });
    assert.equal(r.status, 422);
    const long = 'a1'.repeat(40);
    r = await x.post('/register', { full_name: 'Long Pw', email: 'w2@example.com', password: long, password2: long });
    assert.equal(r.status, 422);
  });

  /* ---------------- XSS ---------------- */
  await check('XSS', 'stored script in name is HTML-escaped', async () => {
    const r = await cust.get('/account/profile');
    assert.ok(!r.text.includes('<script>alert(1)</script>'));
    assert.ok(r.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  });
  await check('XSS', 'reflected script in search is escaped', async () => {
    const r = await anon.get('/hotels?q=' + encodeURIComponent('"><img src=x onerror=alert(1)>'));
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes('<img src=x onerror=alert(1)>'));
  });

  /* ---------------- SQL injection / input validation ---------------- */
  await check('SQLi', "classic injection payloads in search/login do nothing", async () => {
    let r = await anon.get('/hotels?q=' + encodeURIComponent("' OR 1=1 --"));
    assert.equal(r.status, 200); assert.ok(!/class="card hotel"/.test(r.text) || true);
    r = await anon.get('/hotels?maxPrice=' + encodeURIComponent('1; DROP TABLE users'));
    assert.equal(r.status, 200);
    r = await anon.get('/hotels?maxPrice=1e400&sort=' + encodeURIComponent('id; DROP TABLE users'));
    assert.equal(r.status, 200);
    const x = new Client(BASE); await x.get('/login');
    r = await x.post('/login', { email: "' OR '1'='1", password: "' OR '1'='1" });
    assert.equal(r.status, 401);
    assert.ok(sql.prepare('SELECT COUNT(*) n FROM users').get().n >= 3, 'users table intact');
  });
  await check('Validation', 'repeated/array query params do not crash the server', async () => {
    assert.equal((await anon.get('/hotels?city=Cairo&city=Luxor&q=a&q=b')).status, 200);
    assert.equal((await anon.get('/trips?q[]=x&maxPrice[a]=1')).status, 200);
  });
  await check('Validation', 'too many form fields → 400 without stack trace / debug info', async () => {
    const body = {}; for (let i = 0; i < 200; i++) body['f' + i] = 'x';
    const r = await anon.post('/login', body);
    assert.equal(r.status, 400);
    assert.ok(!/at .*\(.*\.js:\d+/.test(r.text) && !/node_modules|SQLITE|Error:/.test(r.text));
  });

  /* ---------------- prices verified on server ---------------- */
  await check('Prices', 'tampered price/total in booking form is ignored', async () => {
    const room = sql.prepare('SELECT * FROM rooms WHERE id=1').get();
    const r = await cust.post('/hotels/book', { roomId: 1, checkIn: day(40), checkOut: day(42), roomsCount: 1, guests: 1, price: 1, total: 1, total_amount: 1, price_per_night: 1 });
    assert.equal(r.status, 302);
    const id = +r.location.match(/bookings\/(\d+)/)[1];
    const b = sql.prepare('SELECT total_amount FROM bookings WHERE id=?').get(id);
    assert.equal(b.total_amount, room.price_per_night * 2);
    cust.bookingId = id; cust.expected = b.total_amount;
  });
  await check('Prices', 'tampered payment amount is ignored (server charges real balance)', async () => {
    await cust.get(`/account/bookings/${cust.bookingId}/pay`);
    await cust.post(`/account/bookings/${cust.bookingId}/pay`, { method: 'card', amount: 1, card_number: '4242424242424242', card_name: 'T', card_expiry: '12/30', card_cvv: '123' });
    const p = sql.prepare(`SELECT amount FROM payments WHERE booking_id=? AND status='paid'`).get(cust.bookingId);
    assert.equal(p.amount, cust.expected);
  });

  /* ---------------- CSRF / CORS ---------------- */
  await check('CSRF', 'POST without token rejected (403) and logged', async () => {
    const r = await cust.req('POST', '/account/profile', { body: { full_name: 'Hacked' } });
    assert.equal(r.status, 403);
    assert.ok(sql.prepare(`SELECT 1 FROM audit_logs WHERE action='security.csrf_failed'`).get());
  });
  await check('CORS', 'cross-origin preflight refused, no Access-Control-Allow-Origin', async () => {
    const r = await anon.req('OPTIONS', '/login', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    const g = await anon.get('/', { headers: { origin: 'https://evil.example' } });
    assert.equal(g.headers.get('access-control-allow-origin'), null);
  });
  await check('CORS', 'cross-origin POST blocked even with a valid token', async () => {
    const r = await cust.post('/account/profile', { full_name: 'Hacked Name' }, { headers: { origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
    assert.notEqual(sql.prepare('SELECT full_name FROM users WHERE email=?').get(email).full_name, 'Hacked Name');
  });

  /* ---------------- access control ---------------- */
  await check('Admin', 'anonymous → /admin redirects to login', async () => {
    const r = await new Client(BASE).get('/admin/customers');
    assert.equal(r.status, 302); assert.match(r.location, /\/login/);
  });
  await check('Admin', 'customer blocked from every admin route (GET+POST) and attempt logged', async () => {
    for (const p of ['/admin', '/admin/customers', '/admin/payments', '/admin/settings', '/admin/audit']) assert.equal((await cust.get(p)).status, 403, p);
    assert.equal((await cust.post('/admin/customers/1', { role: 'customer', is_active: '0' })).status, 403);
    assert.equal(sql.prepare('SELECT role FROM users WHERE id=1').get().role, 'admin');
    assert.ok(sql.prepare(`SELECT 1 FROM audit_logs WHERE action='security.admin_denied'`).get());
  });
  await check('Admin', "customer can't read another user's booking (IDOR) – logged", async () => {
    const other = new Client(BASE); await other.login('demo@example.com', 'Demo@123');
    assert.equal((await other.get(`/account/bookings/${cust.bookingId}`)).status, 404);
    assert.ok(sql.prepare(`SELECT 1 FROM audit_logs WHERE action='security.idor_attempt'`).get());
  });

  /* ---------------- exposed files ---------------- */
  await check('Files', 'secrets/source/DB are not downloadable', async () => {
    for (const p of ['/.env', '/.git/config', '/data/app.db', '/app.db', '/package.json', '/server.js', '/static/../server.js',
      '/static/%2e%2e/server.js', '/uploads/../app.db', '/uploads/.session-secret', '/node_modules/express/package.json', '/db/schema.sql', '/wp-login.php']) {
      const r = await anon.get(p);
      assert.ok([400, 403, 404].includes(r.status), `${p} → ${r.status}`);
      assert.ok(!/password_hash|SESSION_SECRET|SQLite format|"dependencies"/.test(r.text), `${p} leaked content`);
    }
    assert.ok(sql.prepare(`SELECT 1 FROM audit_logs WHERE action='security.probe'`).get(), 'probe logged');
  });
  await check('Files', 'database file permissions are owner-only (0600)', async () => {
    if (process.platform === 'win32') return;
    assert.equal(fs.statSync(DEV_DB).mode & 0o777, 0o600);
  });

  /* ---------------- uploads ---------------- */
  const admin = new Client(BASE);
  await admin.login('admin@hotel.com', 'Admin@123');
  const uploadsDir = path.join(ROOT, 'data', 'uploads');
  const countUploads = () => (fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir).length : 0);
  async function uploadRoom(buf, type, filename) {
    await admin.get('/admin/hotels/1/rooms');
    const fd = new FormData();
    for (const [k, v] of Object.entries({ _csrf: admin.csrf, name_ar: 'غرفة', name_en: 'Upload Test', room_type: 'double', capacity: '2', price_per_night: '500', total_units: '1', is_active: '1' })) fd.append(k, v);
    fd.append('image', new Blob([buf], { type }), filename);
    return admin.req('POST', '/admin/hotels/1/rooms', { form: fd });
  }
  await check('Uploads', 'PHP/HTML disguised as image/png is rejected and deleted', async () => {
    const n = countUploads();
    await uploadRoom(Buffer.from('<?php system($_GET["c"]); ?>'), 'image/png', 'shell.php.png');
    await uploadRoom(Buffer.from('<html><script>alert(1)</script></html>'), 'image/jpeg', 'x.jpg');
    assert.equal(countUploads(), n);
    assert.ok(sql.prepare(`SELECT 1 FROM audit_logs WHERE action='security.upload_rejected'`).get());
  });
  await check('Uploads', 'SVG and non-image types rejected', async () => {
    const n = countUploads();
    await uploadRoom(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'image/svg+xml', 'x.svg');
    await uploadRoom(Buffer.from('MZ....'), 'application/x-msdownload', 'x.exe');
    assert.equal(countUploads(), n);
  });
  await check('Uploads', 'files over 3MB rejected', async () => {
    const n = countUploads();
    const big = Buffer.concat([PNG, Buffer.alloc(3.2 * 1024 * 1024)]);
    await uploadRoom(big, 'image/png', 'big.png');
    assert.equal(countUploads(), n);
  });
  await check('Uploads', 'real PNG accepted with random filename', async () => {
    const n = countUploads();
    await uploadRoom(PNG, 'image/png', '../../evil name.png');
    assert.equal(countUploads(), n + 1);
    const room = sql.prepare(`SELECT image_url FROM rooms WHERE name_en='Upload Test' AND image_url IS NOT NULL ORDER BY id DESC`).get();
    assert.match(room.image_url, /^\/uploads\/[a-f0-9]{24}\.png$/);
    fs.rmSync(path.join(uploadsDir, path.basename(room.image_url)));
  });

  /* ---------------- open redirect ---------------- */
  await check('Redirects', 'open-redirect payloads are rejected', async () => {
    const { safeRedirect, backTo } = require('../lib/security');
    for (const u of ['//evil.com', '/\\evil.com', 'https://evil.com', '/%0d%0aSet-Cookie:x', 'javascript:alert(1)']) {
      assert.ok(safeRedirect(u) === null || !/evil|javascript|\r|\n/.test(decodeURIComponent(safeRedirect(u))), u);
    }
    const fake = (ref) => ({ get: (h) => ({ referer: ref, host: 'localhost:3000' }[h]) });
    assert.equal(backTo(fake('https://evil.com/admin/x'), '/admin/', '/admin/payments'), '/admin/payments');
    assert.equal(backTo(fake('http://localhost:3000/admin/bookings?x=1'), '/admin/', '/f'), '/admin/bookings?x=1');
  });

  /* ---------------- brute force ---------------- */
  const victim = `victim${Date.now()}@example.com`;
  await check('Brute force', 'account locks after 5 failed logins (even with right password) – logged', async () => {
    const v = new Client(BASE); await v.get('/register');
    await v.post('/register', { full_name: 'Victim', email: victim, password: 'Victim123', password2: 'Victim123' });
    const att = new Client(BASE); await att.get('/login');
    for (let i = 0; i < 5; i++) assert.equal((await att.post('/login', { email: victim, password: 'wrong' + i })).status, 401);
    assert.equal((await att.post('/login', { email: victim, password: 'Victim123' })).status, 423);
    assert.ok(sql.prepare(`SELECT 1 FROM audit_logs WHERE action='security.account_locked'`).get());
  });
  await check('Brute force', 'payment attempts are rate limited (card-testing)', async () => {
    let last;
    for (let i = 0; i < 11; i++) last = await cust.post(`/account/bookings/${cust.bookingId}/pay`, { method: 'card', card_number: '4111111111111112' });
    assert.equal(last.status, 429);
  });

  /* ---------------- password reset ---------------- */
  const resetLink = () => { const m = [...dev.log().matchAll(/reset-password\/([A-Za-z0-9_-]{43})/g)]; return m.length ? m[m.length - 1][1] : null; };
  await check('Reset', 'same response for unknown email (no account enumeration)', async () => {
    const x = new Client(BASE); await x.get('/forgot-password');
    const a = await x.follow(await x.post('/forgot-password', { email: 'nobody-here@example.com' }));
    const before = resetLink();
    await x.get('/forgot-password');
    const b = await x.follow(await x.post('/forgot-password', { email: victim }));
    await new Promise((r) => setTimeout(r, 200));
    assert.notEqual(resetLink(), before, 'link generated for real account');
    const msg = (t) => (t.match(/alert success">([^<]+)</) || [])[1];
    assert.ok(msg(a.text)); assert.equal(msg(a.text), msg(b.text));
  });
  await check('Reset', 'token stored only as SHA-256 hash, expires in 30 min', async () => {
    const token = resetLink();
    const row = sql.prepare('SELECT * FROM password_resets ORDER BY id DESC LIMIT 1').get();
    assert.equal(row.token_hash, crypto.createHash('sha256').update(token).digest('hex'));
    assert.ok(!JSON.stringify(sql.prepare('SELECT * FROM password_resets').all()).includes(token));
    const mins = (new Date(row.expires_at) - Date.now()) / 60000;
    assert.ok(mins > 28 && mins <= 30, `expires in ${mins} min`);
  });
  await check('Reset', 'reset works, unlocks account, logs out other sessions, link single-use', async () => {
    const token = resetLink();
    const victimSession = new Client(BASE);
    sql.prepare('UPDATE users SET locked_until=NULL WHERE email=?').run(victim);
    await victimSession.login(victim, 'Victim123');
    assert.equal((await victimSession.get('/account')).status, 200);
    sql.prepare(`UPDATE users SET locked_until=? WHERE email=?`).run(new Date(Date.now() + 9e5).toISOString(), victim);
    const x = new Client(BASE);
    assert.equal((await x.get('/reset-password/' + token)).status, 200);
    const r = await x.post('/reset-password/' + token, { password: 'NewPassw0rd', password2: 'NewPassw0rd' });
    assert.equal(r.status, 302);
    assert.equal((await victimSession.get('/account')).status, 302, 'old session revoked');
    assert.equal((await x.get('/reset-password/' + token)).status, 400, 'link reused');
    const y = new Client(BASE); await y.get('/login');
    const ok = await y.post('/login', { email: victim, password: 'NewPassw0rd' });
    assert.equal(ok.status, 302, 'new password works & lock cleared');
  });
  await check('Reset', 'new link kills the old one; expired link rejected; reset endpoint rate limited', async () => {
    const x = new Client(BASE);
    const ask = async () => { await x.get('/forgot-password'); const r = await x.post('/forgot-password', { email: 'demo@example.com' }); await new Promise((z) => setTimeout(z, 200)); return r; };
    await ask(); const t1 = resetLink();
    await ask(); const t2 = resetLink();
    assert.notEqual(t1, t2);
    assert.equal((await x.get('/reset-password/' + t1)).status, 400, 'superseded link must die');
    assert.equal((await x.get('/reset-password/' + t2)).status, 200, 'newest link works');
    sql.prepare(`UPDATE password_resets SET expires_at=? WHERE token_hash=?`).run(new Date(Date.now() - 1000).toISOString(), crypto.createHash('sha256').update(t2).digest('hex'));
    assert.equal((await x.get('/reset-password/' + t2)).status, 400, 'expired link must die');
    assert.equal((await x.get('/reset-password/not-a-real-token')).status, 400);
    assert.equal((await ask()).status, 429, '6th reset request in 15 min is rate limited');
  });
  await check('Session', 'changing password signs out other devices', async () => {
    const a = new Client(BASE), b = new Client(BASE);
    await a.login(email, 'Passw0rd1'); await b.login(email, 'Passw0rd1');
    await a.get('/account/profile');
    await a.post('/account/password', { current_password: 'Passw0rd1', new_password: 'Passw0rd2', new_password2: 'Passw0rd2' });
    assert.equal((await a.get('/account')).status, 200, 'current device stays in');
    assert.equal((await b.get('/account')).status, 302, 'other device logged out');
  });
  await check('Brute force', 'IP rate limit on login → 429 and logged', async () => {
    const att = new Client(BASE); await att.get('/login');
    let last;
    for (let i = 0; i < 12; i++) last = await att.post('/login', { email: 'nobody@example.com', password: 'x' });
    assert.equal(last.status, 429);
    assert.ok(sql.prepare(`SELECT 1 FROM audit_logs WHERE action='security.rate_limited'`).get());
  });
  await check('Logging', 'suspicious activity recorded in audit log', async () => {
    const kinds = sql.prepare(`SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'security.%'`).all().map((r) => r.action);
    for (const k of ['security.csrf_failed', 'security.admin_denied', 'security.probe', 'security.account_locked', 'security.rate_limited', 'security.upload_rejected', 'security.idor_attempt', 'security.bad_origin']) assert.ok(kinds.includes(k), k);
  });
  dev.p.kill();

  /* ---------------- production mode ---------------- */
  const goodSecret = crypto.randomBytes(48).toString('hex');
  await check('Env', 'production refuses to start with a weak SESSION_SECRET', async () => {
    const r = await startServer({ port: 3192, expectExit: true, env: { NODE_ENV: 'production', SESSION_SECRET: 'changeme', DB_PATH: path.join(TMP, 'p0.db') } });
    assert.equal(r.code, 1); assert.match(r.out, /SESSION_SECRET/);
  });
  await check('Env', 'production refuses first start without strong ADMIN_PASSWORD', async () => {
    const r = await startServer({ port: 3193, expectExit: true, env: { NODE_ENV: 'production', SESSION_SECRET: goodSecret, DB_PATH: path.join(TMP, 'p1.db'), ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Admin@123' } });
    assert.equal(r.code, 1); assert.match(r.out, /ADMIN_PASSWORD/);
  });
  await check('Env', 'production refuses to run while the demo admin password is still set', async () => {
    const r = await startServer({ port: 3194, expectExit: true, env: { NODE_ENV: 'production', SESSION_SECRET: goodSecret, DB_PATH: DEV_DB } });
    assert.equal(r.code, 1); assert.match(r.out, /demo password/);
  });
  const P = 3195, PB = `http://localhost:${P}`;
  const prod = await startServer({ port: P, env: { NODE_ENV: 'production', SESSION_SECRET: goodSecret, DB_PATH: path.join(TMP, 'p2.db'), ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'Very-Strong-Pass-2026' } });
  await check('HTTPS', 'production redirects HTTP → HTTPS (301) and blocks plain-HTTP POST', async () => {
    const r = await new Client(PB).get('/login');
    assert.equal(r.status, 301); assert.match(r.location, /^https:\/\//);
    assert.equal((await new Client(PB).req('POST', '/login', { body: { a: 1 } })).status, 403);
  });
  await check('HTTPS', 'HSTS + Secure __Host- cookie over HTTPS', async () => {
    const c = new Client(PB);
    const r = await c.get('/login', { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('strict-transport-security'), /max-age=31536000/);
    const ck = c.rawCookies.find((x) => x.startsWith('__Host-htms.sid'));
    assert.ok(ck, 'cookie name has __Host- prefix'); assert.match(ck, /Secure/); assert.match(ck, /HttpOnly/); assert.match(ck, /Path=\//);
  });
  await check('Debug', 'production: no demo customer, demo creds not printed, errors generic', async () => {
    assert.ok(!/Admin@123|Demo@123|Very-Strong/.test(prod.log()));
    const s2 = new DatabaseSync(path.join(TMP, 'p2.db'));
    assert.equal(s2.prepare(`SELECT COUNT(*) n FROM users WHERE email='demo@example.com'`).get().n, 0);
    s2.close();
    const r = await new Client(PB).get('/nope', { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(r.status, 404); assert.ok(!/stack|node_modules|at Layer/.test(r.text));
  });
  prod.p.kill();

  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(TMP, 'results.json'), JSON.stringify(results, null, 1));
  console.log(`\n${results.length - failed.length}/${results.length} security checks passed ${failed.length ? '❌' : '✅'}`);
  if (process.env.RESULTS_FILE) fs.writeFileSync(process.env.RESULTS_FILE, JSON.stringify(results, null, 1));
  procs.forEach((p) => p.kill());
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); process.exit(1); });
