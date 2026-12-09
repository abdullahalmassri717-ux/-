// Receipt vouchers write the amount in Arabic words (تفقيط).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountInWords } from '../../src/lib/arabicAmount.ts';

test('amounts in shekels, with the right noun form', () => {
  const cases: [number, string][] = [
    [0, 'فقط صفر شيكل لا غير'],
    [1, 'فقط شيكل واحد لا غير'],
    [2, 'فقط شيكلان لا غير'],
    [3, 'فقط ثلاثة شواكل لا غير'],
    [10, 'فقط عشرة شواكل لا غير'],
    [11, 'فقط أحد عشر شيكلاً لا غير'],
    [12, 'فقط اثنا عشر شيكلاً لا غير'],
    [21, 'فقط واحد وعشرون شيكلاً لا غير'],
    [100, 'فقط مئة شيكل لا غير'],
    [250, 'فقط مئتان وخمسون شيكلاً لا غير'],
    [1000, 'فقط ألف شيكل لا غير'],
    [1250, 'فقط ألف ومئتان وخمسون شيكلاً لا غير'],
    [2000, 'فقط ألفا شيكل لا غير'],
    [200, 'فقط مئتا شيكل لا غير'],
    [2200, 'فقط ألفان ومئتا شيكل لا غير'],
    [3500, 'فقط ثلاثة آلاف وخمسمئة شيكل لا غير'],
    [15000, 'فقط خمسة عشر ألف شيكل لا غير'],
    [15100, 'فقط خمسة عشر ألفاً ومئة شيكل لا غير'],
    [103, 'فقط مئة وثلاثة شواكل لا غير'],
  ];
  for (const [n, want] of cases) assert.equal(amountInWords(n, 'ILS'), want, String(n));
});

test('agorot are feminine', () => {
  assert.equal(amountInWords(12.5, 'ILS'), 'فقط اثنا عشر شيكلاً وخمسون أغورة لا غير');
  assert.equal(amountInWords(0.03, 'ILS'), 'فقط ثلاث أغورات لا غير');
  assert.equal(amountInWords(1.21, 'ILS'), 'فقط شيكل واحد وإحدى وعشرون أغورة لا غير');
});

test('unknown currency uses its name from settings', () => {
  assert.equal(amountInWords(5, 'XYZ', 'وحدة'), 'فقط خمسة وحدة لا غير');
});
