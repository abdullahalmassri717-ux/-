// Student lists from any file: titles, repeated headers, one student per line, duplicates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyColumns, classLabelFrom, parseStudentTable, dedupeStudents, guessColumns, splitStudentLine, tidyStudentRows } from '../../src/lib/studentImport.ts';

const read = (blocks: Parameters<typeof tidyStudentRows>[0]) => {
  const { rows } = tidyStudentRows(blocks);
  return applyColumns(rows, guessColumns(rows).map);
};

test('class names from titles and sheet names', () => {
  assert.equal(classLabelFrom('كشف أسماء طلاب الصف التاسع (أ)'), 'الصف التاسع – شعبة أ');
  assert.equal(classLabelFrom('كشف علامات الفصل الأول للصف السابع'), 'الصف السابع');
  assert.equal(classLabelFrom('الصف 8 - شعبة 2'), 'الصف الثامن – شعبة 2');
  assert.equal(classLabelFrom('9/1'), 'الصف التاسع – شعبة 1');
  assert.equal(classLabelFrom('مدرسة الشهداء'), null);
});

test('one student per line', () => {
  assert.deepEqual(splitStudentLine('1- أحمد محمد علي 0599123456'), ['أحمد محمد علي', '', '0599123456', '']);
  assert.deepEqual(splitStudentLine('١٢) سارة خالد النجار - تاسع أ - ٠٥٩٨٢٢٣٣٤٤'), ['سارة خالد النجار', 'تاسع أ', '0598223344', '']);
  const s = read([{ rows: [['كشف أسماء الصف التاسع أ'], ['1. أحمد محمد علي 0599123456'], ['2. سارة خالد النجار 0598 223 344'], ['3. محمود سمير عوض']] }]);
  assert.equal(s.length, 3);
  assert.equal(s[0].name, 'أحمد محمد علي');
  assert.equal(s[1].parentPhone, '0598223344');
  assert.equal(s[2].classLabel, 'الصف التاسع – شعبة أ');
});

test('titles, repeated headers and signatures are skipped; class taken from each page title', () => {
  const page = (title: string, names: string[]) => ({
    rows: [
      ['مدرسة الشهداء الأساسية', '', ''],
      [title, '', ''],
      ['م', 'اسم الطالب', 'جوال ولي الأمر'],
      ...names.map((n, i) => [String(i + 1), n, `059912345${i}`]),
      ['', 'توقيع المدير', ''],
    ],
  });
  const s = read([page('الصف السابع - شعبة 1', ['أحمد علي حسن', 'محمد سامي خليل']), page('الصف السابع - شعبة 2', ['ليلى يوسف سعد'])]);
  assert.deepEqual(s.map((x) => x.name), ['أحمد علي حسن', 'محمد سامي خليل', 'ليلى يوسف سعد']);
  assert.deepEqual(s.map((x) => x.classLabel), ['الصف السابع – شعبة 1', 'الصف السابع – شعبة 1', 'الصف السابع – شعبة 2']);
  assert.equal(s[0].parentPhone, '0599123450');
});

test('one sheet per class', () => {
  const s = read([
    { name: '9أ', rows: [['الاسم', 'الجوال'], ['أحمد علي حسن', '0599111222']] },
    { name: '9ب', rows: [['الاسم', 'الجوال'], ['سارة محمد', '0599333444']] },
  ]);
  assert.deepEqual(s.map((x) => x.classLabel), ['الصف التاسع – شعبة أ', 'الصف التاسع – شعبة ب']);
});

test('a class column in the table wins over titles', () => {
  const s = read([{ rows: [['الصف التاسع'], ['الاسم', 'الصف', 'الشعبة'], ['أحمد علي', '9', '1'], ['سارة محمد', '9', '2']] }]);
  assert.deepEqual(s.map((x) => x.classLabel), ['الصف التاسع – شعبة 1', 'الصف التاسع – شعبة 2']);
});

test('duplicates in the file are kept once', () => {
  const r = dedupeStudents([
    { name: 'أحمد علي', parentPhone: '', studentPhone: '', classLabel: 'x', grade: null, section: '' },
    { name: 'احمد  علي', parentPhone: '0599', studentPhone: '', classLabel: 'x', grade: null, section: '' },
    { name: 'أحمد علي', parentPhone: '', studentPhone: '', classLabel: 'y', grade: null, section: '' },
  ]);
  assert.equal(r.removed, 1);
  assert.equal(r.students[0].parentPhone, '0599');
});

test('names containing «اسم» (باسم، قاسم) are kept, header «اسم» is still skipped', () => {
  const s = parseStudentTable([
    ['اسم الطالب', 'جوال ولي الأمر'],
    ['هديل باسم شراب', '0593362018'],
    ['قاسم علي', '0593362019'],
  ]);
  assert.deepEqual(s.map((x) => x.name), ['هديل باسم شراب', 'قاسم علي']);
});
