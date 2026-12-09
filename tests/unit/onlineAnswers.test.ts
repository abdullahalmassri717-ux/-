// The exam inside the student link: answers typed in the page are graded like a paper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradePaper } from '../../supabase/functions/_shared/grading/gradePaper.ts';
import { renderTypedAnswers } from '../../supabase/functions/_shared/grading/prompt.ts';
import type { GradePaperInput, GradingProvider, ProviderOutput } from '../../supabase/functions/_shared/grading/types.ts';
import { typedAnswersOf } from '../../supabase/functions/_shared/gradeSubmission.ts';
import { kindOfHeading, sectionHeading } from '../../supabase/functions/_shared/examSections.ts';
import { splitTrueFalse } from '../../src/components/groupA/LinkExamQuestions.tsx';

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const input = (typed: { questionNumber: number; answer: string }[], pages = 0): GradePaperInput => ({
  exam: {
    title: 'واجب',
    subject: 'رياضيات',
    questions: [1, 2].map((n) => ({ questionNumber: n, text: `س${n}`, type: 'short_answer', maxScore: 2, modelAnswer: '', criteria: [] })),
  },
  pages: Array.from({ length: pages }, () => ({ data: 'AAAA', mediaType: 'image/jpeg' as const })),
  typedAnswers: typed,
});

test('typed answers only (no photos) are graded, and the typed text is the transcription', async () => {
  let seen: GradePaperInput | null = null;
  const provider: GradingProvider = {
    name: 'fake',
    async gradeOnce(i): Promise<ProviderOutput> {
      seen = i;
      return {
        studentCodeOnPaper: null,
        studentNameOnPaper: null,
        usage,
        questions: [1, 2].map((n) => ({
          questionNumber: n, transcription: 'قراءة أخرى', score: 2, maxScore: 2, reason: '', feedbackForStudent: '',
          criteria: [], confidence: 'high' as const, unreadable: n === 2,
        })),
      };
    },
  };
  const r = await gradePaper(provider, { primaryModel: 'a', escalationModel: 'a', escalateAt: 'low' }, input([{ questionNumber: 1, answer: 'ب) ١٢' }]));
  assert.equal(seen!.typedAnswers!.length, 1);
  assert.equal(r.questions[0].transcription, 'ب) ١٢');
  assert.equal(r.questions[0].unreadable, false);
  // A question not typed keeps what the AI read (from photos, or blank).
  assert.equal(r.questions[1].transcription, 'قراءة أخرى');
});

test('a paper with neither photos nor typed answers is refused', async () => {
  const provider: GradingProvider = { name: 'x', gradeOnce: async () => { throw new Error('not called'); } };
  await assert.rejects(gradePaper(provider, { primaryModel: 'a', escalationModel: 'a', escalateAt: 'low' }, input([])), /No pages/);
});

test('stored answers: only this exam\'s questions, non-empty, once each', () => {
  const stored = [
    { number: 1, answer: ' أ) ٣ ' },
    { number: 1, answer: 'again' },
    { number: 9, answer: 'not in exam' },
    { number: 2, answer: '   ' },
    { number: '2', answer: '✓' },
    'junk',
  ];
  assert.deepEqual(typedAnswersOf(stored, new Set([1, 2])), [
    { questionNumber: 1, answer: 'أ) ٣' },
    { questionNumber: 2, answer: '✓' },
  ]);
  assert.deepEqual(typedAnswersOf(null, new Set([1])), []);
});

test('typed answers are sent to the AI per question', () => {
  const t = renderTypedAnswers([{ questionNumber: 3, answer: '✗ — الصحيح ٥' }]);
  assert.match(t, /<answer question="3">\n✗ — الصحيح ٥\n<\/answer>/);
});

test('the instruction line tells the kind of main question (for ✓/✗ buttons)', () => {
  assert.equal(kindOfHeading(sectionHeading('true_false', 'ar')), 'true_false');
  assert.equal(kindOfHeading(sectionHeading('true_false', 'en')), 'true_false');
  assert.equal(kindOfHeading('سؤال كتبه المدرّس بنفسه'), null);
  assert.equal(kindOfHeading(null), null);
});

test('true/false answers keep the correction', () => {
  assert.deepEqual(splitTrueFalse('✓'), { mark: '✓', fix: '' });
  assert.deepEqual(splitTrueFalse('✗ — مجموع'), { mark: '✗', fix: 'مجموع' });
  assert.deepEqual(splitTrueFalse(''), { mark: '', fix: '' });
});
