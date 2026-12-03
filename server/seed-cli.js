import fs from 'node:fs';
import path from 'node:path';
import { createDatabase, seedDatabaseIfEmpty } from './db.js';

const dbPath = path.resolve(process.cwd(), 'data', 'workshop.db');
let unlinkedAll = true;
for (const ext of ['', '-wal', '-shm']) {
  const target = `${dbPath}${ext}`;
  if (fs.existsSync(target)) {
    try {
      fs.unlinkSync(target);
    } catch {
      unlinkedAll = false;
    }
  }
}

const db = createDatabase(dbPath);
if (!unlinkedAll) {
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec(`
    DELETE FROM notifications;
    DELETE FROM session_changes;
    DELETE FROM registration_history;
    DELETE FROM registrations;
    DELETE FROM guest_seats;
    DELETE FROM sessions;
    DELETE FROM workshops;
    DELETE FROM users;
    DELETE FROM sqlite_sequence;
  `);
  db.exec('PRAGMA foreign_keys = ON;');
}

seedDatabaseIfEmpty(db);
db.close();
console.log('Đã khởi tạo cơ sở dữ liệu tại data/workshop.db');
