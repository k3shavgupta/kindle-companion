import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '../src/db/client.js';
import { schedulerTick } from '../src/jobs/tasks.js';
import { istToUtc } from '../src/lib/time.js';
import { makeApp } from './helpers.js';

describe('job queue and scheduler', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  beforeEach(async () => (built = await makeApp()));
  afterEach(async () => built.cleanup());

  it('dedupes by key and retries failures with backoff', async () => {
    let runs = 0;
    built.ctx.jobs.register('flaky', async () => {
      runs++;
      if (runs < 2) throw new Error('boom');
    });
    expect(built.ctx.jobs.enqueue('flaky', {}, { dedupeKey: 'k1', maxAttempts: 3 })).toBe(true);
    expect(built.ctx.jobs.enqueue('flaky', {}, { dedupeKey: 'k1' })).toBe(false);
    await built.ctx.jobs.tick();
    let row = built.ctx.db.select().from(schema.scheduledJobs).where(eq(schema.scheduledJobs.dedupeKey, 'k1')).get()!;
    expect(row.status).toBe('queued');
    expect(row.lastError).toContain('boom');
    expect(row.runAt).toBeGreaterThan(Date.now());
    built.ctx.db.update(schema.scheduledJobs).set({ runAt: 0 }).where(eq(schema.scheduledJobs.id, row.id)).run();
    await built.ctx.jobs.tick();
    row = built.ctx.db.select().from(schema.scheduledJobs).where(eq(schema.scheduledJobs.id, row.id)).get()!;
    expect(row.status).toBe('done');
  });

  it('recovers jobs left running by a crash', () => {
    built.ctx.jobs.enqueue('x', {}, { dedupeKey: 'crash' });
    built.ctx.db.update(schema.scheduledJobs).set({ status: 'running', lockedAt: Date.now() - 3600_000 }).run();
    expect(built.ctx.jobs.recoverStuck()).toBe(1);
  });

  it('queues the newspaper only after its IST time, once per day', () => {
    const date = '2026-12-23';
    const at = istToUtc(date, built.cfg.NEWSPAPER_HOUR_IST, built.cfg.NEWSPAPER_MINUTE_IST);
    schedulerTick(built.ctx, at - 60_000);
    const count = () => built.ctx.db.select().from(schema.scheduledJobs).where(eq(schema.scheduledJobs.type, 'newspaper')).all().length;
    expect(count()).toBe(0);
    schedulerTick(built.ctx, at + 60_000);
    schedulerTick(built.ctx, at + 120_000);
    expect(count()).toBe(1);
    // Default 04:30 IST leaves 90 minutes before the promised 06:00
    expect(built.cfg.NEWSPAPER_HOUR_IST * 60 + built.cfg.NEWSPAPER_MINUTE_IST).toBeLessThanOrEqual(5 * 60);
  });
});
