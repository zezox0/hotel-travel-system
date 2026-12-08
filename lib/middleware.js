const crypto = require('crypto');
const locales = { ar: require('../locales/ar.json'), en: require('../locales/en.json') };
const CURRENCY = { ar: process.env.CURRENCY_AR || 'ج.م', en: process.env.CURRENCY_EN || 'EGP' };

/** Language selection (?lang= → session → user preference → ar) and template helpers. */
function i18n(req, res, next) {
  if (req.query.lang && locales[req.query.lang]) req.session.lang = req.query.lang;
  const lang = req.session.lang || req.session.user?.preferred_lang || 'ar';
  const dict = locales[lang];
  const t = (key, vars) => {
    let s = dict[key] ?? locales.en[key] ?? key;
    if (vars) for (const k in vars) s = s.replaceAll(`{${k}}`, vars[k]);
    return s;
  };
  req.t = t;
  req.lang = lang;
  Object.assign(res.locals, {
    t, lang, dir: lang === 'ar' ? 'rtl' : 'ltr',
    otherLang: lang === 'ar' ? 'en' : 'ar',
    loc: (obj, field) => (obj ? obj[`${field}_${lang}`] ?? obj[`${field}_en`] ?? '' : ''),
    money: (n) => `${Number(n || 0).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: 2 })} ${CURRENCY[lang]}`,
    fmtDate: (d) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d.replace(' ', 'T') + (d.includes('Z') ? '' : 'Z'))
      .toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric' }) : '—'),
    currentUser: req.session.user || null,
    path: req.path,
    query: req.query,
    langUrl: (l) => {
      const u = new URL(req.originalUrl, 'http://x');
      u.searchParams.set('lang', l);
      return u.pathname + u.search;
    },
  });
  next();
}

/** Flash messages stored in the session for one request. */
function flash(req, res, next) {
  res.locals.flash = req.session.flash || [];
  delete req.session.flash;
  req.flash = (type, key, vars) => {
    (req.session.flash ||= []).push({ type, msg: req.t(key, vars) });
  };
  next();
}

/** Synchronizer-token CSRF protection for every state-changing request. */
function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const token = req.body?._csrf || req.get('x-csrf-token') || '';
  const a = Buffer.from(String(token)), b = Buffer.from(req.session.csrf);
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
  require('./security').logSecurity(req, 'security.csrf_failed');
  res.status(403);
  return res.render('error', { title: '403', message: req.t('err.csrf') });
}

function requireAuth(req, res, next) {
  if (req.session.user) return next();
  req.session.returnTo = req.originalUrl;
  req.flash('warning', 'msg.loginRequired');
  return res.redirect('/login');
}

function requireAdmin(req, res, next) {
  if (!req.session.user) return requireAuth(req, res, next);
  if (req.session.user.role === 'admin') return next();
  require('./security').logSecurity(req, 'security.admin_denied', `user=${req.session.user.id}`);
  res.status(403);
  return res.render('error', { title: '403', message: req.t('err.forbidden') });
}

/** Re-validate the session user on every request (deactivated / role changes take effect immediately). */
function loadUser(db) {
  return (req, res, next) => {
    if (req.session.user) {
      const u = db.prepare('SELECT id, full_name, email, phone, role, preferred_lang, is_active FROM users WHERE id=?').get(req.session.user.id);
      if (!u || !u.is_active) { req.session.user = null; }
      else req.session.user = u;
    }
    next();
  };
}

module.exports = { i18n, flash, csrf, requireAuth, requireAdmin, loadUser };
