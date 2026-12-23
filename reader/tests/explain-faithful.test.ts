// Explanations carry the faithfulness rule; the "example" action, which is
// meant to invent an everyday example, does not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAITHFUL } from '../src/ai/prompts.js';
import { askAboutText } from '../src/reader/ask.js';
import * as hindi from '../src/reader/hindi.js';
import { makeApp, mockProvider, type MockProvider } from './helpers.js';

const passage = {
  title: 'Check',
  text: 'Asha left the station before dawn because the last train had been cancelled.',
  detail: 'short',
} as const;

describe('faithful explanations', () => {
  let built: Awaited<ReturnType<typeof makeApp>>;
  let provider: MockProvider;
  beforeEach(async () => {
    vi.spyOn(hindi, 'hindiReady').mockReturnValue(false); // keep Hindi on the mock model
    provider = mockProvider(() => 'Asha leaves the station before sunrise.');
    built = await makeApp({ provider });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await built.cleanup();
  });

  it('asks for the literal events first and forbids changing facts', async () => {
    const { db, ai } = built.ctx;
    await askAboutText(db, ai, { ...passage, action: 'explain_simple' });
    const user = provider.calls[0].user;
    expect(user).toContain(FAITHFUL);
    expect(user).toContain('Begin by saying plainly what happens in the passage, in order');
    expect(user).toContain('left versus arrived');
  });

  it('applies to Hindi explanations too', async () => {
    const { db, ai } = built.ctx;
    await askAboutText(db, ai, { ...passage, action: 'explain_hindi' });
    expect(provider.calls.at(-1)!.user).toContain(FAITHFUL);
  });

  it('leaves the example action free to invent an example', async () => {
    const { db, ai } = built.ctx;
    await askAboutText(db, ai, { ...passage, action: 'example' });
    expect(provider.calls.at(-1)!.user).not.toContain(FAITHFUL);
  });
});
