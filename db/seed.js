/* Seeds demo data. Run: npm run seed   (use --reset to wipe first) */
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

if (process.argv.includes('--reset')) {
  const p = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db');
  for (const f of [p, p + '-wal', p + '-shm']) if (fs.existsSync(f)) fs.unlinkSync(f);
}
const db = require('./index');

const PROD = process.env.NODE_ENV === 'production';

/** Production must never run with the public demo password. */
function assertNoDefaultAdmin() {
  if (!PROD) return;
  const a = db.prepare(`SELECT password_hash FROM users WHERE email='admin@hotel.com'`).get();
  if (a && bcrypt.compareSync('Admin@123', a.password_hash)) {
    console.error('[security] Refusing to start in production: admin@hotel.com still uses the demo password. Change it first.');
    process.exit(1);
  }
}

function seed() {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) {
    assertNoDefaultAdmin();
    console.log('Database already seeded.');
    return;
  }
  let adminEmail = 'admin@hotel.com', adminPass = 'Admin@123';
  if (PROD) { // production: admin comes from env, no demo customer, nothing printed
    adminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    adminPass = process.env.ADMIN_PASSWORD || '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(adminEmail) || adminPass.length < 12 || !/[A-Za-z]/.test(adminPass) || !/\d/.test(adminPass)) {
      console.error('[security] First production start needs ADMIN_EMAIL and a strong ADMIN_PASSWORD (12+ chars, letters & digits) in .env');
      process.exit(1);
    }
  }
  const U = 'https://images.unsplash.com/';
  const img = (id) => `${U}${id}?auto=format&fit=crop&w=1000&q=70`;

  const tx = db.transaction(() => {
    const addUser = db.prepare(`INSERT INTO users (full_name,email,phone,password_hash,role,preferred_lang) VALUES (?,?,?,?,?,?)`);
    addUser.run('System Admin', adminEmail, '01000000000', bcrypt.hashSync(adminPass, 12), 'admin', 'ar');
    if (!PROD) addUser.run('أحمد محمد', 'demo@example.com', '01111111111', bcrypt.hashSync('Demo@123', 12), 'customer', 'ar');

    const hotels = [
      ['فندق النيل جراند', 'Nile Grand Hotel', 'القاهرة', 'Cairo', 'كورنيش النيل، جاردن سيتي', 5, 'wifi,pool,spa,gym,restaurant,parking',
        'فندق فاخر على ضفاف النيل بإطلالات بانورامية ومطاعم عالمية.', 'A luxury hotel on the Nile with panoramic views and world-class dining.', 'photo-1566073771259-6a8506099945'],
      ['منتجع البحر الأحمر', 'Red Sea Resort', 'الغردقة', 'Hurghada', 'طريق المطار، الغردقة', 5, 'wifi,pool,beach,spa,restaurant',
        'منتجع شاطئي متكامل مع شاطئ خاص وأنشطة غطس.', 'All-inclusive beach resort with a private beach and diving activities.', 'photo-1520250497591-112f2f40a3f4'],
      ['فندق الأقصر بالاس', 'Luxor Palace Hotel', 'الأقصر', 'Luxor', 'شارع الكورنيش، الأقصر', 4, 'wifi,pool,restaurant,parking',
        'فندق تاريخي بالقرب من معبد الأقصر والكرنك.', 'A historic hotel close to Luxor and Karnak temples.', 'photo-1542314831-068cd1dbfeeb'],
      ['شرم باي ريزورت', 'Sharm Bay Resort', 'شرم الشيخ', 'Sharm El Sheikh', 'خليج نعمة', 4, 'wifi,pool,beach,gym',
        'إطلالة رائعة على خليج نعمة وقريب من الأسواق.', 'Great views of Naama Bay, close to the markets.', 'photo-1571896349842-33c89424de2d'],
      ['فندق الإسكندرية بلازا', 'Alexandria Plaza', 'الإسكندرية', 'Alexandria', 'طريق الكورنيش، ستانلي', 3, 'wifi,restaurant,parking',
        'فندق عصري على البحر المتوسط بأسعار مناسبة.', 'Modern Mediterranean hotel at great prices.', 'photo-1551882547-ff40c63fe5fa'],
      ['أسوان نوبيان لودج', 'Aswan Nubian Lodge', 'أسوان', 'Aswan', 'جزيرة الفنتين', 4, 'wifi,pool,restaurant',
        'تجربة نوبية أصيلة على ضفاف النيل.', 'An authentic Nubian experience on the Nile banks.', 'photo-1582719508461-905c673771fd'],
    ];
    const addHotel = db.prepare(`INSERT INTO hotels (name_ar,name_en,city_ar,city_en,address,stars,amenities,description_ar,description_en,image_url) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const addImg = db.prepare(`INSERT INTO hotel_images (hotel_id,image_url,sort_order) VALUES (?,?,?)`);
    const addRoom = db.prepare(`INSERT INTO rooms (hotel_id,name_ar,name_en,room_type,capacity,price_per_night,total_units,description_ar,description_en,image_url) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const roomImgs = ['photo-1631049307264-da0ec9d70304', 'photo-1590490360182-c33d57733427', 'photo-1618773928121-c32242e63f39', 'photo-1582719478250-c89cae4dc85b'];
    hotels.forEach((h, i) => {
      const id = addHotel.run(...h.slice(0, 9), img(h[9])).lastInsertRowid;
      addImg.run(id, img(roomImgs[i % 4]), 1);
      addImg.run(id, img(roomImgs[(i + 1) % 4]), 2);
      const base = [2200, 3000, 1400, 1800, 900, 1500][i];
      addRoom.run(id, 'غرفة مفردة', 'Single Room', 'single', 1, base * 0.8, 10, 'غرفة مريحة لشخص واحد.', 'Comfortable room for one guest.', img(roomImgs[0]));
      addRoom.run(id, 'غرفة مزدوجة', 'Double Room', 'double', 2, base, 15, 'سرير كبير أو سريرين منفصلين.', 'King bed or twin beds.', img(roomImgs[1]));
      addRoom.run(id, 'جناح عائلي', 'Family Suite', 'family', 4, base * 2, 5, 'جناح واسع مع غرفة معيشة.', 'Spacious suite with living area.', img(roomImgs[2]));
    });

    const trips = [
      ['جولة الأهرامات والمتحف الكبير', 'Pyramids & Grand Museum Tour', 'الجيزة', 'Giza', 1, 1200,
        'زيارة أهرامات الجيزة وأبو الهول والمتحف المصري الكبير مع مرشد سياحي.', 'Visit the Giza Pyramids, the Sphinx and the Grand Egyptian Museum with a guide.',
        'مواصلات، تذاكر دخول، مرشد، غداء', 'Transport, entry tickets, guide, lunch', 'photo-1539650116574-8efeb43e2750'],
      ['رحلة نيلية من الأقصر لأسوان', 'Nile Cruise Luxor to Aswan', 'الأقصر - أسوان', 'Luxor - Aswan', 5, 14500,
        'رحلة نيلية فاخرة لمدة ٥ أيام تشمل المعابد الأثرية.', 'A 5-day luxury Nile cruise including ancient temples.',
        'إقامة كاملة، وجبات، زيارات، مرشد', 'Full board, meals, visits, guide', 'photo-1568322445389-f64ac2515020'],
      ['سفاري الصحراء البيضاء', 'White Desert Safari', 'الفرافرة', 'Farafra', 2, 4800,
        'مغامرة تخييم في الصحراء البيضاء وجولة بسيارات الدفع الرباعي.', 'Camping adventure in the White Desert with 4x4 tours.',
        'سيارات 4x4، تخييم، وجبات', '4x4 cars, camping, meals', 'photo-1509316785289-025f5b846b35'],
      ['غطس في رأس محمد', 'Ras Mohammed Diving', 'شرم الشيخ', 'Sharm El Sheikh', 1, 1900,
        'رحلة بحرية ليوم كامل للغطس والسنوركل في محمية رأس محمد.', 'Full-day boat trip for diving and snorkeling in Ras Mohammed.',
        'قارب، معدات، غداء', 'Boat, equipment, lunch', 'photo-1544551763-46a013bb70d5'],
      ['جولة الإسكندرية التاريخية', 'Historic Alexandria Tour', 'الإسكندرية', 'Alexandria', 1, 950,
        'قلعة قايتباي، مكتبة الإسكندرية، والمسرح الروماني.', 'Qaitbay Citadel, Bibliotheca Alexandrina and the Roman Theatre.',
        'مواصلات، تذاكر، مرشد', 'Transport, tickets, guide', 'photo-1600520611035-84157ad4084d'],
      ['دبي العصرية', 'Modern Dubai', 'دبي', 'Dubai', 4, 22000,
        'برج خليفة، دبي مول، رحلة سفاري، وجولة بحرية.', 'Burj Khalifa, Dubai Mall, desert safari and a dhow cruise.',
        'طيران، فندق ٤ نجوم، جولات', 'Flights, 4-star hotel, tours', 'photo-1512453979798-5ea266f8880c'],
    ];
    const addTrip = db.prepare(`INSERT INTO trips (title_ar,title_en,destination_ar,destination_en,duration_days,price_per_person,description_ar,description_en,includes_ar,includes_en,image_url) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    const addSched = db.prepare(`INSERT INTO trip_schedules (trip_id,departure_date,return_date,capacity) VALUES (?,?,?,?)`);
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
    trips.forEach((t, i) => {
      const id = addTrip.run(...t.slice(0, 10), img(t[10])).lastInsertRowid;
      for (const offset of [7 + i, 21 + i, 45 + i]) addSched.run(id, day(offset), day(offset + t[4] - 1), 30);
    });

    const addPol = db.prepare(`INSERT INTO cancellation_policies (booking_type,min_hours_before,refund_percent) VALUES (?,?,?)`);
    [['hotel', 72, 100], ['hotel', 24, 50], ['hotel', 0, 0], ['trip', 168, 100], ['trip', 72, 50], ['trip', 0, 0]]
      .forEach((p) => addPol.run(...p));
  });
  tx();
  if (PROD) console.log(`Seeded. Admin account: ${adminEmail} (password from ADMIN_PASSWORD; remove it from .env now)`);
  else console.log('Seeded (development). Admin: admin@hotel.com / Admin@123  |  Customer: demo@example.com / Demo@123');
}

if (require.main === module) seed();
module.exports = seed;
