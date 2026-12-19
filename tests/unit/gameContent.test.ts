import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswers, cleanWord, gameReady, normalizeGameContent } from '../../supabase/functions/_shared/gameContent.ts';

test('game content: bad items are dropped, the right answer is kept', () => {
  const c = normalizeGameContent({
    questions: [
      { text: ' السؤال الأول ', options: ['أ', 'ب', 'ب', 'ج', 'د', 'هـ'], correct: 4, lessonId: 'l1', difficulty: 9, explain: 'x' },
      { text: '', options: ['a', 'b'], correct: 0 },
      { text: 'بلا خيارات', options: ['وحيد'], correct: 0 },
      { text: 'السؤال الأول', options: ['a', 'b'], correct: 0 },
    ],
    words: [
      { word: 'تَبَخُّر', clue: 'سائل إلى غاز', lessonId: 'other' },
      { word: 'ab', clue: 'short' },
      { word: 'كلمة طويلة جدا', clue: 'spaces' },
      { word: 'تبخر', clue: 'duplicate' },
    ],
  }, new Set(['l1']));
  assert.equal(c.questions.length, 1);
  const q = c.questions[0];
  assert.equal(q.text, 'السؤال الأول');
  assert.equal(q.options.length, 4);
  // «د» was the right answer (index 4 before removing the duplicate «ب»).
  assert.equal(q.options[q.correct], 'د');
  assert.equal(q.difficulty, 3);
  assert.equal(q.lessonId, 'l1');
  assert.deepEqual(c.words.map((w) => w.word), ['تبخر']);
  assert.equal(c.words[0].lessonId, null);
});

test('cleanWord removes diacritics, tatweel and spaces', () => {
  assert.equal(cleanWord('تَكَاثُـف '), 'تكاثف');
  assert.equal(cleanWord('Water!'), 'Water');
});

test('answers are checked against the saved game, not the browser', () => {
  const c = normalizeGameContent({
    questions: [
      { text: 'q1', options: ['a', 'b', 'c'], correct: 1 },
      { text: 'q2', options: ['a', 'b'], correct: 0 },
    ],
    words: [{ word: 'water', clue: 'H2O' }],
  });
  const r = checkAnswers(c, [
    { kind: 'q', i: 0, choice: 1, ok: false },
    { kind: 'q', i: 1, choice: 1, ok: true },
    { kind: 'q', i: 7, choice: 0 },
    { kind: 'w', i: 0, ok: true },
    { kind: 'x', i: 0 },
  ]);
  assert.equal(r.total, 3);
  assert.equal(r.score, 2);
  assert.deepEqual(r.results.map((x) => x.ok), [true, false, true]);
});

test('each game needs enough content', () => {
  const few = normalizeGameContent({ questions: [{ text: 'q', options: ['a', 'b'], correct: 0 }], words: [] });
  assert.equal(gameReady('ladder', few), false);
  assert.equal(gameReady('letters', few), false);
});
