require('./lib/env');
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const sec = require('./lib/security');
sec.checkEnv();
const db = require('./db');
const SqliteSessionStore = require('./lib/session-store');
const seed = require('./db/seed');
const { i18n, flash, csrf, loadUser } = require('./lib/middleware');
const { completePastBookings } = require('./lib/services');

seed(); // seeds demo data on first run only
const app = express();
const PROD = sec.PROD;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
if (PROD) app.set('trust proxy', 1);
app.disable('x-powered-by');
if (PROD) app.set('view cache', true);

app.use(sec.enforceHttps);
app.use(helmet({
  strictTransportSecurity: PROD ? { maxAge: 31536000, includeSubDomains: true } : false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      styleSrc: ["'self'", 'https://fonts.googleapis.com'],
      styleSrcAttr: ["'unsafe-inline'"],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      scriptSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      upgradeInsecureRequests: PROD ? [] : null,
    },
  },
}));
app.use(sec.extraHeaders);
app.use(sec.blockProbes);
app.use(rateLimit({ // global safety net against floods / scraping
  windowMs: 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => { sec.logSecurity(req, 'security.rate_limited', 'global'); res.status(429).send('Too many requests'); },
}));
app.use(sec.originLock);
app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: PROD ? '7d' : 0 }));
app.use('/uploads', express.static(path.join(__dirname, 'data', 'uploads'), { maxAge: '7d', dotfiles: 'deny', index: false }));
app.use(express.urlencoded({ extended: false, limit: '100kb', parameterLimit: 100 }));
app.use(sec.sanitizeQuery);

app.use(session({
  store: new SqliteSessionStore(db),
  name: PROD ? '__Host-htms.sid' : 'htms.sid', // __Host- prefix: Secure, Path=/, no Domain
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { httpOnly: true, sameSite: 'lax', secure: PROD, path: '/', maxAge: 1000 * 60 * 60 * 24 * 7 },
}));
app.use(loadUser(db));
app.use(i18n);
app.use(flash);
// multipart forms (admin uploads) validate CSRF after multer parses the body
app.use((req, res, next) => (req.is('multipart/form-data') ? next() : csrf(req, res, next)));
app.use((req, res, next) => { res.locals.csrf ||= req.session.csrf; next(); });

app.use('/', require('./routes/public'));
app.use('/', require('./routes/auth'));
app.use('/account', require('./routes/account'));
app.use('/admin', require('./routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: '404', message: req.t('err.pageNotFound') }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  // never leak stack traces / SQL errors to the browser (debug output stays in server logs)
  const status = err.status === 400 || err.type === 'entity.too.large' || err.type === 'parameters.too.many' ? 400 : 500;
  if (status === 500) console.error(err); else sec.logSecurity(req, 'security.bad_request', err.type || err.message);
  if (res.headersSent) return;
  res.status(status);
  const plain = () => res.type('text').send(status === 400 ? 'Bad request' : 'Server error');
  if (!req.t) return plain(); // failed before i18n/locals were set up
  res.render('error', { title: String(status), message: req.t(status === 400 ? 'err.formInvalid' : 'err.server') }, (e, html) => (e ? plain() : res.send(html)));
});

completePastBookings();
setInterval(completePastBookings, 60 * 60 * 1000).unref();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
