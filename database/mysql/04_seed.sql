-- =====================================================================
--  الملف 4: بيانات تجريبية — Sample data
--  Passwords: admin@hotel.com / Admin@123 , demo@example.com / Demo@123 (bcrypt)
-- =====================================================================
USE hotel_tours_db;

INSERT INTO roles VALUES (1,'customer','عميل','Customer'),(2,'admin','مدير','Administrator'),(3,'staff','موظف','Staff');

INSERT INTO users (role_id, full_name, email, phone, password_hash, preferred_lang) VALUES
 (2,'System Admin','admin@hotel.com','01000000000','$2b$12$6FPeXezuW2aXhkaOOzd0deK3t7oYLaDGKRw5poQC0jNDLQp0xinWG','ar'),
 (1,'أحمد محمد','demo@example.com','01111111111','$2b$12$opph2LUWufXNrrwFwBpnQuxG1s0QpFDAdZ2T0HJ4Lljve533lxrwe','ar'),
 (1,'Sara Ali','sara@example.com','01222222222','$2b$12$opph2LUWufXNrrwFwBpnQuxG1s0QpFDAdZ2T0HJ4Lljve533lxrwe','en');

INSERT INTO cities (name_ar, name_en) VALUES ('القاهرة','Cairo'),('الغردقة','Hurghada'),('الأقصر','Luxor'),
 ('شرم الشيخ','Sharm El Sheikh'),('الإسكندرية','Alexandria'),('أسوان','Aswan'),('الجيزة','Giza');
INSERT INTO cities (name_ar, name_en, country_ar, country_en) VALUES ('دبي','Dubai','الإمارات','UAE');

INSERT INTO amenities (code, name_ar, name_en) VALUES ('wifi','واي فاي','Wi-Fi'),('pool','حمام سباحة','Pool'),('spa','سبا','Spa'),
 ('gym','صالة رياضية','Gym'),('restaurant','مطعم','Restaurant'),('parking','موقف سيارات','Parking'),('beach','شاطئ خاص','Private beach');

INSERT INTO hotels (city_id, name_ar, name_en, address, stars, description_ar, description_en) VALUES
 (1,'فندق النيل جراند','Nile Grand Hotel','كورنيش النيل، جاردن سيتي',5,'فندق فاخر على ضفاف النيل.','Luxury hotel on the Nile.'),
 (2,'منتجع البحر الأحمر','Red Sea Resort','طريق المطار',5,'منتجع شاطئي متكامل.','All-inclusive beach resort.'),
 (3,'فندق الأقصر بالاس','Luxor Palace Hotel','شارع الكورنيش',4,'قريب من معبد الأقصر.','Close to Luxor Temple.'),
 (4,'شرم باي ريزورت','Sharm Bay Resort','خليج نعمة',4,'إطلالة على خليج نعمة.','Naama Bay views.'),
 (5,'فندق الإسكندرية بلازا','Alexandria Plaza','ستانلي',3,'فندق عصري على البحر.','Modern seafront hotel.');

INSERT INTO hotel_amenities VALUES (1,1),(1,2),(1,3),(1,4),(1,5),(2,1),(2,2),(2,7),(2,5),(3,1),(3,2),(3,5),(4,1),(4,2),(4,7),(5,1),(5,5),(5,6);

INSERT INTO room_types (hotel_id, name_ar, name_en, category, capacity, base_price, total_units) VALUES
 (1,'غرفة مفردة','Single Room','single',1,1760,10),(1,'غرفة مزدوجة','Double Room','double',2,2200,15),(1,'جناح عائلي','Family Suite','family',4,4400,5),
 (2,'غرفة مزدوجة','Double Room','double',2,3000,20),(2,'جناح','Suite','suite',3,6000,4),
 (3,'غرفة مزدوجة','Double Room','double',2,1400,12),(4,'غرفة مزدوجة','Double Room','double',2,1800,18),(5,'غرفة مفردة','Single Room','single',1,900,8);

-- Seasonal price: Red Sea double room is more expensive in summer
INSERT INTO room_rates (room_type_id, start_date, end_date, price, label) VALUES
 (4, CONCAT(YEAR(CURDATE())+1,'-07-01'), CONCAT(YEAR(CURDATE())+1,'-08-31'), 3900, 'Summer');

INSERT INTO trips (city_id, title_ar, title_en, destination_ar, destination_en, duration_days, price_per_person) VALUES
 (7,'جولة الأهرامات والمتحف الكبير','Pyramids & Grand Museum Tour','الجيزة','Giza',1,1200),
 (3,'رحلة نيلية من الأقصر لأسوان','Nile Cruise Luxor to Aswan','الأقصر - أسوان','Luxor - Aswan',5,14500),
 (4,'غطس في رأس محمد','Ras Mohammed Diving','شرم الشيخ','Sharm El Sheikh',1,1900),
 (8,'دبي العصرية','Modern Dubai','دبي','Dubai',4,22000);

INSERT INTO trip_itinerary (trip_id, day_number, title_ar, title_en) VALUES
 (2,1,'الوصول للأقصر ومعبد الكرنك','Arrive Luxor, Karnak Temple'),(2,2,'وادي الملوك','Valley of the Kings'),
 (2,3,'إدفو وكوم أمبو','Edfu & Kom Ombo'),(2,4,'أسوان والسد العالي','Aswan & High Dam'),(2,5,'معبد فيلة والعودة','Philae Temple & return');

INSERT INTO trip_schedules (trip_id, departure_date, return_date, capacity) VALUES
 (1, CURDATE() + INTERVAL 10 DAY, CURDATE() + INTERVAL 10 DAY, 30),
 (1, CURDATE() + INTERVAL 24 DAY, CURDATE() + INTERVAL 24 DAY, 30),
 (2, CURDATE() + INTERVAL 15 DAY, CURDATE() + INTERVAL 19 DAY, 20),
 (3, CURDATE() + INTERVAL 5 DAY,  CURDATE() + INTERVAL 5 DAY, 12),
 (4, CURDATE() + INTERVAL 40 DAY, CURDATE() + INTERVAL 43 DAY, 25);

INSERT INTO cancellation_policies (booking_type, min_hours_before, refund_percent) VALUES
 ('hotel',72,100),('hotel',24,50),('hotel',0,0),('trip',168,100),('trip',72,50),('trip',0,0);

INSERT INTO payment_methods VALUES ('card','بطاقة ائتمان','Credit card',TRUE,TRUE),('bank_transfer','تحويل بنكي','Bank transfer',FALSE,TRUE),
 ('cash','نقداً','Cash',FALSE,TRUE),('wallet','محفظة إلكترونية','E-wallet',TRUE,FALSE);

INSERT INTO system_settings VALUES ('currency','EGP','Default currency'),('tax_percent','14','VAT %'),
 ('default_lang','ar','Default UI language'),('support_email','support@example.com','Support contact');
