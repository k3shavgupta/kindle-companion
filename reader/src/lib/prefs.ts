// Typed user preferences stored as JSON rows in the preferences table.
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type DB, OWNER_ID } from '../db/client.js';

// Tech first and crisp: tech sections lead with full coverage, the rest are short briefs.
// "opportunities" is filled by the opportunity scout (src/agent/opportunities.ts).
export const DEFAULT_SECTIONS = [
  { key: 'top', title: 'Top tech stories', enabled: true },
  { key: 'ai', title: 'Artificial intelligence', enabled: true },
  { key: 'technology', title: 'Technology', enabled: true },
  { key: 'startups', title: 'Startups and funding', enabled: true },
  { key: 'research', title: 'Research and discoveries', enabled: true },
  { key: 'opportunities', title: 'Opportunities for you', enabled: true },
  { key: 'india', title: 'India in brief', enabled: true },
  { key: 'world', title: 'World in brief', enabled: true },
  { key: 'business', title: 'Business in brief', enabled: true },
  { key: 'markets', title: 'Markets in brief', enabled: true },
  { key: 'policy', title: 'Policy in brief', enabled: true },
  { key: 'learn', title: 'Interesting things to learn', enabled: true },
  // The scout's business ideas replace this; kept for anyone who turns it back on
  { key: 'idea', title: 'One business idea of the day', enabled: false },
  { key: 'think', title: 'One thing worth thinking about', enabled: true },
];

const sectionSchema = z.object({ key: z.string(), title: z.string(), enabled: z.boolean() });

export const prefsSchema = z.object({
  fontSize: z.enum(['S', 'M', 'L', 'XL']).default('M'),
  lineSpacing: z.enum(['tight', 'normal', 'loose']).default('normal'),
  pageFill: z.number().min(0.5).max(1.3).default(0.92), // tune if text overflows on the device
  explainLanguage: z.enum(['en', 'hi', 'hinglish']).default('en'),
  translateTarget: z.enum(['hi', 'en', 'hinglish']).default('hi'),
  tapToSelect: z.boolean().default(true),
  hindiMode: z.enum(['text', 'image']).default('text'),
  dailyMode: z.enum(['5', '15', 'deep']).default('15'),
  reviewLimit: z.number().int().min(1).max(200).default(10),
  newCardLimit: z.number().int().min(0).max(100).default(10),
  newsSections: z.array(sectionSchema).default(DEFAULT_SECTIONS),
  // learned from opened articles and "more/less like this" (section -> weight)
  sectionWeights: z.record(z.string(), z.number()).default({}),
  topicWeights: z.record(z.string(), z.number()).default({}),
  // Who the opportunity scout is looking for: skills, city, remote or not, interests
  scoutProfile: z.string().max(2000).default(''),
});

export type Prefs = z.infer<typeof prefsSchema>;

export function getPrefs(db: DB, userId = OWNER_ID): Prefs {
  const rows = db.select().from(schema.preferences).where(eq(schema.preferences.userId, userId)).all();
  const obj: Record<string, unknown> = {};
  for (const r of rows) {
    try {
      obj[r.key] = JSON.parse(r.value);
    } catch {
      // ignore a corrupt row and fall back to the default for that key
    }
  }
  const parsed = prefsSchema.safeParse(obj);
  if (parsed.success) return parsed.data;
  // Drop invalid keys one by one rather than losing every preference
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const single = prefsSchema.safeParse({ [k]: v });
    if (single.success) clean[k] = v;
  }
  return prefsSchema.parse(clean);
}

export function setPrefs(db: DB, patch: Partial<Prefs>, userId = OWNER_ID) {
  const merged = prefsSchema.parse({ ...getPrefs(db, userId), ...patch });
  for (const key of Object.keys(patch) as (keyof Prefs)[]) {
    const value = JSON.stringify(merged[key]);
    db.insert(schema.preferences)
      .values({ userId, key, value, updatedAt: Date.now() })
      .onConflictDoUpdate({ target: [schema.preferences.userId, schema.preferences.key], set: { value, updatedAt: Date.now() } })
      .run();
  }
  return merged;
}

export function deletePref(db: DB, key: string, userId = OWNER_ID) {
  db.delete(schema.preferences).where(and(eq(schema.preferences.userId, userId), eq(schema.preferences.key, key))).run();
}
