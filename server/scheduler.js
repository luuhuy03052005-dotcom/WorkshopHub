import { sweepAllAutomations } from './services/workshopService.js';

export function createAutomationScheduler(
  db,
  { intervalMs = 10_000, getNow = () => new Date() } = {}
) {
  let timer = null;
  let running = false;

  async function runOnce() {
    if (running) return null;
    running = true;
    try {
      return await sweepAllAutomations(db, getNow());
    } catch (err) {
      console.error('[Scheduler]', err);
      return null;
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      void runOnce();
    }, intervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, runOnce };
}
