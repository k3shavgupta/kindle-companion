// Entry point: start the web server, the job worker and the scheduler.
import { buildApp } from './app.js';
import { startScheduler } from './jobs/tasks.js';
import { createPin, listDevices } from './auth/auth.js';

const { app, ctx, cfg } = await buildApp();

const recovered = ctx.jobs.recoverStuck(0);
if (recovered) app.log.info({ recovered }, 'requeued jobs interrupted by a restart');
ctx.jobs.start();
const stopScheduler = cfg.DISABLE_SCHEDULER ? () => undefined : startScheduler(ctx);

await app.listen({ port: cfg.PORT, host: cfg.HOST });

// First run: no device is paired yet, so print a PIN to the log.
if (listDevices(ctx.db).length === 0) {
  const pin = createPin(ctx.db);
  app.log.warn(`No device is paired yet. Open http://<aviato>:${cfg.PORT}/pair and enter PIN ${pin} (valid 10 minutes). Run "npm run cli -- pair" for a new one.`);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    app.log.info(`${sig} received, shutting down`);
    stopScheduler();
    await app.close();
    process.exit(0);
  });
}
