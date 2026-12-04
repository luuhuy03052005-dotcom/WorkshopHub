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

async function runMongoTransaction(db, sessionId, fn) {
  const client = db?._mongoClient;
  if (!client || db._supportsTransactions === false) {
    return fn(null);
  }

  const clientSession = client.startSession();
  try {
    let outcome;
    await clientSession.withTransaction(async () => {
      if (sessionId !== null && sessionId !== undefined) {
        await db.collection('sessions').updateOne(
          { id: Number(sessionId) },
          { $inc: { _tx_seq: 1 } },
          { session: clientSession }
        );
      }
      outcome = await fn(clientSession);
    });
    return outcome;
  } catch (err) {
    const msg = String(err?.message || '');
    if (
      err?.code === 20 ||
      err?.codeName === 'IllegalOperation' ||
      msg.includes('Transaction numbers are only allowed on a replica set')
    ) {
      db._supportsTransactions = false;
      return fn(null);
    }
    throw err;
  } finally {
    await clientSession.endSession();
  }
}

export async function runImmediateTransaction(db, fn) {
  return sessionLock.runExclusive('global', () =>
    runMongoTransaction(db, null, fn)
  );
}

export async function withSessionTransaction(db, sessionId, fn) {
  return sessionLock.runExclusive(`session:${sessionId}`, () =>
    runMongoTransaction(db, sessionId, fn)
  );
}
