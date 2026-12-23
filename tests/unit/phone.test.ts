import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localPhone, whatsappNumbers, toInternationalPhone } from '../../src/lib/phone.ts';

test('local form hides 970 and 972', () => {
  assert.equal(localPhone('+970599123456'), '0599123456');
  assert.equal(localPhone('+972569123456'), '0569123456');
  assert.equal(localPhone('+201001234567'), '+201001234567');
  assert.equal(localPhone(null), '');
});

test('WhatsApp tries the saved code first, then the other one', () => {
  assert.deepEqual(whatsappNumbers('+970599123456'), ['970599123456', '972599123456']);
  assert.deepEqual(whatsappNumbers('+972599123456'), ['972599123456', '970599123456']);
  assert.deepEqual(whatsappNumbers('0599123456'), ['970599123456', '972599123456']);
  assert.deepEqual(whatsappNumbers('+201001234567'), ['201001234567']);
  assert.deepEqual(whatsappNumbers(''), []);
});

test('sign-in numbers are saved as before (no account changes)', () => {
  assert.equal(toInternationalPhone('0599123456'), '+970599123456');
  assert.equal(toInternationalPhone('+972599123456'), '+972599123456');
});
