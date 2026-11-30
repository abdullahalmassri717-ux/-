// Reads the old Excel format (.xls, Excel 97–2003), which many school and
// ministry systems still export. No library reads it in the browser without
// heavy or outdated dependencies, so this is a small reader of our own: it
// only takes the text and numbers of each sheet, nothing else (no formatting,
// formulas are read as their last saved value).
//
// An .xls file is a "compound file" (a tiny file system) holding one stream
// called "Workbook", which is a list of records: shared strings, sheet names,
// and one record per cell.

export class XlsReadError extends Error {}

export interface XlsSheet {
  name: string;
  rows: string[][];
}

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END_OF_CHAIN = 0xfffffffe;
const FREE = 0xffffffff;

export const isCompoundFile = (bytes: Uint8Array) => SIGNATURE.every((b, i) => bytes[i] === b);

/** The named stream inside a compound file (e.g. "Workbook"), or null. */
function readStream(bytes: Uint8Array, wanted: string[]): { name: string; data: Uint8Array } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorSize = 1 << view.getUint16(0x1e, true);
  const miniSectorSize = 1 << view.getUint16(0x20, true);
  const firstDir = view.getUint32(0x30, true);
  const miniCutoff = view.getUint32(0x38, true);
  const firstMiniFat = view.getUint32(0x3c, true);
  const firstDifat = view.getUint32(0x44, true);
  const difatCount = view.getUint32(0x48, true);
  const sectorOffset = (n: number) => (n + 1) * sectorSize;
  const u32 = (off: number) => (off + 4 <= bytes.length ? view.getUint32(off, true) : FREE);

  // The FAT: which sector follows which.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(0x4c + i * 4);
    if (s === FREE || s === END_OF_CHAIN) break;
    fatSectors.push(s);
  }
  let difat = firstDifat;
  for (let n = 0; n < difatCount && difat !== END_OF_CHAIN && difat !== FREE; n++) {
    const off = sectorOffset(difat);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per; i++) {
      const s = u32(off + i * 4);
      if (s !== FREE && s !== END_OF_CHAIN) fatSectors.push(s);
    }
    difat = u32(off + per * 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    const off = sectorOffset(s);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(u32(off + i * 4));
  }
  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let s = start; s !== END_OF_CHAIN && s !== FREE && s < table.length && !seen.has(s); s = table[s]) {
      seen.add(s);
      out.push(s);
    }
    return out;
  };
  const readChain = (start: number, size: number) => {
    const out = new Uint8Array(Math.max(0, size));
    let pos = 0;
    for (const s of chain(start, fat)) {
      if (pos >= size) break;
      const off = sectorOffset(s);
      const part = bytes.subarray(off, Math.min(off + sectorSize, bytes.length, off + size - pos));
      out.set(part, pos);
      pos += part.length;
    }
    return out;
  };

  // The directory: names of the streams.
  const dirSectors = chain(firstDir, fat);
  const entries: { name: string; type: number; start: number; size: number }[] = [];
  for (const s of dirSectors) {
    const off = sectorOffset(s);
    for (let e = 0; e < sectorSize / 128; e++) {
      const p = off + e * 128;
      if (p + 128 > bytes.length) break;
      const nameLen = view.getUint16(p + 64, true);
      const name = new TextDecoder('utf-16le').decode(bytes.subarray(p, p + Math.max(0, Math.min(64, nameLen) - 2)));
      entries.push({ name, type: bytes[p + 66], start: view.getUint32(p + 116, true), size: view.getUint32(p + 120, true) });
    }
  }
  const root = entries.find((e) => e.type === 5);
  const entry = entries.find((e) => e.type === 2 && wanted.includes(e.name));
  if (!entry) return null;
  if (entry.size >= miniCutoff || !root) return { name: entry.name, data: readChain(entry.start, entry.size) };

  // Small streams live in the "mini stream", in 64-byte pieces.
  const miniFat: number[] = [];
  for (const s of chain(firstMiniFat, fat)) {
    const off = sectorOffset(s);
    for (let i = 0; i < sectorSize / 4; i++) miniFat.push(u32(off + i * 4));
  }
  const ministream = readChain(root.start, root.size);
  const out = new Uint8Array(entry.size);
  let pos = 0;
  for (const s of chain(entry.start, miniFat)) {
    if (pos >= entry.size) break;
    const part = ministream.subarray(s * miniSectorSize, Math.min((s + 1) * miniSectorSize, s * miniSectorSize + entry.size - pos));
    out.set(part, pos);
    pos += part.length;
  }
  return { name: entry.name, data: out };
}

/** Reads text that may run on over CONTINUE records (each part starts with its own 8/16-bit flag). */
class Segments {
  private seg = 0;
  private off = 0;
  constructor(private parts: Uint8Array[]) {}
  get done() {
    return this.seg >= this.parts.length;
  }
  private fix() {
    while (this.seg < this.parts.length && this.off >= this.parts[this.seg].length) {
      this.seg++;
      this.off = 0;
    }
  }
  byte(): number {
    this.fix();
    if (this.done) throw new XlsReadError('truncated');
    return this.parts[this.seg][this.off++];
  }
  u16() {
    return this.byte() | (this.byte() << 8);
  }
  u32() {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number) {
    for (let i = 0; i < n; i++) this.byte();
  }
  /** `count` characters; a new CONTINUE record restarts with its own flag byte. */
  chars(count: number, wide: boolean): string {
    let out = '';
    let isWide = wide;
    while (count > 0) {
      this.fix();
      if (this.done) break;
      const left = this.parts[this.seg].length - this.off;
      const fit = Math.min(count, Math.floor(left / (isWide ? 2 : 1)));
      if (fit <= 0) {
        // The text goes on in the next record, which starts with a flag byte.
        this.seg++;
        this.off = 0;
        if (this.done) break;
        isWide = (this.byte() & 1) === 1;
        continue;
      }
      const part = this.parts[this.seg].subarray(this.off, this.off + fit * (isWide ? 2 : 1));
      out += isWide ? new TextDecoder('utf-16le').decode(part) : String.fromCharCode(...part);
      this.off += part.length;
      count -= fit;
      if (count > 0 && this.off >= this.parts[this.seg].length) {
        this.seg++;
        this.off = 0;
        if (this.done) break;
        isWide = (this.byte() & 1) === 1;
      }
    }
    return out;
  }
}

/** A string with its 16-bit length and flags (as in SST, LABEL and STRING records). */
function unicodeString(r: Segments, lengthBytes: 1 | 2 = 2): string {
  const count = lengthBytes === 2 ? r.u16() : r.byte();
  const flags = r.byte();
  const rich = flags & 0x08 ? r.u16() : 0;
  const ext = flags & 0x04 ? r.u32() : 0;
  const text = r.chars(count, (flags & 1) === 1);
  r.skip(rich * 4 + ext);
  return text;
}

const numberText = (n: number) => {
  if (!Number.isFinite(n)) return '';
  if (Number.isInteger(n)) return Math.abs(n) >= 1e21 ? String(n) : n.toFixed(0);
  return String(Math.round(n * 1e10) / 1e10);
};

function rkNumber(rk: number): number {
  let n: number;
  if (rk & 2) n = rk >> 2;
  else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(4, rk & 0xfffffffc, true);
    buf.setUint32(0, 0, true);
    n = buf.getFloat64(0, true);
  }
  return rk & 1 ? n / 100 : n;
}

/** All sheets of an .xls file, as rows of text. */
export function readXls(input: ArrayBuffer | Uint8Array): XlsSheet[] {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isCompoundFile(bytes)) throw new XlsReadError('not_xls');
  const stream = readStream(bytes, ['Workbook', 'Book', 'WORKBOOK', 'BOOK']);
  if (!stream) throw new XlsReadError('not_xls');
  if (stream.name !== 'Workbook' && stream.name !== 'WORKBOOK') throw new XlsReadError('old_xls');
  const data = stream.data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  // Records: [type u16][length u16][body]
  const records: { type: number; body: Uint8Array; pos: number }[] = [];
  for (let p = 0; p + 4 <= data.length; ) {
    const type = view.getUint16(p, true);
    const len = view.getUint16(p + 2, true);
    records.push({ type, body: data.subarray(p + 4, p + 4 + len), pos: p });
    p += 4 + len;
  }

  const sst: string[] = [];
  const sheets: { name: string; pos: number; type: number; hidden: boolean }[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec.type === 0x002f) throw new XlsReadError('locked');
    if (rec.type === 0x0085) {
      const b = rec.body;
      const r = new Segments([b.subarray(6)]);
      sheets.push({
        pos: new DataView(b.buffer, b.byteOffset).getUint32(0, true),
        hidden: (b[4] & 3) !== 0,
        type: b[5],
        name: unicodeString(r, 1),
      });
    } else if (rec.type === 0x00fc) {
      const parts = [rec.body];
      for (let k = i + 1; k < records.length && records[k].type === 0x003c; k++) parts.push(records[k].body);
      const r = new Segments(parts);
      r.u32();
      const unique = r.u32();
      try {
        for (let n = 0; n < unique && !r.done; n++) sst.push(unicodeString(r));
      } catch {
        // A broken string table: keep what was read.
      }
    }
  }

  const out: XlsSheet[] = [];
  for (const sheet of sheets) {
    if (sheet.type !== 0 || sheet.hidden) continue;
    const start = records.findIndex((r) => r.pos === sheet.pos);
    if (start < 0) continue;
    const grid: string[][] = [];
    const put = (row: number, col: number, text: string) => {
      if (row > 65535 || col > 255 || !text) return;
      while (grid.length <= row) grid.push([]);
      const r = grid[row];
      while (r.length < col) r.push('');
      r[col] = text;
    };
    let pendingFormula: { row: number; col: number } | null = null;
    for (let i = start + 1; i < records.length; i++) {
      const { type, body } = records[i];
      if (type === 0x000a) break; // EOF
      if (body.length < 6 && type !== 0x0207) continue;
      const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const row = body.length >= 4 ? v.getUint16(0, true) : 0;
      const col = body.length >= 4 ? v.getUint16(2, true) : 0;
      switch (type) {
        case 0x00fd: // LABELSST
          if (body.length >= 10) put(row, col, sst[v.getUint32(6, true)] ?? '');
          break;
        case 0x0204: // LABEL
          put(row, col, unicodeString(new Segments([body.subarray(6)])));
          break;
        case 0x0203: // NUMBER
          if (body.length >= 14) put(row, col, numberText(v.getFloat64(6, true)));
          break;
        case 0x027e: // RK
          if (body.length >= 10) put(row, col, numberText(rkNumber(v.getUint32(6, true))));
          break;
        case 0x00bd: {
          // MULRK
          const n = Math.floor((body.length - 6) / 6);
          for (let k = 0; k < n; k++) put(row, col + k, numberText(rkNumber(v.getUint32(4 + k * 6 + 2, true))));
          break;
        }
        case 0x0205: // BOOLERR
          break;
        case 0x0006: {
          // FORMULA: the last saved result.
          if (body.length < 14) break;
          if (v.getUint16(12, true) === 0xffff) {
            if (body[6] === 0) pendingFormula = { row, col };
          } else put(row, col, numberText(v.getFloat64(6, true)));
          break;
        }
        case 0x0207: // STRING (text result of the formula just before)
          if (pendingFormula) put(pendingFormula.row, pendingFormula.col, unicodeString(new Segments([body])));
          pendingFormula = null;
          break;
      }
    }
    out.push({ name: sheet.name, rows: grid.map((r) => r.map((c) => c ?? '')) });
  }
  return out;
}
