export class SessionLockManager {
  constructor() {
    this.queues = new Map();
  }

  async runExclusive(key, fn) {
    const lockKey = String(key);
    const previous = this.queues.get(lockKey) ?? Promise.resolve();

    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });

    const tail = previous.then(() => current);
    this.queues.set(lockKey, tail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(lockKey) === tail) {
        this.queues.delete(lockKey);
      }
    }
  }
}

export const sessionLock = new SessionLockManager();

export function runImmediateTransaction(db, fn) {
  if (db._inTxDepth && db._inTxDepth > 0) {
    const spName = `sp_${db._inTxDepth}`;
    db._inTxDepth += 1;
    db.exec(`SAVEPOINT ${spName}`);
    try {
      const result = fn();
      db.exec(`RELEASE SAVEPOINT ${spName}`);
      return result;
    } catch (err) {
      db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
      db.exec(`RELEASE SAVEPOINT ${spName}`);
      throw err;
    } finally {
      db._inTxDepth -= 1;
    }
  }

  db._inTxDepth = 1;
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  } finally {
    db._inTxDepth = 0;
  }
}

export async function withSessionTransaction(db, sessionId, fn) {
  return sessionLock.runExclusive(`session:${sessionId}`, () =>
    runImmediateTransaction(db, fn)
  );
}
