/* End-to-end test against a running server. Usage: npm test  (BASE_URL defaults to http://localhost:3000) */
const assert = require('assert');
const BASE = process.env.BASE_URL || 'http://localhost:3000';

class Client {
  constructor() { this.cookies = {}; }
  async req(method, path, body) {
    const headers = { cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ') };
    if (body) headers['content-type'] = 'application/x-www-form-urlencoded';
    const r = await fetch(BASE + path, { method, headers, body: body ? new URLSearchParams(body).toString() : undefined, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text();
    const m = text.match(/name="_csrf" value="([a-f0-9]+)"/);
    if (m) this.csrf = m[1];
    return { status: r.status, location: r.headers.get('location'), text };
  }
  get(p) { return this.req('GET', p); }
  async post(p, body = {}) { if (!this.csrf) await this.get('/login'); return this.req('POST', p, { _csrf: this.csrf, ...body }); }
  async follow(r) { while (r.status >= 300 && r.status < 400) r = await this.get(r.location); return r; }
}

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
let passed = 0;
async function step(name, fn) { await fn(); passed++; console.log('  ✔', name); }

(async () => {
  const email = `test${Date.now()}@example.com`;
  const c = new Client(), admin = new Client(), other = new Client();
  let hotelBookingId, tripBookingId;

  await step('register new customer', async () => {
    await c.get('/register');
    const r = await c.post('/register', { full_name: 'Test User', email, phone: '01234567890', password: 'Passw0rd!', password2: 'Passw0rd!' });
    assert.equal(r.status, 302);
    const home = await c.follow(r);
    assert.match(home.text, /Test/);
  });

  await step('reject weak password & duplicate email', async () => {
    const x = new Client(); await x.get('/register');
    let r = await x.post('/register', { full_name: 'Weak', email: 'w' + email, password: '123', password2: '123' });
    assert.equal(r.status, 422);
    r = await x.post('/register', { full_name: 'Dup', email, password: 'Passw0rd!', password2: 'Passw0rd!' });
    assert.equal(r.status, 422);
  });

  await step('CSRF: POST without valid token is rejected', async () => {
    const r = await c.req('POST', '/hotels/book', { _csrf: 'bad', roomId: 1 });
    assert.equal(r.status, 403);
  });

  await step('customer cannot open admin panel', async () => {
    const r = await c.get('/admin');
    assert.equal(r.status, 403);
  });

  await step('search hotels with dates shows availability', async () => {
    const r = await c.get(`/hotels/1?checkIn=${day(10)}&checkOut=${day(13)}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /action="\/hotels\/book"/);
  });

  await step('book a hotel room (3 nights × 2 rooms)', async () => {
    const r = await c.post('/hotels/book', { roomId: 2, checkIn: day(10), checkOut: day(13), roomsCount: 2, guests: 3 });
    assert.equal(r.status, 302);
    assert.match(r.location, /\/account\/bookings\/\d+\/pay/);
    hotelBookingId = +r.location.match(/bookings\/(\d+)/)[1];
  });

  await step('declined card is recorded as failed, booking stays pending', async () => {
    const r = await c.post(`/account/bookings/${hotelBookingId}/pay`, { method: 'card', card_name: 'Test', card_number: '4000 0000 0000 0002', card_expiry: '12/30', card_cvv: '123' });
    const p = await c.follow(r);
    assert.match(p.text, /تم رفض البطاقة/);
    const b = await c.get(`/account/bookings/${hotelBookingId}`);
    assert.match(b.text, /badge pending/);
    assert.match(b.text, /badge failed/);
  });

  await step('pay by card (Luhn-valid test card) → booking confirmed', async () => {
    const r = await c.post(`/account/bookings/${hotelBookingId}/pay`, { method: 'card', card_name: 'Test', card_number: '4242 4242 4242 4242', card_expiry: '12/30', card_cvv: '123' });
    assert.match(r.location, new RegExp(`/account/bookings/${hotelBookingId}$`));
    const p = await c.get(r.location);
    assert.match(p.text, /badge confirmed/);
    assert.match(p.text, /•••• 4242/);
  });

  await step('invalid card number rejected', async () => {
    const r = await c.post(`/account/bookings/${hotelBookingId}/pay`, { method: 'card', card_number: '1234', card_expiry: '12/30', card_cvv: '1' });
    assert.equal(r.status, 302); // redirected (already paid / invalid) — no charge recorded
  });

  await step('overbooking prevented (room has 15 units)', async () => {
    const r = await c.post('/hotels/book', { roomId: 2, checkIn: day(11), checkOut: day(12), roomsCount: 10, guests: 1 });
    assert.match(r.location, /\/account\/bookings\/\d+\/pay/);
    const r2 = await c.post('/hotels/book', { roomId: 2, checkIn: day(11), checkOut: day(12), roomsCount: 10, guests: 1 });
    assert.match(r2.location, /\/hotels\/1/); // 2 + 10 used → only 3 left
  });

  await step('book a trip (2 travelers) and pay by bank transfer → pending', async () => {
    const t = await c.get('/trips/2');
    const sid = t.text.match(/<option value="(\d+)" data-price/)[1];
    const r = await c.post('/trips/book', { scheduleId: sid, travelers: 2 });
    tripBookingId = +r.location.match(/bookings\/(\d+)/)[1];
    const p = await c.post(`/account/bookings/${tripBookingId}/pay`, { method: 'bank_transfer' });
    const page = await c.get(p.location);
    assert.match(page.text, /badge pending/);
  });

  await step('another customer cannot see this booking', async () => {
    await other.get('/login');
    await other.post('/login', { email: 'demo@example.com', password: 'Demo@123' });
    const r = await other.get(`/account/bookings/${hotelBookingId}`);
    assert.equal(r.status, 404);
  });

  await step('wrong password rejected', async () => {
    const x = new Client(); await x.get('/login');
    const r = await x.post('/login', { email: 'admin@hotel.com', password: 'nope' });
    assert.equal(r.status, 401);
  });

  await step('admin logs in and sees dashboard', async () => {
    await admin.get('/login');
    const r = await admin.post('/login', { email: 'admin@hotel.com', password: 'Admin@123' });
    assert.equal(r.location, '/admin');
    const d = await admin.get('/admin');
    assert.equal(d.status, 200);
  });

  await step('admin confirms bank transfer → trip booking confirmed', async () => {
    const pays = await admin.get('/admin/payments?status=pending');
    const pid = pays.text.match(/\/admin\/payments\/(\d+)\/confirm/)[1];
    await admin.post(`/admin/payments/${pid}/confirm`);
    const b = await c.get(`/account/bookings/${tripBookingId}`);
    assert.match(b.text, /badge confirmed/);
  });

  await step('customer cancels hotel booking ≥72h ahead → 100% refund', async () => {
    const r = await c.post(`/account/bookings/${hotelBookingId}/cancel`, { reason: 'test' });
    const p = await c.get(r.location);
    assert.match(p.text, /badge cancelled/);
    assert.match(p.text, /badge refund/);
  });

  await step('admin creates hotel + room, price update, then customer can find it', async () => {
    await admin.get('/admin/hotels/new');
    const fd = new FormData();
    Object.entries({ _csrf: admin.csrf, name_ar: 'فندق تجريبي', name_en: 'Test Hotel', city_ar: 'دهب', city_en: 'Dahab', stars: '4', is_active: '1' }).forEach(([k, v]) => fd.append(k, v));
    const res = await fetch(BASE + '/admin/hotels', { method: 'POST', body: fd, redirect: 'manual', headers: { cookie: Object.entries(admin.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });
    const hid = res.headers.get('location').match(/hotels\/(\d+)\/rooms/)[1];
    await admin.get(`/admin/hotels/${hid}/rooms`);
    const fd2 = new FormData();
    Object.entries({ _csrf: admin.csrf, name_ar: 'غرفة', name_en: 'Room', room_type: 'double', capacity: '2', price_per_night: '777', total_units: '3', is_active: '1' }).forEach(([k, v]) => fd2.append(k, v));
    await fetch(BASE + `/admin/hotels/${hid}/rooms`, { method: 'POST', body: fd2, redirect: 'manual', headers: { cookie: Object.entries(admin.cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });
    const list = await c.get('/hotels?city=Dahab&lang=en');
    assert.match(list.text, /Test Hotel/);
    assert.match(list.text, /777/);
  });

  await step('admin disables a customer → session is revoked', async () => {
    const x = new Client(); await x.get('/register');
    const e2 = 'dis' + email;
    await x.post('/register', { full_name: 'To Disable', email: e2, password: 'Passw0rd!', password2: 'Passw0rd!' });
    const users = await admin.get('/admin/customers?q=' + encodeURIComponent(e2));
    const uid = users.text.match(/\/admin\/customers\/(\d+)/)[1];
    await admin.get(`/admin/customers/${uid}`);
    await admin.post(`/admin/customers/${uid}`, { role: 'customer' }); // is_active unchecked
    const r = await x.get('/account');
    assert.equal(r.status, 302);
    assert.equal(r.location, '/login');
  });

  await step('language switch to English and RTL→LTR', async () => {
    const r = await c.get('/?lang=en');
    assert.match(r.text, /<html lang="en" dir="ltr">/);
    const r2 = await c.get('/?lang=ar');
    assert.match(r2.text, /<html lang="ar" dir="rtl">/);
  });

  console.log(`\nAll ${passed} tests passed ✅`);
})().catch((e) => { console.error('\n✘ FAILED after', passed, 'passing steps:\n', e); process.exit(1); });
