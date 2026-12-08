const crypto = require('crypto');
const db = require('../db');

const ACTIVE = "('pending','confirmed')";
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s));
const todayStr = () => new Date().toISOString().slice(0, 10);
const nightsBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const code = (prefix) => prefix + '-' + crypto.randomBytes(4).toString('hex').toUpperCase();
const round2 = (n) => Math.round(n * 100) / 100;

class AppError extends Error {
  constructor(key) { super(key); this.key = key; }
}

/* ---------------- Hotels ---------------- */
function roomUnitsBooked(roomId, checkIn, checkOut, excludeBookingId = 0) {
  return db.prepare(`
    SELECT COALESCE(SUM(hb.rooms_count),0) n
    FROM hotel_bookings hb JOIN bookings b ON b.id = hb.booking_id
    WHERE hb.room_id = ? AND b.status IN ${ACTIVE} AND b.id <> ?
      AND hb.check_in < ? AND hb.check_out > ?`).get(roomId, excludeBookingId, checkOut, checkIn).n;
}

function roomAvailability(room, checkIn, checkOut) {
  if (!isDate(checkIn) || !isDate(checkOut)) return room.total_units;
  return Math.max(0, room.total_units - roomUnitsBooked(room.id, checkIn, checkOut));
}

function quoteHotel({ roomId, checkIn, checkOut, roomsCount }) {
  const room = db.prepare(`SELECT r.*, h.is_active hotel_active FROM rooms r JOIN hotels h ON h.id=r.hotel_id WHERE r.id=?`).get(roomId);
  if (!room || !room.is_active || !room.hotel_active) throw new AppError('err.notFound');
  if (!isDate(checkIn) || !isDate(checkOut)) throw new AppError('err.invalidDates');
  if (checkIn < todayStr()) throw new AppError('err.pastDate');
  const nights = nightsBetween(checkIn, checkOut);
  if (nights < 1 || nights > 60) throw new AppError('err.invalidDates');
  roomsCount = parseInt(roomsCount, 10);
  if (!(roomsCount >= 1 && roomsCount <= 10)) throw new AppError('err.invalidQty');
  return { room, nights, roomsCount, total: round2(room.price_per_night * nights * roomsCount) };
}

function createHotelBooking(userId, data) {
  const guests = parseInt(data.guests, 10) || 1;
  return db.transaction(() => {
    const q = quoteHotel(data);
    if (guests < 1 || guests > q.room.capacity * q.roomsCount) throw new AppError('err.tooManyGuests');
    if (roomAvailability(q.room, data.checkIn, data.checkOut) < q.roomsCount) throw new AppError('err.noAvailability');
    const b = db.prepare(`INSERT INTO bookings (booking_code,user_id,booking_type,total_amount,start_date,notes)
                          VALUES (?,?,?,?,?,?)`)
      .run(code('HB'), userId, 'hotel', q.total, data.checkIn, (data.notes || '').slice(0, 500) || null);
    db.prepare(`INSERT INTO hotel_bookings (booking_id,room_id,check_in,check_out,rooms_count,guests,nights,price_per_night)
                VALUES (?,?,?,?,?,?,?,?)`)
      .run(b.lastInsertRowid, q.room.id, data.checkIn, data.checkOut, q.roomsCount, guests, q.nights, q.room.price_per_night);
    return b.lastInsertRowid;
  }).immediate();
}

/* ---------------- Trips ---------------- */
function scheduleSeatsLeft(schedule) {
  const used = db.prepare(`SELECT COALESCE(SUM(tb.travelers),0) n FROM trip_bookings tb JOIN bookings b ON b.id=tb.booking_id
                           WHERE tb.schedule_id=? AND b.status IN ${ACTIVE}`).get(schedule.id).n;
  return Math.max(0, schedule.capacity - used);
}

function createTripBooking(userId, data) {
  const travelers = parseInt(data.travelers, 10);
  return db.transaction(() => {
    const s = db.prepare(`SELECT s.*, t.price_per_person, t.is_active trip_active FROM trip_schedules s JOIN trips t ON t.id=s.trip_id WHERE s.id=?`).get(data.scheduleId);
    if (!s || !s.trip_active || s.status !== 'open') throw new AppError('err.notFound');
    if (s.departure_date <= todayStr()) throw new AppError('err.pastDate');
    if (!(travelers >= 1 && travelers <= 20)) throw new AppError('err.invalidQty');
    if (scheduleSeatsLeft(s) < travelers) throw new AppError('err.noSeats');
    const price = s.price_override ?? s.price_per_person;
    const b = db.prepare(`INSERT INTO bookings (booking_code,user_id,booking_type,total_amount,start_date,notes) VALUES (?,?,?,?,?,?)`)
      .run(code('TB'), userId, 'trip', round2(price * travelers), s.departure_date, (data.notes || '').slice(0, 500) || null);
    db.prepare(`INSERT INTO trip_bookings (booking_id,schedule_id,travelers,price_per_person) VALUES (?,?,?,?)`)
      .run(b.lastInsertRowid, s.id, travelers, price);
    return b.lastInsertRowid;
  }).immediate();
}

/* ---------------- Bookings ---------------- */
function getBooking(id) {
  const b = db.prepare(`SELECT b.*, u.full_name, u.email, u.phone, v.paid_amount, v.refunded_amount
                        FROM bookings b JOIN users u ON u.id=b.user_id JOIN v_booking_balance v ON v.booking_id=b.id
                        WHERE b.id=?`).get(id);
  if (!b) return null;
  if (b.booking_type === 'hotel') {
    b.detail = db.prepare(`SELECT hb.*, r.name_ar room_ar, r.name_en room_en, h.id hotel_id, h.name_ar hotel_ar, h.name_en hotel_en,
                                  h.city_ar, h.city_en, h.image_url
                           FROM hotel_bookings hb JOIN rooms r ON r.id=hb.room_id JOIN hotels h ON h.id=r.hotel_id
                           WHERE hb.booking_id=?`).get(id);
  } else {
    b.detail = db.prepare(`SELECT tb.*, s.departure_date, s.return_date, t.id trip_id, t.title_ar, t.title_en,
                                  t.destination_ar, t.destination_en, t.image_url
                           FROM trip_bookings tb JOIN trip_schedules s ON s.id=tb.schedule_id JOIN trips t ON t.id=s.trip_id
                           WHERE tb.booking_id=?`).get(id);
  }
  b.payments = db.prepare('SELECT * FROM payments WHERE booking_id=? ORDER BY id').all(id);
  b.balance = round2(b.total_amount - b.paid_amount);
  return b;
}

/** Returns { allowed, refundPercent, refundAmount, hoursLeft } using the cancellation_policies table. */
function cancellationQuote(b) {
  if (!['pending', 'confirmed'].includes(b.status)) return { allowed: false };
  const hoursLeft = (Date.parse(b.start_date + 'T12:00:00Z') - Date.now()) / 3600000;
  if (hoursLeft <= 0) return { allowed: false, hoursLeft };
  const rule = db.prepare(`SELECT * FROM cancellation_policies WHERE booking_type=? AND min_hours_before <= ?
                           ORDER BY min_hours_before DESC LIMIT 1`).get(b.booking_type, hoursLeft);
  const pct = rule ? rule.refund_percent : 0;
  const net = round2((b.paid_amount || 0) - (b.refunded_amount || 0));
  return { allowed: true, refundPercent: pct, refundAmount: round2(net * pct / 100), hoursLeft };
}

function cancelBooking(id, reason, { byAdmin = false, refundPercent = null } = {}) {
  return db.transaction(() => {
    const b = getBooking(id);
    if (!b) throw new AppError('err.notFound');
    let q = cancellationQuote(b);
    if (byAdmin && ['pending', 'confirmed'].includes(b.status)) {
      const net = round2(b.paid_amount - b.refunded_amount);
      const pct = refundPercent ?? (q.allowed ? q.refundPercent : 0);
      q = { allowed: true, refundPercent: pct, refundAmount: round2(net * pct / 100) };
    }
    if (!q.allowed) throw new AppError('err.cannotCancel');
    db.prepare(`UPDATE bookings SET status='cancelled', cancel_reason=?, cancelled_at=datetime('now') WHERE id=?`)
      .run((reason || '').slice(0, 300) || null, id);
    db.prepare(`UPDATE payments SET status='failed' WHERE booking_id=? AND kind='payment' AND status='pending'`).run(id);
    if (q.refundAmount > 0) {
      const orig = b.payments.find((p) => p.kind === 'payment' && p.status === 'paid');
      db.prepare(`INSERT INTO payments (booking_id,kind,amount,method,status,transaction_ref,paid_at)
                  VALUES (?,?,?,?,?,?,datetime('now'))`)
        .run(id, 'refund', q.refundAmount, orig ? orig.method : 'bank_transfer', 'paid', code('RF'));
    }
    return q;
  }).immediate();
}

/* ---------------- Payments ---------------- */
function luhn(num) {
  let sum = 0, alt = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let n = +num[i];
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

/**
 * Pay a booking's outstanding balance.
 * card: validated & charged instantly via the simulated gateway (only last 4 digits stored).
 * bank_transfer / cash: recorded as pending until an admin confirms receipt.
 */
function payBooking(bookingId, method, card = {}) {
  return db.transaction(() => {
    const b = getBooking(bookingId);
    if (!b || !['pending', 'confirmed'].includes(b.status)) throw new AppError('err.cannotPay');
    if (b.balance <= 0) throw new AppError('err.alreadyPaid');
    if (b.payments.some((p) => p.kind === 'payment' && p.status === 'pending')) throw new AppError('err.paymentPending');
    if (method === 'card') {
      const num = String(card.number || '').replace(/[\s-]/g, '');
      const [mm, yy] = String(card.expiry || '').split('/').map((x) => parseInt(x, 10));
      const exp = new Date(2000 + (yy || 0), mm || 0, 1);
      if (!/^\d{13,19}$/.test(num) || !luhn(num)) throw new AppError('err.cardInvalid');
      if (!(mm >= 1 && mm <= 12) || exp <= new Date()) throw new AppError('err.cardExpired');
      if (!/^\d{3,4}$/.test(String(card.cvv || ''))) throw new AppError('err.cardInvalid');
      if (!String(card.name || '').trim()) throw new AppError('err.cardInvalid');
      // Simulated gateway: test card 4000 0000 0000 0002 is always declined.
      const declined = num === '4000000000000002';
      db.prepare(`INSERT INTO payments (booking_id,kind,amount,method,status,transaction_ref,card_last4,paid_at)
                  VALUES (?,?,?,?,?,?,?,?)`)
        .run(bookingId, 'payment', b.balance, 'card', declined ? 'failed' : 'paid', code('TX'), num.slice(-4), declined ? null : new Date().toISOString());
      if (declined) return { ok: false };
      db.prepare(`UPDATE bookings SET status='confirmed' WHERE id=? AND status='pending'`).run(bookingId);
      return { ok: true };
    }
    if (!['bank_transfer', 'cash'].includes(method)) throw new AppError('err.cardInvalid');
    db.prepare(`INSERT INTO payments (booking_id,kind,amount,method,status,transaction_ref) VALUES (?,?,?,?,?,?)`)
      .run(bookingId, 'payment', b.balance, method, 'pending', code('TX'));
    return { ok: true, pending: true };
  }).immediate();
}

function confirmPayment(paymentId) {
  return db.transaction(() => {
    const p = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentId);
    if (!p || p.status !== 'pending') throw new AppError('err.notFound');
    db.prepare(`UPDATE payments SET status='paid', paid_at=datetime('now') WHERE id=?`).run(paymentId);
    db.prepare(`UPDATE bookings SET status='confirmed' WHERE id=? AND status='pending'`).run(p.booking_id);
  })();
}

/** Mark bookings whose end date has passed as completed. */
function completePastBookings() {
  db.prepare(`UPDATE bookings SET status='completed' WHERE status='confirmed' AND id IN (
      SELECT booking_id FROM hotel_bookings WHERE check_out < date('now')
      UNION SELECT tb.booking_id FROM trip_bookings tb JOIN trip_schedules s ON s.id=tb.schedule_id WHERE s.return_date < date('now'))`).run();
}

module.exports = {
  AppError, isDate, todayStr, nightsBetween, roomAvailability, quoteHotel, createHotelBooking,
  scheduleSeatsLeft, createTripBooking, getBooking, cancellationQuote, cancelBooking,
  payBooking, confirmPayment, completePastBookings,
};
