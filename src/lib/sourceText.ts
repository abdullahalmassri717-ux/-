// Turns a teacher's file (Word, PowerPoint, PDF, text) into plain text in the
// browser, for «تدريب الذكاء على مصادري». Only the text is saved, never the
// file itself. Photos and scanned PDFs have no text inside: the screen sends
// their pages to the AI to be read instead (see aiReadSource).

export const SOURCE_FILE_ACCEPT =
  '.pdf,.docx,.pptx,.txt,.md,.csv,image/*,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain';

export type SourceFileKind = 'pdf' | 'docx' | 'pptx' | 'text' | 'image' | 'unsupported' | 'old_office';

export function sourceFileKind(f: File): SourceFileKind {
  const name = f.name.toLowerCase();
  if (f.type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (name.endsWith('.docx')) return 'docx';
  if (name.endsWith('.pptx')) return 'pptx';
  if (/\.(doc|ppt|xls|xlsx)$/.test(name)) return 'old_office';
  if (f.type.startsWith('text/') || /\.(txt|md|csv)$/.test(name)) return 'text';
  if (f.type.startsWith('image/')) return 'image';
  return 'unsupported';
}

export class SourceReadError extends Error {}

// ------------------------------------------------------------- zip (docx/pptx)

/** The files inside a .docx/.pptx (a zip), read with the browser's own decompressor. */
export async function unzip(buf: ArrayBuffer, want: (name: string) => boolean): Promise<Map<string, string>> {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SourceReadError('الملف تالف أو ليس ملف Word/PowerPoint حديث.');
  const entries = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, string>();
  const decoder = new TextDecoder('utf-8');
  for (let n = 0; n < entries && p + 46 <= bytes.length; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!want(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) out.set(name, decoder.decode(data));
    else if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      out.set(name, await new Response(stream).text());
    }
  }
  return out;
}

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');

/** Paragraph text from Office XML: `ns` is "w" for Word and "a" for PowerPoint. */
export function officeXmlText(xml: string, ns: 'w' | 'a'): string {
  const paragraphs = xml.split(new RegExp(`</${ns}:p>`));
  const textRe = new RegExp(`<${ns}:t(?:\\s[^>]*)?>([\\s\\S]*?)</${ns}:t>|<${ns}:tab\\s*/>|<${ns}:br\\s*/>`, 'g');
  const lines: string[] = [];
  for (const para of paragraphs) {
    let line = '';
    for (const m of para.matchAll(textRe)) {
      if (m[1] !== undefined) line += decodeXml(m[1]);
      else line += m[0].includes(':tab') ? '\t' : '\n';
    }
    if (line.trim()) lines.push(line.trimEnd());
  }
  return lines.join('\n');
}

async function docxText(file: File): Promise<string> {
  const files = await unzip(await file.arrayBuffer(), (n) => n === 'word/document.xml');
  const xml = files.get('word/document.xml');
  if (!xml) throw new SourceReadError('لم نجد نصاً داخل ملف Word.');
  return officeXmlText(xml, 'w');
}

async function pptxText(file: File): Promise<string> {
  const files = await unzip(await file.arrayBuffer(), (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const slides = [...files.entries()].sort((a, b) => Number(a[0].match(/\d+/)?.[0]) - Number(b[0].match(/\d+/)?.[0]));
  return slides
    .map(([, xml], i) => {
      const t = officeXmlText(xml, 'a');
      return t ? `[شريحة ${i + 1}]\n${t}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
}

// ---------------------------------------------------------------------- PDF

type PdfItem = { str: string; transform: number[]; width: number; dir?: string };

/** Text of each PDF page, line by line (right-to-left lines are put back in reading order). */
async function pdfText(file: File, maxPages: number): Promise<{ pages: string[]; totalPages: number }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { default: workerUrl } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy();
    const locked = (e as { name?: string })?.name === 'PasswordException';
    throw new SourceReadError(locked ? `الملف ${file.name} محمي بكلمة سر. افتحه واحفظه بدونها.` : `تعذّرت قراءة الملف ${file.name}.`);
  }
  try {
    const pages: string[] = [];
    const count = Math.min(doc.numPages, maxPages);
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      const items = (tc.items as PdfItem[]).filter((it) => typeof it.str === 'string' && it.str.trim());
      // Group into lines by height on the page.
      const lines: { y: number; items: PdfItem[] }[] = [];
      for (const it of items) {
        const y = it.transform[5];
        const line = lines.find((l) => Math.abs(l.y - y) < 3);
        if (line) line.items.push(it);
        else lines.push({ y, items: [it] });
      }
      lines.sort((a, b) => b.y - a.y);
      pages.push(
        lines
          .map((l) => {
            const rtl = l.items.filter((i) => i.dir === 'rtl' || /[؀-ۿ]/.test(i.str)).length * 2 >= l.items.length;
            const sorted = [...l.items].sort((a, b) => (rtl ? b.transform[4] - a.transform[4] : a.transform[4] - b.transform[4]));
            return sorted.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
          })
          .filter(Boolean)
          .join('\n'),
      );
      page.cleanup();
    }
    return { pages, totalPages: doc.numPages };
  } finally {
    void task.destroy();
  }
}

/**
 * True when extracted text looks like real reading text (not a scan, not
 * broken font codes). Arabic PDFs made with old fonts often give garbage.
 */
export function looksReadable(text: string, pages = 1): boolean {
  const t = text.replace(/\s+/g, '');
  if (t.length < 60 * Math.max(1, pages) * 0.5) return false;
  const good = (t.match(/[؀-ۿa-zA-Z0-9.,:;!?()؟،؛\-+=×÷%/*[\]{}<>"'«»]/g) ?? []).length;
  const forms = (t.match(/[ﭐ-﷿ﹰ-﻿]/g) ?? []).length;
  return good / t.length >= 0.85 && forms / t.length < 0.1;
}

export interface FileTextResult {
  text: string;
  /** No usable text inside (a scan or a photo): read the pages with AI instead. */
  needsAi: boolean;
  totalPages?: number;
}

/** Text of a Word, PowerPoint, PDF or text file. */
export async function fileToText(file: File, maxPdfPages = 60): Promise<FileTextResult> {
  const kind = sourceFileKind(file);
  if (file.size > 25 * 1024 * 1024) throw new SourceReadError('الملف أكبر من 25 ميغابايت. قسّمه لملفات أصغر.');
  switch (kind) {
    case 'text':
      return { text: (await file.text()).trim(), needsAi: false };
    case 'docx': {
      const text = (await docxText(file)).trim();
      return { text, needsAi: !text };
    }
    case 'pptx': {
      const text = (await pptxText(file)).trim();
      return { text, needsAi: !text };
    }
    case 'pdf': {
      const r = await pdfText(file, maxPdfPages);
      const text = r.pages
        .map((p, i) => (r.pages.length > 1 && p ? `[صفحة ${i + 1}]\n${p}` : p))
        .filter(Boolean)
        .join('\n\n')
        .trim();
      return { text, needsAi: !looksReadable(text, r.pages.length), totalPages: r.totalPages };
    }
    case 'image':
      return { text: '', needsAi: true };
    case 'old_office':
      throw new SourceReadError('هذه صيغة قديمة. افتح الملف واحفظه بصيغة PDF أو Word الحديثة (docx) ثم ارفعه.');
    default:
      throw new SourceReadError('صيغة الملف غير مدعومة. ارفع PDF أو Word أو PowerPoint أو صوراً أو ملفاً نصياً.');
  }
}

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
