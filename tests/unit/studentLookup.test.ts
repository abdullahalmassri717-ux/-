// «نسيت رمزي؟»: a student finds their code with their name and a saved phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findStudent, phoneKey, type RosterStudent } from '../../supabase/functions/_shared/studentLookup.ts';

const roster: RosterStudent[] = [
  { id: '1', full_name: 'أحمد محمود المصري', student_code: '1042', parent_phone: '+970599112233', student_phone: null },
  { id: '2', full_name: 'سارة محمود المصري', student_code: '1043', parent_phone: '+970599112233', student_phone: '+970567000111' },
  { id: '3', full_name: 'يوسف هاني اليازجي', student_code: '4019', parent_phone: null, student_phone: null },
];

test('local, +970 and +972 forms of one mobile are the same', () => {
  assert.equal(phoneKey('0599112233'), phoneKey('+972599112233'));
  assert.equal(phoneKey('٠٥٩٩١١٢٢٣٣'), '599112233');
  assert.equal(phoneKey('123'), '');
});

test('first name + parent phone finds the right child among siblings', () => {
  assert.equal(findStudent(roster, 'أحمد', '0599112233')?.student_code, '1042');
  assert.equal(findStudent(roster, 'ساره المصري', '0599 112 233')?.student_code, '1043');
  assert.equal(findStudent(roster, 'سارة', '0567000111')?.student_code, '1043');
});

test('a wrong phone, wrong name, or no phone on file finds nothing', () => {
  assert.equal(findStudent(roster, 'أحمد', '0599000000'), null);
  assert.equal(findStudent(roster, 'محمد', '0599112233'), null);
  assert.equal(findStudent(roster, 'أحمد الشريف', '0599112233'), null);
  assert.equal(findStudent(roster, 'يوسف', '0599112233'), null);
  assert.equal(findStudent(roster, '', '0599112233'), null);
});
