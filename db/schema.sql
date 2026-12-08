-- =====================================================================
--  Hotel & Tours Management System — Database Schema (SQLite)
--  نظام إدارة الفنادق والرحلات السياحية — مخطط قاعدة البيانات
-- =====================================================================
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------
-- 1) Users & Security subsystem  |  نظام المستخدمين والصلاحيات
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name       TEXT    NOT NULL,
  email           TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  phone           TEXT,
  password_hash   TEXT    NOT NULL,
  role            TEXT    NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
  preferred_lang  TEXT    NOT NULL DEFAULT 'ar' CHECK (preferred_lang IN ('ar','en')),
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  last_login_at   TEXT,
  failed_logins   INTEGER NOT NULL DEFAULT 0,
  locked_until    TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Password reset tokens: only a SHA-256 hash is stored; single use; short expiry.
CREATE TABLE IF NOT EXISTS password_resets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT    NOT NULL UNIQUE,
  expires_at  TEXT    NOT NULL,
  used_at     TEXT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);

-- ---------------------------------------------------------------------
-- 2) Hotels subsystem  |  نظام الفنادق والغرف
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hotels (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name_ar         TEXT    NOT NULL,
  name_en         TEXT    NOT NULL,
  city_ar         TEXT    NOT NULL,
  city_en         TEXT    NOT NULL,
  address         TEXT,
  description_ar  TEXT,
  description_en  TEXT,
  stars           INTEGER NOT NULL DEFAULT 3 CHECK (stars BETWEEN 1 AND 5),
  amenities       TEXT,                       -- comma separated keys: wifi,pool,spa,...
  image_url       TEXT,
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS hotel_images (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  hotel_id   INTEGER NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  image_url  TEXT    NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rooms (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  hotel_id         INTEGER NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  name_ar          TEXT    NOT NULL,
  name_en          TEXT    NOT NULL,
  room_type        TEXT    NOT NULL DEFAULT 'double' CHECK (room_type IN ('single','double','triple','suite','family')),
  capacity         INTEGER NOT NULL DEFAULT 2 CHECK (capacity > 0),
  price_per_night  REAL    NOT NULL CHECK (price_per_night >= 0),
  total_units      INTEGER NOT NULL DEFAULT 1 CHECK (total_units >= 0),
  description_ar   TEXT,
  description_en   TEXT,
  image_url        TEXT,
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rooms_hotel ON rooms(hotel_id);

-- ---------------------------------------------------------------------
-- 3) Trips subsystem  |  نظام الرحلات السياحية
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS trips (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  title_ar          TEXT    NOT NULL,
  title_en          TEXT    NOT NULL,
  destination_ar    TEXT    NOT NULL,
  destination_en    TEXT    NOT NULL,
  description_ar    TEXT,
  description_en    TEXT,
  includes_ar       TEXT,
  includes_en       TEXT,
  duration_days     INTEGER NOT NULL DEFAULT 1 CHECK (duration_days > 0),
  price_per_person  REAL    NOT NULL CHECK (price_per_person >= 0),
  image_url         TEXT,
  is_active         INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS trip_schedules (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id         INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  departure_date  TEXT    NOT NULL,           -- YYYY-MM-DD
  return_date     TEXT    NOT NULL,
  capacity        INTEGER NOT NULL CHECK (capacity > 0),
  price_override  REAL    CHECK (price_override IS NULL OR price_override >= 0),
  status          TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
  CHECK (return_date >= departure_date)
);
CREATE INDEX IF NOT EXISTS idx_sched_trip ON trip_schedules(trip_id, departure_date);

-- ---------------------------------------------------------------------
-- 4) Bookings subsystem  |  نظام الحجوزات
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bookings (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_code    TEXT    NOT NULL UNIQUE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  booking_type    TEXT    NOT NULL CHECK (booking_type IN ('hotel','trip')),
  status          TEXT    NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','confirmed','cancelled','completed')),
  total_amount    REAL    NOT NULL CHECK (total_amount >= 0),
  start_date      TEXT    NOT NULL,           -- check-in / departure (used by cancellation policy)
  notes           TEXT,
  cancel_reason   TEXT,
  cancelled_at    TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);

CREATE TABLE IF NOT EXISTS hotel_bookings (
  booking_id       INTEGER PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  room_id          INTEGER NOT NULL REFERENCES rooms(id) ON DELETE RESTRICT,
  check_in         TEXT    NOT NULL,
  check_out        TEXT    NOT NULL,
  rooms_count      INTEGER NOT NULL DEFAULT 1 CHECK (rooms_count > 0),
  guests           INTEGER NOT NULL DEFAULT 1 CHECK (guests > 0),
  nights           INTEGER NOT NULL CHECK (nights > 0),
  price_per_night  REAL    NOT NULL,
  CHECK (check_out > check_in)
);
CREATE INDEX IF NOT EXISTS idx_hb_room ON hotel_bookings(room_id, check_in, check_out);

CREATE TABLE IF NOT EXISTS trip_bookings (
  booking_id        INTEGER PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  schedule_id       INTEGER NOT NULL REFERENCES trip_schedules(id) ON DELETE RESTRICT,
  travelers         INTEGER NOT NULL CHECK (travelers > 0),
  price_per_person  REAL    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tb_sched ON trip_bookings(schedule_id);

-- Cancellation policy rules: the first rule whose min_hours_before <= hours remaining applies
CREATE TABLE IF NOT EXISTS cancellation_policies (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_type      TEXT    NOT NULL CHECK (booking_type IN ('hotel','trip')),
  min_hours_before  INTEGER NOT NULL CHECK (min_hours_before >= 0),
  refund_percent    INTEGER NOT NULL CHECK (refund_percent BETWEEN 0 AND 100),
  UNIQUE (booking_type, min_hours_before)
);

-- ---------------------------------------------------------------------
-- 5) Payments subsystem  |  نظام المدفوعات
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id       INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  kind             TEXT    NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','refund')),
  amount           REAL    NOT NULL CHECK (amount >= 0),
  method           TEXT    NOT NULL CHECK (method IN ('card','bank_transfer','cash')),
  status           TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','refunded')),
  transaction_ref  TEXT    UNIQUE,
  card_last4       TEXT,                     -- never store full card numbers
  paid_at          TEXT,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_booking ON payments(booking_id);

-- ---------------------------------------------------------------------
-- 6) Administration subsystem  |  نظام الإدارة والمراقبة
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT    NOT NULL,
  entity      TEXT,
  entity_id   INTEGER,
  details     TEXT,
  ip_address  TEXT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  sid     TEXT PRIMARY KEY,
  sess    TEXT NOT NULL,
  expire  TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- Views used by reports
-- ---------------------------------------------------------------------
CREATE VIEW IF NOT EXISTS v_booking_balance AS
SELECT b.id AS booking_id,
       b.total_amount,
       COALESCE(SUM(CASE WHEN p.kind='payment' AND p.status IN ('paid','refunded') THEN p.amount END),0) AS paid_amount,
       COALESCE(SUM(CASE WHEN p.kind='refund'  AND p.status='paid' THEN p.amount END),0) AS refunded_amount
FROM bookings b LEFT JOIN payments p ON p.booking_id = b.id
GROUP BY b.id;
