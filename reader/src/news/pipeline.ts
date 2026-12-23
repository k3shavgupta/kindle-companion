// The Aviato Daily: ingest -> dedupe -> cluster -> rank -> summarise -> store.
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type DB } from '../db/client.js';
import type { Config } from '../config.js';
import type { AiService } from '../ai/service.js';
import { STYLE, UNTRUSTED, fence } from '../ai/prompts.js';
import { getPrefs, setPrefs, type Prefs } from '../lib/prefs.js';
import { istDate, DAY_MS } from '../lib/time.js';
import { COUNTRY } from '../lib/place.js';
import { jaccard, sentences, tokenSet, tokens, truncateWords, wordCount } from '../lib/text.js';
import { fetchFeed } from './rss.js';
import { AI_KEYWORDS, TECH_SECTIONS } from './sources.js';
import { latestScout, type Pick as ScoutPick } from '../agent/opportunities.js';

type Article = typeof schema.newsArticles.$inferSelect;
type Source = typeof schema.newsSources.$inferSelect;

// ---------------------------------------------------------------- ingest --
export async function fetchAllSources(db: DB, cfg: Config) {
  const sources = db.select().from(schema.newsSources).where(eq(schema.newsSources.enabled, true)).all();
  let added = 0;
  const failed: string[] = [];
  // Fetch a few feeds at a time
  const queue = [...sources];
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const r = await fetchFeed(s.url, { etag: s.etag, lastModified: s.lastModified, allowFile: cfg.ALLOW_FILE_FEEDS });
      const now = Date.now();
      if (r.status === 'error') {
        failed.push(s.name);
        db.update(schema.newsSources)
          .set({ lastFetchedAt: now, lastStatus: 'error', lastError: r.error ?? 'error', failureCount: s.failureCount + 1 })
          .where(eq(schema.newsSources.id, s.id))
          .run();
        continue;
      }
      const items = r.items.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)).slice(0, s.maxItems);
      for (const it of items) {
        // Publication date validation: missing or far-future dates are marked unverified.
        let published = it.publishedAt;
        let verified = true;
        if (!published || published > now + 6 * 3600_000 || published < now - 365 * DAY_MS) {
          published = now;
          verified = false;
        }
        const res = db
          .insert(schema.newsArticles)
          .values({
            sourceId: s.id,
            url: it.url,
            urlHash: it.urlHash,
            title: it.title,
            summaryText: it.summary,
            author: it.author,
            publishedAt: published,
            dateVerified: verified,
            fetchedAt: now,
            section: classifySection(s.section, `${it.title} ${it.summary.slice(0, 300)}`),
          })
          .onConflictDoNothing()
          .run();
        added += res.changes;
      }
      db.update(schema.newsSources)
        .set({ lastFetchedAt: now, lastStatus: r.status, lastError: null, failureCount: 0, etag: r.etag ?? s.etag, lastModified: r.lastModified ?? s.lastModified })
        .where(eq(schema.newsSources.id, s.id))
        .run();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  // Keep the article table bounded (90 days)
  db.delete(schema.newsArticles).where(sql`${schema.newsArticles.fetchedAt} < ${Date.now() - 90 * DAY_MS} AND ${schema.newsArticles.openCount} = 0`).run();
  return { sources: sources.length, failed, added };
}

export function classifySection(sourceSection: string, text: string) {
  if (sourceSection !== 'research' && AI_KEYWORDS.test(text)) return 'ai';
  return sourceSection;
}

// ------------------------------------------------------ cluster & rank --
export interface Cluster {
  key: string;
  section: string;
  articles: (Article & { sourceName: string; sourceWeight: number })[];
  score: number;
}

export function clusterArticles(articles: Cluster['articles']): Cluster[] {
  const clusters: (Cluster & { rep: Set<string>; repTitle: Set<string> })[] = [];
  const sorted = [...articles].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  for (const a of sorted) {
    const titleSet = tokenSet(a.title);
    const fullSet = tokenSet(`${a.title} ${a.summaryText.slice(0, 250)}`);
    const match = clusters.find((c) => jaccard(titleSet, c.repTitle) >= 0.45 || jaccard(fullSet, c.rep) >= 0.35);
    if (match) match.articles.push(a);
    else clusters.push({ key: `c${a.id}`, section: a.section, articles: [a], score: 0, rep: fullSet, repTitle: titleSet });
  }
  for (const c of clusters) {
    // Majority section; AI wins if any member was classified as AI.
    const counts = new Map<string, number>();
    for (const a of c.articles) counts.set(a.section, (counts.get(a.section) ?? 0) + 1);
    c.section = counts.has('ai') ? 'ai' : [...counts.entries()].sort((x, y) => y[1] - x[1])[0][0];
  }
  return clusters.map(({ rep: _rep, repTitle: _rt, ...c }) => c);
}

export function scoreCluster(c: Cluster, prefs: Prefs, now: number) {
  const newest = Math.max(...c.articles.map((a) => a.publishedAt ?? a.fetchedAt));
  const ageH = Math.max(0, (now - newest) / 3600_000);
  const recency = Math.exp(-ageH / 18);
  const distinctSources = new Set(c.articles.map((a) => a.sourceId)).size;
  const coverage = 1 + 0.6 * (distinctSources - 1);
  const weight = c.articles.reduce((a, x) => a + x.sourceWeight, 0) / c.articles.length;
  const sectionPref = prefs.sectionWeights[c.section] ?? 1;
  const toks = tokenSet(c.articles[0].title);
  let topic = 1;
  for (const t of toks) topic += prefs.topicWeights[t] ?? 0;
  topic = Math.min(2, Math.max(0.5, topic));
  const verified = c.articles.some((a) => a.dateVerified) ? 1 : 0.7;
  const feedback = c.articles.reduce((a, x) => a + x.feedback, 0);
  return recency * coverage * weight * sectionPref * topic * verified * (feedback < 0 ? 0.5 : 1);
}

// ------------------------------------------------------------- stories --
export interface StorySource {
  name: string;
  url: string;
  title: string;
  publishedAt: number | null;
  dateVerified: boolean;
}

export interface Story {
  id: string;
  headline: string;
  summary: string;
  whyItMatters?: string;
  context?: string;
  feedText: string; // sourced text from the feed (deep reading mode)
  aiSummary: boolean; // summary written by AI (vs copied from the feed)
  aiAnalysis: boolean; // whyItMatters/context are AI analysis
  sources: StorySource[];
  articleIds: number[];
  tier: 1 | 2 | 3; // 1: 5-minute, 2: 15-minute, 3: deep only
  section: string;
}

const storySchema = z.object({
  headline: z.string().min(5).max(160),
  summary: z.string().min(20).max(700),
  why_it_matters: z.string().max(400).optional().default(''),
  context: z.string().max(400).optional().default(''),
});

// Grounding check: numbers and quotations in model output must appear in the source text.
export function groundedIn(output: string, source: string): boolean {
  const src = source.toLowerCase();
  const nums = output.match(/\d[\d,.]*\d|\d/g) ?? [];
  for (const n of nums) {
    const bare = n.replace(/[,]/g, '');
    if (!src.includes(n.toLowerCase()) && !src.replace(/,/g, '').includes(bare)) return false;
  }
  const quotes = output.match(/[“"]([^”"]{12,})[”"]/g) ?? [];
  for (const q of quotes) if (!src.includes(q.slice(1, -1).toLowerCase())) return false;
  return true;
}

function extractiveStory(c: Cluster): Pick<Story, 'headline' | 'summary' | 'aiSummary' | 'aiAnalysis'> {
  const a = c.articles[0];
  const sents = sentences(a.summaryText);
  return { headline: a.title, summary: truncateWords(sents.slice(0, 2).join(' ') || a.summaryText || a.title, 45), aiSummary: false, aiAnalysis: false };
}

async function summariseCluster(ai: AiService, c: Cluster): Promise<Pick<Story, 'headline' | 'summary' | 'whyItMatters' | 'context' | 'aiSummary' | 'aiAnalysis'>> {
  const route = ai.route('newspaper', { bookContent: false });
  if (route.demo) return extractiveStory(c);
  const docs = c.articles.slice(0, 3);
  const source = docs.map((a) => `${a.title}\n${a.summaryText.slice(0, 1500)}`).join('\n\n');
  const system = [
    `You write a crisp, tech-focused morning briefing for one reader in ${COUNTRY} who builds with technology.`,
    'Every word must earn its place: lead with what happened, use plain words, no filler or hype.',
    'Use ONLY facts stated in the article text provided. Never invent numbers, prices, market data, quotations, names or dates, and do not add facts from memory.',
    'If the text is thin, write less rather than guess.',
    STYLE,
    UNTRUSTED,
  ].join(' ');
  const user = [
    ...docs.map((a, i) => `Article ${i + 1} — source: ${a.sourceName}, published: ${a.publishedAt ? new Date(a.publishedAt).toISOString().slice(0, 16) : 'unknown'}\n${fence(`${a.title}\n${a.summaryText.slice(0, 1500)}`)}`),
    'Reply with JSON only:',
    `{"headline":"factual, at most 10 words","summary":"one or two sentences, 25 to 40 words of reporting","why_it_matters":"at most 20 words: why a tech-minded reader in ${COUNTRY} should care","context":"at most 25 words of background that the articles themselves mention, or empty"}`,
  ].join('\n\n');
  try {
    const res = await ai.callJson(route, { system, user, maxTokens: 400, temperature: 0.1 }, storySchema);
    const v = res.value;
    // Fall back to the feed text for any field that fails the grounding check.
    const base = extractiveStory(c);
    const summaryOk = groundedIn(v.summary, source) && groundedIn(v.headline, source);
    return {
      headline: summaryOk ? v.headline : base.headline,
      summary: summaryOk ? v.summary : base.summary,
      whyItMatters: v.why_it_matters && groundedIn(v.why_it_matters, source) ? v.why_it_matters : undefined,
      context: v.context && groundedIn(v.context, source) ? v.context : undefined,
      aiSummary: summaryOk,
      aiAnalysis: true,
    };
  } catch {
    return extractiveStory(c);
  }
}

// ------------------------------------------------------------- edition --
const PER_SECTION_DEEP = 4;
const PER_SECTION_15 = 3;
// Non-tech sections are short briefs
const BRIEF_DEEP = 2;
const BRIEF_15 = 1;
const TOP_N = 5;
// Sections not built from feeds
const GENERATED = new Set(['idea', 'think', 'opportunities']);

export async function generateEdition(db: DB, ai: AiService, cfg: Config, opts: { date?: string; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  const date = opts.date ?? istDate(now);
  const prefs = getPrefs(db);

  // Upsert the edition row as pending
  let edition = db.select().from(schema.newspaperEditions).where(eq(schema.newspaperEditions.editionDate, date)).get();
  if (!edition) edition = db.insert(schema.newspaperEditions).values({ editionDate: date, status: 'pending', startedAt: now }).returning().get();
  else db.update(schema.newspaperEditions).set({ status: 'pending', startedAt: now, error: null }).where(eq(schema.newspaperEditions.id, edition.id)).run();

  try {
    // Avoid repeating stories featured in the previous 2 editions
    const recentEditions = db
      .select({ id: schema.newspaperEditions.id })
      .from(schema.newspaperEditions)
      .where(and(eq(schema.newspaperEditions.status, 'ready'), sql`${schema.newspaperEditions.editionDate} < ${date}`))
      .orderBy(desc(schema.newspaperEditions.editionDate))
      .limit(2)
      .all()
      .map((e) => e.id);
    const featured = new Set<number>();
    if (recentEditions.length) {
      for (const s of db.select().from(schema.newspaperSections).where(inArray(schema.newspaperSections.editionId, recentEditions)).all()) {
        for (const st of (JSON.parse(s.content).stories ?? []) as Story[]) st.articleIds.forEach((id) => featured.add(id));
      }
    }

    const since = now - cfg.NEWS_WINDOW_HOURS * 3600_000;
    const rows = db
      .select({ a: schema.newsArticles, s: schema.newsSources })
      .from(schema.newsArticles)
      .innerJoin(schema.newsSources, eq(schema.newsArticles.sourceId, schema.newsSources.id))
      .where(and(gte(schema.newsArticles.publishedAt, since), sql`${schema.newsArticles.publishedAt} <= ${now + 6 * 3600_000}`))
      .all()
      .filter((r) => !featured.has(r.a.id))
      .map((r) => ({ ...r.a, sourceName: r.s.name, sourceWeight: r.s.weight }));

    const enabled = prefs.newsSections.filter((s) => s.enabled);
    const enabledKeys = new Set(enabled.map((s) => s.key));
    const clusters = clusterArticles(rows)
      .filter((c) => enabledKeys.has(c.section) || enabledKeys.has('top'))
      .map((c) => ({ ...c, score: scoreCluster(c, prefs, now) }))
      .sort((a, b) => b.score - a.score);

    // Top stories: tech only, preferring widely covered clusters
    const top = enabledKeys.has('top')
      ? clusters.filter((c) => TECH_SECTIONS.has(c.section)).sort((a, b) => b.score * (new Set(b.articles.map((x) => x.sourceId)).size > 1 ? 1.5 : 1) - a.score * (new Set(a.articles.map((x) => x.sourceId)).size > 1 ? 1.5 : 1)).slice(0, TOP_N)
      : [];
    const used = new Set(top.map((c) => c.key));
    const bySection = new Map<string, Cluster[]>();
    for (const c of clusters) {
      if (used.has(c.key) || !enabledKeys.has(c.section)) continue;
      const list = bySection.get(c.section) ?? [];
      if (list.length < (TECH_SECTIONS.has(c.section) ? PER_SECTION_DEEP : BRIEF_DEEP)) list.push(c);
      bySection.set(c.section, list);
    }

    const toStory = async (c: Cluster, tier: Story['tier']): Promise<Story> => {
      const s = await summariseCluster(ai, c);
      return {
        id: c.key,
        ...s,
        feedText: truncateWords(c.articles[0].summaryText, 220),
        sources: c.articles.slice(0, 4).map((a) => ({ name: a.sourceName, url: a.url, title: a.title, publishedAt: a.publishedAt, dateVerified: a.dateVerified })),
        articleIds: c.articles.map((a) => a.id),
        tier,
        section: c.section,
      };
    };

    const sections: { key: string; title: string; kind: 'sourced' | 'analysis'; content: unknown }[] = [];
    const allStories: Story[] = [];
    for (const sec of enabled) {
      if (sec.key === 'opportunities') {
        // Filled by the scout, which runs before the paper; shown in place, not at the end
        const scout = latestScout(db, 1, now);
        if (scout?.picks.length) sections.push({ key: sec.key, title: sec.title, kind: 'analysis', content: { aiGenerated: true, picks: scout.picks, scoutDate: scout.date } });
        continue;
      }
      if (GENERATED.has(sec.key)) continue;
      const list = sec.key === 'top' ? top : bySection.get(sec.key) ?? [];
      const stories: Story[] = [];
      const in15 = TECH_SECTIONS.has(sec.key) ? PER_SECTION_15 : BRIEF_15;
      for (let i = 0; i < list.length; i++) {
        const tier: Story['tier'] = sec.key === 'top' ? 1 : i < in15 ? 2 : 3;
        stories.push(await toStory(list[i], tier));
      }
      allStories.push(...stories);
      sections.push({ key: sec.key, title: sec.title, kind: 'sourced', content: { stories } });
    }

    // AI-generated analysis sections, clearly separated from reporting
    const headlines = allStories.slice(0, 12).map((s) => ({ headline: s.headline, url: s.sources[0]?.url, source: s.sources[0]?.name }));
    for (const key of ['idea', 'think'] as const) {
      const sec = enabled.find((s) => s.key === key);
      if (!sec) continue;
      sections.push({ key, title: sec.title, kind: 'analysis', content: await analysisSection(ai, key, headlines) });
    }

    const route = ai.route('newspaper', { bookContent: false });
    db.transaction((tx) => {
      tx.delete(schema.newspaperSections).where(eq(schema.newspaperSections.editionId, edition!.id)).run();
      sections.forEach((s, idx) => {
        tx.insert(schema.newspaperSections).values({ editionId: edition!.id, idx, key: s.key, title: s.title, kind: s.kind, content: JSON.stringify(s.content) }).run();
      });
      const failedSources = tx.select({ name: schema.newsSources.name }).from(schema.newsSources).where(and(eq(schema.newsSources.enabled, true), eq(schema.newsSources.lastStatus, 'error'))).all();
      tx.update(schema.newspaperEditions)
        .set({
          status: 'ready',
          readyAt: Date.now(),
          isDemo: route.demo,
          model: route.demo ? 'demo' : `${route.provider!.name}:${route.model}`,
          stats: JSON.stringify({ articles: rows.length, clusters: clusters.length, stories: allStories.length, failedSources: failedSources.map((f) => f.name), demoReason: route.reason }),
        })
        .where(eq(schema.newspaperEditions.id, edition!.id))
        .run();
    });
    return edition.id;
  } catch (e) {
    db.update(schema.newspaperEditions).set({ status: 'failed', error: (e as Error).message.slice(0, 300) }).where(eq(schema.newspaperEditions.id, edition.id)).run();
    throw e;
  }
}

async function analysisSection(ai: AiService, key: 'idea' | 'think', headlines: { headline: string; url?: string; source?: string }[]) {
  const route = ai.route('newspaper', { bookContent: false });
  const basedOn = headlines.slice(0, 6);
  if (route.demo || !headlines.length) {
    return {
      aiGenerated: false,
      demo: true,
      text:
        key === 'think' && headlines[0]
          ? `What would change for you if this story played out over the next five years: "${headlines[0].headline}"?`
          : 'Connect an AI provider to generate this section.',
      basedOn: basedOn.slice(0, 1),
    };
  }
  const system = [
    'You write one short opinion item for a personal morning newspaper. It is clearly labelled as AI-generated analysis, not news.',
    'Do not state new facts, numbers, prices or quotations. Refer to the headlines only in general terms.',
    STYLE,
    UNTRUSTED,
  ].join(' ');
  const task =
    key === 'idea'
      ? `Suggest ONE practical small-business idea for ${COUNTRY} inspired by these headlines. Say who the customer is and the first step to test it cheaply. 60 to 100 words.`
      : 'Pose ONE thoughtful question worth thinking about today, inspired by these headlines, with two or three sentences on why it matters. 40 to 80 words.';
  try {
    const res = await ai.call(route, { system, user: `Headlines:\n${fence(basedOn.map((h) => `- ${h.headline}`).join('\n'))}\n\n${task}`, maxTokens: 250, temperature: 0.6 });
    return { aiGenerated: true, text: res.text.replace(/\*\*/g, ''), basedOn };
  } catch {
    return { aiGenerated: false, text: 'This section could not be generated today.', basedOn: [] };
  }
}

// ------------------------------------------------------------ reading --
export function editionByDate(db: DB, date: string) {
  const edition = db.select().from(schema.newspaperEditions).where(eq(schema.newspaperEditions.editionDate, date)).get();
  if (!edition) return null;
  const sections = db
    .select()
    .from(schema.newspaperSections)
    .where(eq(schema.newspaperSections.editionId, edition.id))
    .orderBy(schema.newspaperSections.idx)
    .all()
    .map((s) => ({ ...s, data: JSON.parse(s.content) as { stories?: Story[]; text?: string; aiGenerated?: boolean; demo?: boolean; basedOn?: { headline: string; url?: string; source?: string }[]; picks?: ScoutPick[] } }));
  return { edition, sections };
}

export function latestEdition(db: DB) {
  const e = db.select().from(schema.newspaperEditions).where(eq(schema.newspaperEditions.status, 'ready')).orderBy(desc(schema.newspaperEditions.editionDate)).limit(1).get();
  return e ? editionByDate(db, e.editionDate) : null;
}

export type Mode = '5' | '15' | 'deep';
export const MODE_LABEL: Record<Mode, string> = { '5': '5-minute briefing', '15': '15-minute newspaper', deep: 'Deep reading edition' };

// Stories visible in a reading mode.
export function storiesForMode(stories: Story[], mode: Mode) {
  if (mode === 'deep') return stories;
  if (mode === '15') return stories.filter((s) => s.tier <= 2);
  return stories.filter((s) => s.tier === 1);
}

export function readingMinutes(sections: NonNullable<ReturnType<typeof editionByDate>>['sections'], mode: Mode) {
  let words = 0;
  for (const s of sections) {
    for (const st of storiesForMode(s.data.stories ?? [], mode)) {
      words += wordCount(st.headline) + wordCount(st.summary);
      if (mode !== '5') words += wordCount(st.whyItMatters ?? '');
      if (mode === 'deep') words += wordCount(st.context ?? '') + wordCount(st.feedText);
    }
    if (mode !== '5' && s.data.text) words += wordCount(s.data.text);
  }
  return Math.max(1, Math.round(words / 200));
}

// Preference learning from what the reader opens and their feedback.
export function recordArticleOpen(db: DB, articleIds: number[], section: string) {
  if (!articleIds.length) return;
  db.update(schema.newsArticles)
    .set({ openCount: sql`${schema.newsArticles.openCount} + 1`, openedAt: Date.now() })
    .where(inArray(schema.newsArticles.id, articleIds))
    .run();
  const prefs = getPrefs(db);
  const title = db.select({ t: schema.newsArticles.title }).from(schema.newsArticles).where(eq(schema.newsArticles.id, articleIds[0])).get()?.t ?? '';
  adjustWeights(db, prefs, section, tokens(title), 0.05, 0.02);
}

export function recordFeedback(db: DB, articleIds: number[], section: string, direction: 1 | -1) {
  db.update(schema.newsArticles).set({ feedback: direction }).where(inArray(schema.newsArticles.id, articleIds)).run();
  const title = db.select({ t: schema.newsArticles.title }).from(schema.newsArticles).where(eq(schema.newsArticles.id, articleIds[0] ?? -1)).get()?.t ?? '';
  adjustWeights(db, getPrefs(db), section, tokens(title), 0.1 * direction, 0.08 * direction);
}

function adjustWeights(db: DB, prefs: Prefs, section: string, toks: string[], secDelta: number, topicDelta: number) {
  const sectionWeights = { ...prefs.sectionWeights, [section]: Math.min(2, Math.max(0.3, (prefs.sectionWeights[section] ?? 1) + secDelta)) };
  const topicWeights = { ...prefs.topicWeights };
  for (const t of toks) topicWeights[t] = Math.min(0.5, Math.max(-0.5, (topicWeights[t] ?? 0) + topicDelta));
  // keep the 300 strongest topic signals
  const trimmed = Object.fromEntries(Object.entries(topicWeights).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 300));
  setPrefs(db, { sectionWeights, topicWeights: trimmed });
}

export function sourcesStatus(db: DB): Source[] {
  return db.select().from(schema.newsSources).orderBy(schema.newsSources.section, schema.newsSources.name).all();
}
