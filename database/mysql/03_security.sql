-- =====================================================================
--  الملف 3: الأمان — أدوار وصلاحيات قاعدة البيانات لكل نظام فرعي
--  Database roles (least privilege).
--  ⚠ Passwords below are placeholders and are created EXPIRED: each account must
--    set a new password (ALTER USER ... IDENTIFIED BY '...') before it can be used.
--  ⚠ Accounts can only connect from localhost. For a separate app server,
--    replace 'localhost' with that server's IP (never '%') and enable REQUIRE SSL.
-- =====================================================================
USE hotel_tours_db;

DROP ROLE IF EXISTS role_app_customer, role_app_admin, role_reporting;
CREATE ROLE role_app_customer, role_app_admin, role_reporting;

-- واجهة العملاء: قراءة الكتالوج + إنشاء حجوزات ومدفوعات عبر الإجراءات فقط
GRANT SELECT ON hotel_tours_db.cities          TO role_app_customer;
GRANT SELECT ON hotel_tours_db.hotels          TO role_app_customer;
GRANT SELECT ON hotel_tours_db.hotel_images    TO role_app_customer;
GRANT SELECT ON hotel_tours_db.amenities       TO role_app_customer;
GRANT SELECT ON hotel_tours_db.hotel_amenities TO role_app_customer;
GRANT SELECT ON hotel_tours_db.room_types      TO role_app_customer;
GRANT SELECT ON hotel_tours_db.room_rates      TO role_app_customer;
GRANT SELECT ON hotel_tours_db.trips           TO role_app_customer;
GRANT SELECT ON hotel_tours_db.trip_itinerary  TO role_app_customer;
GRANT SELECT ON hotel_tours_db.v_trip_availability TO role_app_customer;
GRANT SELECT ON hotel_tours_db.cancellation_policies TO role_app_customer;
-- column-level rights: the web app can never set role_id / is_active (no privilege escalation)
GRANT SELECT ON hotel_tours_db.users TO role_app_customer;
GRANT INSERT (full_name, email, phone, password_hash, preferred_lang) ON hotel_tours_db.users TO role_app_customer;
GRANT UPDATE (full_name, phone, password_hash, preferred_lang, last_login_at, failed_logins, locked_until) ON hotel_tours_db.users TO role_app_customer;
GRANT SELECT, INSERT, UPDATE ON hotel_tours_db.password_resets TO role_app_customer;
GRANT SELECT ON hotel_tours_db.v_booking_details TO role_app_customer;
GRANT EXECUTE ON PROCEDURE hotel_tours_db.sp_create_hotel_booking TO role_app_customer;
GRANT EXECUTE ON PROCEDURE hotel_tours_db.sp_create_trip_booking  TO role_app_customer;
GRANT EXECUTE ON PROCEDURE hotel_tours_db.sp_record_payment       TO role_app_customer;
GRANT EXECUTE ON PROCEDURE hotel_tours_db.sp_cancel_booking       TO role_app_customer;
GRANT EXECUTE ON FUNCTION  hotel_tours_db.fn_room_available       TO role_app_customer;
GRANT EXECUTE ON FUNCTION  hotel_tours_db.fn_stay_price           TO role_app_customer;
GRANT INSERT ON hotel_tours_db.audit_logs    TO role_app_customer;
GRANT INSERT ON hotel_tours_db.login_attempts TO role_app_customer;
GRANT SELECT, INSERT, DELETE ON hotel_tours_db.user_sessions TO role_app_customer;

-- لوحة الإدارة: كل الصلاحيات على بيانات النظام (بدون تعديل الهيكل ولا GRANT ولا FILE)
GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON hotel_tours_db.* TO role_app_admin;

-- التقارير: قراءة فقط، وبدون جداول المستخدمين/الجلسات/كلمات المرور (password_hash لا يظهر للتقارير)
GRANT SELECT ON hotel_tours_db.roles TO role_reporting;
GRANT SELECT ON hotel_tours_db.cities TO role_reporting;
GRANT SELECT ON hotel_tours_db.hotels TO role_reporting;
GRANT SELECT ON hotel_tours_db.amenities TO role_reporting;
GRANT SELECT ON hotel_tours_db.hotel_amenities TO role_reporting;
GRANT SELECT ON hotel_tours_db.hotel_images TO role_reporting;
GRANT SELECT ON hotel_tours_db.room_types TO role_reporting;
GRANT SELECT ON hotel_tours_db.room_rates TO role_reporting;
GRANT SELECT ON hotel_tours_db.trips TO role_reporting;
GRANT SELECT ON hotel_tours_db.trip_itinerary TO role_reporting;
GRANT SELECT ON hotel_tours_db.trip_schedules TO role_reporting;
GRANT SELECT ON hotel_tours_db.bookings TO role_reporting;
GRANT SELECT ON hotel_tours_db.hotel_bookings TO role_reporting;
GRANT SELECT ON hotel_tours_db.trip_bookings TO role_reporting;
GRANT SELECT ON hotel_tours_db.trip_travelers TO role_reporting;
GRANT SELECT ON hotel_tours_db.cancellation_policies TO role_reporting;
GRANT SELECT ON hotel_tours_db.booking_cancellations TO role_reporting;
GRANT SELECT ON hotel_tours_db.booking_status_history TO role_reporting;
GRANT SELECT ON hotel_tours_db.payment_methods TO role_reporting;
GRANT SELECT ON hotel_tours_db.payments TO role_reporting;
GRANT SELECT ON hotel_tours_db.refunds TO role_reporting;
GRANT SELECT ON hotel_tours_db.invoices TO role_reporting;
GRANT SELECT ON hotel_tours_db.reviews TO role_reporting;
GRANT SELECT ON hotel_tours_db.notifications TO role_reporting;
GRANT SELECT ON hotel_tours_db.system_settings TO role_reporting;
GRANT SELECT ON hotel_tours_db.v_booking_balance TO role_reporting;
GRANT SELECT ON hotel_tours_db.v_booking_details TO role_reporting;
GRANT SELECT ON hotel_tours_db.v_monthly_revenue TO role_reporting;
GRANT SELECT ON hotel_tours_db.v_trip_availability TO role_reporting;
GRANT SELECT ON hotel_tours_db.v_occupancy_today TO role_reporting;
GRANT SELECT ON hotel_tours_db.v_customer_summary TO role_reporting;
GRANT SELECT ON hotel_tours_db.v_hotel_ratings TO role_reporting;

DROP USER IF EXISTS 'htms_web'@'%', 'htms_admin'@'%', 'htms_reports'@'%';
DROP USER IF EXISTS 'htms_web'@'localhost', 'htms_admin'@'localhost', 'htms_reports'@'localhost';
CREATE USER 'htms_web'@'localhost'     IDENTIFIED BY 'Change_Me_Web#2026'     PASSWORD EXPIRE;
CREATE USER 'htms_admin'@'localhost'   IDENTIFIED BY 'Change_Me_Admin#2026'   PASSWORD EXPIRE;
CREATE USER 'htms_reports'@'localhost' IDENTIFIED BY 'Change_Me_Reports#2026' PASSWORD EXPIRE;
GRANT role_app_customer TO 'htms_web'@'localhost';
GRANT role_app_admin    TO 'htms_admin'@'localhost';
GRANT role_reporting    TO 'htms_reports'@'localhost';
SET DEFAULT ROLE role_app_customer FOR 'htms_web'@'localhost';
SET DEFAULT ROLE role_app_admin    FOR 'htms_admin'@'localhost';
SET DEFAULT ROLE role_reporting    FOR 'htms_reports'@'localhost';
FLUSH PRIVILEGES;
