import { MongoClient } from 'mongodb';
import { hashPassword } from './auth.js';

export const DEFAULT_SESSION_TYPES = [
  'Ca 1 — Sáng Thứ Bảy',
  'Ca 2 — Chiều Thứ Bảy',
  'Ca 1 — Sáng Chủ Nhật',
  'Ca 2 — Chiều Thứ Ba',
  'Ca 1 — Chiều Thứ Sáu',
  'Ca Sáng (08:30 – 11:00)',
  'Ca Chiều (14:00 – 16:30)',
];

export const DEFAULT_LOCATIONS = [
  { name: 'Phòng Lab B1-302, Tòa B1', capacity_hint: 24 },
  { name: 'Hội trường A2-105, Tòa A2', capacity_hint: 40 },
  { name: 'Phòng Seminar C4-201', capacity_hint: 30 },
  { name: 'Phòng Hội thảo D1-101', capacity_hint: 25 },
  { name: 'Phòng Lab B1-405', capacity_hint: 24 },
  { name: 'Phòng B1-201', capacity_hint: 20 },
];

export function getDefaultGridCols(capacity) {
  const cap = Number(capacity) || 20;
  if (cap <= 4) return cap;
  if (cap <= 9) return 3;
  if (cap <= 16) return 4;
  if (cap <= 30) return 6;
  return 8;
}

export function stripMongoId(doc) {
  if (!doc) return null;
  const { _id, _tx_seq, email_lower, ...rest } = doc;
  return rest;
}

export function stripMongoIds(docs) {
  return Array.isArray(docs) ? docs.map(stripMongoId) : [];
}

function parseDbNameFromUri(uri) {
  try {
    const clean = String(uri).replace(/^mongodb(\+srv)?:\/\/[^/]+/, '');
    const pathPart = clean.split('?')[0].replace(/^\/+/, '').trim();
    return pathPart || null;
  } catch {
    return null;
  }
}

export async function getNextSeq(db, name, txSession = null) {
  const opts = { upsert: true, returnDocument: 'after' };
  if (txSession) opts.session = txSession;
  const res = await db
    .collection('counters')
    .findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, opts);
  return res.seq;
}

async function setSeqMin(db, name, minVal) {
  await db
    .collection('counters')
    .updateOne({ _id: name }, { $max: { seq: minVal } }, { upsert: true });
}

export async function connectDatabase({ uri = null, dbName = null } = {}) {
  const resolvedUri = uri || process.env.MONGODB_URI;
  if (!resolvedUri) {
    throw new Error(
      'Thiếu biến môi trường MONGODB_URI để kết nối MongoDB. Vui lòng thiết lập MONGODB_URI trong .env hoặc Vercel Environment Variables.'
    );
  }

  const resolvedDbName =
    dbName ||
    process.env.MONGODB_DB_NAME ||
    parseDbNameFromUri(resolvedUri) ||
    'workshophub';

  const client = new MongoClient(resolvedUri, {
    serverSelectionTimeoutMS: 10_000,
  });
  await client.connect();

  const db = client.db(resolvedDbName);
  db._mongoClient = client;
  db._dbName = resolvedDbName;
  db._supportsTransactions = true;
  db.close = async () => client.close();

  await initSchema(db);
  return db;
}

export async function initSchema(db) {
  await Promise.all([
    db.collection('users').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_users_id' },
      { key: { email_lower: 1 }, unique: true, name: 'uq_users_email_lower' },
      { key: { role: 1 }, name: 'idx_users_role' },
    ]),
    db.collection('session_types').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_session_types_id' },
      { key: { name: 1 }, unique: true, name: 'uq_session_types_name' },
    ]),
    db.collection('locations').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_locations_id' },
      { key: { name: 1 }, unique: true, name: 'uq_locations_name' },
    ]),
    db.collection('workshops').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_workshops_id' },
      { key: { status: 1, created_at: -1 }, name: 'idx_workshops_status_created' },
    ]),
    db.collection('sessions').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_sessions_id' },
      { key: { workshop_id: 1 }, name: 'idx_sessions_workshop' },
      { key: { end_at: 1, attendance_finalized: 1 }, name: 'idx_sessions_end_finalized' },
    ]),
    db.collection('guest_seats').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_guest_seats_id' },
      { key: { session_id: 1, seat_no: 1 }, unique: true, name: 'uq_guest_session_seat' },
    ]),
    db.collection('email_invitations').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_email_inv_id' },
      { key: { session_id: 1, email_lower: 1 }, unique: true, name: 'uq_email_inv_session_email' },
      { key: { email_lower: 1, status: 1 }, name: 'idx_email_inv_email_status' },
      { key: { registration_id: 1 }, name: 'idx_email_inv_reg' },
    ]),
    db.collection('registrations').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_registrations_id' },
      {
        key: { user_id: 1, session_id: 1 },
        unique: true,
        name: 'idx_reg_active_user_session',
        partialFilterExpression: {
          status: { $in: ['CONFIRMED', 'INVITED', 'WAITLISTED', 'ATTENDED', 'NO_SHOW'] },
        },
      },
      {
        key: { session_id: 1, seat_no: 1 },
        unique: true,
        name: 'uq_session_seat_active',
        partialFilterExpression: {
          seat_no: { $type: 'number' },
          status: { $in: ['CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW'] },
        },
      },
      { key: { session_id: 1, status: 1, waitlist_no: 1 }, name: 'idx_reg_session_status_waitlist' },
      { key: { status: 1, invite_expires_at: 1 }, name: 'idx_reg_invited_expires' },
      { key: { user_id: 1 }, name: 'idx_reg_user' },
    ]),
    db.collection('registration_history').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_reg_history_id' },
      { key: { session_id: 1, created_at: -1, id: -1 }, name: 'idx_reg_history_session' },
    ]),
    db.collection('session_changes').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_session_changes_id' },
      { key: { session_id: 1, created_at: -1, id: -1 }, name: 'idx_session_changes_session' },
    ]),
    db.collection('notifications').createIndexes([
      { key: { id: 1 }, unique: true, name: 'uq_notifications_id' },
      { key: { user_id: 1, created_at: -1, id: -1 }, name: 'idx_notifications_user' },
    ]),
  ]);

  const existingTypes = await db
    .collection('session_types')
    .find({}, { projection: { name: 1 } })
    .toArray();
  const typeSet = new Set(existingTypes.map((t) => t.name));
  for (const name of DEFAULT_SESSION_TYPES) {
    if (!typeSet.has(name)) {
      const id = await getNextSeq(db, 'session_types');
      await db.collection('session_types').updateOne(
        { name },
        { $setOnInsert: { id, name, active: 1 } },
        { upsert: true }
      );
    }
  }

  const existingLocs = await db
    .collection('locations')
    .find({}, { projection: { name: 1 } })
    .toArray();
  const locSet = new Set(existingLocs.map((l) => l.name));
  for (const loc of DEFAULT_LOCATIONS) {
    if (!locSet.has(loc.name)) {
      const id = await getNextSeq(db, 'locations');
      await db.collection('locations').updateOne(
        { name: loc.name },
        { $setOnInsert: { id, name: loc.name, capacity_hint: loc.capacity_hint, active: 1 } },
        { upsert: true }
      );
    }
  }
}

export async function clearDatabaseForSeed(db) {
  await Promise.all([
    db.collection('notifications').deleteMany({}),
    db.collection('session_changes').deleteMany({}),
    db.collection('registration_history').deleteMany({}),
    db.collection('email_invitations').deleteMany({}),
    db.collection('registrations').deleteMany({}),
    db.collection('guest_seats').deleteMany({}),
    db.collection('sessions').deleteMany({}),
    db.collection('workshops').deleteMany({}),
    db.collection('users').deleteMany({}),
    db.collection('counters').deleteMany({}),
  ]);
  await initSchema(db);
}

export async function seedDatabaseIfEmpty(db) {
  const existingCount = await db.collection('users').countDocuments();
  if (existingCount > 0) return false;

  const now = new Date();
  const iso = (offsetMinutes) =>
    new Date(now.getTime() + offsetMinutes * 60 * 1000).toISOString();

  const defaultHash = hashPassword('123456');

  const usersDocs = [];
  const makeUser = (fullName, email, role, studentCode, createdAt) => {
    const id = usersDocs.length + 1;
    usersDocs.push({
      id,
      full_name: fullName,
      email,
      email_lower: email.toLowerCase(),
      password_hash: defaultHash,
      role,
      student_code: studentCode,
      created_at: createdAt,
    });
    return id;
  };

  const btc1 = makeUser('TS. Nguyễn Minh Quân', 'btc@workshop.edu.vn', 'BTC', null, iso(-10080));
  makeUser('ThS. Trần Thu Hà', 'btc2@workshop.edu.vn', 'BTC', null, iso(-10080));

  const sv1 = makeUser('Lê Hoàng Nam', 'sv1@student.edu.vn', 'SV', 'SE000000', iso(-8000));
  const sv2 = makeUser('Phạm Ngọc Ánh', 'sv2@student.edu.vn', 'SV', '2212002', iso(-7900));
  const sv3 = makeUser('Võ Minh Khôi', 'sv3@student.edu.vn', 'SV', '2212003', iso(-7800));
  const sv4 = makeUser('Đặng Thảo Vy', 'sv4@student.edu.vn', 'SV', '2212004', iso(-7700));
  const sv5 = makeUser('Bùi Quốc Bảo', 'sv5@student.edu.vn', 'SV', '2212005', iso(-7600));
  const sv6 = makeUser('Hoàng Mai Linh', 'sv6@student.edu.vn', 'SV', '2212006', iso(-7500));

  const extraStudents = [];
  for (let i = 7; i <= 24; i += 1) {
    extraStudents.push(
      makeUser(
        `Sinh viên Mẫu ${i}`,
        `sv${i}@student.edu.vn`,
        'SV',
        `2212${String(i).padStart(3, '0')}`,
        iso(-7400 + i * 10)
      )
    );
  }

  const workshopsDocs = [
    {
      id: 1,
      title: 'Thiết kế Hệ thống Phân tán & Xử lý Đồng thời',
      description:
        'Thực hành xây dựng kiến trúc dịch vụ chịu tải cao, kiểm soát giao dịch đồng thời và tối ưu hóa cơ sở dữ liệu.',
      speaker: 'TS. Nguyễn Minh Quân',
      status: 'PUBLISHED',
      created_by: btc1,
      created_at: iso(-4320),
      updated_at: iso(-4320),
    },
    {
      id: 2,
      title: 'Ứng dụng Mô hình Ngôn ngữ Lớn trong Sản phẩm Phần mềm',
      description:
        'Triển khai hệ thống truy xuất tri thức RAG, tích hợp công cụ và đánh giá chất lượng phản hồi trên môi trường thực tế.',
      speaker: 'KS. Vũ Hải Đăng',
      status: 'PUBLISHED',
      created_by: btc1,
      created_at: iso(-2880),
      updated_at: iso(-2880),
    },
    {
      id: 3,
      title: 'Kiểm thử Tự động & Đảm bảo Chất lượng Phần mềm',
      description:
        'Phương pháp thiết kế kịch bản kiểm thử tích hợp, kiểm thử tải và tự động hóa quy trình CI/CD.',
      speaker: 'ThS. Trần Thu Hà',
      status: 'PUBLISHED',
      created_by: btc1,
      created_at: iso(-7200),
      updated_at: iso(-7200),
    },
  ];
  const [ws1, ws2, ws3] = [1, 2, 3];

  const sessionsDocs = [
    {
      id: 1,
      workshop_id: ws1,
      label: 'Ca 1 — Sáng Thứ Bảy',
      start_at: iso(2880),
      end_at: iso(3060),
      reg_open_at: iso(-1440),
      reg_close_at: iso(2760),
      location: 'Phòng Lab B1-302, Tòa B1',
      capacity: 20,
      seat_rows: 4,
      seat_cols: 6,
      invite_window_minutes: 1440,
      attendance_finalized: 0,
      _tx_seq: 0,
      created_at: iso(-2880),
      updated_at: iso(-2880),
    },
    {
      id: 2,
      workshop_id: ws1,
      label: 'Ca 2 — Chiều Thứ Bảy',
      start_at: iso(3120),
      end_at: iso(3300),
      reg_open_at: iso(-1440),
      reg_close_at: iso(3000),
      location: 'Hội trường A2-105, Tòa A2',
      capacity: 24,
      seat_rows: 4,
      seat_cols: 6,
      invite_window_minutes: 1440,
      attendance_finalized: 0,
      _tx_seq: 0,
      created_at: iso(-2880),
      updated_at: iso(-2880),
    },
    {
      id: 3,
      workshop_id: ws2,
      label: 'Ca 1 — Sáng Chủ Nhật',
      start_at: iso(4320),
      end_at: iso(4500),
      reg_open_at: iso(360),
      reg_close_at: iso(4200),
      location: 'Phòng Seminar C4-201',
      capacity: 24,
      seat_rows: 4,
      seat_cols: 6,
      invite_window_minutes: 1440,
      attendance_finalized: 0,
      _tx_seq: 0,
      created_at: iso(-1440),
      updated_at: iso(-1440),
    },
    {
      id: 4,
      workshop_id: ws2,
      label: 'Ca 2 — Chiều Thứ Bảy',
      start_at: iso(3150),
      end_at: iso(3330),
      reg_open_at: iso(-720),
      reg_close_at: iso(3000),
      location: 'Phòng Hội thảo D1-101',
      capacity: 20,
      seat_rows: 4,
      seat_cols: 6,
      invite_window_minutes: 1440,
      attendance_finalized: 0,
      _tx_seq: 0,
      created_at: iso(-1440),
      updated_at: iso(-1440),
    },
    {
      id: 5,
      workshop_id: ws2,
      label: 'Ca 2 — Chiều Thứ Ba',
      start_at: iso(-30),
      end_at: iso(120),
      reg_open_at: iso(-2880),
      reg_close_at: iso(-60),
      location: 'Phòng Hội thảo D1-101',
      capacity: 20,
      seat_rows: 4,
      seat_cols: 6,
      invite_window_minutes: 1440,
      attendance_finalized: 0,
      _tx_seq: 0,
      created_at: iso(-2880),
      updated_at: iso(-2880),
    },
    {
      id: 6,
      workshop_id: ws3,
      label: 'Ca 1 — Chiều Thứ Sáu',
      start_at: iso(-1500),
      end_at: iso(-1320),
      reg_open_at: iso(-5760),
      reg_close_at: iso(-1620),
      location: 'Phòng Lab B1-405',
      capacity: 20,
      seat_rows: 4,
      seat_cols: 6,
      invite_window_minutes: 1440,
      attendance_finalized: 1,
      _tx_seq: 0,
      created_at: iso(-5760),
      updated_at: iso(-1320),
    },
  ];
  const [s1, s2, s3, s3b, s4, s5] = [1, 2, 3, 4, 5, 6];

  const guestSeatsDocs = [
    { id: 1, session_id: s1, seat_no: 1, guest_name: 'PGS.TS. Trần Văn Hùng', note: 'Diễn giả khách mời', created_by: btc1, created_at: iso(-2000) },
    { id: 2, session_id: s1, seat_no: 2, guest_name: 'Chị Lê Minh Tâm', note: 'Đại diện doanh nghiệp', created_by: btc1, created_at: iso(-2000) },
    { id: 3, session_id: s3, seat_no: 1, guest_name: 'TS. Phạm Anh Tú', note: 'Khách mời chuyên môn', created_by: btc1, created_at: iso(-1000) },
    { id: 4, session_id: s3, seat_no: 2, guest_name: 'Anh Đỗ Quang Huy', note: 'Cố vấn kỹ thuật', created_by: btc1, created_at: iso(-1000) },
  ];

  const regsDocs = [];
  const historyDocs = [];
  const notifsDocs = [];

  const addReg = (userId, sessionId, status, waitlistNo, seatNo, inviteExpiresAt, invitedAt, confirmedAt, attendedAt, cancelledAt, createdAt, updatedAt) => {
    const id = regsDocs.length + 1;
    regsDocs.push({
      id,
      user_id: userId,
      session_id: sessionId,
      status,
      waitlist_no: waitlistNo,
      seat_no: seatNo,
      invite_expires_at: inviteExpiresAt,
      invited_at: invitedAt,
      confirmed_at: confirmedAt,
      attended_at: attendedAt,
      cancelled_at: cancelledAt,
      created_at: createdAt,
      updated_at: updatedAt,
    });
    return id;
  };

  const addHist = (registrationId, sessionId, userId, oldStatus, newStatus, actorId, actorType, reason, createdAt) => {
    historyDocs.push({
      id: historyDocs.length + 1,
      registration_id: registrationId,
      session_id: sessionId,
      user_id: userId,
      old_status: oldStatus,
      new_status: newStatus,
      actor_id: actorId,
      actor_type: actorType,
      reason,
      created_at: createdAt,
    });
  };

  const addNotif = (userId, sessionId, registrationId, type, title, message, isRead, createdAt) => {
    notifsDocs.push({
      id: notifsDocs.length + 1,
      user_id: userId,
      session_id: sessionId,
      registration_id: registrationId,
      type,
      title,
      message,
      is_read: isRead,
      created_at: createdAt,
    });
  };

  const r1 = addReg(sv1, s1, 'CONFIRMED', null, 3, null, null, iso(-1200), null, null, iso(-1200), iso(-1200));
  addHist(r1, s1, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-1200));

  for (let i = 0; i < 16; i += 1) {
    const uid = extraStudents[i];
    const seatNo = i + 5;
    const rid = addReg(uid, s1, 'CONFIRMED', null, seatNo, null, null, iso(-1180 + i), null, null, iso(-1180 + i), iso(-1180 + i));
    addHist(rid, s1, uid, null, 'CONFIRMED', uid, 'SV', 'Đăng ký chỗ thành công', iso(-1180 + i));
  }

  const r1Cancel = addReg(sv6, s1, 'CANCELLED', null, null, null, null, iso(-1150), null, iso(-60), iso(-1150), iso(-60));
  addHist(r1Cancel, s1, sv6, null, 'CONFIRMED', sv6, 'SV', 'Đăng ký chỗ thành công', iso(-1150));
  addHist(r1Cancel, s1, sv6, 'CONFIRMED', 'CANCELLED', sv6, 'SV', 'Hủy đăng ký', iso(-60));

  const r2 = addReg(sv2, s1, 'INVITED', null, 4, iso(1380), iso(-60), null, null, null, iso(-1100), iso(-60));
  addHist(r2, s1, sv2, null, 'WAITLISTED', sv2, 'SV', 'Vào danh sách chờ (#1)', iso(-1100));
  addHist(r2, s1, sv2, 'WAITLISTED', 'INVITED', null, 'SYSTEM', 'Mời nhận chỗ từ danh sách chờ', iso(-60));
  addNotif(
    sv2,
    s1,
    r2,
    'WAITLIST_INVITED',
    'Lời mời xác nhận chỗ tham dự',
    'Ca "Ca 1 — Sáng Thứ Bảy" (Thiết kế Hệ thống Phân tán & Xử lý Đồng thời) hiện có chỗ trống dành cho bạn. Vui lòng xác nhận trước thời hạn.',
    0,
    iso(-60)
  );

  const r3 = addReg(sv3, s1, 'WAITLISTED', 1, null, null, null, null, null, null, iso(-1000), iso(-60));
  addHist(r3, s1, sv3, null, 'WAITLISTED', sv3, 'SV', 'Vào danh sách chờ', iso(-1000));

  const r4 = addReg(sv4, s1, 'WAITLISTED', 2, null, null, null, null, null, null, iso(-900), iso(-60));
  addHist(r4, s1, sv4, null, 'WAITLISTED', sv4, 'SV', 'Vào danh sách chờ', iso(-900));

  const r5 = addReg(sv4, s2, 'CONFIRMED', null, 1, null, null, iso(-800), null, null, iso(-800), iso(-800));
  addHist(r5, s2, sv4, null, 'CONFIRMED', sv4, 'SV', 'Đăng ký chỗ thành công', iso(-800));

  const r6 = addReg(sv5, s2, 'CONFIRMED', null, 2, null, null, iso(-750), null, null, iso(-750), iso(-750));
  addHist(r6, s2, sv5, null, 'CONFIRMED', sv5, 'SV', 'Đăng ký chỗ thành công', iso(-750));

  const r7 = addReg(sv1, s3b, 'CONFIRMED', null, 1, null, null, iso(-500), null, null, iso(-500), iso(-500));
  addHist(r7, s3b, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-500));

  const r8 = addReg(sv1, s4, 'ATTENDED', null, 1, null, null, iso(-2000), iso(-15), null, iso(-2000), iso(-15));
  addHist(r8, s4, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-2000));
  addHist(r8, s4, sv1, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-15));

  const r9 = addReg(sv2, s4, 'CONFIRMED', null, 2, null, null, iso(-1950), null, null, iso(-1950), iso(-1950));
  addHist(r9, s4, sv2, null, 'CONFIRMED', sv2, 'SV', 'Đăng ký chỗ thành công', iso(-1950));

  const r10 = addReg(sv3, s4, 'CONFIRMED', null, 3, null, null, iso(-1900), null, null, iso(-1900), iso(-1900));
  addHist(r10, s4, sv3, null, 'CONFIRMED', sv3, 'SV', 'Đăng ký chỗ thành công', iso(-1900));

  const r11 = addReg(sv1, s5, 'ATTENDED', null, 1, null, null, iso(-5000), iso(-1450), null, iso(-5000), iso(-1450));
  addHist(r11, s5, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-5000));
  addHist(r11, s5, sv1, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-1450));

  const r12 = addReg(sv2, s5, 'ATTENDED', null, 2, null, null, iso(-4900), iso(-1445), null, iso(-4900), iso(-1445));
  addHist(r12, s5, sv2, null, 'CONFIRMED', sv2, 'SV', 'Đăng ký chỗ thành công', iso(-4900));
  addHist(r12, s5, sv2, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-1445));

  const r13 = addReg(sv3, s5, 'ATTENDED', null, 3, null, null, iso(-4800), iso(-1440), null, iso(-4800), iso(-1440));
  addHist(r13, s5, sv3, null, 'CONFIRMED', sv3, 'SV', 'Đăng ký chỗ thành công', iso(-4800));
  addHist(r13, s5, sv3, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-1440));

  const r14 = addReg(sv4, s5, 'NO_SHOW', null, 4, null, null, iso(-4700), null, null, iso(-4700), iso(-1320));
  addHist(r14, s5, sv4, null, 'CONFIRMED', sv4, 'SV', 'Đăng ký chỗ thành công', iso(-4700));
  addHist(r14, s5, sv4, 'CONFIRMED', 'NO_SHOW', null, 'SYSTEM', 'Vắng mặt khi kết thúc ca', iso(-1320));

  const r15 = addReg(sv5, s5, 'CANCELLED', null, null, null, null, iso(-4600), null, iso(-3500), iso(-4600), iso(-3500));
  addHist(r15, s5, sv5, null, 'CONFIRMED', sv5, 'SV', 'Đăng ký chỗ thành công', iso(-4600));
  addHist(r15, s5, sv5, 'CONFIRMED', 'CANCELLED', sv5, 'SV', 'Hủy đăng ký trước giờ diễn ra', iso(-3500));

  const r16 = addReg(sv6, s5, 'EXPIRED', null, null, null, iso(-3500), null, null, null, iso(-4500), iso(-2060));
  addHist(r16, s5, sv6, null, 'WAITLISTED', sv6, 'SV', 'Vào danh sách chờ', iso(-4500));
  addHist(r16, s5, sv6, 'WAITLISTED', 'INVITED', null, 'SYSTEM', 'Mời nhận chỗ từ danh sách chờ', iso(-3500));
  addHist(r16, s5, sv6, 'INVITED', 'EXPIRED', null, 'SYSTEM', 'Hết hạn xác nhận lời mời', iso(-2060));

  await Promise.all([
    db.collection('users').insertMany(usersDocs),
    db.collection('workshops').insertMany(workshopsDocs),
    db.collection('sessions').insertMany(sessionsDocs),
    db.collection('guest_seats').insertMany(guestSeatsDocs),
    db.collection('registrations').insertMany(regsDocs),
    db.collection('registration_history').insertMany(historyDocs),
    notifsDocs.length > 0 ? db.collection('notifications').insertMany(notifsDocs) : Promise.resolve(),
  ]);

  await Promise.all([
    setSeqMin(db, 'users', usersDocs.length),
    setSeqMin(db, 'workshops', workshopsDocs.length),
    setSeqMin(db, 'sessions', sessionsDocs.length),
    setSeqMin(db, 'guest_seats', guestSeatsDocs.length),
    setSeqMin(db, 'registrations', regsDocs.length),
    setSeqMin(db, 'registration_history', historyDocs.length),
    setSeqMin(db, 'notifications', notifsDocs.length),
  ]);

  return true;
}
