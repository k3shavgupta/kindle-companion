// Converts (untrusted) XHTML/HTML into plain-text blocks.
// We never keep the source markup: the reader re-renders blocks as escaped
// text, which is the simplest possible "sanitiser" — scripts, styles, event
// handlers and remote resources cannot survive because only text is kept.
import { Parser } from 'htmlparser2';
import { normalizeSpace } from '../lib/text.js';
import type { ParsedBlock } from './types.js';

const BLOCK = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'aside', 'main', 'nav', 'blockquote', 'pre',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'figure', 'figcaption',
  'table', 'tr', 'td', 'th', 'hr', 'body', 'center', 'address',
]);
const SKIP = new Set(['script', 'style', 'head', 'title', 'svg', 'math', 'noscript', 'iframe', 'object', 'template', 'rt', 'rp']);

export function htmlToBlocks(source: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  let buf = '';
  let skipDepth = 0;
  const stack: string[] = [];

  // Decide what kind of block the current buffer is, from the open elements.
  const currentKind = (): ParsedBlock['kind'] => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const t = stack[i];
      if (/^h[1-6]$/.test(t)) return 'h';
      if (t === 'li' || t === 'dt' || t === 'dd') return 'li';
      if (t === 'pre') return 'pre';
      if (t === 'blockquote') return 'quote';
    }
    return 'p';
  };
  let pendingKind: ParsedBlock['kind'] = 'p';

  const flush = () => {
    const text = normalizeSpace(buf);
    buf = '';
    if (text && /[\p{L}\p{N}]/u.test(text)) blocks.push({ kind: pendingKind, text });
  };

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        name = name.toLowerCase();
        if (SKIP.has(name)) {
          skipDepth++;
          return;
        }
        if (skipDepth) return;
        if (BLOCK.has(name)) {
          flush();
          stack.push(name);
          pendingKind = currentKind();
        } else if (name === 'br') {
          buf += '\n';
        } else if (name === 'img' && attrs.alt && attrs.alt.trim().length > 3) {
          buf += ` [Image: ${attrs.alt.trim()}] `;
        }
      },
      ontext(text) {
        if (!skipDepth) {
          if (!buf) pendingKind = currentKind();
          buf += text;
        }
      },
      onclosetag(name) {
        name = name.toLowerCase();
        if (SKIP.has(name)) {
          skipDepth = Math.max(0, skipDepth - 1);
          return;
        }
        if (skipDepth) return;
        if (BLOCK.has(name)) {
          flush();
          const i = stack.lastIndexOf(name);
          if (i >= 0) stack.length = i;
          pendingKind = currentKind();
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: true },
  );
  parser.write(source);
  parser.end();
  flush();
  return blocks;
}

// Plain text from an HTML snippet (RSS descriptions etc.)
export function htmlToText(source: string): string {
  return htmlToBlocks(source)
    .map((b) => b.text)
    .join('\n\n');
}
