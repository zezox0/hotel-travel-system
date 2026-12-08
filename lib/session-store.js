/* express-session store backed by the app's SQLite `sessions` table. */
const session = require('express-session');

class SqliteSessionStore extends session.Store {
  constructor(db, { ttlMs = 7 * 24 * 3600 * 1000, cleanupMs = 15 * 60 * 1000 } = {}) {
    super();
    this.db = db;
    this.ttlMs = ttlMs;
    this.q = {
      get: db.prepare('SELECT sess FROM sessions WHERE sid = ? AND expire > ?'),
      set: db.prepare('INSERT INTO sessions (sid, sess, expire) VALUES (?,?,?) ON CONFLICT(sid) DO UPDATE SET sess=excluded.sess, expire=excluded.expire'),
      destroy: db.prepare('DELETE FROM sessions WHERE sid = ?'),
      touch: db.prepare('UPDATE sessions SET expire = ? WHERE sid = ?'),
      clear: db.prepare('DELETE FROM sessions WHERE expire <= ?'),
    };
    setInterval(() => this.q.clear.run(new Date().toISOString()), cleanupMs).unref();
  }
  expiry(sess) {
    const exp = sess?.cookie?.expires ? new Date(sess.cookie.expires) : new Date(Date.now() + this.ttlMs);
    return exp.toISOString();
  }
  get(sid, cb) {
    try { const row = this.q.get.get(sid, new Date().toISOString()); cb(null, row ? JSON.parse(row.sess) : null); }
    catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try { this.q.set.run(sid, JSON.stringify(sess), this.expiry(sess)); cb?.(null); } catch (e) { cb?.(e); }
  }
  destroy(sid, cb) {
    try { this.q.destroy.run(sid); cb?.(null); } catch (e) { cb?.(e); }
  }
  touch(sid, sess, cb) {
    try { this.q.touch.run(this.expiry(sess), sid); cb?.(null); } catch (e) { cb?.(e); }
  }
}

module.exports = SqliteSessionStore;
