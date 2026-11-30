// The tiny PDF writer used for "save answer sheets as PDF" (iPhone printing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jpegsToPdf } from '../../src/lib/pagesToPdf.ts';

const fakeJpeg = (n: number) => ({ bytes: new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]), w: 700, h: 1030 });

test('one A4 page per image, with a valid cross-reference table', async () => {
  const blob = jpegsToPdf([fakeJpeg(1), fakeJpeg(2), fakeJpeg(3)], 12);
  assert.equal(blob.type, 'application/pdf');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const text = new TextDecoder('latin1').decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.match(text, /\/Type \/Pages \/Count 3 /);
  assert.equal(text.match(/\/Type \/Page /g)?.length, 3);
  assert.equal(text.match(/\/Filter \/DCTDecode/g)?.length, 3);

  // startxref points at "xref", and every listed offset points at its "N 0 obj".
  const start = Number(text.match(/startxref\n(\d+)/)![1]);
  assert.equal(text.slice(start, start + 4), 'xref');
  const rows = text.slice(start).split('\n').slice(3).filter((l) => / n $/.test(l));
  rows.forEach((row, i) => {
    const at = Number(row.slice(0, 10));
    assert.equal(text.slice(at, at + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`);
  });
});
