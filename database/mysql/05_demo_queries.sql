-- =====================================================================
--  الملف 5: سيناريو تجريبي واستعلامات تقارير — Demo scenario & report queries
-- =====================================================================
USE hotel_tours_db;

-- 1) عميل يحجز غرفة مزدوجة في فندق النيل 3 ليالٍ (غرفتين)
CALL sp_create_hotel_booking(2, 2, CURDATE() + INTERVAL 10 DAY, CURDATE() + INTERVAL 13 DAY, 2, 3, @hb);
SELECT @hb AS hotel_booking_id, fn_room_available(2, CURDATE() + INTERVAL 10 DAY, CURDATE() + INTERVAL 13 DAY) AS double_rooms_left;

-- 2) الدفع بالبطاقة → يتأكد الحجز تلقائياً (Trigger)
CALL sp_record_payment(@hb, 'card', '4242', @p1);
SELECT booking_code, status, total_amount, paid_amount, balance_due FROM v_booking_balance WHERE booking_id = @hb;

-- 3) عميل يحجز رحلة نيلية لـ 2 مسافرين ويدفع بتحويل بنكي (معلّق)
CALL sp_create_trip_booking(3, 3, 2, @tb);
CALL sp_record_payment(@tb, 'bank_transfer', NULL, @p2);
SELECT booking_code, status, balance_due FROM v_booking_balance WHERE booking_id = @tb;

-- 4) الإدارة تؤكد استلام التحويل → الحجز مؤكد
CALL sp_confirm_payment(@p2, 1);
SELECT booking_code, status FROM bookings WHERE booking_id = @tb;
SELECT seats_left FROM v_trip_availability WHERE schedule_id = 3;

-- 5) العميل يلغي حجز الفندق (قبل 10 أيام → استرداد 100%)
CALL sp_cancel_booking(@hb, 2, 'Change of plans', NULL);
SELECT * FROM v_booking_balance WHERE booking_id = @hb;

-- 6) الإدارة تلغي حجز الرحلة باسترداد 50% → تُحرَّر المقاعد تلقائياً
CALL sp_cancel_booking(@tb, 1, 'Admin decision', 50);
SELECT seats_left FROM v_trip_availability WHERE schedule_id = 3;

-- ===================== تقارير =====================
SELECT * FROM v_monthly_revenue;
SELECT * FROM v_occupancy_today;
SELECT * FROM v_customer_summary;
SELECT booking_code, booking_type, status, item_en, start_date, total_amount, paid_amount FROM v_booking_details;
SELECT booking_id, old_status, new_status, changed_at FROM booking_status_history ORDER BY history_id;
-- سعر موسمي: سعر غرفة البحر الأحمر في الصيف مقابل الشتاء
SELECT fn_room_price(4, CONCAT(YEAR(CURDATE())+1,'-07-15')) AS summer_price, fn_room_price(4, CONCAT(YEAR(CURDATE())+1,'-01-15')) AS winter_price;
