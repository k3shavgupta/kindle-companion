// Follow-up questions on answers, "Simpler", and conversation context for the Kindle plugin.
import { afterEach, describe, expect, it } from 'vitest';
import { createPin } from '../src/auth/auth.js';
import { splitSuggestions } from '../src/reader/ask.js';
import { makeApp, mockProvider } from './helpers.js';

type Built = Awaited<ReturnType<typeof makeApp>>;
let built: Built | undefined;
afterEach(async () => {
  await built?.cleanup();
  built = undefined;
});

const REPLY = 'Asha left early.\n===\n1. Why was the train cancelled?\n- What does cancelled mean?\nHow far is the city?\nA fourth one?';

async function setup(isLocal: boolean, reply = REPLY) {
  const provider = { ...mockProvider(() => reply, isLocal ? 'mock' : 'claude'), isLocal };
  built = await makeApp({ provider, env: { AI_ALLOW_EXTERNAL_BOOK_CONTENT: 'true' } });
  const pair = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { pin: createPin(built.ctx.db), name: 'KOReader' } });
  const headers = { authorization: `Bearer ${pair.json().token}` };
  const ask = (extra: object) => built!.app.inject({
    method: 'POST', url: '/api/ask', headers,
    payload: { title: 'Check', text: 'Asha left before dawn because the last train was cancelled.', action: 'explain_simple', ...extra },
  });
  return { ask, provider };
}

describe('follow-up questions', () => {
  it('returns at most three as a list and keeps them out of the answer', async () => {
    const { ask, provider } = await setup(false);
    const res = await ask({ suggest: true });
    expect(res.json().answer).toBe('Asha left early.');
    expect(res.json().suggestions).toEqual(['Why was the train cancelled?', 'What does cancelled mean?', 'How far is the city?']);
    // The cached answer still has its questions
    expect((await ask({ suggest: true })).json().suggestions).toHaveLength(3);
    expect(provider.calls).toHaveLength(1);
  });

  it('is off for older clients, for local models and for word lists', async () => {
    const { ask, provider } = await setup(false, 'Plain answer.');
    const old = await ask({});
    expect(old.json()).not.toHaveProperty('suggestions');
    expect(provider.calls[0].user).not.toContain('===');
    await ask({ suggest: true, action: 'translate', target: 'hi' });
    expect(provider.calls.at(-1)!.user).not.toContain('===');
    await built!.cleanup();
    const local = await setup(true, 'Plain answer.');
    expect((await local.ask({ suggest: true })).json().suggestions).toEqual([]);
    expect(local.provider.calls[0].user).not.toContain('===');
  });

  it('drops anything that is not a short question', () => {
    expect(splitSuggestions('Answer\n===\nHere are some questions:\nWhy?\n' + 'x'.repeat(120) + '?').suggestions).toEqual(['Why?']);
    expect(splitSuggestions('No marker here')).toEqual({ answer: 'No marker here', suggestions: [] });
    expect(splitSuggestions('===\nWhy is it so?').answer).toContain('Why is it so?');
  });
});

describe('questions, conversation and Simpler', () => {
  it('lets a question use general knowledge but never the rest of the book', async () => {
    const { ask, provider } = await setup(false);
    await ask({ suggest: true, action: 'custom', question: 'What is dawn?' });
    expect(provider.calls[0].user).toContain('general knowledge about the real world, never from the rest of this book');
    expect(provider.calls[0].system).toContain('Never reveal, predict or hint at anything that happens later');
    expect(provider.calls[0].system).not.toContain('Use only the text provided.');
  });

  it('keeps explanations and local models on the passage only', async () => {
    const { ask, provider } = await setup(true, 'Plain answer.');
    await ask({ suggest: true, action: 'custom', question: 'What is dawn?' });
    expect(provider.calls[0].system).toContain('Use only the text provided.');
    expect(provider.calls[0].user).not.toContain('general knowledge');
  });

  it('sends earlier turns and caches each conversation separately', async () => {
    const { ask, provider } = await setup(false);
    const q = { suggest: true, action: 'custom', question: 'And why?' };
    await ask({ ...q, history: [{ q: 'Who left?', a: 'Asha.' }] });
    expect(provider.calls[0].user).toContain('Reader: Who left?\nYou: Asha.');
    await ask({ ...q, history: [{ q: 'What was cancelled?', a: 'The train.' }] });
    expect(provider.calls).toHaveLength(2);
  });

  it('"simple" asks for easier words and is not the short answer', async () => {
    const { ask, provider } = await setup(false);
    await ask({ suggest: true });
    await ask({ suggest: true, detail: 'simple' });
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1].user).toContain('ten-year-old');
    expect((await ask({ detail: 'tiny' })).statusCode).toBe(400);
  });
});
