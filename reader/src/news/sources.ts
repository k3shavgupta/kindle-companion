// Default public feeds, all checked from Aviato on 23 Dec 2026 (HTTP 200).
// Moneycontrol was dropped (HTTP 403 to non-browser clients).
// Economic Times – Markets replaced by Business Standard on 23 Dec 2026 (HTTP 403 from Aviato to every client).
// Edit, disable or add feeds in Admin → Newspaper.
import { sql } from 'drizzle-orm';
import { schema, type DB } from '../db/client.js';

// Sections that lead The Aviato Daily; the rest are short briefs.
export const TECH_SECTIONS = new Set(['ai', 'technology', 'startups', 'research']);

export const DEFAULT_SOURCES: { name: string; url: string; section: string; weight?: number; maxItems?: number }[] = [
  { name: 'The Hindu – National', url: 'https://www.thehindu.com/news/national/feeder/default.rss', section: 'india', weight: 1.2 },
  { name: 'Indian Express – India', url: 'https://indianexpress.com/section/india/feed/', section: 'india' },
  { name: 'NDTV – Top Stories', url: 'https://feeds.feedburner.com/ndtvnews-top-stories', section: 'india' },
  { name: 'PIB – Press releases', url: 'https://www.pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3', section: 'policy', weight: 1.1 },
  { name: 'RBI – Press releases', url: 'https://www.rbi.org.in/pressreleases_rss.xml', section: 'policy', maxItems: 10 },
  { name: 'SEBI – Updates', url: 'https://www.sebi.gov.in/sebirss.xml', section: 'policy', maxItems: 10 },
  { name: 'BBC – World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', section: 'world', weight: 1.2 },
  { name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml', section: 'world' },
  { name: 'The Hindu – International', url: 'https://www.thehindu.com/news/international/feeder/default.rss', section: 'world' },
  { name: 'MIT Technology Review – AI', url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed', section: 'ai', weight: 1.2 },
  { name: 'The Verge – AI', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', section: 'ai' },
  { name: 'arXiv – cs.AI', url: 'https://rss.arxiv.org/rss/cs.AI', section: 'research', weight: 0.6, maxItems: 15 },
  { name: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/index', section: 'technology' },
  { name: 'BBC – Technology', url: 'https://feeds.bbci.co.uk/news/technology/rss.xml', section: 'technology' },
  { name: 'The Hindu – Technology', url: 'https://www.thehindu.com/sci-tech/technology/feeder/default.rss', section: 'technology' },
  { name: 'Hacker News – Front page', url: 'https://hnrss.org/frontpage', section: 'technology', weight: 0.8 },
  { name: 'TechCrunch – Startups', url: 'https://techcrunch.com/category/startups/feed/', section: 'startups' },
  { name: 'Inc42', url: 'https://inc42.com/feed/', section: 'startups', weight: 1.1 },
  { name: 'YourStory', url: 'https://yourstory.com/feed', section: 'startups' },
  { name: 'Mint – Economy', url: 'https://www.livemint.com/rss/economy', section: 'business', weight: 1.1 },
  { name: 'Mint – Companies', url: 'https://www.livemint.com/rss/companies', section: 'business' },
  { name: 'The Hindu – Business', url: 'https://www.thehindu.com/business/feeder/default.rss', section: 'business' },
  { name: 'BBC – Business', url: 'https://feeds.bbci.co.uk/news/business/rss.xml', section: 'business' },
  { name: 'Mint – Markets', url: 'https://www.livemint.com/rss/markets', section: 'markets', weight: 1.1 },
  { name: 'Business Standard – Markets', url: 'https://www.business-standard.com/rss/markets-106.rss', section: 'markets' },
  { name: 'Nature', url: 'https://www.nature.com/nature.rss', section: 'research' },
  { name: 'ScienceDaily – Top science', url: 'https://www.sciencedaily.com/rss/top/science.xml', section: 'research' },
  { name: 'The Hindu – Science', url: 'https://www.thehindu.com/sci-tech/science/feeder/default.rss', section: 'research' },
  { name: 'Quanta Magazine', url: 'https://api.quantamagazine.org/feed/', section: 'learn', weight: 1.2 },
  { name: 'Aeon', url: 'https://aeon.co/feed.rss', section: 'learn' },
];

export function seedDefaultSources(db: DB) {
  const n = db.select({ n: sql<number>`count(*)` }).from(schema.newsSources).get()?.n ?? 0;
  if (n > 0) return 0;
  for (const s of DEFAULT_SOURCES) {
    db.insert(schema.newsSources)
      .values({ name: s.name, url: s.url, section: s.section, weight: s.weight ?? 1, maxItems: s.maxItems ?? 30, createdAt: Date.now() })
      .onConflictDoNothing()
      .run();
  }
  return DEFAULT_SOURCES.length;
}

// Keyword rules that move a story into the AI section regardless of its feed.
// "AI" followed by 3-4 digits is an Air India flight (AI 171, AI-2455), not artificial
// intelligence. Years are kept, so "AI 2027" still counts.
export const AI_KEYWORDS = /\b(artificial intelligence|a\.i\.|\bai\b(?![\s–-]?(?!20[2-9]\d\b)\d{3,4}\b)|llms?|large language model|openai|anthropic|chatgpt|claude|gemini|deepmind|machine learning|neural network|generative ai|genai)\b/i;
