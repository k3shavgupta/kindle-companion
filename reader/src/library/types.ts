// Shared shape produced by every ebook parser before it is stored.
export interface ParsedBlock {
  kind: 'p' | 'h' | 'quote' | 'li' | 'pre';
  text: string;
}

export interface ParsedChapter {
  title: string;
  blocks: ParsedBlock[];
}

export interface ParsedBook {
  title: string;
  author: string;
  language: string;
  publisher?: string;
  description?: string;
  chapters: ParsedChapter[];
  cover?: { data: Uint8Array; ext: string };
  status?: 'ready' | 'needs_ocr';
  statusDetail?: string;
}

export class BookParseError extends Error {}
