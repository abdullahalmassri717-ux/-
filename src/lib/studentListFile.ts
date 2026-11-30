// Reads a student list from whatever file the teacher has: Excel (new and old),
// LibreOffice/Google Sheets exports, CSV and text, Word, PDF, web pages saved
// as .xls by ministry systems, or a photo of a printed list.
//
// Everything with text inside is read here in the browser: the file itself is
// never uploaded. Photos and scanned PDFs have no text, so their pages go to
// the AI to be copied (see the screen); this module only says so.

import { officeXmlText, unzip } from './sourceText';
import { rowsFromText } from '../data/curriculumImport';
import { readXls, isCompoundFile, XlsReadError } from './xlsRead';
import type { RowBlock } from './studentImport';

/** Everything the student import accepts. Images open the camera/photos option on phones. */
export const STUDENT_FILE_ACCEPT = [
  '.xlsx', '.xlsm', '.xls', '.ods', '.csv', '.tsv', '.txt', '.docx', '.pdf', '.htm', '.html', '.xml',
  'image/*', 'application/pdf', 'text/csv', 'text/plain', 'text/tab-separated-values', 'text/html',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.oasis.opendocument.spreadsheet',
].join(',');

export class StudentFileError extends Error {}

export type StudentFileContent =
  /** `garbled`: a PDF whose font mixes up some Arabic letters (e.g. «لا»): offer the AI reading. */
  | { kind: 'rows'; blocks: RowBlock[]; format: string; garbled?: boolean }
  /** A photo or a scanned PDF: no text inside, the pages must be read by the AI. */
  | { kind: 'scan'; file: File; format: string };

const MAX_BYTES = 25 * 1024 * 1024;

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x);

export async function readStudentListFile(file: File): Promise<StudentFileContent> {
  if (file.size > MAX_BYTES) throw new StudentFileError('الملف أكبر من 25 ميغابايت. قسّمه لملفات أصغر.');
  if (!file.size) throw new StudentFileError('الملف فارغ.');
  const name = file.name.toLowerCase();
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(buf.byteLength, 16));

  // Images (including iPhone photos)
  if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/.test(name)) {
    return { kind: 'scan', file, format: 'صورة' };
  }
  if (name.endsWith('.numbers')) {
    throw new StudentFileError('ملف Numbers من الآيفون: افتحه واختر «مشاركة ← تصدير ← Excel»، ثم ارفع الملف الجديد.');
  }
  // PDF
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46]) || name.endsWith('.pdf')) {
    const { blocks, garbled } = await pdfRows(buf, file.name);
    const text = blocks.flatMap((b) => b.rows.flat()).join(' ');
    if (!pdfHasText(text)) return { kind: 'scan', file, format: 'PDF ممسوح' };
    return { kind: 'rows', blocks, format: 'PDF', garbled };
  }
  // Zip: xlsx, docx, ods
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) {
    const names = await zipNames(buf);
    if (names.has('xl/workbook.xml')) return { kind: 'rows', blocks: await xlsxRows(file), format: 'Excel' };
    if (names.has('word/document.xml')) return { kind: 'rows', blocks: await docxRows(buf), format: 'Word' };
    if (names.has('content.xml')) return { kind: 'rows', blocks: await odsRows(buf), format: 'جدول ODS' };
    if (names.has('Index/Document.iwa') || [...names].some((n) => n.startsWith('Index/'))) {
      throw new StudentFileError('ملف Numbers من الآيفون: افتحه واختر «مشاركة ← تصدير ← Excel»، ثم ارفع الملف الجديد.');
    }
    if (names.has('ppt/presentation.xml')) throw new StudentFileError('هذا ملف PowerPoint. ارفع كشف الأسماء بملف Excel أو Word أو PDF أو صورة.');
    throw new StudentFileError('ما قدرنا نفتح هذا الملف المضغوط. ارفع ملف Excel أو Word أو PDF أو صورة.');
  }
  // Old Office (.xls / .doc)
  if (isCompoundFile(head)) {
    try {
      const sheets = readXls(buf);
      return { kind: 'rows', blocks: sheets.map((s) => ({ name: s.name, rows: s.rows })), format: 'Excel قديم' };
    } catch (e) {
      const code = e instanceof XlsReadError ? e.message : '';
      if (code === 'locked') throw new StudentFileError('الملف محمي بكلمة سر. افتحه واحفظه بدونها ثم ارفعه.');
      if (name.endsWith('.doc')) throw new StudentFileError('ملف Word قديم (doc). افتحه واحفظه بصيغة docx أو PDF، أو صوّر الكشف وارفع الصورة.');
      throw new StudentFileError('ما قدرنا نقرأ ملف Excel القديم هذا. افتحه واحفظه بصيغة xlsx، أو صوّر الكشف وارفع الصورة.');
    }
  }
  // Text: CSV, TSV, TXT, or a web page / XML saved with an .xls name
  const text = decodeText(new Uint8Array(buf));
  if (/^\s*</.test(text)) {
    const blocks = markupRows(text);
    if (blocks.length) return { kind: 'rows', blocks, format: 'Excel' };
  }
  if (/[\x00-\x08\x0e-\x1f]/.test(text.slice(0, 2000))) {
    throw new StudentFileError('صيغة الملف غير معروفة. ارفع ملف Excel أو Word أو PDF أو CSV، أو صورة للكشف.');
  }
  return { kind: 'rows', blocks: [{ rows: rowsFromText(text) }], format: name.endsWith('.csv') ? 'CSV' : 'نص' };
}

// ------------------------------------------------------------------- text

/** UTF-8, UTF-16 (Excel "Unicode text"), or the Arabic Windows code page. */
export function decodeText(bytes: Uint8Array): string {
  if (startsWith(bytes, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (startsWith(bytes, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  let text = new TextDecoder('utf-8').decode(bytes);
  if (text.includes('�')) text = new TextDecoder('windows-1256').decode(bytes);
  return text.replace(/^﻿/, '');
}

// ------------------------------------------------------------------- Excel

async function zipNames(buf: ArrayBuffer): Promise<Set<string>> {
  const names = new Set<string>();
  await unzip(buf, (n) => {
    names.add(n);
    return false;
  });
  return names;
}

const cellText = (c: unknown): string => {
  if (c === null || c === undefined) return '';
  if (c instanceof Date) return Number.isNaN(c.getTime()) ? '' : c.toISOString().slice(0, 10);
  if (typeof c === 'number') return Number.isInteger(c) ? c.toFixed(0) : String(c);
  return String(c);
};

async function xlsxRows(file: File): Promise<RowBlock[]> {
  const { default: readXlsxFile } = await import('read-excel-file/browser');
  const sheets = await readXlsxFile(file);
  return sheets.map((s) => ({ name: s.sheet, rows: s.data.map((r) => r.map(cellText)) }));
}

/** LibreOffice / Google Sheets ".ods". */
async function odsRows(buf: ArrayBuffer): Promise<RowBlock[]> {
  const xml = (await unzip(buf, (n) => n === 'content.xml')).get('content.xml');
  if (!xml) throw new StudentFileError('الملف تالف.');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const T = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
  const blocks: RowBlock[] = [];
  for (const table of Array.from(doc.getElementsByTagNameNS(T, 'table'))) {
    const rows: string[][] = [];
    for (const tr of Array.from(table.getElementsByTagNameNS(T, 'table-row'))) {
      const repeatRows = Math.min(Number(tr.getAttributeNS(T, 'number-rows-repeated') ?? 1) || 1, 50);
      const row: string[] = [];
      for (const tc of Array.from(tr.children)) {
        if (tc.localName !== 'table-cell' && tc.localName !== 'covered-table-cell') continue;
        const repeat = Math.min(Number(tc.getAttributeNS(T, 'number-columns-repeated') ?? 1) || 1, 100);
        const value = Array.from(tc.childNodes)
          .filter((n) => n.nodeType === 1)
          .map((n) => n.textContent ?? '')
          .join(' ')
          .trim();
        for (let k = 0; k < repeat; k++) row.push(value);
      }
      while (row.length && !row[row.length - 1]) row.pop();
      if (!row.length) continue;
      for (let k = 0; k < repeatRows; k++) rows.push(row);
    }
    blocks.push({ name: table.getAttributeNS(T, 'name') ?? '', rows });
  }
  return blocks;
}

/** A web page saved as .xls (common from school systems) or Excel 2003 XML. */
function markupRows(text: string): RowBlock[] {
  if (typeof DOMParser === 'undefined') return [];
  if (/urn:schemas-microsoft-com:office:spreadsheet/.test(text) && /<Workbook/i.test(text)) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    return Array.from(doc.getElementsByTagName('Worksheet')).map((ws) => {
      const rows: string[][] = [];
      for (const r of Array.from(ws.getElementsByTagName('Row'))) {
        const row: string[] = [];
        for (const c of Array.from(r.getElementsByTagName('Cell'))) {
          const idx = Number(c.getAttribute('ss:Index') ?? c.getAttribute('Index') ?? 0);
          if (idx > 0) while (row.length < idx - 1) row.push('');
          row.push((c.textContent ?? '').trim());
        }
        rows.push(row);
      }
      return { name: ws.getAttribute('ss:Name') ?? ws.getAttribute('Name') ?? '', rows };
    });
  }
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const tables = Array.from(doc.querySelectorAll('table')).filter((t) => !t.querySelector('table'));
  if (tables.length) {
    // Table rows, plus the titles above each table ("كشف أسماء الصف العاشر ب").
    const rows: string[][] = [];
    for (const el of Array.from(doc.querySelectorAll('h1,h2,h3,h4,h5,h6,p,caption,tr'))) {
      if (el.tagName === 'TR') {
        if (!el.closest('table')?.querySelector('table')) rows.push(Array.from(el.querySelectorAll('td,th')).map((c) => (c.textContent ?? '').trim()));
      } else if (!el.closest('td,th') || el.tagName === 'CAPTION') {
        const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (t) rows.push([t]);
      }
    }
    return [{ rows }];
  }
  const body = doc.body?.innerText ?? doc.body?.textContent ?? '';
  return body.trim() ? [{ rows: body.split(/\r?\n/).map((l) => [l]) }] : [];
}

// -------------------------------------------------------------------- Word

/** Word tables keep their columns; lines outside tables are one cell each (titles, or "1- name phone"). */
export function docxXmlRows(xml: string): string[][] {
  const rows: string[][] = [];
  const parts = xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[\s>][\s\S]*?<\/w:p>/g) ?? [];
  for (const part of parts) {
    if (part.startsWith('<w:tbl>')) {
      for (const tr of part.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) ?? []) {
        const cells = (tr.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) ?? []).map((tc) => officeXmlText(tc, 'w').replace(/\s+/g, ' ').trim());
        rows.push(cells);
      }
    } else {
      const text = officeXmlText(part, 'w');
      for (const line of text.split('\n')) if (line.trim()) rows.push(line.split('\t').map((c) => c.trim()));
    }
  }
  return rows;
}

async function docxRows(buf: ArrayBuffer): Promise<RowBlock[]> {
  const xml = (await unzip(buf, (n) => n === 'word/document.xml')).get('word/document.xml');
  if (!xml) throw new StudentFileError('لم نجد نصاً داخل ملف Word.');
  return [{ rows: docxXmlRows(xml) }];
}

// --------------------------------------------------------------------- PDF

type PdfItem = { str: string; transform: number[]; width: number; height: number; dir?: string };

const ARABIC = /[؀-ۿ]/;
const LATIN = /[A-Za-z]/;

/** False when a PDF has no real text (a scan), or only broken font codes. */
function pdfHasText(text: string): boolean {
  const t = text.replace(/\s+/g, '');
  if (t.length < 20) return false;
  const good = (t.match(/[ء-ي٠-٩a-zA-Z0-9]/g) ?? []).length;
  const forms = (t.match(/[ﭐ-﷿ﹰ-﻿]/g) ?? []).length;
  return good / t.length >= 0.6 && forms / t.length < 0.2;
}

/**
 * Each PDF page as a table. Text pieces on the same line are grouped into
 * cells where there is a wide gap between them, and the cells are lined up into
 * columns by their position on the page.
 */
async function pdfRows(buf: ArrayBuffer, fileName: string): Promise<{ blocks: RowBlock[]; garbled: boolean }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { default: workerUrl } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)) });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy();
    const locked = (e as { name?: string })?.name === 'PasswordException';
    throw new StudentFileError(locked ? `الملف ${fileName} محمي بكلمة سر. افتحه واحفظه بدونها.` : `تعذّرت قراءة الملف ${fileName}.`);
  }
  try {
    const blocks: RowBlock[] = [];
    let garbled = false;
    for (let n = 1; n <= Math.min(doc.numPages, 40); n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      const items = (tc.items as PdfItem[]).filter((it) => typeof it.str === 'string' && it.str.trim());
      garbled ||= items.some((it) => GARBLED.test(it.str));
      blocks.push({ rows: pdfPageRows(items) });
      page.cleanup();
    }
    return { blocks, garbled };
  } finally {
    void task.destroy();
  }
}

/** Text of one piece, with Arabic letter forms turned back into plain letters. */
/** «األ» / «اإل» never happen in Arabic: the font gives «لأ» back to front, and maybe «لا» too. */
const GARBLED = /ا[أإآ]ل/;

const pieceText = (it: PdfItem) =>
  it.str
    .normalize('NFKC')
    // Some fonts give «لأ» back to front: «األمر» is always «الأمر».
    .replace(/ا([أإآ])ل/g, 'ال$1');

/** Pieces of one cell in reading order: right to left, but numbers and Latin words keep their own order. */
function pdfCellText(pieces: PdfItem[], rtl: boolean, em: number): string {
  const byX = [...pieces].sort((a, b) => a.transform[4] - b.transform[4]);
  let ordered = byX;
  if (rtl) {
    const runs: PdfItem[][] = [];
    for (const it of [...byX].reverse()) {
      const last = runs[runs.length - 1];
      // Latin words keep their left-to-right order; numbers split by spaces read right to left like Arabic.
      if (LATIN.test(it.str) && last && LATIN.test(last[0].str)) last.unshift(it);
      else runs.push([it]);
    }
    ordered = runs.flat();
  }
  // Pieces that touch are parts of one word (a final letter is often a piece of its own).
  let out = '';
  ordered.forEach((it, i) => {
    const prev = ordered[i - 1];
    if (prev) {
      const gap = rtl && ARABIC.test(it.str) ? prev.transform[4] - (it.transform[4] + it.width) : it.transform[4] - (prev.transform[4] + prev.width);
      out += Math.abs(gap) < em * 0.15 && ARABIC.test(it.str) && ARABIC.test(prev.str) ? '' : ' ';
    }
    out += pieceText(it);
  });
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * One PDF page as rows of cells. Lines are pieces at the same height. Columns
 * are the vertical strips of the page that hold text on the table's lines,
 * with an empty strip (the gap between columns) between them. A line whose
 * text crosses those gaps (a title) stays one cell.
 */
export function pdfPageRows(input: PdfItem[]): string[][] {
  const items = input.filter((it) => /[^\s\x00-\x1f]/.test(it.str));
  if (!items.length) return [];
  const size = (it: PdfItem) => Math.abs(it.transform[3]) || it.height || 10;
  const rtl = items.filter((i) => i.dir === 'rtl' || ARABIC.test(i.str)).length * 2 >= items.length;
  const left = (it: PdfItem) => it.transform[4];
  const right = (it: PdfItem) => it.transform[4] + it.width;
  const em = items.map(size).sort((a, b) => a - b)[Math.floor(items.length / 2)];

  const lines: { y: number; items: PdfItem[] }[] = [];
  for (const it of [...items].sort((a, b) => b.transform[5] - a.transform[5])) {
    const line = lines.find((l) => Math.abs(l.y - it.transform[5]) < size(it) * 0.5);
    if (line) line.items.push(it);
    else lines.push({ y: it.transform[5], items: [it] });
  }
  const whole = (l: { items: PdfItem[] }) => [pdfCellText(l.items, rtl, em)];

  // Lines with clearly separate parts are table rows; they mark out the columns.
  const parts = (l: { items: PdfItem[] }) => {
    const sorted = [...l.items].sort((a, b) => left(a) - left(b));
    let n = 0;
    let end = -Infinity;
    for (const it of sorted) {
      if (left(it) - end >= em * 0.45) n++;
      end = Math.max(end, right(it));
    }
    return n;
  };
  const tableLines = lines.filter((l) => parts(l) >= 2);
  if (tableLines.length < 2) return lines.map(whole);
  const spans = tableLines.flatMap((l) => l.items.map((it) => [left(it), right(it)] as [number, number])).sort((a, b) => a[0] - b[0]);
  const cols: [number, number][] = [];
  for (const [a, b] of spans) {
    const last = cols[cols.length - 1];
    if (last && a - last[1] < 1.5) last[1] = Math.max(last[1], b);
    else cols.push([a, b]);
  }
  if (cols.length < 2) return lines.map(whole);
  const crossesGap = (it: PdfItem) => cols.some((c, k) => k > 0 && left(it) < cols[k - 1][1] - 1 && right(it) > c[0] + 1);
  const colOf = (it: PdfItem) => {
    const mid = (left(it) + right(it)) / 2;
    const dist = (c: [number, number]) => (mid < c[0] ? c[0] - mid : mid > c[1] ? mid - c[1] : 0);
    return cols.reduce((best, c, k) => (dist(c) < dist(cols[best]) ? k : best), 0);
  };

  let rows: (string[] | null)[] = lines.map((l) => {
    if (l.items.some(crossesGap)) return null;
    const cells: PdfItem[][] = cols.map(() => []);
    for (const it of l.items) cells[colOf(it)].push(it);
    return cells.map((c) => (c.length ? pdfCellText(c, rtl, em) : ''));
  });

  // A phone number written in groups ("0599 123 456") can look like separate columns: join them back.
  for (let k = cols.length - 2; k >= 0; k--) {
    const pair = rows.filter((r): r is string[] => !!r).map((r) => [r[k], r[k + 1]]);
    const digits = (c: string) => /^[\d٠-٩]{1,4}$/.test(c);
    const both = pair.filter(([a, b]) => a && b);
    if (both.length && pair.every(([a, b]) => (!a || digits(a)) && (!b || digits(b))) && both.every(([a, b]) => (a + b).length >= 5)) {
      rows = rows.map((r) => (r ? [...r.slice(0, k), [r[k], r[k + 1]].filter(Boolean).join(' '), ...r.slice(k + 2)] : r));
    }
  }
  return rows.map((r, i) => (r ? (rtl ? [...r].reverse() : r) : whole(lines[i])));
}
