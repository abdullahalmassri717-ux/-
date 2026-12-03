// Cuts a scanned book (PDF) or a set of photos into pieces of a few pages, for
// reading on the server (see supabase/functions/read-sources). Cutting a PDF
// copies its pages without drawing them, so it is quick even on a phone; only
// a piece that comes out too big is drawn as pictures instead.
import { prepareImageForGrading } from './imageResize';
import { openPdf } from './pdfPages';
import { SourceReadError, sourceFileKind } from './sourceText';

/** Pages in one piece (one AI request). */
export const PIECE_PAGES = 6;
/** Most pages read from one book. */
export const SERVER_MAX_PAGES = 300;
/** A piece bigger than this is drawn as pictures instead (the bucket takes 20 MB a file). */
const MAX_PIECE_BYTES = 12 * 1024 * 1024;

type PageRef = { file: File; kind: 'pdf'; index: number } | { file: File; kind: 'image' };

export interface PlannedPiece {
  from: number;
  pages: PageRef[];
}

export interface BookPlan {
  pieces: PlannedPiece[];
  totalPages: number;
  /** Pages in the files (more than totalPages when the book is longer than the limit). */
  allPages: number;
}

type PdfLib = typeof import('pdf-lib');
let pdfLib: Promise<PdfLib> | null = null;
const loadPdfLib = () => (pdfLib ??= import('pdf-lib'));
const loaded = new WeakMap<File, Promise<import('pdf-lib').PDFDocument>>();

async function pdfDoc(file: File) {
  let p = loaded.get(file);
  if (!p) {
    p = (async () => {
      const { PDFDocument } = await loadPdfLib();
      try {
        return await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
      } catch (e) {
        const locked = /encrypt/i.test(String((e as Error)?.message));
        throw new SourceReadError(locked ? `الملف ${file.name} محمي بكلمة سر. افتحه واحفظه بدونها.` : `تعذّرت قراءة الملف ${file.name}.`);
      }
    })();
    loaded.set(file, p);
  }
  return p;
}

/** The pages of these files, in order, in pieces of PIECE_PAGES. */
export async function planBook(files: File[]): Promise<BookPlan> {
  const refs: PageRef[] = [];
  for (const f of files) {
    const kind = sourceFileKind(f);
    if (kind === 'pdf') {
      const doc = await pdfDoc(f);
      for (let i = 0; i < doc.getPageCount(); i++) refs.push({ file: f, kind: 'pdf', index: i });
    } else if (kind === 'image') refs.push({ file: f, kind: 'image' });
  }
  if (!refs.length) throw new SourceReadError('لم نجد صفحات أو صوراً لقراءتها.');
  const used = refs.slice(0, SERVER_MAX_PAGES);
  const pieces: PlannedPiece[] = [];
  for (let i = 0; i < used.length; i += PIECE_PAGES) pieces.push({ from: i + 1, pages: used.slice(i, i + PIECE_PAGES) });
  return { pieces, totalPages: used.length, allPages: refs.length };
}

/** The files of one piece: one small PDF per run of PDF pages, one JPEG per photo. */
export async function pieceFiles(piece: PlannedPiece): Promise<{ ext: 'pdf' | 'jpg'; blob: Blob }[]> {
  const out: { ext: 'pdf' | 'jpg'; blob: Blob }[] = [];
  let run: { file: File; indexes: number[] } | null = null;
  const flush = async () => {
    if (!run) return;
    const { file, indexes } = run;
    run = null;
    const { PDFDocument } = await loadPdfLib();
    const src = await pdfDoc(file);
    const doc = await PDFDocument.create();
    for (const p of await doc.copyPages(src, indexes)) doc.addPage(p);
    const bytes = await doc.save();
    if (bytes.byteLength <= MAX_PIECE_BYTES) {
      out.push({ ext: 'pdf', blob: new Blob([bytes as BlobPart], { type: 'application/pdf' }) });
      return;
    }
    // Too big (some PDFs share every picture between pages): draw these pages instead.
    const pdf = await openPdf(file);
    try {
      for (const i of indexes) out.push({ ext: 'jpg', blob: await jpeg(await pdf.page(i + 1)) });
    } finally {
      pdf.close();
    }
  };
  for (const ref of piece.pages) {
    if (ref.kind === 'pdf') {
      if (run && run.file !== ref.file) await flush();
      run ??= { file: ref.file, indexes: [] };
      run.indexes.push(ref.index);
    } else {
      await flush();
      out.push({ ext: 'jpg', blob: await jpeg(ref.file) });
    }
  }
  await flush();
  return out;
}

/** A photo made smaller (as for grading), as a JPEG file. */
async function jpeg(file: File): Promise<Blob> {
  const p = await prepareImageForGrading(file);
  const bin = atob(p.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/jpeg' });
}

