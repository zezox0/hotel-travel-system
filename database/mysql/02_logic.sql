-- =====================================================================
--  الملف 2: الدوال والـ Triggers والإجراءات المخزنة والـ Views
--  Functions, triggers, stored procedures & reporting views
-- =====================================================================
USE hotel_tours_db;
DELIMITER $$

-- ---------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------
-- عدد الغرف المتاحة من نوع معين في فترة معينة
CREATE FUNCTION fn_room_available(p_room_type INT UNSIGNED, p_in DATE, p_out DATE)
RETURNS INT READS SQL DATA
BEGIN
  DECLARE v_total INT DEFAULT 0;
  DECLARE v_used  INT DEFAULT 0;
  SELECT total_units INTO v_total FROM room_types WHERE room_type_id = p_room_type;
  SELECT COALESCE(SUM(hb.rooms_count),0) INTO v_used
    FROM hotel_bookings hb JOIN bookings b ON b.booking_id = hb.booking_id
   WHERE hb.room_type_id = p_room_type AND b.status IN ('pending','confirmed')
     AND hb.check_in < p_out AND hb.check_out > p_in;
  RETURN GREATEST(v_total - v_used, 0);
END$$

-- سعر الليلة في تاريخ معين (السعر الموسمي إن وجد، وإلا السعر الأساسي)
CREATE FUNCTION fn_room_price(p_room_type INT UNSIGNED, p_date DATE)
RETURNS DECIMAL(10,2) READS SQL DATA
BEGIN
  DECLARE v_price DECIMAL(10,2);
  SELECT price INTO v_price FROM room_rates
   WHERE room_type_id = p_room_type AND p_date BETWEEN start_date AND end_date
   ORDER BY rate_id DESC LIMIT 1;
  IF v_price IS NULL THEN
    SELECT base_price INTO v_price FROM room_types WHERE room_type_id = p_room_type;
  END IF;
  RETURN v_price;
END$$

-- إجمالي سعر الإقامة لغرفة واحدة (مجموع أسعار الليالي)
CREATE FUNCTION fn_stay_price(p_room_type INT UNSIGNED, p_in DATE, p_out DATE)
RETURNS DECIMAL(12,2) READS SQL DATA
BEGIN
  DECLARE v_d DATE DEFAULT p_in;
  DECLARE v_sum DECIMAL(12,2) DEFAULT 0;
  WHILE v_d < p_out DO
    SET v_sum = v_sum + fn_room_price(p_room_type, v_d);
    SET v_d = DATE_ADD(v_d, INTERVAL 1 DAY);
  END WHILE;
  RETURN v_sum;
END$$

-- نسبة الاسترداد حسب سياسة الإلغاء والوقت المتبقي
CREATE FUNCTION fn_refund_percent(p_type VARCHAR(10), p_start DATE)
RETURNS INT READS SQL DATA
BEGIN
  DECLARE v_hours INT;
  DECLARE v_pct INT;
  SET v_hours = TIMESTAMPDIFF(HOUR, NOW(), TIMESTAMP(p_start, '12:00:00'));
  IF v_hours <= 0 THEN RETURN -1; END IF;                -- -1 = cancellation not allowed
  SELECT refund_percent INTO v_pct FROM cancellation_policies
   WHERE booking_type = p_type AND min_hours_before <= v_hours
   ORDER BY min_hours_before DESC LIMIT 1;
  RETURN COALESCE(v_pct, 0);
END$$

-- ---------------------------------------------------------------------
-- Triggers — قواعد سلامة البيانات
-- ---------------------------------------------------------------------
-- منع الحجز الزائد للغرف
CREATE TRIGGER trg_hb_before_insert BEFORE INSERT ON hotel_bookings
FOR EACH ROW
BEGIN
  IF fn_room_available(NEW.room_type_id, NEW.check_in, NEW.check_out) < NEW.rooms_count THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'No availability for the selected room type and dates';
  END IF;
  IF NEW.guests > NEW.rooms_count * (SELECT capacity FROM room_types WHERE room_type_id = NEW.room_type_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Guests exceed room capacity';
  END IF;
  SET NEW.nights = DATEDIFF(NEW.check_out, NEW.check_in);
END$$

-- منع الحجز الزائد لمقاعد الرحلة وتحديث المقاعد المحجوزة
CREATE TRIGGER trg_tb_before_insert BEFORE INSERT ON trip_bookings
FOR EACH ROW
BEGIN
  DECLARE v_left INT; DECLARE v_status VARCHAR(10);
  SELECT capacity - seats_booked, status INTO v_left, v_status FROM trip_schedules WHERE schedule_id = NEW.schedule_id FOR UPDATE;
  IF v_status <> 'open' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Schedule is not open for booking'; END IF;
  IF v_left < NEW.travelers THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not enough seats on this schedule'; END IF;
END$$

CREATE TRIGGER trg_tb_after_insert AFTER INSERT ON trip_bookings
FOR EACH ROW
  UPDATE trip_schedules SET seats_booked = seats_booked + NEW.travelers WHERE schedule_id = NEW.schedule_id$$

-- سجل تغيّر حالة الحجز + تحرير المقاعد عند الإلغاء
CREATE TRIGGER trg_bookings_after_insert AFTER INSERT ON bookings
FOR EACH ROW
  INSERT INTO booking_status_history (booking_id, old_status, new_status) VALUES (NEW.booking_id, NULL, NEW.status)$$

CREATE TRIGGER trg_bookings_after_update AFTER UPDATE ON bookings
FOR EACH ROW
BEGIN
  IF NEW.status <> OLD.status THEN
    INSERT INTO booking_status_history (booking_id, old_status, new_status) VALUES (NEW.booking_id, OLD.status, NEW.status);
    IF NEW.status = 'cancelled' AND NEW.booking_type = 'trip' THEN
      UPDATE trip_schedules s JOIN trip_bookings tb ON tb.schedule_id = s.schedule_id
         SET s.seats_booked = s.seats_booked - tb.travelers
       WHERE tb.booking_id = NEW.booking_id;
    END IF;
  END IF;
END$$

-- تأكيد الحجز تلقائياً عند اكتمال الدفع
CREATE TRIGGER trg_payments_after_update AFTER UPDATE ON payments
FOR EACH ROW
BEGIN
  IF NEW.status = 'paid' AND OLD.status <> 'paid' THEN
    UPDATE bookings b SET b.status = 'confirmed'
     WHERE b.booking_id = NEW.booking_id AND b.status = 'pending'
       AND (SELECT SUM(amount) FROM payments WHERE booking_id = NEW.booking_id AND status = 'paid') >= b.total_amount;
  END IF;
END$$

CREATE TRIGGER trg_payments_after_insert AFTER INSERT ON payments
FOR EACH ROW
BEGIN
  IF NEW.status = 'paid' THEN
    UPDATE bookings b SET b.status = 'confirmed'
     WHERE b.booking_id = NEW.booking_id AND b.status = 'pending'
       AND (SELECT SUM(amount) FROM payments WHERE booking_id = NEW.booking_id AND status = 'paid') >= b.total_amount;
  END IF;
END$$

-- ---------------------------------------------------------------------
-- Stored procedures — العمليات الأساسية
-- ---------------------------------------------------------------------
CREATE PROCEDURE sp_create_hotel_booking(
  IN p_user INT UNSIGNED, IN p_room_type INT UNSIGNED, IN p_in DATE, IN p_out DATE,
  IN p_rooms TINYINT UNSIGNED, IN p_guests TINYINT UNSIGNED, OUT p_booking_id INT UNSIGNED)
BEGIN
  DECLARE v_total DECIMAL(12,2);
  DECLARE v_lock INT UNSIGNED;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
  IF p_in < CURDATE() OR p_out <= p_in THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid dates'; END IF;
  START TRANSACTION;
    SELECT room_type_id INTO v_lock FROM room_types WHERE room_type_id = p_room_type AND is_active FOR UPDATE; -- serialize per room type
    IF v_lock IS NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Room type not available'; END IF;
    SET v_total = fn_stay_price(p_room_type, p_in, p_out) * p_rooms;
    INSERT INTO bookings (booking_code, user_id, booking_type, total_amount, start_date)
    VALUES (CONCAT('HB-', UPPER(LEFT(REPLACE(UUID(),'-',''), 8))), p_user, 'hotel', v_total, p_in);
    SET p_booking_id = LAST_INSERT_ID();
    INSERT INTO hotel_bookings (booking_id, room_type_id, check_in, check_out, rooms_count, guests, nights, price_per_night)
    VALUES (p_booking_id, p_room_type, p_in, p_out, p_rooms, p_guests, DATEDIFF(p_out, p_in),
            ROUND(v_total / p_rooms / DATEDIFF(p_out, p_in), 2));
  COMMIT;
END$$

CREATE PROCEDURE sp_create_trip_booking(
  IN p_user INT UNSIGNED, IN p_schedule INT UNSIGNED, IN p_travelers TINYINT UNSIGNED, OUT p_booking_id INT UNSIGNED)
BEGIN
  DECLARE v_price DECIMAL(10,2); DECLARE v_dep DATE;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
  START TRANSACTION;
    SELECT COALESCE(s.price_override, t.price_per_person), s.departure_date INTO v_price, v_dep
      FROM trip_schedules s JOIN trips t ON t.trip_id = s.trip_id WHERE s.schedule_id = p_schedule FOR UPDATE;
    IF v_dep IS NULL OR v_dep <= CURDATE() THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Schedule not available'; END IF;
    INSERT INTO bookings (booking_code, user_id, booking_type, total_amount, start_date)
    VALUES (CONCAT('TB-', UPPER(LEFT(REPLACE(UUID(),'-',''), 8))), p_user, 'trip', v_price * p_travelers, v_dep);
    SET p_booking_id = LAST_INSERT_ID();
    INSERT INTO trip_bookings (booking_id, schedule_id, travelers, price_per_person) VALUES (p_booking_id, p_schedule, p_travelers, v_price);
  COMMIT;
END$$

-- تسجيل دفعة: البطاقة تُسجّل مدفوعة فوراً، التحويل/الكاش يُسجّل معلّق لحين تأكيد الإدارة
CREATE PROCEDURE sp_record_payment(IN p_booking INT UNSIGNED, IN p_method VARCHAR(20), IN p_card_last4 CHAR(4), OUT p_payment_id INT UNSIGNED)
BEGIN
  DECLARE v_due DECIMAL(12,2); DECLARE v_status VARCHAR(20); DECLARE v_online BOOLEAN;
  SELECT b.total_amount - COALESCE((SELECT SUM(amount) FROM payments WHERE booking_id = b.booking_id AND status = 'paid'),0), b.status
    INTO v_due, v_status FROM bookings b WHERE b.booking_id = p_booking;
  IF v_status NOT IN ('pending','confirmed') OR v_due <= 0 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Nothing to pay'; END IF;
  SELECT is_online INTO v_online FROM payment_methods WHERE method_code = p_method AND is_enabled;
  IF v_online IS NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payment method not available'; END IF;
  INSERT INTO payments (booking_id, method_code, amount, status, transaction_ref, card_last4, paid_at)
  VALUES (p_booking, p_method, v_due, IF(v_online, 'paid', 'pending'), CONCAT('TX-', UPPER(LEFT(REPLACE(UUID(),'-',''), 10))),
          p_card_last4, IF(v_online, NOW(), NULL));
  SET p_payment_id = LAST_INSERT_ID();
END$$

CREATE PROCEDURE sp_confirm_payment(IN p_payment INT UNSIGNED, IN p_admin INT UNSIGNED)
BEGIN
  UPDATE payments SET status = 'paid', paid_at = NOW(), confirmed_by = p_admin WHERE payment_id = p_payment AND status = 'pending';
  IF ROW_COUNT() = 0 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payment not pending'; END IF;
  INSERT INTO audit_logs (user_id, action, entity, entity_id) VALUES (p_admin, 'payment.confirm', 'payment', p_payment);
END$$

-- إلغاء حجز مع حساب الاسترداد حسب السياسة (p_force_pct للإدارة، NULL = حسب السياسة)
CREATE PROCEDURE sp_cancel_booking(IN p_booking INT UNSIGNED, IN p_by INT UNSIGNED, IN p_reason VARCHAR(300), IN p_force_pct INT)
BEGIN
  DECLARE v_type VARCHAR(10); DECLARE v_start DATE; DECLARE v_status VARCHAR(20);
  DECLARE v_pct INT; DECLARE v_paid DECIMAL(12,2); DECLARE v_refund DECIMAL(12,2); DECLARE v_pay INT UNSIGNED;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
  START TRANSACTION;
    SELECT booking_type, start_date, status INTO v_type, v_start, v_status FROM bookings WHERE booking_id = p_booking FOR UPDATE;
    IF v_status NOT IN ('pending','confirmed') THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Booking cannot be cancelled'; END IF;
    SET v_pct = COALESCE(p_force_pct, fn_refund_percent(v_type, v_start));
    IF v_pct < 0 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Cancellation window has passed'; END IF;
    SELECT COALESCE(SUM(amount),0), MAX(payment_id) INTO v_paid, v_pay FROM payments WHERE booking_id = p_booking AND status = 'paid';
    SET v_refund = ROUND(v_paid * v_pct / 100, 2);
    UPDATE bookings SET status = 'cancelled' WHERE booking_id = p_booking;
    UPDATE payments SET status = 'failed' WHERE booking_id = p_booking AND status = 'pending';
    INSERT INTO booking_cancellations (booking_id, cancelled_by, reason, refund_percent, refund_amount)
    VALUES (p_booking, p_by, p_reason, v_pct, v_refund);
    IF v_refund > 0 THEN
      INSERT INTO refunds (payment_id, amount, transaction_ref) VALUES (v_pay, v_refund, CONCAT('RF-', UPPER(LEFT(REPLACE(UUID(),'-',''), 10))));
    END IF;
  COMMIT;
  SELECT v_pct AS refund_percent, v_refund AS refund_amount;
END$$

-- تحويل الحجوزات المنتهية إلى مكتملة (يمكن جدولتها بـ EVENT)
CREATE PROCEDURE sp_complete_past_bookings()
BEGIN
  UPDATE bookings b LEFT JOIN hotel_bookings hb ON hb.booking_id = b.booking_id
                    LEFT JOIN trip_bookings tb ON tb.booking_id = b.booking_id
                    LEFT JOIN trip_schedules s ON s.schedule_id = tb.schedule_id
     SET b.status = 'completed'
   WHERE b.status = 'confirmed' AND COALESCE(hb.check_out, s.return_date) < CURDATE();
END$$

DELIMITER ;

-- ---------------------------------------------------------------------
-- Views — التقارير
-- ---------------------------------------------------------------------
CREATE VIEW v_booking_balance AS
SELECT b.booking_id, b.booking_code, b.status, b.total_amount,
       COALESCE(p.paid,0) AS paid_amount, COALESCE(r.refunded,0) AS refunded_amount,
       CASE WHEN b.status = 'cancelled' THEN 0 ELSE GREATEST(b.total_amount - COALESCE(p.paid,0),0) END AS balance_due
FROM bookings b
LEFT JOIN (SELECT booking_id, SUM(amount) paid FROM payments WHERE status='paid' GROUP BY booking_id) p ON p.booking_id = b.booking_id
LEFT JOIN (SELECT py.booking_id, SUM(rf.amount) refunded FROM refunds rf JOIN payments py ON py.payment_id = rf.payment_id
           WHERE rf.status='processed' GROUP BY py.booking_id) r ON r.booking_id = b.booking_id;

CREATE VIEW v_booking_details AS
SELECT b.booking_id, b.booking_code, b.booking_type, b.status, b.created_at, u.user_id, u.full_name, u.email,
       COALESCE(h.name_en, t.title_en) AS item_en, COALESCE(h.name_ar, t.title_ar) AS item_ar,
       COALESCE(hb.check_in, s.departure_date) AS start_date, COALESCE(hb.check_out, s.return_date) AS end_date,
       COALESCE(hb.guests, tb.travelers) AS persons, b.total_amount, bal.paid_amount, bal.balance_due
FROM bookings b
JOIN users u ON u.user_id = b.user_id
JOIN v_booking_balance bal ON bal.booking_id = b.booking_id
LEFT JOIN hotel_bookings hb ON hb.booking_id = b.booking_id
LEFT JOIN room_types rt ON rt.room_type_id = hb.room_type_id
LEFT JOIN hotels h ON h.hotel_id = rt.hotel_id
LEFT JOIN trip_bookings tb ON tb.booking_id = b.booking_id
LEFT JOIN trip_schedules s ON s.schedule_id = tb.schedule_id
LEFT JOIN trips t ON t.trip_id = s.trip_id;

CREATE VIEW v_monthly_revenue AS
SELECT ym, SUM(collected) AS collected, SUM(refunded) AS refunded, SUM(collected) - SUM(refunded) AS net_revenue
FROM (
  SELECT DATE_FORMAT(paid_at, '%Y-%m') ym, amount collected, 0 refunded FROM payments WHERE status = 'paid'
  UNION ALL
  SELECT DATE_FORMAT(processed_at, '%Y-%m'), 0, amount FROM refunds WHERE status = 'processed'
) x GROUP BY ym;

CREATE VIEW v_trip_availability AS
SELECT s.schedule_id, t.trip_id, t.title_en, t.title_ar, s.departure_date, s.return_date, s.capacity, s.seats_booked,
       s.capacity - s.seats_booked AS seats_left, COALESCE(s.price_override, t.price_per_person) AS price, s.status
FROM trip_schedules s JOIN trips t ON t.trip_id = s.trip_id;

CREATE VIEW v_occupancy_today AS
SELECT h.hotel_id, h.name_en, h.name_ar, SUM(rt.total_units) AS total_rooms,
       COALESCE(SUM(occ.used),0) AS occupied,
       ROUND(COALESCE(SUM(occ.used),0) / NULLIF(SUM(rt.total_units),0) * 100, 1) AS occupancy_pct
FROM hotels h JOIN room_types rt ON rt.hotel_id = h.hotel_id
LEFT JOIN (SELECT hb.room_type_id, SUM(hb.rooms_count) used FROM hotel_bookings hb JOIN bookings b ON b.booking_id = hb.booking_id
           WHERE b.status IN ('pending','confirmed') AND hb.check_in <= CURDATE() AND hb.check_out > CURDATE()
           GROUP BY hb.room_type_id) occ ON occ.room_type_id = rt.room_type_id
GROUP BY h.hotel_id, h.name_en, h.name_ar;

CREATE VIEW v_customer_summary AS
SELECT u.user_id, u.full_name, u.email, COUNT(b.booking_id) AS bookings,
       SUM(b.status = 'cancelled') AS cancelled, COALESCE(SUM(bal.paid_amount - bal.refunded_amount),0) AS net_spent,
       MAX(b.created_at) AS last_booking_at
FROM users u LEFT JOIN bookings b ON b.user_id = u.user_id LEFT JOIN v_booking_balance bal ON bal.booking_id = b.booking_id
WHERE u.role_id = 1 GROUP BY u.user_id, u.full_name, u.email;

CREATE VIEW v_hotel_ratings AS
SELECT h.hotel_id, h.name_en, h.name_ar, ROUND(AVG(r.rating),2) AS avg_rating, COUNT(r.review_id) AS reviews
FROM hotels h
LEFT JOIN room_types rt ON rt.hotel_id = h.hotel_id
LEFT JOIN hotel_bookings hb ON hb.room_type_id = rt.room_type_id
LEFT JOIN reviews r ON r.booking_id = hb.booking_id AND r.is_visible
GROUP BY h.hotel_id, h.name_en, h.name_ar;
