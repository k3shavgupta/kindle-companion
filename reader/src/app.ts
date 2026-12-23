// Builds the Fastify app. Used by the server entry point and by tests, which
// pass a temporary DATA_DIR and mock AI providers.
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { loadConfig, ensureDataDirs, type Config } from './config.js';
import { openDb } from './db/client.js';
import { AiService } from './ai/service.js';
import type { Provider } from './ai/providers.js';
import { JobQueue } from './jobs/queue.js';
import { registerJobs, type Ctx } from './jobs/tasks.js';
import { registerAuth } from './auth/auth.js';
import { registerKindle } from './web/kindle/routes.js';
import { registerReader } from './web/kindle/reader.js';
import { registerDaily } from './web/kindle/daily.js';
import { registerRevise } from './web/kindle/revise.js';
import { registerScout } from './web/kindle/scout.js';
import { registerAdmin } from './web/admin/routes.js';
import { registerApi } from './web/api/routes.js';
import { seedDefaultSources } from './news/sources.js';
import { errorPage } from './web/kindle/layout.js';

export interface BuildOptions {
  env?: Record<string, string | undefined>;
  providers?: Provider[]; // extra (mock) AI providers for tests
  logger?: boolean;
}

export async function buildApp(opts: BuildOptions = {}): Promise<{ app: FastifyInstance; ctx: Ctx; cfg: Config }> {
  const cfg = loadConfig(opts.env);
  ensureDataDirs(cfg);
  const { db, sqlite } = openDb(cfg);

  const app = Fastify({
    logger: opts.logger === false ? false : { level: cfg.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 2 * 1024 * 1024, // JSON/forms; book uploads go through multipart with their own limit
    trustProxy: false,
  });

  const ai = new AiService(db, cfg, opts.providers ?? []);
  const jobs = new JobQueue(db, { info: (o, m) => app.log.info(o, m), error: (o, m) => app.log.error(o, m) });
  const ctx: Ctx = { db, sqlite, cfg, ai, jobs };
  registerJobs(ctx);
  seedDefaultSources(db);

  // Static assets are public; everything else needs a paired device.
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/static/')) route.config = { ...(route.config as object), public: true };
  });
  await app.register(cookie);
  await app.register(formbody, { bodyLimit: 256 * 1024 });
  await app.register(multipart, { limits: { fileSize: cfg.MAX_UPLOAD_BYTES, files: 10, fields: 20 } });
  // Generous global limit (the Kindle loads one page at a time); tighter
  // limits are set per route for pairing and AI calls.
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });
  await app.register(fastifyStatic, { root: cfg.publicDir, prefix: '/static/', maxAge: '1d', decorateReply: false });

  registerAuth(app, db);

  // Security headers. The Kindle pages use no scripts at all.
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin'); // no-referrer would make browsers send Origin: null on our own forms
    if (!req.url.startsWith('/admin/preview')) reply.header('x-frame-options', 'SAMEORIGIN');
    const type = String(reply.getHeader('content-type') ?? '');
    if (type.startsWith('text/html')) {
      reply.header('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'none'; frame-ancestors 'self'; form-action 'self'");
      reply.header('cache-control', 'no-store');
    }
    return payload;
  });

  registerKindle(app, ctx);
  registerReader(app, ctx);
  registerDaily(app, ctx);
  registerRevise(app, ctx);
  registerScout(app, ctx);
  registerAdmin(app, ctx);
  registerApi(app, ctx);

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
    return reply.code(404).type('text/html').send(errorPage('Not found', 'That page does not exist.'));
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (code >= 500) req.log.error({ err }, 'request failed');
    const message = code === 413 ? 'That file is too large.' : code === 429 ? 'Too many requests. Wait a minute and try again.' : code >= 500 ? 'Something went wrong on Aviato.' : err.message;
    if (req.url.startsWith('/api/')) return reply.code(code).send({ error: message });
    return reply.code(code).type('text/html').send(errorPage('Problem', message));
  });

  app.addHook('onClose', async () => {
    jobs.stop();
    sqlite.close();
  });

  return { app, ctx, cfg };
}
