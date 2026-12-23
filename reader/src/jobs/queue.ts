// Persistent job queue backed by the scheduled_jobs table.
// - jobs survive restarts (they are rows, not timers)
// - one job runs at a time (the server is a 4-core box shared with Ollama)
// - failures retry with exponential backoff up to max_attempts
// - jobs left "running" by a crash are re-queued on startup
import { and, eq, lt, sql } from 'drizzle-orm';
import { schema, type DB } from '../db/client.js';

type Job = typeof schema.scheduledJobs.$inferSelect;
export type JobHandler = (payload: any, job: Job) => Promise<unknown>;

export class JobQueue {
  private handlers = new Map<string, JobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly db: DB, private readonly log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void }) {}

  register(type: string, handler: JobHandler) {
    this.handlers.set(type, handler);
  }

  // Returns false when a job with the same dedupe key already exists.
  enqueue(type: string, payload: unknown = {}, opts: { runAt?: number; dedupeKey?: string; maxAttempts?: number } = {}): boolean {
    const res = this.db
      .insert(schema.scheduledJobs)
      .values({
        type,
        payload: JSON.stringify(payload),
        runAt: opts.runAt ?? Date.now(),
        dedupeKey: opts.dedupeKey ?? null,
        maxAttempts: opts.maxAttempts ?? 3,
        createdAt: Date.now(),
      })
      .onConflictDoNothing()
      .run();
    return res.changes > 0;
  }

  // Re-queue a finished/failed job that used a dedupe key (e.g. "regenerate today's paper").
  requeue(dedupeKey: string, runAt = Date.now()) {
    this.db
      .update(schema.scheduledJobs)
      .set({ status: 'queued', runAt, attempts: 0, lastError: null, lockedAt: null, finishedAt: null })
      .where(and(eq(schema.scheduledJobs.dedupeKey, dedupeKey), sql`${schema.scheduledJobs.status} != 'running'`))
      .run();
  }

  recoverStuck(olderThanMs = 30 * 60_000) {
    return this.db
      .update(schema.scheduledJobs)
      .set({ status: 'queued', lockedAt: null })
      .where(and(eq(schema.scheduledJobs.status, 'running'), lt(schema.scheduledJobs.lockedAt, Date.now() - olderThanMs)))
      .run().changes;
  }

  // Claim the next due job atomically, run it, record the outcome.
  async tick(): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const now = Date.now();
      const job = this.db
        .update(schema.scheduledJobs)
        .set({ status: 'running', lockedAt: now, attempts: sql`${schema.scheduledJobs.attempts} + 1` })
        .where(
          sql`${schema.scheduledJobs.id} = (SELECT id FROM scheduled_jobs WHERE status = 'queued' AND run_at <= ${now} ORDER BY run_at, id LIMIT 1)`,
        )
        .returning()
        .get();
      if (!job) return false;
      const handler = this.handlers.get(job.type);
      try {
        if (!handler) throw new Error(`No handler for job type ${job.type}`);
        await handler(JSON.parse(job.payload), job);
        this.db.update(schema.scheduledJobs).set({ status: 'done', finishedAt: Date.now(), lastError: null }).where(eq(schema.scheduledJobs.id, job.id)).run();
        this.log.info({ job: job.type, id: job.id }, 'job done');
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
        const giveUp = job.attempts >= job.maxAttempts;
        this.db
          .update(schema.scheduledJobs)
          .set(
            giveUp
              ? { status: 'failed', lastError: msg, finishedAt: Date.now() }
              : { status: 'queued', lastError: msg, runAt: Date.now() + 60_000 * 2 ** job.attempts, lockedAt: null },
          )
          .where(eq(schema.scheduledJobs.id, job.id))
          .run();
        this.log.error({ job: job.type, id: job.id, attempt: job.attempts, err: msg }, giveUp ? 'job failed permanently' : 'job failed, will retry');
      }
      return true;
    } finally {
      this.busy = false;
    }
  }

  // Run everything that is due (used by tests and the CLI).
  async drain(max = 100) {
    let n = 0;
    while (n < max && (await this.tick())) n++;
    return n;
  }

  start(intervalMs = 3000) {
    this.recoverStuck();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  recent(limit = 30) {
    return this.db.select().from(schema.scheduledJobs).orderBy(sql`${schema.scheduledJobs.id} DESC`).limit(limit).all();
  }
}
