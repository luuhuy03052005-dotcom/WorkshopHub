import { createDatabase, seedDatabaseIfEmpty } from '../server/db.js';
import { createApp } from '../server/app.js';

let cachedApp = null;

function getApp() {
  if (!cachedApp) {
    const db = createDatabase();
    seedDatabaseIfEmpty(db);
    cachedApp = createApp({ db });
  }
  return cachedApp;
}

export default function handler(req, res) {
  const app = getApp();
  return app(req, res);
}
