import { connectDatabase, seedDatabaseIfEmpty } from './db.js';
import { createApp } from './app.js';
import { createAutomationScheduler } from './scheduler.js';

const PORT = Number(process.env.PORT || 3005);
const HOST = process.env.HOST || '127.0.0.1';

const db = await connectDatabase();
await seedDatabaseIfEmpty(db);

const scheduler = createAutomationScheduler(db, { intervalMs: 10_000 });
scheduler.start();

const app = createApp({ db });

const server = app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});

async function shutdown() {
  scheduler.stop();
  server.close(async () => {
    try {
      await db.close();
    } catch {
      // ignore
    }
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
