// A teacher's long book is kept as several sources (one source holds at most
// 60,000 characters). Used by the browser and by the read-sources function.

/** Characters in one saved part (a little under the database's 60,000). */
export const PART_CHARS = 59000;
/**
 * Cuts a long text into parts of at most `max` characters, at page markers
 * («[صفحة …]») or blank lines where possible, so a whole book is kept as
 * several sources instead of being cut off.
 */
export function splitParts(text: string, max: number): string[] {
  const t = text.trim();
  if (t.length <= max) return t ? [t] : [];
  const blocks: string[] = [];
  for (const page of t.split(/\n(?=\[صفح)/)) {
    if (page.length <= max) {
      blocks.push(page);
      continue;
    }
    for (const para of page.split(/\n\s*\n/)) {
      for (let i = 0; i < para.length; i += max) blocks.push(para.slice(i, i + max));
    }
  }
  const parts: string[] = [];
  let cur = '';
  for (const b of blocks) {
    if (cur && cur.length + 2 + b.length > max) {
      parts.push(cur.trim());
      cur = '';
    }
    cur += (cur ? '\n\n' : '') + b;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.filter(Boolean);
}

/** «العنوان (جزء 2 من 5)» for a book saved in parts; the title alone for one part. */
export function partTitle(title: string, index: number, count: number): string {
  const t = title.trim();
  return count > 1 ? `${t.slice(0, 180)} (جزء ${index + 1} من ${count})` : t.slice(0, 200);
}

/** One piece of an uploaded book: a small PDF of a few pages, or a few photos. */
export interface ReadChunk {
  files: string[];
  /** First page number in the book (1 = the first page). */
  from: number;
  pages: number;
}

/**
 * The whole book's text from the text of each piece, in order, with page
 * markers so long books split well and the right pages can be found later.
 * Pieces that could not be read are left out.
 */
export function assembleChunks(chunks: ReadChunk[], texts: Record<string, string>): { text: string; unread: number } {
  const multi = chunks.length > 1;
  let unread = 0;
  const parts: string[] = [];
  chunks.forEach((c, i) => {
    const t = (texts[String(i)] ?? '').trim();
    if (!t) {
      unread++;
      return;
    }
    const last = c.from + c.pages - 1;
    parts.push(multi ? `[صفحة ${c.from}${last > c.from ? `–${last}` : ''}]\n${t}` : t);
  });
  return { text: parts.join('\n\n'), unread };
}
