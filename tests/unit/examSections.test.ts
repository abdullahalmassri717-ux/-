// The paper is organised like a school exam: main questions with an
// instruction and numbered items, in the usual order, with fair marks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  gatherSections,
  groupSections,
  marksWord,
  paperPositions,
  sectionText,
  splitChoices,
  splitSection,
} from '../../supabase/functions/_shared/examSections.ts';
import { dealPlan, defaultPlan, generateQuestions, normalizePlan, shapeExam, type DraftQuestion, type LessonContext } from '../../supabase/functions/_shared/aiTools/tools.ts';
import type { ToolModel, ToolModelConfig } from '../../supabase/functions/_shared/aiTools/model.ts';

const MC = sectionText('multiple_choice', 'ar');
const WHY = sectionText('reason', 'ar');

test('consecutive items with the same instruction are one main question', () => {
  const qs = [
    { section: MC, maxScore: 1 },
    { section: MC, maxScore: 1 },
    { section: WHY, maxScore: 2 },
    { section: '', maxScore: 5 },
    { section: '', maxScore: 4 },
  ];
  const g = groupSections(qs);
  assert.deepEqual(g.map((m) => [m.label, m.items.length, m.total]), [
    ['السؤال الأول', 2, 2],
    ['السؤال الثاني', 1, 2],
    ['السؤال الثالث', 1, 5],
    ['السؤال الرابع', 1, 4],
  ]);
  assert.equal(g[0].heading, 'اختر رمز الإجابة الصحيحة فيما يأتي:');
  assert.deepEqual(paperPositions(qs), ['السؤال الأول، البند 1', 'السؤال الأول، البند 2', 'السؤال الثاني', 'السؤال الثالث', 'السؤال الرابع']);
  // English instructions get English labels and marks.
  const en = groupSections([{ section: sectionText('short_answer', 'en'), maxScore: 3 }]);
  assert.equal(en[0].label, 'Question One');
  assert.equal(marksWord(3, en[0].english), '3 marks');
  assert.equal(marksWord(2), 'علامتان');
  assert.equal(marksWord(12), '12 علامة');
});

test('a reading passage sits under its instruction', () => {
  const s = sectionText('reading', 'ar', 'كان يا ما كان...\nفي قديم الزمان');
  assert.deepEqual(splitSection(s), { heading: 'اقرأ النص الآتي، ثم أجب عن الأسئلة التي تليه:', passage: 'كان يا ما كان...\nفي قديم الزمان' });
});

test('multiple-choice letters are split from the stem', () => {
  assert.deepEqual(splitChoices('ناتج 2 + 3 يساوي:\nأ) 4\nب) 5\nج) 6\nد) 7'), { stem: 'ناتج 2 + 3 يساوي:', choices: ['أ) 4', 'ب) 5', 'ج) 6', 'د) 7'] });
  assert.deepEqual(splitChoices('What is 2+2?\na) 3\nb) 4'), { stem: 'What is 2+2?', choices: ['a) 3', 'b) 4'] });
  assert.deepEqual(splitChoices('سؤال بلا بدائل'), { stem: 'سؤال بلا بدائل', choices: [] });
});

test('items written in parts are gathered by main question', () => {
  const qs = [{ section: 'A', id: 1 }, { section: 'B', id: 2 }, { section: '', id: 3 }, { section: 'A', id: 4 }];
  assert.deepEqual(gatherSections(qs).map((q) => q.id), [1, 4, 2, 3]);
});

test('plans add up to the count, in paper order, and are dealt over batches', () => {
  const p = normalizePlan([{ kind: 'problems', count: 3 }, { kind: 'multiple_choice', count: 5 }, { kind: 'nonsense', count: 4 }], 12);
  assert.deepEqual(p.map((x) => x.kind), ['multiple_choice', 'problems']);
  assert.equal(p.reduce((s, x) => s + x.count, 0), 12);
  assert.equal(defaultPlan(10).reduce((s, x) => s + x.count, 0), 10);
  const dealt = dealPlan([{ kind: 'reading', count: 3 }, { kind: 'multiple_choice', count: 4 }, { kind: 'writing', count: 2 }], [5, 4]);
  assert.deepEqual(dealt.map((b) => b.length), [5, 4]);
  // The passage's questions stay in one batch.
  assert.equal(dealt[0].filter((k) => k === 'reading').length, 3);
  assert.equal(dealt.flat().filter((k) => k === 'multiple_choice').length, 4);
});

const draft = (kind: DraftQuestion['kind'], maxScore: number, text: string): DraftQuestion => ({
  lessonId: null, outcome: '', text, type: kind === 'multiple_choice' ? 'multiple_choice' : 'short_answer', maxScore, modelAnswer: '',
  criteria: [{ description: 'c', points: maxScore }], answerLines: 1, section: kind ? sectionText(kind, 'ar') : '', kind,
});

test('shapeExam orders like a paper and gives equal marks to choice items', () => {
  const out = shapeExam(
    [draft('short_answer', 4, 's1'), draft('multiple_choice', 1, 'm1'), draft('short_answer', 5, 's2'), draft('multiple_choice', 2, 'm2'), draft('multiple_choice', 1.5, 'm3')],
    20,
  );
  assert.deepEqual(out.map((q) => q.text), ['m1', 'm2', 'm3', 's1', 's2']);
  assert.equal(out.reduce((s, q) => s + q.maxScore, 0), 20);
  const mc = out.filter((q) => q.kind === 'multiple_choice').map((q) => q.maxScore);
  assert.ok(mc.every((m) => m === mc[0]), `equal MC marks: ${mc}`);
  for (const q of out) assert.equal(q.criteria.reduce((s, c) => s + c.points, 0), q.maxScore);
  // Only choice items: the total still holds.
  const only = shapeExam([draft('multiple_choice', 1, 'a'), draft('multiple_choice', 1, 'b'), draft('true_false', 1, 'c')], 7);
  assert.equal(only.reduce((s, q) => s + q.maxScore, 0), 7);
});

test('generation plans the paper first and writes each batch with its kinds', async () => {
  const lesson = (i: number): LessonContext => ({ id: `00000000-0000-4000-8000-00000000000${i}`, title: `درس ${i}`, unit: 'و', content: 'نص', outcomes: ['ن'], terms: [], symbols: [] });
  const prompts: string[] = [];
  const model: ToolModel = {
    async json(req) {
      const text = (req.content[0] as { text: string }).text;
      const usage = { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 };
      if (req.system.includes('هيكل ورقة امتحان')) {
        return { data: { sections: [{ kind: 'short_answer', count: 2 }, { kind: 'multiple_choice', count: 4 }] } as never, usage };
      }
      if (req.system.includes('مراجع مناهج')) {
        const n = text.split('الأسئلة:\n')[1].split('\n').length;
        return { data: { results: Array.from({ length: n }, (_, i) => ({ index: i, inside_lessons: true, lesson_id: '', outcome: 'ن', reason: '' })) } as never, usage };
      }
      prompts.push(text);
      const kinds = [...text.matchAll(/- (\d+) من نوع (\w+)/g)].flatMap((m) => Array.from({ length: Number(m[1]) }, () => m[2]));
      return {
        data: {
          questions: kinds.map((k, i) => ({
            section: k, passage: '', lesson_id: lesson(1).id, outcome: 'ن', text: k === 'multiple_choice' ? `س ${Math.random()}\nأ) 1\nب) 2\nج) 3\nد) 4` : `س ${Math.random()}`,
            type: 'short_answer', max_score: k === 'multiple_choice' ? 1 : 3 + i, model_answer: 'ج', criteria: [{ description: 'م', points: 1 }], answer_lines: 2,
          })),
        } as never,
        usage,
      };
    },
    async chat() {
      throw new Error('unused');
    },
  };
  const config = { mainModel: 'cheap', checkModel: 'cheap', fastModel: 'cheap', strongModel: '' } as ToolModelConfig;
  const r = await generateQuestions(model, config, {
    lessons: [1, 2].map(lesson), count: 6, difficulty: 'medium', purpose: 'exam', subjectName: 'ر', gradeName: 'ص', numerals: 'latin', language: 'ar', totalScore: 20,
  });
  assert.equal(prompts.length, 2);
  const qs = r.data.questions;
  assert.equal(qs.length, 6);
  assert.deepEqual(groupSections(qs).map((m) => [m.heading, m.items.length]), [
    ['اختر رمز الإجابة الصحيحة فيما يأتي:', 4],
    ['أجب عن الأسئلة الآتية:', 2],
  ]);
  assert.ok(qs.slice(0, 4).every((q) => q.type === 'multiple_choice'));
  assert.equal(qs.reduce((s, q) => s + q.maxScore, 0), 20);
});
