import {
  clearDatabaseForSeed,
  connectDatabase,
  seedDatabaseIfEmpty,
} from './db.js';

const db = await connectDatabase();
await clearDatabaseForSeed(db);
await seedDatabaseIfEmpty(db);
await db.close();
console.log('Đã khởi tạo cơ sở dữ liệu MongoDB tại database:', db._dbName);
