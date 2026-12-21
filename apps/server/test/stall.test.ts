import { describe, expect, it } from 'vitest';
import { STALL_CHECK_MS, stalledFor } from '../src/lib/stall.js';

describe('noticing the hub was not running', () => {
  const t0 = Date.UTC(2026, 11, 20, 22, 45);
  it('is quiet when checks come on time or a little late (a busy minute)', () => {
    expect(stalledFor(t0, t0 + STALL_CHECK_MS)).toBe(0);
    expect(stalledFor(t0, t0 + STALL_CHECK_MS + 30_000)).toBe(0);
  });
  it('tells how long the hub was stopped', () => {
    const fourHours = 4 * 3600_000;
    expect(stalledFor(t0, t0 + STALL_CHECK_MS + fourHours)).toBe(fourHours);
  });
});
