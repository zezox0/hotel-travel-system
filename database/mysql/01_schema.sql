-- =====================================================================
--  Hotel & Tours Management System — Subsystems Database (MySQL 8 / MariaDB 10.6+)
--  قاعدة بيانات الأنظمة الفرعية لنظام إدارة الفنادق والرحلات السياحية
--  الملف 1: الجداول والعلاقات
-- =====================================================================
DROP DATABASE IF EXISTS hotel_tours_db;
CREATE DATABASE hotel_tours_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE hotel_tours_db;

-- =====================================================================
-- النظام الفرعي (1): المستخدمين والصلاحيات — Users & Security
-- =====================================================================
CREATE TABLE roles (
  role_id     TINYINT UNSIGNED PRIMARY KEY,
  role_code   VARCHAR(20)  NOT NULL UNIQUE,          -- customer / admin / staff
  name_ar     VARCHAR(50)  NOT NULL,
  name_en     VARCHAR(50)  NOT NULL
) ENGINE=InnoDB;

CREATE TABLE users (
  user_id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  role_id         TINYINT UNSIGNED NOT NULL DEFAULT 1,
  full_name       VARCHAR(100) NOT NULL,
  email           VARCHAR(150) NOT NULL UNIQUE,
  phone           VARCHAR(20),
  password_hash   VARCHAR(255) NOT NULL,               -- bcrypt hash, never plain text
  preferred_lang  ENUM('ar','en') NOT NULL DEFAULT 'ar',
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at   DATETIME NULL,
  failed_logins   TINYINT UNSIGNED NOT NULL DEFAULT 0,   -- account lockout after 5 failures
  locked_until    DATETIME NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(role_id),
  CONSTRAINT chk_users_email CHECK (email LIKE '%_@_%._%')
) ENGINE=InnoDB;

-- روابط إعادة تعيين كلمة المرور: نخزن بصمة SHA-256 فقط، صالحة لمرة واحدة ولمدة قصيرة
CREATE TABLE password_resets (
  reset_id    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NOT NULL,
  token_hash  CHAR(64) NOT NULL UNIQUE,
  expires_at  DATETIME NOT NULL,
  used_at     DATETIME NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_reset_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  INDEX idx_reset_user (user_id)
) ENGINE=InnoDB;

CREATE TABLE user_sessions (
  session_id   CHAR(64) PRIMARY KEY,
  user_id      INT UNSIGNED NOT NULL,
  ip_address   VARCHAR(45),
  user_agent   VARCHAR(255),
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at   DATETIME NOT NULL,
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  INDEX idx_sessions_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE login_attempts (
  attempt_id    BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email         VARCHAR(150) NOT NULL,
  ip_address    VARCHAR(45),
  succeeded     BOOLEAN NOT NULL,
  attempted_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_attempts_email (email, attempted_at)
) ENGINE=InnoDB;

-- =====================================================================
-- النظام الفرعي (2): الفنادق والغرف — Hotels & Rooms
-- =====================================================================
CREATE TABLE cities (
  city_id     SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name_ar     VARCHAR(80) NOT NULL,
  name_en     VARCHAR(80) NOT NULL,
  country_ar  VARCHAR(80) NOT NULL DEFAULT 'مصر',
  country_en  VARCHAR(80) NOT NULL DEFAULT 'Egypt',
  UNIQUE KEY uq_city (name_en, country_en)
) ENGINE=InnoDB;

CREATE TABLE hotels (
  hotel_id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  city_id         SMALLINT UNSIGNED NOT NULL,
  name_ar         VARCHAR(150) NOT NULL,
  name_en         VARCHAR(150) NOT NULL,
  address         VARCHAR(250),
  description_ar  TEXT,
  description_en  TEXT,
  stars           TINYINT UNSIGNED NOT NULL DEFAULT 3,
  phone           VARCHAR(20),
  email           VARCHAR(150),
  image_url       VARCHAR(500),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hotels_city FOREIGN KEY (city_id) REFERENCES cities(city_id),
  CONSTRAINT chk_hotels_stars CHECK (stars BETWEEN 1 AND 5),
  INDEX idx_hotels_city (city_id, is_active)
) ENGINE=InnoDB;

CREATE TABLE amenities (
  amenity_id  SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code        VARCHAR(30) NOT NULL UNIQUE,
  name_ar     VARCHAR(60) NOT NULL,
  name_en     VARCHAR(60) NOT NULL
) ENGINE=InnoDB;

-- M:N between hotels and amenities
CREATE TABLE hotel_amenities (
  hotel_id    INT UNSIGNED NOT NULL,
  amenity_id  SMALLINT UNSIGNED NOT NULL,
  PRIMARY KEY (hotel_id, amenity_id),
  CONSTRAINT fk_ha_hotel   FOREIGN KEY (hotel_id)   REFERENCES hotels(hotel_id)     ON DELETE CASCADE,
  CONSTRAINT fk_ha_amenity FOREIGN KEY (amenity_id) REFERENCES amenities(amenity_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE hotel_images (
  image_id    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  hotel_id    INT UNSIGNED NOT NULL,
  image_url   VARCHAR(500) NOT NULL,
  sort_order  SMALLINT NOT NULL DEFAULT 0,
  CONSTRAINT fk_himg_hotel FOREIGN KEY (hotel_id) REFERENCES hotels(hotel_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE room_types (
  room_type_id     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  hotel_id         INT UNSIGNED NOT NULL,
  name_ar          VARCHAR(100) NOT NULL,
  name_en          VARCHAR(100) NOT NULL,
  category         ENUM('single','double','triple','suite','family') NOT NULL DEFAULT 'double',
  capacity         TINYINT UNSIGNED NOT NULL DEFAULT 2,
  base_price       DECIMAL(10,2) NOT NULL,              -- price per night
  total_units      SMALLINT UNSIGNED NOT NULL DEFAULT 1, -- number of physical rooms of this type
  description_ar   VARCHAR(500),
  description_en   VARCHAR(500),
  image_url        VARCHAR(500),
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT fk_rt_hotel FOREIGN KEY (hotel_id) REFERENCES hotels(hotel_id) ON DELETE CASCADE,
  CONSTRAINT chk_rt_capacity CHECK (capacity > 0),
  CONSTRAINT chk_rt_price CHECK (base_price >= 0)
) ENGINE=InnoDB;

-- Seasonal pricing (management of prices) — overrides base_price within a date range
CREATE TABLE room_rates (
  rate_id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  room_type_id   INT UNSIGNED NOT NULL,
  start_date     DATE NOT NULL,
  end_date       DATE NOT NULL,
  price          DECIMAL(10,2) NOT NULL,
  label          VARCHAR(60),                          -- e.g. 'Summer', 'Eid'
  CONSTRAINT fk_rates_rt FOREIGN KEY (room_type_id) REFERENCES room_types(room_type_id) ON DELETE CASCADE,
  CONSTRAINT chk_rates_dates CHECK (end_date >= start_date),
  CONSTRAINT chk_rates_price CHECK (price >= 0),
  INDEX idx_rates_lookup (room_type_id, start_date, end_date)
) ENGINE=InnoDB;

-- =====================================================================
-- النظام الفرعي (3): الرحلات السياحية — Tours
-- =====================================================================
CREATE TABLE trips (
  trip_id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  city_id           SMALLINT UNSIGNED NULL,
  title_ar          VARCHAR(150) NOT NULL,
  title_en          VARCHAR(150) NOT NULL,
  destination_ar    VARCHAR(100) NOT NULL,
  destination_en    VARCHAR(100) NOT NULL,
  description_ar    TEXT,
  description_en    TEXT,
  duration_days     TINYINT UNSIGNED NOT NULL DEFAULT 1,
  price_per_person  DECIMAL(10,2) NOT NULL,
  image_url         VARCHAR(500),
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_trips_city FOREIGN KEY (city_id) REFERENCES cities(city_id) ON DELETE SET NULL,
  CONSTRAINT chk_trips_duration CHECK (duration_days > 0),
  CONSTRAINT chk_trips_price CHECK (price_per_person >= 0)
) ENGINE=InnoDB;

CREATE TABLE trip_itinerary (
  itinerary_id  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  trip_id       INT UNSIGNED NOT NULL,
  day_number    TINYINT UNSIGNED NOT NULL,
  title_ar      VARCHAR(150) NOT NULL,
  title_en      VARCHAR(150) NOT NULL,
  details_ar    TEXT,
  details_en    TEXT,
  UNIQUE KEY uq_itin_day (trip_id, day_number),
  CONSTRAINT fk_itin_trip FOREIGN KEY (trip_id) REFERENCES trips(trip_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE trip_schedules (
  schedule_id     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  trip_id         INT UNSIGNED NOT NULL,
  departure_date  DATE NOT NULL,
  return_date     DATE NOT NULL,
  capacity        SMALLINT UNSIGNED NOT NULL,
  seats_booked    SMALLINT UNSIGNED NOT NULL DEFAULT 0,  -- maintained by triggers
  price_override  DECIMAL(10,2) NULL,
  status          ENUM('open','closed','cancelled') NOT NULL DEFAULT 'open',
  CONSTRAINT fk_sched_trip FOREIGN KEY (trip_id) REFERENCES trips(trip_id) ON DELETE CASCADE,
  CONSTRAINT chk_sched_dates CHECK (return_date >= departure_date),
  CONSTRAINT chk_sched_seats CHECK (seats_booked <= capacity),
  INDEX idx_sched_trip (trip_id, departure_date)
) ENGINE=InnoDB;

-- =====================================================================
-- النظام الفرعي (4): الحجوزات — Bookings
-- =====================================================================
CREATE TABLE bookings (
  booking_id     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_code   VARCHAR(20) NOT NULL UNIQUE,
  user_id        INT UNSIGNED NOT NULL,
  booking_type   ENUM('hotel','trip') NOT NULL,
  status         ENUM('pending','confirmed','cancelled','completed') NOT NULL DEFAULT 'pending',
  total_amount   DECIMAL(12,2) NOT NULL,
  start_date     DATE NOT NULL,                         -- check-in / departure
  notes          VARCHAR(500),
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_bookings_user FOREIGN KEY (user_id) REFERENCES users(user_id),
  CONSTRAINT chk_bookings_total CHECK (total_amount >= 0),
  INDEX idx_bookings_user (user_id, status),
  INDEX idx_bookings_status (status, start_date)
) ENGINE=InnoDB;

-- Specialization (1:1) of bookings for hotels
CREATE TABLE hotel_bookings (
  booking_id      INT UNSIGNED PRIMARY KEY,
  room_type_id    INT UNSIGNED NOT NULL,
  check_in        DATE NOT NULL,
  check_out       DATE NOT NULL,
  rooms_count     TINYINT UNSIGNED NOT NULL DEFAULT 1,
  guests          TINYINT UNSIGNED NOT NULL DEFAULT 1,
  nights          SMALLINT UNSIGNED NOT NULL,
  price_per_night DECIMAL(10,2) NOT NULL,
  CONSTRAINT fk_hb_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE,
  CONSTRAINT fk_hb_room    FOREIGN KEY (room_type_id) REFERENCES room_types(room_type_id),
  CONSTRAINT chk_hb_dates  CHECK (check_out > check_in),
  CONSTRAINT chk_hb_rooms  CHECK (rooms_count > 0 AND guests > 0),
  INDEX idx_hb_avail (room_type_id, check_in, check_out)
) ENGINE=InnoDB;

-- Specialization (1:1) of bookings for trips
CREATE TABLE trip_bookings (
  booking_id        INT UNSIGNED PRIMARY KEY,
  schedule_id       INT UNSIGNED NOT NULL,
  travelers         TINYINT UNSIGNED NOT NULL,
  price_per_person  DECIMAL(10,2) NOT NULL,
  CONSTRAINT fk_tb_booking  FOREIGN KEY (booking_id)  REFERENCES bookings(booking_id) ON DELETE CASCADE,
  CONSTRAINT fk_tb_schedule FOREIGN KEY (schedule_id) REFERENCES trip_schedules(schedule_id),
  CONSTRAINT chk_tb_trav    CHECK (travelers > 0)
) ENGINE=InnoDB;

-- Names of each traveler on a trip booking
CREATE TABLE trip_travelers (
  traveler_id     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id      INT UNSIGNED NOT NULL,
  full_name       VARCHAR(100) NOT NULL,
  passport_or_id  VARCHAR(30),
  birth_date      DATE,
  CONSTRAINT fk_tt_booking FOREIGN KEY (booking_id) REFERENCES trip_bookings(booking_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE cancellation_policies (
  policy_id         SMALLINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_type      ENUM('hotel','trip') NOT NULL,
  min_hours_before  INT UNSIGNED NOT NULL,
  refund_percent    TINYINT UNSIGNED NOT NULL,
  UNIQUE KEY uq_policy (booking_type, min_hours_before),
  CONSTRAINT chk_policy_pct CHECK (refund_percent <= 100)
) ENGINE=InnoDB;

CREATE TABLE booking_cancellations (
  booking_id      INT UNSIGNED PRIMARY KEY,
  cancelled_by    INT UNSIGNED NULL,
  reason          VARCHAR(300),
  refund_percent  TINYINT UNSIGNED NOT NULL,
  refund_amount   DECIMAL(12,2) NOT NULL DEFAULT 0,
  cancelled_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_bc_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE,
  CONSTRAINT fk_bc_user    FOREIGN KEY (cancelled_by) REFERENCES users(user_id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE booking_status_history (
  history_id   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id   INT UNSIGNED NOT NULL,
  old_status   VARCHAR(20),
  new_status   VARCHAR(20) NOT NULL,
  changed_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_bsh_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- =====================================================================
-- النظام الفرعي (5): المدفوعات — Payments
-- =====================================================================
CREATE TABLE payment_methods (
  method_code  VARCHAR(20) PRIMARY KEY,                -- card / bank_transfer / cash / wallet
  name_ar      VARCHAR(50) NOT NULL,
  name_en      VARCHAR(50) NOT NULL,
  is_online    BOOLEAN NOT NULL DEFAULT FALSE,
  is_enabled   BOOLEAN NOT NULL DEFAULT TRUE
) ENGINE=InnoDB;

CREATE TABLE payments (
  payment_id       INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id       INT UNSIGNED NOT NULL,
  method_code      VARCHAR(20) NOT NULL,
  amount           DECIMAL(12,2) NOT NULL,
  currency         CHAR(3) NOT NULL DEFAULT 'EGP',
  status           ENUM('pending','paid','failed') NOT NULL DEFAULT 'pending',
  transaction_ref  VARCHAR(40) UNIQUE,
  card_last4       CHAR(4) NULL,                       -- never store full card number (PCI-DSS)
  paid_at          DATETIME NULL,
  confirmed_by     INT UNSIGNED NULL,                  -- admin who confirmed offline payment
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pay_booking FOREIGN KEY (booking_id)  REFERENCES bookings(booking_id),
  CONSTRAINT fk_pay_method  FOREIGN KEY (method_code) REFERENCES payment_methods(method_code),
  CONSTRAINT fk_pay_admin   FOREIGN KEY (confirmed_by) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT chk_pay_amount CHECK (amount > 0),
  INDEX idx_pay_booking (booking_id, status)
) ENGINE=InnoDB;

CREATE TABLE refunds (
  refund_id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  payment_id       INT UNSIGNED NOT NULL,
  amount           DECIMAL(12,2) NOT NULL,
  status           ENUM('pending','processed','rejected') NOT NULL DEFAULT 'processed',
  transaction_ref  VARCHAR(40) UNIQUE,
  processed_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ref_payment FOREIGN KEY (payment_id) REFERENCES payments(payment_id),
  CONSTRAINT chk_ref_amount CHECK (amount > 0)
) ENGINE=InnoDB;

CREATE TABLE invoices (
  invoice_id    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  invoice_no    VARCHAR(20) NOT NULL UNIQUE,
  booking_id    INT UNSIGNED NOT NULL UNIQUE,
  subtotal      DECIMAL(12,2) NOT NULL,
  tax_amount    DECIMAL(12,2) NOT NULL DEFAULT 0,
  total         DECIMAL(12,2) NOT NULL,
  issued_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_inv_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id)
) ENGINE=InnoDB;

-- =====================================================================
-- النظام الفرعي (6): الإدارة والمراقبة والتقييمات — Administration, Audit & Reviews
-- =====================================================================
CREATE TABLE audit_logs (
  log_id      BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NULL,
  action      VARCHAR(50) NOT NULL,
  entity      VARCHAR(30),
  entity_id   INT UNSIGNED,
  details     VARCHAR(500),
  ip_address  VARCHAR(45),
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE SET NULL,
  INDEX idx_audit_time (created_at)
) ENGINE=InnoDB;

CREATE TABLE reviews (
  review_id   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id  INT UNSIGNED NOT NULL UNIQUE,            -- one review per completed booking
  user_id     INT UNSIGNED NOT NULL,
  rating      TINYINT UNSIGNED NOT NULL,
  comment     VARCHAR(1000),
  is_visible  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_rev_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE,
  CONSTRAINT fk_rev_user    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT chk_rev_rating CHECK (rating BETWEEN 1 AND 5)
) ENGINE=InnoDB;

CREATE TABLE notifications (
  notification_id  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id          INT UNSIGNED NOT NULL,
  title            VARCHAR(150) NOT NULL,
  body             VARCHAR(500),
  is_read          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  INDEX idx_notif_user (user_id, is_read)
) ENGINE=InnoDB;

CREATE TABLE system_settings (
  setting_key    VARCHAR(50) PRIMARY KEY,
  setting_value  VARCHAR(255) NOT NULL,
  description    VARCHAR(255)
) ENGINE=InnoDB;
