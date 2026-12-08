const path = require('path');
const fs = require('fs');

// Uses SQLite built into Node.js (node:sqlite) — no native compilation / Visual Studio needed.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w?.message || w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...a));
const { DatabaseSync } = require('node:sqlite');
process.emitWarning = emitWarning;

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true, mode: 0o700 });

// allowExtension stays false (default): no loadable SQLite extensions.
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF; PRAGMA secure_delete = ON;');

// Migrate databases created by older versions (columns added for account lockout).
const userCols = db.prepare(`SELECT name FROM pragma_table_info('users')`).all().map((c) => c.name);
if (userCols.length && !userCols.includes('failed_logins')) {
  db.exec(`ALTER TABLE users ADD COLUMN failed_logins INTEGER NOT NULL DEFAULT 0; ALTER TABLE users ADD COLUMN locked_until TEXT;`);
}
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// The DB file holds password hashes & sessions: owner read/write only.
for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) { try { fs.chmodSync(f, 0o600); } catch { /* not present / not supported (Windows) */ } }

/** db.transaction(fn) → callable wrapper (BEGIN/COMMIT/ROLLBACK); .immediate() takes the write lock up front. */
db.transaction = (fn) => {
  const make = (begin) => (...args) => {
    db.exec(begin);
    try {
      const result = fn(...args);
      db.exec('COMMIT');
      return result;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw e;
    }
  };
  const run = make('BEGIN');
  run.immediate = make('BEGIN IMMEDIATE');
  return run;
};

/** Write an audit log entry (never throws). */
db.audit = (req, action, entity = null, entityId = null, details = null) => {
  try {
    db.prepare(`INSERT INTO audit_logs (user_id, action, entity, entity_id, details, ip_address)
                VALUES (?,?,?,?,?,?)`)
      .run(req?.session?.user?.id || null, action, entity, entityId ?? null,
           details ? String(details).slice(0, 500) : null, req?.ip || null);
  } catch (e) { /* ignore */ }
};

module.exports = db;
