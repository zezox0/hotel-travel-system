const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const S = require('../lib/services');
const { requireAdmin, csrf } = require('../lib/middleware');
const { verifyUploads, backTo } = require('../lib/security');

router.use(requireAdmin);

/* ---------- image uploads (validated type & size, random names) ---------- */
const UPLOAD_DIR = path.join(__dirname, '..', 'data', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + EXT[file.mimetype]),
  }),
  limits: { fileSize: 3 * 1024 * 1024, files: 6 },
  fileFilter: (req, file, cb) => cb(null, !!EXT[file.mimetype]),
});
const withUpload = (fields) => [(req, res, next) => upload.fields(fields)(req, res, (err) => {
  if (err || !verifyUploads(req)) { req.flash('danger', 'err.upload'); return res.redirect(backTo(req, '/admin', '/admin')); }
  next();
}), csrf];
const fileUrl = (req, name) => (req.files?.[name]?.[0] ? '/uploads/' + req.files[name][0].filename : null);

/* ---------- helpers ---------- */
const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const num = (v, min = 0) => { const n = Number(v); return Number.isFinite(n) && n >= min ? n : null; };
const int = (v, min = 0) => { const n = parseInt(v, 10); return Number.isInteger(n) && n >= min ? n : null; };
const bool = (v) => (v === '1' || v === 'on' ? 1 : 0);
function invalid(req, res, back) { req.flash('danger', 'err.formInvalid'); res.redirect(back); }
const PAGE = 20;
const pageOf = (req) => Math.max(1, parseInt(req.query.page, 10) || 1);

router.use((req, res, next) => { res.locals.adminSection = req.path.split('/')[1] || 'dashboard'; next(); });

/* ================= Dashboard ================= */
router.get('/', (req, res) => {
  S.completePastBookings();
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const stats = {
    customers: one(`SELECT COUNT(*) n FROM users WHERE role='customer'`).n,
    hotels: one(`SELECT COUNT(*) n FROM hotels WHERE is_active=1`).n,
    rooms: one(`SELECT COALESCE(SUM(total_units),0) n FROM rooms WHERE is_active=1`).n,
    trips: one(`SELECT COUNT(*) n FROM trips WHERE is_active=1`).n,
    bookings: one(`SELECT COUNT(*) n FROM bookings`).n,
    pending: one(`SELECT COUNT(*) n FROM bookings WHERE status='pending'`).n,
    pendingPayments: one(`SELECT COUNT(*) n FROM payments WHERE status='pending' AND kind='payment'`).n,
    revenue: one(`SELECT COALESCE(SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END),0) n FROM payments WHERE status='paid'`).n,
    occupiedToday: one(`SELECT COALESCE(SUM(hb.rooms_count),0) n FROM hotel_bookings hb JOIN bookings b ON b.id=hb.booking_id
                        WHERE b.status IN ('pending','confirmed') AND hb.check_in<=date('now') AND hb.check_out>date('now')`).n,
  };
  const monthly = db.prepare(`SELECT strftime('%Y-%m', paid_at) m, SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END) total
                              FROM payments WHERE status='paid' AND paid_at >= date('now','-11 months','start of month')
                              GROUP BY m ORDER BY m`).all();
  const byStatus = db.prepare(`SELECT status, COUNT(*) n FROM bookings GROUP BY status`).all();
  const recent = db.prepare(`SELECT b.*, u.full_name FROM bookings b JOIN users u ON u.id=b.user_id ORDER BY b.id DESC LIMIT 8`).all();
  res.render('admin/dashboard', { title: req.t('admin.dashboard'), stats, monthly, byStatus, recent });
});

/* ================= Hotels ================= */
router.get('/hotels', (req, res) => {
  const q = str(req.query.q, 100);
  const hotels = db.prepare(`SELECT h.*, (SELECT COUNT(*) FROM rooms r WHERE r.hotel_id=h.id) room_types,
                                    (SELECT MIN(price_per_night) FROM rooms r WHERE r.hotel_id=h.id) min_price
                             FROM hotels h WHERE (? = '' OR h.name_ar LIKE ? OR h.name_en LIKE ? OR h.city_en LIKE ? OR h.city_ar LIKE ?)
                             ORDER BY h.id DESC`).all(q, ...Array(4).fill(`%${q}%`));
  res.render('admin/hotels', { title: req.t('admin.hotels'), hotels, q });
});

router.get('/hotels/new', (req, res) => res.render('admin/hotel-form', { title: req.t('admin.addHotel'), h: { stars: 4, is_active: 1 }, images: [] }));
router.get('/hotels/:id/edit', (req, res, next) => {
  const h = db.prepare('SELECT * FROM hotels WHERE id=?').get(req.params.id);
  if (!h) return next();
  const images = db.prepare('SELECT * FROM hotel_images WHERE hotel_id=? ORDER BY sort_order').all(h.id);
  res.render('admin/hotel-form', { title: req.t('admin.editHotel'), h, images });
});

function hotelFromBody(req) {
  const b = req.body;
  const h = {
    name_ar: str(b.name_ar, 150), name_en: str(b.name_en, 150), city_ar: str(b.city_ar, 80), city_en: str(b.city_en, 80),
    address: str(b.address, 250), description_ar: str(b.description_ar), description_en: str(b.description_en),
    stars: int(b.stars, 1), amenities: [].concat(b.amenities || []).map((a) => str(a, 20)).join(','),
    image_url: fileUrl(req, 'image') || str(b.image_url, 500) || null, is_active: bool(b.is_active),
  };
  const ok = h.name_ar && h.name_en && h.city_ar && h.city_en && h.stars && h.stars <= 5;
  return ok ? h : null;
}
function saveGallery(req, hotelId) {
  const add = db.prepare('INSERT INTO hotel_images (hotel_id,image_url,sort_order) VALUES (?,?,?)');
  (req.files?.gallery || []).forEach((f, i) => add.run(hotelId, '/uploads/' + f.filename, Date.now() % 100000 + i));
  str(req.body.gallery_urls, 3000).split(/\s+/).filter((u) => /^https?:\/\//.test(u)).forEach((u, i) => add.run(hotelId, u.slice(0, 500), 99999 + i));
}

router.post('/hotels', withUpload([{ name: 'image', maxCount: 1 }, { name: 'gallery', maxCount: 5 }]), (req, res) => {
  const h = hotelFromBody(req);
  if (!h) return invalid(req, res, '/admin/hotels/new');
  const id = db.prepare(`INSERT INTO hotels (name_ar,name_en,city_ar,city_en,address,description_ar,description_en,stars,amenities,image_url,is_active)
                         VALUES (@name_ar,@name_en,@city_ar,@city_en,@address,@description_ar,@description_en,@stars,@amenities,@image_url,@is_active)`).run(h).lastInsertRowid;
  saveGallery(req, id);
  db.audit(req, 'hotel.create', 'hotel', id);
  req.flash('success', 'msg.saved');
  res.redirect(`/admin/hotels/${id}/rooms`);
});

router.post('/hotels/:id', withUpload([{ name: 'image', maxCount: 1 }, { name: 'gallery', maxCount: 5 }]), (req, res) => {
  const h = hotelFromBody(req);
  if (!h) return invalid(req, res, `/admin/hotels/${req.params.id}/edit`);
  db.prepare(`UPDATE hotels SET name_ar=@name_ar,name_en=@name_en,city_ar=@city_ar,city_en=@city_en,address=@address,description_ar=@description_ar,
              description_en=@description_en,stars=@stars,amenities=@amenities,image_url=@image_url,is_active=@is_active WHERE id=@id`).run({ ...h, id: req.params.id });
  saveGallery(req, req.params.id);
  db.audit(req, 'hotel.update', 'hotel', +req.params.id);
  req.flash('success', 'msg.saved');
  res.redirect('/admin/hotels');
});

router.post('/hotels/:id/images/:imgId/delete', (req, res) => {
  db.prepare('DELETE FROM hotel_images WHERE id=? AND hotel_id=?').run(req.params.imgId, req.params.id);
  res.redirect(`/admin/hotels/${req.params.id}/edit`);
});

router.post('/hotels/:id/delete', (req, res) => {
  const used = db.prepare(`SELECT 1 FROM hotel_bookings hb JOIN rooms r ON r.id=hb.room_id WHERE r.hotel_id=? LIMIT 1`).get(req.params.id);
  if (used) {
    db.prepare('UPDATE hotels SET is_active=0 WHERE id=?').run(req.params.id);
    req.flash('warning', 'msg.deactivatedInstead');
  } else {
    db.prepare('DELETE FROM hotels WHERE id=?').run(req.params.id);
    req.flash('success', 'msg.deleted');
  }
  db.audit(req, 'hotel.delete', 'hotel', +req.params.id);
  res.redirect('/admin/hotels');
});

/* ---------- Rooms ---------- */
router.get('/hotels/:id/rooms', (req, res, next) => {
  const hotel = db.prepare('SELECT * FROM hotels WHERE id=?').get(req.params.id);
  if (!hotel) return next();
  const rooms = db.prepare('SELECT * FROM rooms WHERE hotel_id=? ORDER BY price_per_night').all(hotel.id);
  const edit = req.query.edit ? rooms.find((r) => r.id === +req.query.edit) : null;
  res.render('admin/rooms', { title: req.t('admin.rooms'), hotel, rooms, r: edit || { capacity: 2, total_units: 5, room_type: 'double', is_active: 1 } });
});

function roomFromBody(req) {
  const b = req.body;
  const r = {
    name_ar: str(b.name_ar, 100), name_en: str(b.name_en, 100),
    room_type: ['single', 'double', 'triple', 'suite', 'family'].includes(b.room_type) ? b.room_type : null,
    capacity: int(b.capacity, 1), price_per_night: num(b.price_per_night), total_units: int(b.total_units),
    description_ar: str(b.description_ar, 500), description_en: str(b.description_en, 500),
    image_url: fileUrl(req, 'image') || str(b.image_url, 500) || null, is_active: bool(b.is_active),
  };
  return r.name_ar && r.name_en && r.room_type && r.capacity && r.price_per_night !== null && r.total_units !== null ? r : null;
}

router.post('/hotels/:id/rooms', withUpload([{ name: 'image', maxCount: 1 }]), (req, res) => {
  const back = `/admin/hotels/${req.params.id}/rooms`;
  const r = roomFromBody(req);
  if (!r) return invalid(req, res, back);
  if (req.body.room_id) {
    db.prepare(`UPDATE rooms SET name_ar=@name_ar,name_en=@name_en,room_type=@room_type,capacity=@capacity,price_per_night=@price_per_night,
                total_units=@total_units,description_ar=@description_ar,description_en=@description_en,image_url=@image_url,is_active=@is_active
                WHERE id=@id AND hotel_id=@hotel_id`).run({ ...r, id: req.body.room_id, hotel_id: req.params.id });
    db.audit(req, 'room.update', 'room', +req.body.room_id, `price ${r.price_per_night}`);
  } else {
    const id = db.prepare(`INSERT INTO rooms (hotel_id,name_ar,name_en,room_type,capacity,price_per_night,total_units,description_ar,description_en,image_url,is_active)
                VALUES (@hotel_id,@name_ar,@name_en,@room_type,@capacity,@price_per_night,@total_units,@description_ar,@description_en,@image_url,@is_active)`)
      .run({ ...r, hotel_id: req.params.id }).lastInsertRowid;
    db.audit(req, 'room.create', 'room', id);
  }
  req.flash('success', 'msg.saved');
  res.redirect(back);
});

router.post('/hotels/:id/rooms/:roomId/delete', (req, res) => {
  const used = db.prepare('SELECT 1 FROM hotel_bookings WHERE room_id=? LIMIT 1').get(req.params.roomId);
  if (used) { db.prepare('UPDATE rooms SET is_active=0 WHERE id=?').run(req.params.roomId); req.flash('warning', 'msg.deactivatedInstead'); }
  else { db.prepare('DELETE FROM rooms WHERE id=? AND hotel_id=?').run(req.params.roomId, req.params.id); req.flash('success', 'msg.deleted'); }
  db.audit(req, 'room.delete', 'room', +req.params.roomId);
  res.redirect(`/admin/hotels/${req.params.id}/rooms`);
});

/* ================= Trips ================= */
router.get('/trips', (req, res) => {
  const trips = db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM trip_schedules s WHERE s.trip_id=t.id AND s.departure_date>=date('now')) upcoming
                            FROM trips t ORDER BY t.id DESC`).all();
  res.render('admin/trips', { title: req.t('admin.trips'), trips });
});
router.get('/trips/new', (req, res) => res.render('admin/trip-form', { title: req.t('admin.addTrip'), tr: { duration_days: 1, is_active: 1 }, schedules: [] }));
router.get('/trips/:id/edit', (req, res, next) => {
  const tr = db.prepare('SELECT * FROM trips WHERE id=?').get(req.params.id);
  if (!tr) return next();
  const schedules = db.prepare('SELECT * FROM trip_schedules WHERE trip_id=? ORDER BY departure_date').all(tr.id)
    .map((s) => ({ ...s, seatsLeft: S.scheduleSeatsLeft(s) }));
  res.render('admin/trip-form', { title: req.t('admin.editTrip'), tr, schedules });
});

function tripFromBody(req) {
  const b = req.body;
  const t = {
    title_ar: str(b.title_ar, 150), title_en: str(b.title_en, 150), destination_ar: str(b.destination_ar, 100), destination_en: str(b.destination_en, 100),
    description_ar: str(b.description_ar), description_en: str(b.description_en), includes_ar: str(b.includes_ar, 500), includes_en: str(b.includes_en, 500),
    duration_days: int(b.duration_days, 1), price_per_person: num(b.price_per_person),
    image_url: fileUrl(req, 'image') || str(b.image_url, 500) || null, is_active: bool(b.is_active),
  };
  return t.title_ar && t.title_en && t.destination_ar && t.destination_en && t.duration_days && t.price_per_person !== null ? t : null;
}

router.post('/trips', withUpload([{ name: 'image', maxCount: 1 }]), (req, res) => {
  const t = tripFromBody(req);
  if (!t) return invalid(req, res, '/admin/trips/new');
  const id = db.prepare(`INSERT INTO trips (title_ar,title_en,destination_ar,destination_en,description_ar,description_en,includes_ar,includes_en,duration_days,price_per_person,image_url,is_active)
    VALUES (@title_ar,@title_en,@destination_ar,@destination_en,@description_ar,@description_en,@includes_ar,@includes_en,@duration_days,@price_per_person,@image_url,@is_active)`).run(t).lastInsertRowid;
  db.audit(req, 'trip.create', 'trip', id);
  req.flash('success', 'msg.saved');
  res.redirect(`/admin/trips/${id}/edit`);
});

router.post('/trips/:id', withUpload([{ name: 'image', maxCount: 1 }]), (req, res) => {
  const t = tripFromBody(req);
  if (!t) return invalid(req, res, `/admin/trips/${req.params.id}/edit`);
  db.prepare(`UPDATE trips SET title_ar=@title_ar,title_en=@title_en,destination_ar=@destination_ar,destination_en=@destination_en,description_ar=@description_ar,
    description_en=@description_en,includes_ar=@includes_ar,includes_en=@includes_en,duration_days=@duration_days,price_per_person=@price_per_person,
    image_url=@image_url,is_active=@is_active WHERE id=@id`).run({ ...t, id: req.params.id });
  db.audit(req, 'trip.update', 'trip', +req.params.id, `price ${t.price_per_person}`);
  req.flash('success', 'msg.saved');
  res.redirect(`/admin/trips/${req.params.id}/edit`);
});

router.post('/trips/:id/delete', (req, res) => {
  const used = db.prepare('SELECT 1 FROM trip_bookings tb JOIN trip_schedules s ON s.id=tb.schedule_id WHERE s.trip_id=? LIMIT 1').get(req.params.id);
  if (used) { db.prepare('UPDATE trips SET is_active=0 WHERE id=?').run(req.params.id); req.flash('warning', 'msg.deactivatedInstead'); }
  else { db.prepare('DELETE FROM trips WHERE id=?').run(req.params.id); req.flash('success', 'msg.deleted'); }
  db.audit(req, 'trip.delete', 'trip', +req.params.id);
  res.redirect('/admin/trips');
});

router.post('/trips/:id/schedules', (req, res) => {
  const back = `/admin/trips/${req.params.id}/edit`;
  const { departure_date: d, return_date: r } = req.body;
  const cap = int(req.body.capacity, 1);
  const price = req.body.price_override === '' ? null : num(req.body.price_override);
  if (!S.isDate(d) || !S.isDate(r) || r < d || !cap) return invalid(req, res, back);
  if (req.body.schedule_id) {
    const status = ['open', 'closed', 'cancelled'].includes(req.body.status) ? req.body.status : 'open';
    db.prepare('UPDATE trip_schedules SET departure_date=?, return_date=?, capacity=?, price_override=?, status=? WHERE id=? AND trip_id=?')
      .run(d, r, cap, price, status, req.body.schedule_id, req.params.id);
  } else {
    db.prepare('INSERT INTO trip_schedules (trip_id,departure_date,return_date,capacity,price_override) VALUES (?,?,?,?,?)').run(req.params.id, d, r, cap, price);
  }
  db.audit(req, 'schedule.save', 'trip', +req.params.id, d);
  req.flash('success', 'msg.saved');
  res.redirect(back);
});

router.post('/trips/:id/schedules/:sid/delete', (req, res) => {
  const used = db.prepare('SELECT 1 FROM trip_bookings WHERE schedule_id=? LIMIT 1').get(req.params.sid);
  if (used) { db.prepare(`UPDATE trip_schedules SET status='closed' WHERE id=?`).run(req.params.sid); req.flash('warning', 'msg.deactivatedInstead'); }
  else { db.prepare('DELETE FROM trip_schedules WHERE id=? AND trip_id=?').run(req.params.sid, req.params.id); req.flash('success', 'msg.deleted'); }
  res.redirect(`/admin/trips/${req.params.id}/edit`);
});

/* ================= Customers ================= */
router.get('/customers', (req, res) => {
  const q = str(req.query.q, 100);
  const page = pageOf(req);
  const where = `(? = '' OR u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)`;
  const args = [q, `%${q}%`, `%${q}%`, `%${q}%`];
  const total = db.prepare(`SELECT COUNT(*) n FROM users u WHERE ${where}`).get(...args).n;
  const users = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM bookings b WHERE b.user_id=u.id) bookings,
                                   (SELECT COALESCE(SUM(p.amount),0) FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE b.user_id=u.id AND p.kind='payment' AND p.status='paid') spent
                            FROM users u WHERE ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`).all(...args, PAGE, (page - 1) * PAGE);
  res.render('admin/customers', { title: req.t('admin.customers'), users, q, page, pages: Math.ceil(total / PAGE) });
});

router.get('/customers/:id', (req, res, next) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return next();
  const bookings = db.prepare('SELECT id FROM bookings WHERE user_id=? ORDER BY id DESC').all(u.id).map((r) => S.getBooking(r.id));
  res.render('admin/customer', { title: u.full_name, u, bookings });
});

router.post('/customers/:id', (req, res) => {
  const id = +req.params.id;
  if (id === req.session.user.id) { req.flash('danger', 'err.selfEdit'); return res.redirect(`/admin/customers/${id}`); }
  const role = req.body.role === 'admin' ? 'admin' : 'customer';
  db.prepare('UPDATE users SET role=?, is_active=? WHERE id=?').run(role, bool(req.body.is_active), id);
  db.audit(req, 'user.update', 'user', id, `role=${role} active=${bool(req.body.is_active)}`);
  req.flash('success', 'msg.saved');
  res.redirect(`/admin/customers/${id}`);
});

/* ================= Bookings ================= */
router.get('/bookings', (req, res) => {
  S.completePastBookings();
  const f = { q: str(req.query.q, 100), type: req.query.type || '', status: req.query.status || '', from: req.query.from || '', to: req.query.to || '' };
  const w = ['1=1'], p = [];
  if (f.q) { w.push('(b.booking_code LIKE ? OR u.full_name LIKE ? OR u.email LIKE ?)'); p.push(`%${f.q}%`, `%${f.q}%`, `%${f.q}%`); }
  if (['hotel', 'trip'].includes(f.type)) { w.push('b.booking_type=?'); p.push(f.type); }
  if (['pending', 'confirmed', 'cancelled', 'completed'].includes(f.status)) { w.push('b.status=?'); p.push(f.status); }
  if (S.isDate(f.from)) { w.push('b.start_date>=?'); p.push(f.from); }
  if (S.isDate(f.to)) { w.push('b.start_date<=?'); p.push(f.to); }
  const page = pageOf(req);
  const total = db.prepare(`SELECT COUNT(*) n FROM bookings b JOIN users u ON u.id=b.user_id WHERE ${w.join(' AND ')}`).get(...p).n;
  const ids = db.prepare(`SELECT b.id FROM bookings b JOIN users u ON u.id=b.user_id WHERE ${w.join(' AND ')} ORDER BY b.id DESC LIMIT ? OFFSET ?`)
    .all(...p, PAGE, (page - 1) * PAGE);
  res.render('admin/bookings', { title: req.t('admin.bookings'), bookings: ids.map((r) => S.getBooking(r.id)), f, page, pages: Math.ceil(total / PAGE) });
});

router.get('/bookings/:id', (req, res, next) => {
  const b = S.getBooking(req.params.id);
  if (!b) return next();
  res.render('admin/booking', { title: b.booking_code, b, cq: S.cancellationQuote(b) });
});

router.post('/bookings/:id/status', (req, res) => {
  const id = +req.params.id;
  const b = S.getBooking(id);
  if (!b) return res.redirect('/admin/bookings');
  try {
    if (req.body.status === 'cancelled') {
      const pct = req.body.refund_percent === '' || req.body.refund_percent === undefined ? null : Math.min(100, Math.max(0, int(req.body.refund_percent) ?? 0));
      const q = S.cancelBooking(id, str(req.body.reason, 300) || 'admin', { byAdmin: true, refundPercent: pct });
      req.flash('success', 'msg.cancelled', { amount: res.locals.money(q.refundAmount) });
    } else if (['confirmed', 'completed', 'pending'].includes(req.body.status) && b.status !== 'cancelled') {
      db.prepare('UPDATE bookings SET status=? WHERE id=?').run(req.body.status, id);
      req.flash('success', 'msg.saved');
    } else throw new S.AppError('err.formInvalid');
    db.audit(req, 'booking.status', 'booking', id, req.body.status);
  } catch (e) {
    if (!(e instanceof S.AppError)) throw e;
    req.flash('danger', e.key);
  }
  res.redirect(`/admin/bookings/${id}`);
});

/* ================= Payments ================= */
router.get('/payments', (req, res) => {
  const f = { status: req.query.status || '', method: req.query.method || '', kind: req.query.kind || '' };
  const w = ['1=1'], p = [];
  if (['pending', 'paid', 'failed', 'refunded'].includes(f.status)) { w.push('p.status=?'); p.push(f.status); }
  if (['card', 'bank_transfer', 'cash'].includes(f.method)) { w.push('p.method=?'); p.push(f.method); }
  if (['payment', 'refund'].includes(f.kind)) { w.push('p.kind=?'); p.push(f.kind); }
  const page = pageOf(req);
  const total = db.prepare(`SELECT COUNT(*) n FROM payments p WHERE ${w.join(' AND ')}`).get(...p).n;
  const payments = db.prepare(`SELECT p.*, b.booking_code, b.status booking_status, u.full_name FROM payments p JOIN bookings b ON b.id=p.booking_id
                               JOIN users u ON u.id=b.user_id WHERE ${w.join(' AND ')} ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(...p, PAGE, (page - 1) * PAGE);
  const sums = db.prepare(`SELECT COALESCE(SUM(CASE WHEN kind='payment' AND status='paid' THEN amount END),0) paid,
                                  COALESCE(SUM(CASE WHEN kind='refund' AND status='paid' THEN amount END),0) refunded,
                                  COALESCE(SUM(CASE WHEN status='pending' THEN amount END),0) pending FROM payments`).get();
  res.render('admin/payments', { title: req.t('admin.payments'), payments, f, sums, page, pages: Math.ceil(total / PAGE) });
});

router.post('/payments/:id/confirm', (req, res) => {
  try { S.confirmPayment(req.params.id); req.flash('success', 'msg.paymentConfirmed'); db.audit(req, 'payment.confirm', 'payment', +req.params.id); }
  catch (e) { if (!(e instanceof S.AppError)) throw e; req.flash('danger', e.key); }
  res.redirect(backTo(req, '/admin/', '/admin/payments'));
});

router.post('/payments/:id/reject', (req, res) => {
  db.prepare(`UPDATE payments SET status='failed' WHERE id=? AND status='pending'`).run(req.params.id);
  db.audit(req, 'payment.reject', 'payment', +req.params.id);
  req.flash('success', 'msg.saved');
  res.redirect(backTo(req, '/admin/', '/admin/payments'));
});

/* ================= Settings & audit ================= */
router.get('/settings', (req, res) => {
  const policies = db.prepare('SELECT * FROM cancellation_policies ORDER BY booking_type, min_hours_before DESC').all();
  res.render('admin/settings', { title: req.t('admin.settings'), policies });
});

router.post('/settings/policies', (req, res) => {
  const type = req.body.booking_type === 'trip' ? 'trip' : 'hotel';
  const h = int(req.body.min_hours_before), pct = int(req.body.refund_percent);
  if (h === null || pct === null || pct > 100) return invalid(req, res, '/admin/settings');
  db.prepare(`INSERT INTO cancellation_policies (booking_type,min_hours_before,refund_percent) VALUES (?,?,?)
              ON CONFLICT(booking_type,min_hours_before) DO UPDATE SET refund_percent=excluded.refund_percent`).run(type, h, pct);
  db.audit(req, 'policy.save', 'policy', null, `${type} ${h}h ${pct}%`);
  req.flash('success', 'msg.saved');
  res.redirect('/admin/settings');
});

router.post('/settings/policies/:id/delete', (req, res) => {
  db.prepare('DELETE FROM cancellation_policies WHERE id=?').run(req.params.id);
  req.flash('success', 'msg.deleted');
  res.redirect('/admin/settings');
});

router.get('/audit', (req, res) => {
  const page = pageOf(req);
  const total = db.prepare('SELECT COUNT(*) n FROM audit_logs').get().n;
  const logs = db.prepare(`SELECT a.*, u.full_name, u.email FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT ? OFFSET ?`)
    .all(50, (page - 1) * 50);
  res.render('admin/audit', { title: req.t('admin.audit'), logs, page, pages: Math.ceil(total / 50) });
});

module.exports = router;
