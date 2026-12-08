const router = require('express').Router();
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const db = require('../db');
const { logSecurity, revokeUserSessions, strongPassword, safeRedirect, PROD } = require('../lib/security');

const limiter = (name, limit, extra = {}) => rateLimit({
  windowMs: 15 * 60 * 1000, limit, standardHeaders: true, legacyHeaders: false, ...extra,
  handler: (req, res) => {
    logSecurity(req, 'security.rate_limited', name);
    res.status(429).render('error', { title: '429', message: req.t('err.tooManyAttempts') });
  },
});
const loginLimiter = limiter('login', 10, { skipSuccessfulRequests: true });
const registerLimiter = limiter('register', 10);
const resetLimiter = limiter('password_reset', 5);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_FAILED = 5;            // failed logins before the account is locked
const LOCK_MINUTES = 15;
const RESET_MINUTES = 30;        // password reset links expire after 30 minutes
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12); // equal-time compare for unknown emails
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function startSession(req, res, user, fallback) {
  const lang = req.session.lang;
  const returnTo = req.session.returnTo;
  const fl = req.session.flash;
  req.session.regenerate((err) => { // prevent session fixation
    if (err) throw err;
    req.session.user = { id: user.id, full_name: user.full_name, email: user.email, role: user.role, preferred_lang: user.preferred_lang };
    req.session.lang = lang || user.preferred_lang;
    if (fl) req.session.flash = fl;
    db.prepare(`UPDATE users SET last_login_at=datetime('now') WHERE id=?`).run(user.id);
    db.audit(req, 'auth.login', 'user', user.id);
    res.redirect(safeRedirect(returnTo) || (user.role === 'admin' ? '/admin' : fallback));
  });
}

router.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/');
  res.render('auth/login', { title: req.t('auth.login'), email: '' });
});

router.post('/login', loginLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 150);
  const password = String(req.body.password || '').slice(0, 200);
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const locked = user?.locked_until && user.locked_until > new Date().toISOString();
  // always run bcrypt (real hash) so response time doesn't reveal whether the email exists
  const ok = bcrypt.compareSync(password, user ? user.password_hash : DUMMY_HASH);
  if (locked) {
    logSecurity(req, 'security.login_locked_account', `user=${user.id}`);
    res.status(423);
    return res.render('auth/login', { title: req.t('auth.login'), email, error: req.t('err.accountLocked', { min: LOCK_MINUTES }) });
  }
  if (!user || !ok) {
    db.audit(req, 'auth.login_failed', 'user', user?.id, email);
    if (user) {
      const fails = user.failed_logins + 1;
      const lockUntil = fails >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null;
      db.prepare('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?').run(lockUntil ? 0 : fails, lockUntil, user.id);
      if (lockUntil) logSecurity(req, 'security.account_locked', `user=${user.id} after ${MAX_FAILED} failed logins`);
    }
    res.status(401);
    return res.render('auth/login', { title: req.t('auth.login'), email, error: req.t('err.badLogin') });
  }
  db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?').run(user.id);
  if (!user.is_active) {
    res.status(403);
    return res.render('auth/login', { title: req.t('auth.login'), email, error: req.t('err.accountDisabled') });
  }
  startSession(req, res, user, '/account');
});

router.get('/register', (req, res) => {
  if (req.session.user) return res.redirect('/');
  res.render('auth/register', { title: req.t('auth.register'), v: {} });
});

router.post('/register', registerLimiter, (req, res) => {
  const v = {
    full_name: String(req.body.full_name || '').trim().slice(0, 100),
    email: String(req.body.email || '').trim().toLowerCase().slice(0, 150),
    phone: String(req.body.phone || '').trim().slice(0, 20),
  };
  const errors = [];
  if (v.full_name.length < 3) errors.push(req.t('err.nameRequired'));
  if (!EMAIL_RE.test(v.email)) errors.push(req.t('err.emailInvalid'));
  if (v.phone && !/^\+?[\d\s-]{7,20}$/.test(v.phone)) errors.push(req.t('err.phoneInvalid'));
  if (!strongPassword(req.body.password)) errors.push(req.t('err.weakPassword'));
  if (req.body.password !== req.body.password2) errors.push(req.t('err.passwordMismatch'));
  if (!errors.length && db.prepare('SELECT 1 FROM users WHERE email=?').get(v.email)) errors.push(req.t('err.emailTaken'));
  if (errors.length) {
    res.status(422);
    return res.render('auth/register', { title: req.t('auth.register'), v, errors });
  }
  const r = db.prepare(`INSERT INTO users (full_name,email,phone,password_hash,role,preferred_lang) VALUES (?,?,?,?, 'customer', ?)`)
    .run(v.full_name, v.email, v.phone || null, bcrypt.hashSync(req.body.password, 12), req.lang);
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
  db.audit(req, 'auth.register', 'user', user.id);
  req.flash('success', 'msg.welcome', { name: user.full_name });
  startSession(req, res, user, '/account');
});

/* ---------- Password reset (single-use, hashed, expiring links) ---------- */
router.get('/forgot-password', (req, res) => res.render('auth/forgot', { title: req.t('auth.forgot') }));

router.post('/forgot-password', resetLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 150);
  const user = EMAIL_RE.test(email) && db.prepare('SELECT id, email, is_active FROM users WHERE email=?').get(email);
  if (user && user.is_active) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.transaction(() => {
      db.prepare(`UPDATE password_resets SET used_at=datetime('now') WHERE user_id=? AND used_at IS NULL`).run(user.id); // old links die
      db.prepare('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?,?,?)')
        .run(user.id, sha256(token), new Date(Date.now() + RESET_MINUTES * 60000).toISOString());
    })();
    db.audit(req, 'auth.reset_requested', 'user', user.id);
    const link = `${req.protocol}://${req.get('host')}/reset-password/${token}`;
    // No mail server is bundled. Plug your SMTP/email API in here (keys go in .env, never in code).
    if (!PROD) console.log(`[dev] Password reset link for ${user.email} (valid ${RESET_MINUTES} min): ${link}`);
    else console.warn('[mail] Configure an email provider to deliver password reset links.');
  }
  // same answer whether or not the email exists (no account enumeration)
  req.flash('success', 'msg.resetSent');
  res.redirect('/login');
});

function findReset(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(token))) return null;
  return db.prepare(`SELECT * FROM password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at > ?`)
    .get(sha256(token), new Date().toISOString()) || null;
}

router.get('/reset-password/:token', (req, res) => {
  if (!findReset(req.params.token)) { res.status(400); return res.render('error', { title: '400', message: req.t('err.resetInvalid') }); }
  res.render('auth/reset', { title: req.t('auth.resetTitle'), token: req.params.token });
});

router.post('/reset-password/:token', resetLimiter, (req, res) => {
  const r = findReset(req.params.token);
  if (!r) { logSecurity(req, 'security.reset_invalid_token'); res.status(400); return res.render('error', { title: '400', message: req.t('err.resetInvalid') }); }
  const p = req.body.password;
  const error = !strongPassword(p) ? req.t('err.weakPassword') : p !== req.body.password2 ? req.t('err.passwordMismatch') : null;
  if (error) { res.status(422); return res.render('auth/reset', { title: req.t('auth.resetTitle'), token: req.params.token, error }); }
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash=?, failed_logins=0, locked_until=NULL WHERE id=?').run(bcrypt.hashSync(p, 12), r.user_id);
    db.prepare(`UPDATE password_resets SET used_at=datetime('now') WHERE user_id=? AND used_at IS NULL`).run(r.user_id);
  })();
  revokeUserSessions(r.user_id); // log out every device
  db.audit(req, 'auth.password_reset', 'user', r.user_id);
  req.flash('success', 'msg.passwordChanged');
  res.redirect('/login');
});

router.post('/logout', (req, res) => {
  const lang = req.session.lang;
  db.audit(req, 'auth.logout', 'user', req.session.user?.id);
  req.session.regenerate(() => { req.session.lang = lang; res.redirect('/'); });
});

module.exports = router;
