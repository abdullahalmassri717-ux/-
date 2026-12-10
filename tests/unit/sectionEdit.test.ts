// Editing a main question changes all of its items together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detachItem, insertItemAfter, moveBlock, setSectionAt } from '../../src/lib/sectionEdit.ts';
import { groupSections } from '../../supabase/functions/_shared/examSections.ts';

const qs = () => [
  { id: 'a', section: 'اختر:', maxScore: 1 },
  { id: 'b', section: 'اختر:', maxScore: 1 },
  { id: 'c', section: 'اختر:', maxScore: 1 },
  { id: 'd', section: 'احسب:\nقُذف جسم', maxScore: 2 },
  { id: 'e', section: 'احسب:\nقُذف جسم', maxScore: 3 },
];

test('changing the instruction keeps the main question together', () => {
  const out = setSectionAt(qs(), [0, 1, 2], 'اختر رمز الإجابة الصحيحة:');
  assert.deepEqual(groupSections(out).map((m) => [m.heading, m.items.length]), [
    ['اختر رمز الإجابة الصحيحة:', 3],
    ['احسب:', 2],
  ]);
});

test('a new item joins the main question it was added to', () => {
  const out = insertItemAfter(qs(), 4, { id: 'f', section: '', maxScore: 1 });
  assert.deepEqual(out.map((q) => q.id), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(groupSections(out)[1].items.length, 3);
});

test('a detached item stands alone after its old group', () => {
  const out = detachItem(qs(), 0, 2);
  assert.deepEqual(out.map((q) => q.id), ['b', 'c', 'a', 'd', 'e']);
  assert.deepEqual(groupSections(out).map((m) => m.items.length), [2, 1, 2]);
});

test('a main question moves with all its items', () => {
  const list = qs();
  const blocks = groupSections(list).map((m) => m.items.map((it) => it.at));
  assert.deepEqual(moveBlock(list, blocks, 1, -1).map((q) => q.id), ['d', 'e', 'a', 'b', 'c']);
  assert.deepEqual(moveBlock(list, blocks, 1, 1), list);
});
