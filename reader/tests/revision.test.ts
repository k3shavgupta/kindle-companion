import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import { ankiExport, createCard, dueQueue, makeCloze, qualityProblem, reviewCard, revisionStats } from '../src/revision/cards.js';
import { makeApp } from './helpers.js';

const uniq = (n: number) => 'xyz' + [...String(n)].map((d) => 'abcdefghij'[Number(d)]).join('') + 'word';
const WORDS = 'river delta glacier monsoon harbour ledger tower clock salt barrel inflation repo compound growth price signal tomato market farmer budget tank filter sediment plain island valley canyon bridge'.split(' ');

describe('FSRS revision', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  beforeEach(async () => (built = await makeApp()));
  afterEach(async () => built.cleanup());

  const add = (i: number) =>
    createCard(built.ctx.db, { kind: 'qa', question: `Explain ${uniq(i)} versus ${uniq(i + 100)} within ${uniq(i + 200)} systems?`, answer: `Answer ${i}`, sourceType: 'manual' });

  it('rejects weak and duplicate cards', () => {
    expect(qualityProblem('Hi?', 'x', 'qa')).not.toBeNull();
    expect(add(1).ok).toBe(true);
    expect(add(1).ok).toBe(false);
  });

  it('shows at most 10 new cards a day by default', () => {
    for (let i = 0; i < 25; i++) add(i);
    expect(dueQueue(built.ctx.db).cards.length).toBe(10);
  });

  it('Again is due sooner than Easy, and reviews are logged', () => {
    const a = add(100);
    const b = add(101);
    if (!a.ok || !b.ok) throw new Error('setup');
    const now = Date.now();
    const again = reviewCard(built.ctx.db, a.id, Rating.Again, now)!;
    const easy = reviewCard(built.ctx.db, b.id, Rating.Easy, now)!;
    expect(again.due).toBeLessThan(easy.due);
    expect(easy.due - now).toBeGreaterThan(24 * 3600_000);
    expect(revisionStats(built.ctx.db).reviewedToday).toBe(2);
  });

  it('cloze cards blank a distinctive word', () => {
    const c = makeCloze('The Reserve Bank of India targets inflation of four percent.');
    expect(c?.question).toContain('_____');
  });

  it('exports Anki-compatible tab-separated text', () => {
    createCard(built.ctx.db, { kind: 'qa', question: 'What does <b>repo</b> mean in policy?', answer: 'The rate\tat which RBI lends', sourceType: 'manual' });
    const out = ankiExport(built.ctx.db);
    expect(out).toMatch(/^#separator:tab/m);
    const line = out.split('\n').find((l) => l.includes('repo'))!;
    expect(line.split('\t').length).toBeGreaterThanOrEqual(2);
    expect(line).toContain('&lt;b&gt;');
  });
});
