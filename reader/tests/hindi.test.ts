import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '../src/db/client.js';
import { setPrefs } from '../src/lib/prefs.js';
import { AiUnavailable } from '../src/ai/service.js';
import { askAboutPassage, askAboutText } from '../src/reader/ask.js';
import * as hindi from '../src/reader/hindi.js';
import { importFixture, makeApp, mockProvider, type MockProvider } from './helpers.js';

const selection = {
  title: 'A Letter',
  text: 'Mira left a letter under the door because her brother needed the news by Friday.',
  before: 'The post office had closed.',
  detail: 'short',
} as const;
const simple = 'Mira wanted to give her brother the news by Friday.';
const translated = 'मीरा शुक्रवार तक अपने भाई को खबर देना चाहती थी।';
const direct = 'मीरा ने दरवाजे के नीचे चिट्ठी छोड़ दी क्योंकि उसके भाई को शुक्रवार तक खबर चाहिए थी।';

describe('offline Hindi for the reading companion', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  let provider: MockProvider;
  beforeEach(async () => {
    provider = mockProvider((req) => req.system.includes('Answer in simple English') ? simple : 'पुराना उत्तर।');
    vi.spyOn(hindi, 'hindiReady').mockReturnValue(true);
    vi.spyOn(hindi, 'translateHindi').mockImplementation(async (english) => english === simple ? translated : direct);
    built = await makeApp({ provider });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await built.cleanup();
  });

  it('uses a cached English explanation and separates direct translation, Hindi and English answers', async () => {
    const { db, ai } = built.ctx;
    const english = await askAboutText(db, ai, { ...selection, action: 'explain_simple' });
    const explain = () => askAboutText(db, ai, { ...selection, action: 'explain_hindi' });
    const [hi, same] = await Promise.all([explain(), explain()]);
    expect(hi.output).toEqual(translated);
    expect(hi).toMatchObject({ language: 'hi', action: 'explain_hindi', provider: 'ctranslate2', isDemo: false });
    expect(hi.id).not.toBe(english.id);
    expect(hi.id).toEqual(same.id);
    expect((await explain()).id).toEqual(hi.id);
    expect(hindi.translateHindi).toHaveBeenCalledTimes(1);
    expect(hindi.translateHindi).toHaveBeenCalledWith(simple, selection.text);
    const raw = await askAboutText(db, ai, { ...selection, action: 'translate', target: 'hi' });
    expect(raw.output).toEqual(direct);
    expect(hindi.translateHindi).toHaveBeenLastCalledWith(selection.text, selection.text);
    expect(provider.calls).toHaveLength(1);
  });

  it('publishes only the final Hindi result for a browser request and respects preferred Hindi', async () => {
    const { db, ai } = built.ctx;
    const { bookId } = await importFixture(built, 'the-salt-clockmaker.txt');
    setPrefs(db, { explainLanguage: 'hi' });
    const input = { bookId, ordinal: 0, action: 'explain_simple', detail: 'short' } as const;
    const answer = await askAboutPassage(db, ai, input);
    expect(provider.calls[0].system).toContain('Answer in simple English');
    expect(answer).toMatchObject({ bookId, ordinal: 0, boundaryOrdinal: 0, language: 'hi', output: translated });
    expect((await askAboutPassage(db, ai, input)).id).toBe(answer.id);
    expect(db.select().from(schema.aiResponses).all()).toHaveLength(1);
    expect(hindi.translateHindi).toHaveBeenCalledTimes(1);
  });

  it('uses the configured model without a worker and skips previous Hindi cache entries once installed', async () => {
    const { db, ai } = built.ctx;
    vi.mocked(hindi.hindiReady).mockReturnValue(false);
    const input = { ...selection, action: 'explain_hindi' } as const;
    const old = await askAboutText(db, ai, input);
    expect(old.provider).toEqual('mock');
    expect(hindi.translateHindi).not.toHaveBeenCalled();
    vi.mocked(hindi.hindiReady).mockReturnValue(true);
    const answer = await askAboutText(db, ai, input);
    expect(answer.output).toEqual(translated);
    expect(answer.id).not.toBe(old.id);
    expect(vi.mocked(hindi.translateHindi)).toHaveBeenCalledWith(simple, selection.text);
  });

  it('preserves direct non-English routes and leaves failures out of the translation cache', async () => {
    const { db, ai } = built.ctx;
    const input = { ...selection, action: 'translate', target: 'hi' } as const;
    await askAboutText(db, ai, { ...input, target: 'hinglish' });
    await askAboutText(db, ai, { ...input, text: 'हिंदी में नमस्कार।' });
    expect(hindi.translateHindi).not.toHaveBeenCalled();
    vi.mocked(hindi.translateHindi).mockRejectedValueOnce(new AiUnavailable('Retry later'));
    await expect(askAboutText(db, ai, input)).rejects.toThrow('Retry later');
    expect((await askAboutText(db, ai, input)).output).toEqual(direct);
    expect(hindi.translateHindi).toHaveBeenCalledTimes(2);
  });
});
