import { connectDatabase, seedDatabaseIfEmpty } from '../server/db.js';
import { createApp } from '../server/app.js';

let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const db = await connectDatabase();
      await seedDatabaseIfEmpty(db);
      return createApp({ db });
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (err) {
    console.error('[Vercel API Error]', err);
    return res.status(500).json({
      error: 'DB_CONNECTION_ERROR',
      message: err?.message || 'Không thể kết nối MongoDB.',
    });
  }
}
