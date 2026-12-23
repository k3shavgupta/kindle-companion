// Device pairing and sessions.
// - A paired device can create a 6-digit PIN (admin page or CLI); it expires
//   in 10 minutes and works once.
// - Entering the PIN on a new device creates a long-lived random token, sent
//   as an HttpOnly cookie (browsers) or a Bearer token (KOReader plugin).
// - Only SHA-256 hashes of PINs and tokens are stored.
import crypto from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { schema, type DB, OWNER_ID } from '../db/client.js';
import { sha256 } from '../lib/text.js';

export const COOKIE = 'aviato_session';
const PIN_TTL_MS = 10 * 60_000;
const MAX_PIN_FAILURES = 10;

type Device = typeof schema.devices.$inferSelect;

declare module 'fastify' {
  interface FastifyRequest {
    device?: Device;
  }
  interface FastifyContextConfig {
    public?: boolean;
  }
}

export function createPin(db: DB): string {
  const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  db.insert(schema.pairingPins).values({ pinHash: sha256(`pin:${pin}`), expiresAt: Date.now() + PIN_TTL_MS, createdAt: Date.now() }).run();
  return pin;
}

export function redeemPin(db: DB, pin: string, name: string, kind: 'browser' | 'koreader'): string | null {
  const clean = pin.replace(/\D/g, '');
  const now = Date.now();
  const active = and(isNull(schema.pairingPins.usedAt), gt(schema.pairingPins.expiresAt, now), sql`${schema.pairingPins.failedAttempts} < ${MAX_PIN_FAILURES}`);
  const match = clean.length === 6 ? db.select().from(schema.pairingPins).where(and(active, eq(schema.pairingPins.pinHash, sha256(`pin:${clean}`)))).get() : undefined;
  if (!match) {
    // Every failure counts against all live PINs, so guessing burns them out.
    db.update(schema.pairingPins).set({ failedAttempts: sql`${schema.pairingPins.failedAttempts} + 1` }).where(active).run();
    return null;
  }
  db.update(schema.pairingPins).set({ usedAt: now }).where(eq(schema.pairingPins.id, match.id)).run();
  const token = crypto.randomBytes(32).toString('base64url');
  db.insert(schema.devices)
    .values({ userId: OWNER_ID, name: name.trim().slice(0, 60) || 'Device', kind, tokenHash: sha256(`tok:${token}`), createdAt: now, lastSeenAt: now })
    .run();
  return token;
}

export function deviceForToken(db: DB, token: string | undefined): Device | undefined {
  if (!token || token.length < 20 || token.length > 200) return undefined;
  const d = db
    .select()
    .from(schema.devices)
    .where(and(eq(schema.devices.tokenHash, sha256(`tok:${token}`)), isNull(schema.devices.revokedAt)))
    .get();
  if (d && (!d.lastSeenAt || Date.now() - d.lastSeenAt > 5 * 60_000)) {
    db.update(schema.devices).set({ lastSeenAt: Date.now() }).where(eq(schema.devices.id, d.id)).run();
  }
  return d;
}

export function revokeDevice(db: DB, id: number) {
  db.update(schema.devices).set({ revokedAt: Date.now() }).where(eq(schema.devices.id, id)).run();
}

export function listDevices(db: DB) {
  return db.select().from(schema.devices).where(isNull(schema.devices.revokedAt)).all();
}

// Same-origin check for state-changing requests (CSRF defence in addition to
// SameSite cookies, which the old Kindle browser may not honour).
function sameOrigin(req: FastifyRequest): boolean {
  const host = req.headers.host;
  const src = req.headers.origin ?? req.headers.referer;
  if (!src || !host) return true; // old browsers may send neither; the cookie is still required
  try {
    return new URL(src).host === host;
  } catch {
    return false;
  }
}

export function registerAuth(app: FastifyInstance, db: DB) {
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const token = bearer ?? req.cookies?.[COOKIE];
    const device = deviceForToken(db, token);
    if (device) req.device = device;
    if (req.routeOptions.config?.public) return;
    if (!device) {
      if (req.url.startsWith('/api/')) return reply.code(401).send({ error: 'Not paired. Pair this device with a PIN.' });
      return reply.redirect('/pair');
    }
    if (req.method === 'POST' && !bearer && !sameOrigin(req)) return reply.code(403).send('Cross-site request blocked.');
  });
}

export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean) {
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: 60 * 60 * 24 * 400 });
}
