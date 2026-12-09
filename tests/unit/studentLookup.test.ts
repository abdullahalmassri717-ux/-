// «نسيت رمزي؟»: a student finds their code with their full name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findStudent, type RosterStudent } from '../../supabase/functions/_shared/studentLookup.ts';

const roster: RosterStudent[] = [
  { id: '1', full_name: 'أحمد محمود المصري', student_code: '1042' },
  { id: '2', full_name: 'سارة محمود المصري', student_code: '1043' },
  { id: '3', full_name: 'محمد علي النجار', student_code: '2011' },
  { id: '4', full_name: 'محمد سمير النجار', student_code: '2012' },
];

test('first + family name finds the student, spelling forms do not matter', () => {
  assert.equal(findStudent(roster, 'أحمد المصري')?.student_code, '1042');
  assert.equal(findStudent(roster, 'ساره محمود المصري')?.student_code, '1043');
  assert.equal(findStudent(roster, 'محمد سمير النجار')?.student_code, '2012');
});

test('first name alone, a wrong name, or two students that fit find nothing', () => {
  assert.equal(findStudent(roster, 'أحمد'), null);
  assert.equal(findStudent(roster, 'أحمد الشريف'), null);
  assert.equal(findStudent(roster, 'محمد النجار'), null);
  assert.equal(findStudent(roster, ''), null);
});
