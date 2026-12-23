// TXT and Markdown parsers with heading-based chapter detection.
import { normalizeSpace } from '../lib/text.js';
import type { ParsedBlock, ParsedBook, ParsedChapter } from './types.js';

// "Chapter 3", "CHAPTER IV: The Storm", "Part Two", "Book 1", "Prologue", "Epilogue"
const CHAPTER_RE = /^(?:(?:chapter|part|book|section|adhyay|अध्याय)\s+(?:[0-9]+|[ivxlcdm]+|[a-z-]+)\b.{0,80}|prologue|epilogue|introduction|preface|afterword)$/i;

export function parseTxt(text: string, fallbackTitle: string): ParsedBook {
  const paras = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => normalizeSpace(p.replace(/\n/g, ' ')))
    .filter(Boolean);

  const chapters: ParsedChapter[] = [];
  let current: ParsedChapter | null = null;
  // A short first line followed by "by X" is the title/author block.
  let title = fallbackTitle;
  let author = '';
  if (paras[0] && paras[0].length < 120 && !CHAPTER_RE.test(paras[0])) {
    title = paras.shift()!;
    if (paras[0] && /^by\s+.{2,80}$/i.test(paras[0])) author = paras.shift()!.replace(/^by\s+/i, '');
  }
  for (const p of paras) {
    if (p.length < 100 && CHAPTER_RE.test(p)) {
      current = { title: p, blocks: [{ kind: 'h', text: p }] };
      chapters.push(current);
      continue;
    }
    if (!current) {
      current = { title: 'Beginning', blocks: [] };
      chapters.push(current);
    }
    current.blocks.push({ kind: 'p', text: p });
  }
  return { title, author, language: 'en', chapters: chapters.filter((c) => c.blocks.length) };
}

// Strip inline Markdown so the reader shows clean text.
function inlineMd(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => (alt ? `[Image: ${alt}]` : ''))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<[^>]+>/g, '');
}

export function parseMarkdown(text: string, fallbackTitle: string): ParsedBook {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // Optional front matter for title/author
  let title = fallbackTitle;
  let author = '';
  let body = src;
  const fm = src.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) {
    body = src.slice(fm[0].length);
    title = fm[1].match(/^title:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '') ?? title;
    author = fm[1].match(/^author:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '') ?? '';
  }

  const lines = body.split('\n');
  const headingLevels = lines.map((l) => l.match(/^(#{1,6})\s+/)?.[1].length ?? 0).filter(Boolean);
  // If there is exactly one top-level heading it is the book title; chapters are the next level.
  const h1Count = headingLevels.filter((l) => l === 1).length;
  let chapterLevel = headingLevels.length ? Math.min(...headingLevels) : 0;
  if (h1Count === 1 && headingLevels.some((l) => l === 2)) chapterLevel = 2;

  const chapters: ParsedChapter[] = [];
  let current: ParsedChapter | null = null;
  let para: string[] = [];
  let inFence = false;
  const pushBlock = (b: ParsedBlock) => {
    if (!current) {
      current = { title: 'Beginning', blocks: [] };
      chapters.push(current);
    }
    current.blocks.push(b);
  };
  const flush = () => {
    if (!para.length) return;
    const joined = para.join('\n');
    para = [];
    if (/^\s*[-*+]\s+/.test(joined)) {
      for (const item of joined.split(/\n(?=\s*[-*+]\s+)/)) pushBlock({ kind: 'li', text: normalizeSpace(inlineMd(item.replace(/^\s*[-*+]\s+/, ''))) });
    } else if (/^\s*>/.test(joined)) {
      pushBlock({ kind: 'quote', text: normalizeSpace(inlineMd(joined.replace(/^\s*>\s?/gm, ''))) });
    } else {
      pushBlock({ kind: 'p', text: normalizeSpace(inlineMd(joined.replace(/\n/g, ' '))) });
    }
  };

  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inFence) {
        pushBlock({ kind: 'pre', text: para.join('\n') });
        para = [];
      } else flush();
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      para.push(line);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flush();
      const level = h[1].length;
      const text = normalizeSpace(inlineMd(h[2].replace(/\s+#+\s*$/, '')));
      if (level === 1 && chapterLevel === 2 && h1Count === 1) {
        if (title === fallbackTitle) title = text;
        continue;
      }
      if (level === chapterLevel) {
        current = { title: text, blocks: [{ kind: 'h', text }] };
        chapters.push(current);
      } else pushBlock({ kind: 'h', text });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return { title, author, language: 'en', chapters: chapters.filter((c) => c.blocks.some((b) => b.text)) };
}
