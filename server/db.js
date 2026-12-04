import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

export function createDatabase(dbPath) {
  const defaultPath = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : process.env.VERCEL
    ? '/tmp/workshop.db'
    : path.resolve(process.cwd(), 'data', 'workshop.db');
  const resolvedPath = dbPath || defaultPath;

  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  db._inTxDepth = 0;

  if (resolvedPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  initSchema(db);
  return db;
}

export function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('SV', 'BTC')),
      student_code TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      capacity_hint INTEGER,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS workshops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      speaker TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('DRAFT', 'PUBLISHED', 'CANCELLED')),
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workshop_id INTEGER NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      reg_open_at TEXT NOT NULL,
      reg_close_at TEXT NOT NULL,
      location TEXT NOT NULL,
      capacity INTEGER NOT NULL CHECK (capacity > 0),
      seat_rows INTEGER NOT NULL DEFAULT 4,
      seat_cols INTEGER NOT NULL DEFAULT 6,
      invite_window_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (invite_window_minutes > 0),
      attendance_finalized INTEGER NOT NULL DEFAULT 0 CHECK (attendance_finalized IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS guest_seats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seat_no INTEGER NOT NULL,
      guest_name TEXT NOT NULL,
      note TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, seat_no)
    );

    CREATE TABLE IF NOT EXISTS email_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      email TEXT NOT NULL COLLATE NOCASE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      registration_id INTEGER REFERENCES registrations(id) ON DELETE SET NULL,
      preferred_seat_no INTEGER,
      status TEXT NOT NULL DEFAULT 'SENT' CHECK (status IN ('SENT', 'ACCEPTED', 'EXPIRED', 'CANCELLED')),
      invited_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_email_invite_session_email
      ON email_invitations(session_id, email);

    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (
        status IN (
          'WAITLISTED',
          'INVITED',
          'CONFIRMED',
          'ATTENDED',
          'NO_SHOW',
          'CANCELLED',
          'EXPIRED'
        )
      ),
      waitlist_no INTEGER,
      seat_no INTEGER,
      invite_expires_at TEXT,
      invited_at TEXT,
      confirmed_at TEXT,
      attended_at TEXT,
      cancelled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_active_user_session
      ON registrations(user_id, session_id)
      WHERE status IN ('WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW');

    CREATE UNIQUE INDEX IF NOT EXISTS uq_session_seat_active
      ON registrations(session_id, seat_no)
      WHERE status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
        AND seat_no IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_reg_session_status
      ON registrations(session_id, status, waitlist_no);

    CREATE INDEX IF NOT EXISTS idx_reg_invited_expiry
      ON registrations(status, invite_expires_at)
      WHERE status = 'INVITED';

    CREATE TABLE IF NOT EXISTS registration_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      old_status TEXT,
      new_status TEXT NOT NULL,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('SV', 'BTC', 'SYSTEM')),
      reason TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      field_name TEXT NOT NULL,
      old_value TEXT NOT NULL,
      new_value TEXT NOT NULL,
      changed_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_id INTEGER REFERENCES sessions(id) ON DELETE CASCADE,
      registration_id INTEGER REFERENCES registrations(id) ON DELETE SET NULL,
      type TEXT NOT NULL CHECK (
        type IN (
          'WAITLIST_INVITED',
          'INVITE_EXPIRED',
          'SCHEDULE_CHANGED',
          'REGISTRATION_CONFIRMED',
          'INVITE_CONFIRMED',
          'INVITE_DECLINED'
        )
      ),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_user_created
      ON notifications(user_id, is_read, created_at DESC);
  `);

  // Safe migrations for existing databases
  const wsCols = db.prepare(`PRAGMA table_info(workshops)`).all();
  if (!wsCols.some((c) => c.name === 'status')) {
    db.exec(`ALTER TABLE workshops ADD COLUMN status TEXT NOT NULL DEFAULT 'PUBLISHED';`);
  }

  const sessCols = db.prepare(`PRAGMA table_info(sessions)`).all();
  if (!sessCols.some((c) => c.name === 'seat_rows')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN seat_rows INTEGER NOT NULL DEFAULT 4;`);
  }
  if (!sessCols.some((c) => c.name === 'seat_cols')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN seat_cols INTEGER NOT NULL DEFAULT 6;`);
  }

  const regCols = db.prepare(`PRAGMA table_info(registrations)`).all();
  if (!regCols.some((c) => c.name === 'seat_no')) {
    db.exec(`ALTER TABLE registrations ADD COLUMN seat_no INTEGER;`);
  }

  const emailInvCols = db.prepare(`PRAGMA table_info(email_invitations)`).all();
  if (!emailInvCols.some((c) => c.name === 'preferred_seat_no')) {
    db.exec(`ALTER TABLE email_invitations ADD COLUMN preferred_seat_no INTEGER;`);
  }

  const emailInvSql = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'email_invitations'`)
    .get()?.sql;
  if (emailInvSql && !emailInvSql.includes('CANCELLED')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE email_invitations_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        email TEXT NOT NULL COLLATE NOCASE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        registration_id INTEGER REFERENCES registrations(id) ON DELETE SET NULL,
        preferred_seat_no INTEGER,
        status TEXT NOT NULL DEFAULT 'SENT' CHECK (status IN ('SENT', 'ACCEPTED', 'EXPIRED', 'CANCELLED')),
        invited_by INTEGER NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL
      );
      INSERT INTO email_invitations_new (id, session_id, email, user_id, registration_id, preferred_seat_no, status, invited_by, created_at)
      SELECT id, session_id, email, user_id, registration_id, preferred_seat_no, status, invited_by, created_at FROM email_invitations;
      DROP TABLE email_invitations;
      ALTER TABLE email_invitations_new RENAME TO email_invitations;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_email_invite_session_email ON email_invitations(session_id, email);
      PRAGMA foreign_keys = ON;
    `);
  }

  const notifSql = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'`)
    .get()?.sql;
  if (notifSql && !notifSql.includes('INVITE_DECLINED')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE notifications_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id INTEGER REFERENCES sessions(id) ON DELETE CASCADE,
        registration_id INTEGER REFERENCES registrations(id) ON DELETE SET NULL,
        type TEXT NOT NULL CHECK (
          type IN (
            'WAITLIST_INVITED',
            'INVITE_EXPIRED',
            'SCHEDULE_CHANGED',
            'REGISTRATION_CONFIRMED',
            'INVITE_CONFIRMED',
            'INVITE_DECLINED'
          )
        ),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
        created_at TEXT NOT NULL
      );
      INSERT INTO notifications_new (id, user_id, session_id, registration_id, type, title, message, is_read, created_at)
      SELECT id, user_id, session_id, registration_id, type, title, message, is_read, created_at FROM notifications;
      DROP TABLE notifications;
      ALTER TABLE notifications_new RENAME TO notifications;
      CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, is_read, created_at DESC);
      PRAGMA foreign_keys = ON;
    `);
  }

  // Backfill seat_no before creating/enforcing unique seat index if legacy rows lacked seat_no
  const sessionsNeedingSeatBackfill = db
    .prepare(
      `SELECT DISTINCT session_id
       FROM registrations
       WHERE status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
         AND seat_no IS NULL`
    )
    .all();

  if (sessionsNeedingSeatBackfill.length > 0) {
    const updateSeatStmt = db.prepare(
      `UPDATE registrations SET seat_no = ? WHERE id = ?`
    );
    for (const { session_id: sid } of sessionsNeedingSeatBackfill) {
      const holders = db
        .prepare(
          `SELECT id, seat_no
           FROM registrations
           WHERE session_id = ?
             AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
           ORDER BY created_at ASC, id ASC`
        )
        .all(sid);
      const used = new Set(holders.filter((h) => h.seat_no != null).map((h) => h.seat_no));
      let nextSeat = 1;
      for (const h of holders) {
        if (h.seat_no == null) {
          while (used.has(nextSeat)) nextSeat += 1;
          updateSeatStmt.run(nextSeat, h.id);
          used.add(nextSeat);
        }
      }
    }
  }

  // Recreate capacity triggers to account for guest_seats
  db.exec(`
    DROP TRIGGER IF EXISTS trg_br01_insert_capacity;
    DROP TRIGGER IF EXISTS trg_br01_update_capacity;
    DROP TRIGGER IF EXISTS trg_br08_reduce_capacity;

    CREATE TRIGGER trg_br01_insert_capacity
    BEFORE INSERT ON registrations
    WHEN NEW.status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
    BEGIN
      SELECT CASE
        WHEN (
          (SELECT COUNT(*)
           FROM registrations
           WHERE session_id = NEW.session_id
             AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW'))
          +
          (SELECT COUNT(*)
           FROM guest_seats
           WHERE session_id = NEW.session_id)
        ) >= (
          SELECT capacity FROM sessions WHERE id = NEW.session_id
        )
        THEN RAISE(ABORT, 'OVER_CAPACITY')
      END;
    END;

    CREATE TRIGGER trg_br01_update_capacity
    BEFORE UPDATE OF status ON registrations
    WHEN NEW.status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
      AND OLD.status NOT IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
    BEGIN
      SELECT CASE
        WHEN (
          (SELECT COUNT(*)
           FROM registrations
           WHERE session_id = NEW.session_id
             AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW'))
          +
          (SELECT COUNT(*)
           FROM guest_seats
           WHERE session_id = NEW.session_id)
        ) >= (
          SELECT capacity FROM sessions WHERE id = NEW.session_id
        )
        THEN RAISE(ABORT, 'OVER_CAPACITY')
      END;
    END;

    CREATE TRIGGER trg_br08_reduce_capacity
    BEFORE UPDATE OF capacity ON sessions
    WHEN NEW.capacity < OLD.capacity
    BEGIN
      SELECT CASE
        WHEN NEW.capacity < (
          (SELECT COUNT(*)
           FROM registrations
           WHERE session_id = NEW.id
             AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW'))
          +
          (SELECT COUNT(*)
           FROM guest_seats
           WHERE session_id = NEW.id)
        )
        THEN RAISE(ABORT, 'CAPACITY_BELOW_OCCUPIED')
      END;
    END;
  `);

  // Seed default lookup options idempotently
  const insertType = db.prepare(`INSERT OR IGNORE INTO session_types (name, active) VALUES (?, 1)`);
  for (const name of DEFAULT_SESSION_TYPES) {
    insertType.run(name);
  }
  const insertLoc = db.prepare(
    `INSERT OR IGNORE INTO locations (name, capacity_hint, active) VALUES (?, ?, 1)`
  );
  for (const loc of DEFAULT_LOCATIONS) {
    insertLoc.run(loc.name, loc.capacity_hint);
  }
}

export function seedDatabaseIfEmpty(db) {
  const existingCount = db.prepare('SELECT COUNT(*) as cnt FROM users').get().cnt;
  if (existingCount > 0) return false;

  const now = new Date();
  const iso = (offsetMinutes) =>
    new Date(now.getTime() + offsetMinutes * 60 * 1000).toISOString();

  const defaultHash = hashPassword('123456');

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertUser = db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, student_code, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const btc1 = Number(
      insertUser.run(
        'TS. Nguyễn Minh Quân',
        'btc@workshop.edu.vn',
        defaultHash,
        'BTC',
        null,
        iso(-10080)
      ).lastInsertRowid
    );
    insertUser.run(
      'ThS. Trần Thu Hà',
      'btc2@workshop.edu.vn',
      defaultHash,
      'BTC',
      null,
      iso(-10080)
    );

    const sv1 = Number(
      insertUser.run(
        'Lê Hoàng Nam',
        'sv1@student.edu.vn',
        defaultHash,
        'SV',
        'SE000000',
        iso(-8000)
      ).lastInsertRowid
    );
    const sv2 = Number(
      insertUser.run(
        'Phạm Ngọc Ánh',
        'sv2@student.edu.vn',
        defaultHash,
        'SV',
        '2212002',
        iso(-7900)
      ).lastInsertRowid
    );
    const sv3 = Number(
      insertUser.run(
        'Võ Minh Khôi',
        'sv3@student.edu.vn',
        defaultHash,
        'SV',
        '2212003',
        iso(-7800)
      ).lastInsertRowid
    );
    const sv4 = Number(
      insertUser.run(
        'Đặng Thảo Vy',
        'sv4@student.edu.vn',
        defaultHash,
        'SV',
        '2212004',
        iso(-7700)
      ).lastInsertRowid
    );
    const sv5 = Number(
      insertUser.run(
        'Bùi Quốc Bảo',
        'sv5@student.edu.vn',
        defaultHash,
        'SV',
        '2212005',
        iso(-7600)
      ).lastInsertRowid
    );
    const sv6 = Number(
      insertUser.run(
        'Hoàng Mai Linh',
        'sv6@student.edu.vn',
        defaultHash,
        'SV',
        '2212006',
        iso(-7500)
      ).lastInsertRowid
    );

    // Extra students to fill s1 (capacity 20) realistically for waitlist demonstration
    const extraStudents = [];
    for (let i = 7; i <= 24; i += 1) {
      const uid = Number(
        insertUser.run(
          `Sinh viên Mẫu ${i}`,
          `sv${i}@student.edu.vn`,
          defaultHash,
          'SV',
          `2212${String(i).padStart(3, '0')}`,
          iso(-7400 + i * 10)
        ).lastInsertRowid
      );
      extraStudents.push(uid);
    }

    const insertWorkshop = db.prepare(`
      INSERT INTO workshops (title, description, speaker, status, created_by, created_at, updated_at)
      VALUES (?, ?, ?, 'PUBLISHED', ?, ?, ?)
    `);

    const ws1 = Number(
      insertWorkshop.run(
        'Thiết kế Hệ thống Phân tán & Xử lý Đồng thời',
        'Thực hành xây dựng kiến trúc dịch vụ chịu tải cao, kiểm soát giao dịch đồng thời và tối ưu hóa cơ sở dữ liệu.',
        'TS. Nguyễn Minh Quân',
        btc1,
        iso(-4320),
        iso(-4320)
      ).lastInsertRowid
    );

    const ws2 = Number(
      insertWorkshop.run(
        'Ứng dụng Mô hình Ngôn ngữ Lớn trong Sản phẩm Phần mềm',
        'Triển khai hệ thống truy xuất tri thức RAG, tích hợp công cụ và đánh giá chất lượng phản hồi trên môi trường thực tế.',
        'KS. Vũ Hải Đăng',
        btc1,
        iso(-2880),
        iso(-2880)
      ).lastInsertRowid
    );

    const ws3 = Number(
      insertWorkshop.run(
        'Kiểm thử Tự động & Đảm bảo Chất lượng Phần mềm',
        'Phương pháp thiết kế kịch bản kiểm thử tích hợp, kiểm thử tải và tự động hóa quy trình CI/CD.',
        'ThS. Trần Thu Hà',
        btc1,
        iso(-7200),
        iso(-7200)
      ).lastInsertRowid
    );

    const insertSession = db.prepare(`
      INSERT INTO sessions (
        workshop_id, label, start_at, end_at, reg_open_at, reg_close_at,
        location, capacity, seat_rows, seat_cols, invite_window_minutes, attendance_finalized, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // s1: FULL (capacity 20: 2 guest + 17 confirmed + 1 invited = 20, plus 2 waitlisted)
    const s1 = Number(
      insertSession.run(
        ws1,
        'Ca 1 — Sáng Thứ Bảy',
        iso(2880),
        iso(3060),
        iso(-1440),
        iso(2760),
        'Phòng Lab B1-302, Tòa B1',
        20,
        4,
        6,
        1440,
        0,
        iso(-2880),
        iso(-2880)
      ).lastInsertRowid
    );

    // s2: OPEN (capacity 24: 2 confirmed, 22 free) - afternoon same day (non-overlapping)
    const s2 = Number(
      insertSession.run(
        ws1,
        'Ca 2 — Chiều Thứ Bảy',
        iso(3120),
        iso(3300),
        iso(-1440),
        iso(3000),
        'Hội trường A2-105, Tòa A2',
        24,
        4,
        6,
        1440,
        0,
        iso(-2880),
        iso(-2880)
      ).lastInsertRowid
    );

    // s3: UPCOMING (not open yet, allows BTC guest seat editing!) - capacity 24, 2 guest seats
    const s3 = Number(
      insertSession.run(
        ws2,
        'Ca 1 — Sáng Chủ Nhật',
        iso(4320),
        iso(4500),
        iso(360),
        iso(4200),
        'Phòng Seminar C4-201',
        24,
        4,
        6,
        1440,
        0,
        iso(-1440),
        iso(-1440)
      ).lastInsertRowid
    );

    // s3b: OPEN & overlaps s2 (3150..3330) so overlap guard can be tested right away in UI!
    const s3b = Number(
      insertSession.run(
        ws2,
        'Ca 2 — Chiều Thứ Bảy',
        iso(3150),
        iso(3330),
        iso(-720),
        iso(3000),
        'Phòng Hội thảo D1-101',
        20,
        4,
        6,
        1440,
        0,
        iso(-1440),
        iso(-1440)
      ).lastInsertRowid
    );

    // s4: ONGOING (now is inside [-30, +120], duration 150 min)
    const s4 = Number(
      insertSession.run(
        ws2,
        'Ca 2 — Chiều Thứ Ba',
        iso(-30),
        iso(120),
        iso(-2880),
        iso(-60),
        'Phòng Hội thảo D1-101',
        20,
        4,
        6,
        1440,
        0,
        iso(-2880),
        iso(-2880)
      ).lastInsertRowid
    );

    // s5: ENDED (duration 180 min)
    const s5 = Number(
      insertSession.run(
        ws3,
        'Ca 1 — Chiều Thứ Sáu',
        iso(-1500),
        iso(-1320),
        iso(-5760),
        iso(-1620),
        'Phòng Lab B1-405',
        20,
        4,
        6,
        1440,
        1,
        iso(-5760),
        iso(-1320)
      ).lastInsertRowid
    );

    // Seed guest seats (seats 1 & 2 on s1, seats 1 & 2 on s3)
    const insertGuest = db.prepare(`
      INSERT INTO guest_seats (session_id, seat_no, guest_name, note, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertGuest.run(s1, 1, 'PGS.TS. Trần Văn Hùng', 'Diễn giả khách mời', btc1, iso(-2000));
    insertGuest.run(s1, 2, 'Chị Lê Minh Tâm', 'Đại diện doanh nghiệp', btc1, iso(-2000));
    insertGuest.run(s3, 1, 'TS. Phạm Anh Tú', 'Khách mời chuyên môn', btc1, iso(-1000));
    insertGuest.run(s3, 2, 'Anh Đỗ Quang Huy', 'Cố vấn kỹ thuật', btc1, iso(-1000));

    const insertReg = db.prepare(`
      INSERT INTO registrations (
        user_id, session_id, status, waitlist_no, seat_no, invite_expires_at,
        invited_at, confirmed_at, attended_at, cancelled_at, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertHistory = db.prepare(`
      INSERT INTO registration_history (
        registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertNotif = db.prepare(`
      INSERT INTO notifications (
        user_id, session_id, registration_id, type, title, message, is_read, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // s1: seat 1,2 = guest. seat 3 = sv1 CONFIRMED. seat 4 = sv2 INVITED. seats 5..20 (16 seats) = extraStudents[0..15] CONFIRMED
    const r1 = Number(
      insertReg.run(sv1, s1, 'CONFIRMED', null, 3, null, null, iso(-1200), null, null, iso(-1200), iso(-1200)).lastInsertRowid
    );
    insertHistory.run(r1, s1, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-1200));

    for (let i = 0; i < 16; i += 1) {
      const uid = extraStudents[i];
      const seatNo = i + 5;
      const rid = Number(
        insertReg.run(uid, s1, 'CONFIRMED', null, seatNo, null, null, iso(-1180 + i), null, null, iso(-1180 + i), iso(-1180 + i)).lastInsertRowid
      );
      insertHistory.run(rid, s1, uid, null, 'CONFIRMED', uid, 'SV', 'Đăng ký chỗ thành công', iso(-1180 + i));
    }

    const r1Cancel = Number(
      insertReg.run(sv6, s1, 'CANCELLED', null, null, null, null, iso(-1150), null, iso(-60), iso(-1150), iso(-60)).lastInsertRowid
    );
    insertHistory.run(r1Cancel, s1, sv6, null, 'CONFIRMED', sv6, 'SV', 'Đăng ký chỗ thành công', iso(-1150));
    insertHistory.run(r1Cancel, s1, sv6, 'CONFIRMED', 'CANCELLED', sv6, 'SV', 'Hủy đăng ký', iso(-60));

    const r2 = Number(
      insertReg.run(sv2, s1, 'INVITED', null, 4, iso(1380), iso(-60), null, null, null, iso(-1100), iso(-60)).lastInsertRowid
    );
    insertHistory.run(r2, s1, sv2, null, 'WAITLISTED', sv2, 'SV', 'Vào danh sách chờ (#1)', iso(-1100));
    insertHistory.run(r2, s1, sv2, 'WAITLISTED', 'INVITED', null, 'SYSTEM', 'Mời nhận chỗ từ danh sách chờ', iso(-60));
    insertNotif.run(
      sv2,
      s1,
      r2,
      'WAITLIST_INVITED',
      'Lời mời xác nhận chỗ tham dự',
      'Ca "Ca 1 — Sáng Thứ Bảy" (Thiết kế Hệ thống Phân tán & Xử lý Đồng thời) hiện có chỗ trống dành cho bạn. Vui lòng xác nhận trước thời hạn.',
      0,
      iso(-60)
    );

    const r3 = Number(
      insertReg.run(sv3, s1, 'WAITLISTED', 1, null, null, null, null, null, null, iso(-1000), iso(-60)).lastInsertRowid
    );
    insertHistory.run(r3, s1, sv3, null, 'WAITLISTED', sv3, 'SV', 'Vào danh sách chờ', iso(-1000));

    const r4 = Number(
      insertReg.run(sv4, s1, 'WAITLISTED', 2, null, null, null, null, null, null, iso(-900), iso(-60)).lastInsertRowid
    );
    insertHistory.run(r4, s1, sv4, null, 'WAITLISTED', sv4, 'SV', 'Vào danh sách chờ', iso(-900));

    // s2: sv4 & sv5 confirmed
    const r5 = Number(
      insertReg.run(sv4, s2, 'CONFIRMED', null, 1, null, null, iso(-800), null, null, iso(-800), iso(-800)).lastInsertRowid
    );
    insertHistory.run(r5, s2, sv4, null, 'CONFIRMED', sv4, 'SV', 'Đăng ký chỗ thành công', iso(-800));

    const r6 = Number(
      insertReg.run(sv5, s2, 'CONFIRMED', null, 2, null, null, iso(-750), null, null, iso(-750), iso(-750)).lastInsertRowid
    );
    insertHistory.run(r6, s2, sv5, null, 'CONFIRMED', sv5, 'SV', 'Đăng ký chỗ thành công', iso(-750));

    // s3b: sv1 confirmed so overlap with s2 (3120..3300 vs 3150..3330) triggers if sv1 tries s2!
    const r7 = Number(
      insertReg.run(sv1, s3b, 'CONFIRMED', null, 1, null, null, iso(-500), null, null, iso(-500), iso(-500)).lastInsertRowid
    );
    insertHistory.run(r7, s3b, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-500));

    // s4 (ONGOING): sv1 ATTENDED, sv2 CONFIRMED, sv3 CONFIRMED
    const r8 = Number(
      insertReg.run(sv1, s4, 'ATTENDED', null, 1, null, null, iso(-2000), iso(-15), null, iso(-2000), iso(-15)).lastInsertRowid
    );
    insertHistory.run(r8, s4, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-2000));
    insertHistory.run(r8, s4, sv1, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-15));

    const r9 = Number(
      insertReg.run(sv2, s4, 'CONFIRMED', null, 2, null, null, iso(-1950), null, null, iso(-1950), iso(-1950)).lastInsertRowid
    );
    insertHistory.run(r9, s4, sv2, null, 'CONFIRMED', sv2, 'SV', 'Đăng ký chỗ thành công', iso(-1950));

    const r10 = Number(
      insertReg.run(sv3, s4, 'CONFIRMED', null, 3, null, null, iso(-1900), null, null, iso(-1900), iso(-1900)).lastInsertRowid
    );
    insertHistory.run(r10, s4, sv3, null, 'CONFIRMED', sv3, 'SV', 'Đăng ký chỗ thành công', iso(-1900));

    // s5 (ENDED): sv1..sv3 ATTENDED, sv4 NO_SHOW, sv5 CANCELLED, sv6 EXPIRED
    const r11 = Number(
      insertReg.run(sv1, s5, 'ATTENDED', null, 1, null, null, iso(-5000), iso(-1450), null, iso(-5000), iso(-1450)).lastInsertRowid
    );
    insertHistory.run(r11, s5, sv1, null, 'CONFIRMED', sv1, 'SV', 'Đăng ký chỗ thành công', iso(-5000));
    insertHistory.run(r11, s5, sv1, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-1450));

    const r12 = Number(
      insertReg.run(sv2, s5, 'ATTENDED', null, 2, null, null, iso(-4900), iso(-1445), null, iso(-4900), iso(-1445)).lastInsertRowid
    );
    insertHistory.run(r12, s5, sv2, null, 'CONFIRMED', sv2, 'SV', 'Đăng ký chỗ thành công', iso(-4900));
    insertHistory.run(r12, s5, sv2, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-1445));

    const r13 = Number(
      insertReg.run(sv3, s5, 'ATTENDED', null, 3, null, null, iso(-4800), iso(-1440), null, iso(-4800), iso(-1440)).lastInsertRowid
    );
    insertHistory.run(r13, s5, sv3, null, 'CONFIRMED', sv3, 'SV', 'Đăng ký chỗ thành công', iso(-4800));
    insertHistory.run(r13, s5, sv3, 'CONFIRMED', 'ATTENDED', btc1, 'BTC', 'Điểm danh có mặt', iso(-1440));

    const r14 = Number(
      insertReg.run(sv4, s5, 'NO_SHOW', null, 4, null, null, iso(-4700), null, null, iso(-4700), iso(-1320)).lastInsertRowid
    );
    insertHistory.run(r14, s5, sv4, null, 'CONFIRMED', sv4, 'SV', 'Đăng ký chỗ thành công', iso(-4700));
    insertHistory.run(r14, s5, sv4, 'CONFIRMED', 'NO_SHOW', null, 'SYSTEM', 'Vắng mặt khi kết thúc ca', iso(-1320));

    const r15 = Number(
      insertReg.run(sv5, s5, 'CANCELLED', null, null, null, null, iso(-4600), null, iso(-3500), iso(-4600), iso(-3500)).lastInsertRowid
    );
    insertHistory.run(r15, s5, sv5, null, 'CONFIRMED', sv5, 'SV', 'Đăng ký chỗ thành công', iso(-4600));
    insertHistory.run(r15, s5, sv5, 'CONFIRMED', 'CANCELLED', sv5, 'SV', 'Hủy đăng ký trước giờ diễn ra', iso(-3500));

    const r16 = Number(
      insertReg.run(sv6, s5, 'EXPIRED', null, null, null, iso(-3500), null, null, null, iso(-4500), iso(-2060)).lastInsertRowid
    );
    insertHistory.run(r16, s5, sv6, null, 'WAITLISTED', sv6, 'SV', 'Vào danh sách chờ', iso(-4500));
    insertHistory.run(r16, s5, sv6, 'WAITLISTED', 'INVITED', null, 'SYSTEM', 'Mời nhận chỗ từ danh sách chờ', iso(-3500));
    insertHistory.run(r16, s5, sv6, 'INVITED', 'EXPIRED', null, 'SYSTEM', 'Hết hạn xác nhận lời mời', iso(-2060));

    db.exec('COMMIT');
    return true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
