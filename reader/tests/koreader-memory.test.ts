import { afterEach, describe, expect, it } from 'vitest';
import { recallEarlier } from '../src/memory/koreader.js';
import { makeApp, mockProvider, type MockProvider } from './helpers.js';

const text = [
  '[Page 2]\nChapter 1 — Mira left the station.',
  '[Page 3]\nThe train turned east.',
  '[Page 4]\nCURRENT The whistle sounded.',
  '[Page 5]\nFUTURE The conductor revealed the secret.',
].join('\n\n');

describe('KOReader book memory without a server-side book', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  async function setup(provider?: MockProvider, env?: Record<string, string>) {
    built = await makeApp({ provider, env });
    return built.ctx;
  }
  afterEach(async () => built.cleanup());

  it('only exposes earlier pages to the model and ignores invented prose and invalid IDs', async () => {
    const provider = mockProvider(() => '{"ids":[2,"1",1,0,-1,5,1.5,null],"answer":"Invented secret"}');
    const ctx = await setup(provider);
    const answer = await recallEarlier(ctx, text, '', 4);
    expect(answer).toBe('From earlier pages\n\nPage 2\nChapter 1 — Mira left the station.\n\nPage 3\nThe train turned east.');
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0].json).toBe(true);
    expect(provider.calls[0].user).toContain('Mira left');
    expect(provider.calls[0].user).not.toMatch(/CURRENT|FUTURE/);
    // Moving back cannot reuse a previous answer that contained the next page.
    const earlier = await recallEarlier(ctx, text, '', 3);
    expect(earlier).not.toContain('train');
    expect(provider.calls[1].user).not.toMatch(/train|CURRENT|FUTURE/);
  });

  it('rejects absent, malformed and out-of-range pages before invoking a model', async () => {
    const provider = mockProvider(() => '{"ids":[1]}');
    const ctx = await setup(provider);
    for (const block of ['', '[Page 0]\nFuture', '[Page 1]\n[Page 8]\nFuture', '[Page 1]\nStart [Page 9] Future', 'unlabeled']) {
      expect(await recallEarlier(ctx, block, '', 3)).toMatch(/^No earlier text/);
    }
    expect(await recallEarlier(ctx, text, '', 1)).toMatch(/^No earlier text/);
    expect(await recallEarlier(ctx, text, 'What happened on page 4?', 4)).toMatch(/^No earlier text/);
    expect(provider.calls).toHaveLength(0);
  });

  it('uses an explicit page number and keeps Hindi and punctuation intact', async () => {
    const provider = mockProvider(() => '{"ids":[1]}');
    const ctx = await setup(provider);
    const earlier = '[Page 1]\r\nमीरा ने चिट्ठी भेजी।\r\n\r\n' + text;
    expect(await recallEarlier(ctx, earlier, 'पृष्ठ 1 पर क्या हुआ?', 4)).toContain('मीरा ने चिट्ठी भेजी।');
    expect(provider.calls[0].user).not.toContain('station');
  });

  it('treats an explicit no-match as an unanswered question', async () => {
    const ctx = await setup(mockProvider(() => '{"ids":[]}'));
    expect(await recallEarlier(ctx, text, 'Who rang the bell?', 4)).toContain("couldn't find");
  });

  it('labels an empty recap pick as the latest earlier lines, not as an outage', async () => {
    // Seen on the Kindle 2026-12-23: at page 18 only front matter came before, Sonnet
    // returned {"ids":[]}, and the heading wrongly said "AI selection unavailable".
    const provider = mockProvider(() => '{"ids":[]}');
    const ctx = await setup(provider);
    const answer = await recallEarlier(ctx, text, '', 4);
    expect(provider.calls).toHaveLength(1);
    expect(answer).toMatch(/^Earlier pages · the last few lines before this page/);
    expect(answer).not.toContain('unavailable');
    expect(answer).toContain('The train turned east.');
    expect(answer).not.toMatch(/CURRENT|FUTURE/);
  });

  it('keeps native excerpts local unless external book content is allowed', async () => {
    const provider = mockProvider(() => 'invented');
    provider.isLocal = false;
    const ctx = await setup(provider);
    expect(ctx.ai.route('memory', { bookContent: true }).demo).toBe(true);
    const answer = await recallEarlier(ctx, text, 'What did Mira do?', 4);
    expect(provider.calls).toHaveLength(0);
    expect(answer).toContain('AI selection unavailable');
    expect(answer).toContain('Mira left');
    expect(answer).not.toMatch(/CURRENT|FUTURE|invented/);
  });

  it('lets an allowed external model (Claude) pick excerpts, but never shows its prose', async () => {
    const provider = mockProvider(() => 'Mira did something invented. {"ids":[1]}');
    provider.isLocal = false;
    const ctx = await setup(provider, { AI_ALLOW_EXTERNAL_BOOK_CONTENT: 'true' });
    const answer = await recallEarlier(ctx, text, 'What did Mira do?', 4);
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0].user).not.toMatch(/CURRENT|FUTURE/);
    expect(answer).not.toMatch(/invented/);
  });

  it('uses relevant text in a bounded prompt and falls back to source excerpts after invalid output', async () => {
    const provider = mockProvider(() => '{"ids":[-9,666,"invented"]}');
    const ctx = await setup(provider);
    const earlier = Array.from({ length: 12 }, (_, i) =>
      `[Page ${i + 1}]\n${i === 0 ? 'The banana was ripe. ' : ''}${'The sun rose over the nearby hill. '.repeat(28)}`
    ).join('\n\n');
    const answer = await recallEarlier(ctx, earlier, 'What about the banana?', 13);
    expect(answer).toContain('The banana was ripe.');
    expect(answer).not.toContain('invented');
    expect(Buffer.byteLength(provider.calls[0].user)).toBeLessThan(5000);
    expect(answer.match(/Page \d+/g)?.length).toBeLessThanOrEqual(3);
  });

  it('returns earlier excerpts when the AI is slow', async () => {
    const provider = mockProvider(() => '');
    provider.chat = () => new Promise(() => {});
    const ctx = await setup(provider, { AI_SYNC_WAIT_MS: '20' });
    const answer = await recallEarlier(ctx, text, '', 4);
    expect(answer).toContain('AI selection unavailable');
    expect(answer).not.toMatch(/CURRENT|FUTURE/);
  });

  it('keeps model errors private and returns available source text', async () => {
    const provider = mockProvider(() => { throw new Error('Private provider diagnostic'); });
    const ctx = await setup(provider);
    const answer = await recallEarlier(ctx, text, 'What about Mira?', 4);
    expect(answer).toContain('AI selection unavailable');
    expect(answer).toContain('Mira left');
    expect(answer).not.toMatch(/diagnostic|CURRENT|FUTURE/);
  });
});
