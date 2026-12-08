const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const S = require('../lib/services');
const { requireAuth } = require('../lib/middleware');
const rateLimit = require('express-rate-limit');
const { strongPassword, revokeUserSessions, logSecurity } = require('../lib/security');

// card-testing protection: limit payment attempts
const payLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => { logSecurity(req, 'security.rate_limited', 'payment'); res.status(429).render('error', { title: '429', message: req.t('err.tooManyAttempts') }); } });

router.use(requireAuth);

/** Load a booking that belongs to the logged-in user (customers can never access others' bookings). */
function ownBooking(req, res, next) {
  const b = S.getBooking(req.params.id);
  if (!b || b.user_id !== req.session.user.id) {
    if (b) logSecurity(req, 'security.idor_attempt', `booking=${b.id} owner=${b.user_id} by=${req.session.user.id}`);
    res.status(404);
    return res.render('error', { title: '404', message: req.t('err.notFound') });
  }
  req.booking = b;
  next();
}

router.get('/', (req, res) => {
  const status = ['pending', 'confirmed', 'cancelled', 'completed'].includes(req.query.status) ? req.query.status : '';
  const rows = db.prepare(`SELECT b.id FROM bookings b WHERE b.user_id=? ${status ? 'AND b.status=?' : ''} ORDER BY b.id DESC`)
    .all(...[req.session.user.id, status].filter(Boolean));
  const bookings = rows.map((r) => S.getBooking(r.id));
  const stats = db.prepare(`SELECT COUNT(*) total, SUM(status='confirmed') confirmed, SUM(status='pending') pending,
                            SUM(status IN ('confirmed','completed')) * 1.0 done FROM bookings WHERE user_id=?`).get(req.session.user.id);
  res.render('account/index', { title: req.t('nav.myBookings'), bookings, stats, status });
});

router.get('/bookings/:id', ownBooking, (req, res) => {
  res.render('account/booking', { title: req.booking.booking_code, b: req.booking, cq: S.cancellationQuote(req.booking) });
});

router.get('/bookings/:id/pay', ownBooking, (req, res) => {
  const b = req.booking;
  if (b.balance <= 0 || !['pending', 'confirmed'].includes(b.status)) return res.redirect(`/account/bookings/${b.id}`);
  res.render('account/pay', { title: req.t('pay.title'), b, pendingPayment: b.payments.some((p) => p.kind === 'payment' && p.status === 'pending') });
});

router.post('/bookings/:id/pay', payLimiter, ownBooking, (req, res) => {
  const { method, card_number, card_name, card_expiry, card_cvv } = req.body;
  try {
    const r = S.payBooking(req.booking.id, method, { number: card_number, name: card_name, expiry: card_expiry, cvv: card_cvv });
    db.audit(req, r.ok ? 'payment.create' : 'payment.declined', 'booking', req.booking.id, method);
    if (!r.ok) { req.flash('danger', 'err.cardDeclined'); return res.redirect(`/account/bookings/${req.booking.id}/pay`); }
    req.flash('success', r.pending ? 'msg.paymentPending' : 'msg.paymentSuccess');
    res.redirect(`/account/bookings/${req.booking.id}`);
  } catch (e) {
    if (!(e instanceof S.AppError)) throw e;
    req.flash('danger', e.key);
    res.redirect(`/account/bookings/${req.booking.id}/pay`);
  }
});

router.post('/bookings/:id/cancel', ownBooking, (req, res) => {
  try {
    const q = S.cancelBooking(req.booking.id, req.body.reason);
    db.audit(req, 'booking.cancel', 'booking', req.booking.id, `refund ${q.refundAmount}`);
    req.flash('success', 'msg.cancelled', { amount: res.locals.money(q.refundAmount) });
  } catch (e) {
    if (!(e instanceof S.AppError)) throw e;
    req.flash('danger', e.key);
  }
  res.redirect(`/account/bookings/${req.booking.id}`);
});

router.get('/profile', (req, res) => res.render('account/profile', { title: req.t('nav.profile') }));

router.post('/profile', (req, res) => {
  const name = String(req.body.full_name || '').trim().slice(0, 100);
  const phone = String(req.body.phone || '').trim().slice(0, 20);
  const lang = req.body.preferred_lang === 'en' ? 'en' : 'ar';
  if (name.length < 3) { req.flash('danger', 'err.nameRequired'); return res.redirect('/account/profile'); }
  if (phone && !/^\+?[\d\s-]{7,20}$/.test(phone)) { req.flash('danger', 'err.phoneInvalid'); return res.redirect('/account/profile'); }
  db.prepare('UPDATE users SET full_name=?, phone=?, preferred_lang=? WHERE id=?').run(name, phone || null, lang, req.session.user.id);
  req.session.lang = lang;
  req.flash('success', 'msg.saved');
  res.redirect('/account/profile');
});

router.post('/password', (req, res) => {
  const u = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.session.user.id);
  const np = req.body.new_password;
  if (!bcrypt.compareSync(String(req.body.current_password || ''), u.password_hash)) req.flash('danger', 'err.wrongPassword');
  else if (!strongPassword(np)) req.flash('danger', 'err.weakPassword');
  else if (np !== req.body.new_password2) req.flash('danger', 'err.passwordMismatch');
  else {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(np, 12), req.session.user.id);
    revokeUserSessions(req.session.user.id, req.sessionID); // sign out other devices
    db.audit(req, 'auth.password_change', 'user', req.session.user.id);
    req.flash('success', 'msg.passwordChanged');
  }
  res.redirect('/account/profile');
});

module.exports = router;
