/* Security helpers: env checks, HTTPS, CORS/origin lock, query hardening,
   suspicious-activity logging, upload content sniffing, session revocation. */
const fs = require('fs');
const db = require('../db');

const PROD = process.env.NODE_ENV === 'production';

/** Validate environment variables at boot. In production, refuse to start with unsafe config. */
function checkEnv() {
  const problems = [];
  const secret = process.env.SESSION_SECRET || '';
  if (secret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters');
  if (/change-me|changeme|secret|password/i.test(secret)) problems.push('SESSION_SECRET looks like a placeholder');
  if (process.env.PORT && !/^\d{2,5}$/.test(process.env.PORT)) problems.push('PORT must be a number');
  if (process.env.NODE_ENV && !['production', 'development', 'test'].includes(process.env.NODE_ENV)) problems.push('NODE_ENV must be production|development|test');
  for (const o of allowedOrigins()) if (!/^https?:\/\/[^/\s]+$/.test(o)) problems.push(`ALLOWED_ORIGINS entry is not a valid origin: ${o}`);
  if (PROD && allowedOrigins().some((o) => o.startsWith('http://'))) problems.push('ALLOWED_ORIGINS must use https:// in production');
  if (problems.length) {
    if (PROD) { console.error('[security] Refusing to start:\n - ' + problems.join('\n - ')); process.exit(1); }
    console.warn('[security] Config warnings:\n - ' + problems.join('\n - '));
  }
}

function allowedOrigins() {
  return String(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
}

/** Record a security event in audit_logs + server log (never throws). */
function logSecurity(req, action, details) {
  const msg = `${action} ip=${req.ip} ${req.method} ${req.originalUrl.slice(0, 200)}${details ? ' ' + details : ''}`;
  console.warn('[security]', msg);
  db.audit(req, action, 'security', null, `${req.method} ${req.originalUrl.slice(0, 200)} ${details || ''}`.trim());
}

/** Production: force HTTPS (behind a proxy that sets X-Forwarded-Proto). HSTS is sent by helmet. */
function enforceHttps(req, res, next) {
  if (!PROD || req.secure) return next();
  if (!['GET', 'HEAD'].includes(req.method)) return res.status(403).send('HTTPS required');
  return res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
}

/** CORS: no cross-origin access. Cross-origin state-changing requests are rejected
    (defence in depth on top of CSRF tokens and SameSite cookies). */
function originLock(req, res, next) {
  const origin = req.get('origin');
  const self = `${req.protocol}://${req.get('host')}`;
  const ok = !origin || origin === self || allowedOrigins().includes(origin);
  if (ok && origin && origin !== self) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return ok ? res.sendStatus(204) : res.sendStatus(403);
  if (!ok && !['GET', 'HEAD'].includes(req.method)) {
    logSecurity(req, 'security.bad_origin', origin);
    return res.status(403).send('Cross-origin request blocked');
  }
  next();
}

/** Flatten repeated query params (?a=1&a=2 → '1'), cap length – prevents type confusion & huge inputs. */
function sanitizeQuery(req, res, next) {
  const clean = {};
  for (const [k, v] of Object.entries(req.query || {})) {
    if (k.length > 40) continue;
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s === 'string') clean[k] = s.slice(0, 200);
  }
  Object.defineProperty(req, 'query', { value: clean, writable: true, configurable: true });
  next();
}

/** Probes for files that should never exist on this site → log and 404. */
const PROBE = /(^|\/)\.(env|git|svn|hg|htaccess|htpasswd|DS_Store|aws|ssh|npmrc)|\.(sql|db|sqlite|bak|old|log|ini|swp)$|wp-(admin|login)|phpmyadmin|\.php$|\/(node_modules|package(-lock)?\.json|server\.js|data\/app\.db)/i;
function blockProbes(req, res, next) {
  if (PROBE.test(decodeURIComponentSafe(req.path))) {
    logSecurity(req, 'security.probe');
    return res.status(404).send('Not found');
  }
  next();
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

/** Extra headers helmet doesn't set. */
function extraHeaders(req, res, next) {
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (req.path.startsWith('/account') || req.path.startsWith('/admin') || ['/login', '/register', '/forgot-password'].includes(req.path) || req.path.startsWith('/reset-password')) {
    res.set('Cache-Control', 'no-store');
  }
  next();
}

/** Verify uploaded files really are images (magic bytes), delete anything that isn't. */
const SIGS = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/gif': (b) => b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a',
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
function verifyUploads(req) {
  const files = Object.values(req.files || {}).flat();
  const bad = files.filter((f) => {
    const fd = fs.openSync(f.path, 'r');
    const b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0);
    fs.closeSync(fd);
    return !SIGS[f.mimetype]?.(b);
  });
  if (!bad.length) return true;
  for (const f of files) fs.rmSync(f.path, { force: true });
  req.files = {};
  logSecurity(req, 'security.upload_rejected', bad.map((f) => f.originalname).join(',').slice(0, 200));
  return false;
}

/** Kill every session of a user (after password change/reset), optionally keeping the current one. */
function revokeUserSessions(userId, keepSid = null) {
  db.prepare(`DELETE FROM sessions WHERE json_extract(sess,'$.user.id') = ? AND sid IS NOT ?`).run(userId, keepSid);
}

/** bcrypt only uses the first 72 bytes – reject longer passwords instead of silently truncating. */
const strongPassword = (p) => typeof p === 'string' && p.length >= 8 && Buffer.byteLength(p) <= 72 && /[A-Za-z]/.test(p) && /\d/.test(p);

/** Same-site relative redirect targets only. */
const safeRedirect = (u) => (typeof u === 'string' && /^\/(?![/\\])/.test(u) && !/[\r\n]|%0[ad]/i.test(u) ? u : null);

/** Redirect back to the Referer only if it is on this same site and under `prefix`. */
function backTo(req, prefix, fallback) {
  try {
    const u = new URL(req.get('referer') || '');
    if (u.host === req.get('host') && u.pathname.startsWith(prefix)) return safeRedirect(u.pathname + u.search) || fallback;
  } catch { /* no/invalid referer */ }
  return fallback;
}

module.exports = { PROD, backTo, checkEnv, logSecurity, enforceHttps, originLock, sanitizeQuery, blockProbes, extraHeaders, verifyUploads, revokeUserSessions, strongPassword, safeRedirect };
