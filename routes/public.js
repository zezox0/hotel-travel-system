const router = require('express').Router();
const db = require('../db');
const S = require('../lib/services');
const { requireAuth } = require('../lib/middleware');

const AMENITIES = ['wifi', 'pool', 'spa', 'gym', 'restaurant', 'parking', 'beach'];

router.get('/', (req, res) => {
  const hotels = db.prepare(`SELECT h.*, MIN(r.price_per_night) min_price FROM hotels h JOIN rooms r ON r.hotel_id=h.id AND r.is_active=1
                             WHERE h.is_active=1 GROUP BY h.id ORDER BY h.stars DESC, h.id LIMIT 6`).all();
  const trips = db.prepare(`SELECT * FROM trips WHERE is_active=1 ORDER BY id LIMIT 6`).all();
  const cities = db.prepare(`SELECT DISTINCT city_ar, city_en FROM hotels WHERE is_active=1 ORDER BY city_en`).all();
  res.render('home', { title: req.t('nav.home'), hotels, trips, cities });
});

/* ---------- Hotels ---------- */
router.get('/hotels', (req, res) => {
  const { city = '', q = '', stars = '', maxPrice = '', sort = 'stars' } = req.query;
  let { checkIn = '', checkOut = '', guests = '' } = req.query;
  const where = ['h.is_active=1'], params = [];
  if (city) { where.push('(h.city_en=? OR h.city_ar=?)'); params.push(city, city); }
  if (q) { where.push('(h.name_ar LIKE ? OR h.name_en LIKE ? OR h.city_ar LIKE ? OR h.city_en LIKE ?)'); params.push(...Array(4).fill(`%${q}%`)); }
  if (+stars) { where.push('h.stars>=?'); params.push(+stars); }
  const having = Number.isFinite(+maxPrice) && +maxPrice > 0 ? 'HAVING MIN(r.price_per_night) <= ?' : '';
  if (having) params.push(+maxPrice);
  const order = { price: 'min_price ASC', price_desc: 'min_price DESC', name: `h.name_${req.lang}` }[sort] || 'h.stars DESC';
  let hotels = db.prepare(`SELECT h.*, MIN(r.price_per_night) min_price, MAX(r.capacity) max_cap
                           FROM hotels h JOIN rooms r ON r.hotel_id=h.id AND r.is_active=1
                           WHERE ${where.join(' AND ')} GROUP BY h.id
                           ${having}
                           ORDER BY ${order}`).all(...params);
  const datesOk = S.isDate(checkIn) && S.isDate(checkOut) && checkOut > checkIn;
  if (datesOk) {
    // keep hotels with at least one room type available for the dates & party size
    const rooms = db.prepare('SELECT * FROM rooms WHERE hotel_id=? AND is_active=1');
    hotels = hotels.filter((h) => rooms.all(h.id).some((r) => S.roomAvailability(r, checkIn, checkOut) > 0
      && (!+guests || r.capacity * Math.min(S.roomAvailability(r, checkIn, checkOut), 10) >= +guests)));
  }
  const cities = db.prepare(`SELECT DISTINCT city_ar, city_en FROM hotels WHERE is_active=1 ORDER BY city_en`).all();
  res.render('hotels', { title: req.t('nav.hotels'), hotels, cities, f: { city, q, stars, maxPrice, sort, checkIn, checkOut, guests } });
});

router.get('/hotels/:id', (req, res, next) => {
  const hotel = db.prepare('SELECT * FROM hotels WHERE id=? AND is_active=1').get(req.params.id);
  if (!hotel) return next();
  const { checkIn = '', checkOut = '' } = req.query;
  const datesOk = S.isDate(checkIn) && S.isDate(checkOut) && checkOut > checkIn;
  const rooms = db.prepare('SELECT * FROM rooms WHERE hotel_id=? AND is_active=1 ORDER BY price_per_night').all(hotel.id)
    .map((r) => ({ ...r, available: datesOk ? S.roomAvailability(r, checkIn, checkOut) : null }));
  const images = db.prepare('SELECT * FROM hotel_images WHERE hotel_id=? ORDER BY sort_order').all(hotel.id);
  const policy = db.prepare(`SELECT * FROM cancellation_policies WHERE booking_type='hotel' ORDER BY min_hours_before DESC`).all();
  res.render('hotel', {
    title: hotel[`name_${req.lang}`], hotel, rooms, images, policy, AMENITIES,
    nights: datesOk ? S.nightsBetween(checkIn, checkOut) : 0, f: { checkIn, checkOut, guests: req.query.guests || '' },
  });
});

router.post('/hotels/book', requireAuth, (req, res) => {
  const { roomId, checkIn, checkOut, roomsCount, guests, notes } = req.body;
  const room = db.prepare('SELECT hotel_id FROM rooms WHERE id=?').get(roomId);
  try {
    const id = S.createHotelBooking(req.session.user.id, { roomId, checkIn, checkOut, roomsCount, guests, notes });
    db.audit(req, 'booking.create', 'booking', id, 'hotel');
    req.flash('success', 'msg.bookingCreated');
    res.redirect(`/account/bookings/${id}/pay`);
  } catch (e) {
    if (!(e instanceof S.AppError)) throw e;
    req.flash('danger', e.key);
    res.redirect(room ? `/hotels/${room.hotel_id}?checkIn=${encodeURIComponent(checkIn || '')}&checkOut=${encodeURIComponent(checkOut || '')}` : '/hotels');
  }
});

/* ---------- Trips ---------- */
router.get('/trips', (req, res) => {
  const { q = '', from = '', to = '', maxPrice = '', duration = '', sort = 'date' } = req.query;
  const where = ['t.is_active=1'], params = [];
  if (q) { where.push('(t.title_ar LIKE ? OR t.title_en LIKE ? OR t.destination_ar LIKE ? OR t.destination_en LIKE ?)'); params.push(...Array(4).fill(`%${q}%`)); }
  if (Number.isFinite(+maxPrice) && +maxPrice > 0) { where.push('t.price_per_person<=?'); params.push(+maxPrice); }
  if (duration === '1') where.push('t.duration_days=1');
  if (duration === 'multi') where.push('t.duration_days>1');
  const sw = [`s.status='open'`, `s.departure_date > date('now')`];
  if (S.isDate(from)) { sw.push('s.departure_date>=?'); params.push(from); }
  if (S.isDate(to)) { sw.push('s.departure_date<=?'); params.push(to); }
  const order = { price: 't.price_per_person', price_desc: 't.price_per_person DESC' }[sort] || 'next_date';
  const trips = db.prepare(`SELECT t.*, MIN(s.departure_date) next_date, COUNT(s.id) sched_count
                            FROM trips t JOIN trip_schedules s ON s.trip_id=t.id AND ${sw.join(' AND ')}
                            WHERE ${where.join(' AND ')} GROUP BY t.id ORDER BY ${order}`).all(...params);
  res.render('trips', { title: req.t('nav.trips'), trips, f: { q, from, to, maxPrice, duration, sort } });
});

router.get('/trips/:id', (req, res, next) => {
  const trip = db.prepare('SELECT * FROM trips WHERE id=? AND is_active=1').get(req.params.id);
  if (!trip) return next();
  const schedules = db.prepare(`SELECT * FROM trip_schedules WHERE trip_id=? AND status='open' AND departure_date > date('now') ORDER BY departure_date`)
    .all(trip.id).map((s) => ({ ...s, seatsLeft: S.scheduleSeatsLeft(s), price: s.price_override ?? trip.price_per_person }));
  const policy = db.prepare(`SELECT * FROM cancellation_policies WHERE booking_type='trip' ORDER BY min_hours_before DESC`).all();
  res.render('trip', { title: trip[`title_${req.lang}`], trip, schedules, policy });
});

router.post('/trips/book', requireAuth, (req, res) => {
  const { scheduleId, travelers, notes } = req.body;
  const s = db.prepare('SELECT trip_id FROM trip_schedules WHERE id=?').get(scheduleId);
  try {
    const id = S.createTripBooking(req.session.user.id, { scheduleId, travelers, notes });
    db.audit(req, 'booking.create', 'booking', id, 'trip');
    req.flash('success', 'msg.bookingCreated');
    res.redirect(`/account/bookings/${id}/pay`);
  } catch (e) {
    if (!(e instanceof S.AppError)) throw e;
    req.flash('danger', e.key);
    res.redirect(s ? `/trips/${s.trip_id}` : '/trips');
  }
});

module.exports = router;
