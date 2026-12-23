// fix_gender in scripts/hindi.py: feminine verb agreement after Argos en-hi,
// which translates each sentence alone and defaults to masculine forms.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '..', 'scripts');

// Run fix_gender over [english, hindi, evidence] cases in one python process.
function fix(cases: [string, string, string][]): string[] {
  const code = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(script)})`,
    'from hindi import fix_gender',
    'cases = json.load(sys.stdin)',
    'print(json.dumps([fix_gender(*c) for c in cases], ensure_ascii=False))',
  ].join('\n');
  return JSON.parse(execFileSync('python3', ['-I', '-c', code], { input: JSON.stringify(cases), encoding: 'utf8' }));
}

const meera = 'Meera couldn\'t send a letter to someone because the post office closed early on Friday.';
const meeraHi = 'मीरा किसी को एक पत्र नहीं भेज सकता क्योंकि पोस्ट ऑफिस शुक्रवार को जल्दी बंद हो गया।';

describe('Hindi gender agreement', () => {
  it('fixes the live slip and leaves the post office clause masculine', () => {
    const [out] = fix([[meera, meeraHi, meera + ' She plans to send it on Monday.']]);
    expect(out).toBe('मीरा किसी को एक पत्र नहीं भेज सकती क्योंकि पोस्ट ऑफिस शुक्रवार को जल्दी बंद हो गया।');
  });

  it('takes the gender clue from the book passage when the answer has none', () => {
    const passage = 'Meera reached the counter late. She sighed.';
    expect(fix([[meera, meeraHi, meera + '\n' + passage]])[0]).toContain('भेज सकती');
  });

  it('handles "She" and female nouns, including progressive and past forms', () => {
    const out = fix([
      ['She could not sleep.', 'वह सो नहीं सकता था।', ''],
      ['The girl was writing a letter.', 'लड़की एक पत्र लिख रहा था।', ''],
      ['Mrs. Rao went home.', 'श्रीमती राव घर गया।', ''],
    ]);
    expect(out).toEqual(['वह सो नहीं सकती थी।', 'लड़की एक पत्र लिख रही थी।', 'श्रीमती राव घर गई।']);
  });

  it('leaves male, unclear and mixed-gender subjects alone', () => {
    const cases: [string, string, string][] = [
      ['Rahul couldn\'t send a letter.', 'राहुल एक पत्र नहीं भेज सकता।', 'Rahul was late. He ran.'],
      [meera, meeraHi, meera], // no pronoun anywhere: unknown
      [meera, meeraHi, meera + ' She told her brother, and he laughed.'], // he/she both present
      ['Friday was cold.', 'शुक्रवार ठंडा था।', 'She stayed in.'], // a day, not a person
    ];
    expect(fix(cases)).toEqual(cases.map((c) => c[1]));
  });

  it('skips subjects that do not govern the verb (ने, को, का)', () => {
    const passage = 'Meera smiled. She was tired.';
    const cases: [string, string, string][] = [
      ['Meera sent the letter.', 'मीरा ने पत्र भेजा था।', passage],
      ['Meera needed a stamp.', 'मीरा को एक टिकट चाहिए था।', passage],
      ['Meera\'s brother was late.', 'मीरा का भाई देर से आया था।', passage],
    ];
    expect(fix(cases)).toEqual(cases.map((c) => c[1]));
  });
});
