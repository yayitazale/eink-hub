import type { FastifyBaseLogger } from 'fastify';

/** How often the hub checks that it is running. */
export const STALL_CHECK_MS = 10_000;
/** A check this much later than due means the hub did not run in between. */
export const STALL_MIN_MS = 60_000;

/**
 * How long the hub did not run between two checks, or 0. A container paused, a host suspended or a
 * disk that stops answering (the database waits on it) freeze the whole hub: nothing runs, nothing is
 * logged, and the work due meanwhile all happens at once when it runs again.
 */
export function stalledFor(previous: number, now: number, every = STALL_CHECK_MS): number {
  const late = now - previous - every;
  return late >= STALL_MIN_MS ? late : 0;
}

/** Log every time the hub ran again after a stop, so a burst of late work has its cause in the log. */
export function watchStalls(log: FastifyBaseLogger, every = STALL_CHECK_MS) {
  let previous = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const ms = stalledFor(previous, now, every);
    if (ms)
      log.warn(
        { from: new Date(now - ms).toISOString(), minutes: Math.round(ms / 60_000) },
        'hub was not running: paused container, suspended host or stalled disk; work due meanwhile runs now',
      );
    previous = now;
  }, every);
  timer.unref();
  return () => clearInterval(timer);
}
