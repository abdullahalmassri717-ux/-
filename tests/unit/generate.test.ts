// Big question sets are split into parallel batches of at most 5 questions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateQuestions, planBatches, type LessonContext } from '../../supabase/functions/_shared/aiTools/tools.ts';
import type { ToolModel, ToolModelConfig } from '../../supabase/functions/_shared/aiTools/model.ts';

const lesson = (i: number): LessonContext => ({ id: `00000000-0000-4000-8000-00000000000${i}`, title: `درس ${i}`, unit: 'و', content: '', outcomes: [], terms: [], symbols: [] });

test('splits counts into batches of at most 5 and covers every lesson', () => {
  const lessons = [1, 2, 3, 4, 5, 6, 7].map(lesson);
  const plan = planBatches(23, lessons);
  assert.deepEqual(plan.map((b) => b.count), [5, 5, 5, 4, 4]);
  assert.equal(plan.reduce((s, b) => s + b.count, 0), 23);
  assert.deepEqual(plan.flatMap((b) => b.lessons.map((l) => l.id)), lessons.map((l) => l.id));
  assert.ok(plan.every((b) => b.lessons.length > 0));
  assert.deepEqual(planBatches(4, lessons).map((b) => b.count), [4]);
  assert.equal(planBatches(10, [lesson(1)]).length, 2);
});

test('runs batches in parallel and keeps the total mark', async () => {
  let calls = 0;
  let active = 0;
  let peak = 0;
  const model: ToolModel = {
    async json(req) {
      calls++;
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      const text = (req.content[0] as { text: string }).text;
      if (req.system.includes('مراجع مناهج')) {
        const n = text.split('الأسئلة:\n')[1].split('\n').length;
        return { data: { results: Array.from({ length: n }, (_, i) => ({ index: i, inside_lessons: true, lesson_id: '', outcome: 'ن', reason: '' })) } as never, usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 } };
      }
      const n = Number(/المطلوب: (\d+)/.exec(text)?.[1] ?? 1);
      return {
        data: { questions: Array.from({ length: n }, () => ({ lesson_id: lesson(1).id, outcome: 'ن', text: `سؤال ${Math.random()}`, type: 'short_answer', max_score: 2, model_answer: 'ج', criteria: [{ description: 'م', points: 2 }] })) } as never,
        usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 },
      };
    },
    async chat() {
      throw new Error('unused');
    },
  };
  const config = { mainModel: 'cheap', checkModel: 'cheap', fastModel: 'cheap', strongModel: '' } as ToolModelConfig;
  const r = await generateQuestions(model, config, {
    lessons: [1, 2, 3].map(lesson), count: 12, difficulty: 'medium', purpose: 'exam', subjectName: 'ر', gradeName: 'ص', numerals: 'arabic', language: 'ar', totalScore: 30,
  });
  assert.equal(r.data.questions.length, 12);
  assert.equal(r.data.questions.reduce((s, q) => s + q.maxScore, 0), 30);
  assert.ok(peak >= 3, `batches should overlap (peak ${peak})`);
  // One quick call plans the paper, then 3 batches × (write + check).
  assert.equal(calls, 7);
});

test('an English subject asks for English questions, an Arabic one for Arabic', async () => {
  const seen: { system: string; text: string }[] = [];
  const model: ToolModel = {
    async json(req) {
      const text = (req.content[0] as { text: string }).text;
      seen.push({ system: req.system, text });
      if (req.system.includes('مراجع مناهج')) {
        return { data: { results: [{ index: 0, inside_lessons: true, lesson_id: '', outcome: 'o', reason: '' }] } as never, usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 } };
      }
      return {
        data: { questions: [{ lesson_id: lesson(1).id, outcome: 'o', text: 'Write a sentence about a cat.', type: 'short_answer', max_score: 2, model_answer: 'The cat is big.', criteria: [], answer_lines: 2 }] } as never,
        usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 },
      };
    },
    async chat() {
      throw new Error('unused');
    },
  };
  const config = { mainModel: 'cheap', checkModel: 'cheap', fastModel: 'cheap', strongModel: '' } as ToolModelConfig;
  const en = await generateQuestions(model, config, {
    lessons: [lesson(1)], count: 1, difficulty: 'easy', purpose: 'exam', subjectName: 'English', gradeName: '5', numerals: 'latin', language: 'en',
  });
  assert.match(seen[0].system, /in English/);
  assert.match(seen[0].text, /باللغة الإنجليزية فقط/);
  assert.doesNotMatch(seen[0].text, /مع بقاء الكلام بالعربية/);
  // A missing rubric gets a default criterion in the subject's language, and Latin letters stay Latin.
  assert.equal(en.data.questions[0].criteria[0].description, 'Complete correct answer');
  assert.equal(en.data.questions[0].modelAnswer, 'The cat is big.');

  seen.length = 0;
  await generateQuestions(model, config, {
    lessons: [lesson(1)], count: 1, difficulty: 'easy', purpose: 'exam', subjectName: 'ر', gradeName: 'ص', numerals: 'arabic', language: 'ar',
  });
  assert.match(seen[0].text, /بالعربية الفصحى/);
  assert.match(seen[0].text, /انقلها كما وردت في محتوى الدروس/);
});

test('notes that name parts limit the questions: writer, checker and every batch get them', async () => {
  const { fitLessonContent, scopeInstruction } = await import('../../supabase/functions/_shared/aiTools/tools.ts');
  // A long unit: the named part (far after the first pages) is kept when the text is cut.
  const filler = Array.from({ length: 40 }, (_, i) => `فقرة عامة رقم ${i} عن موضوع آخر تماما.\n`.repeat(8)).join('\n');
  const unit: LessonContext = { ...lesson(1), content: `${filler}\nالكسور العشرية وجمعها وطرحها: أمثلة وتمارين.\n${filler}` };
  const [cut] = fitLessonContent([unit], 'فقط الكسور العشرية', 3000);
  assert.ok(cut.content.length <= 3100, `cut to budget (${cut.content.length})`);
  assert.match(cut.content, /الكسور العشرية وجمعها/);
  // Without notes it keeps the start, as before.
  assert.equal(fitLessonContent([unit], '', 3000)[0].content, unit.content.slice(0, 3000));
  assert.equal(scopeInstruction(''), '');

  const seen: { system: string; text: string }[] = [];
  const model: ToolModel = {
    async json(req) {
      const text = (req.content[0] as { text: string }).text;
      seen.push({ system: req.system, text });
      if (req.system.includes('مراجع مناهج')) {
        const n = text.split('الأسئلة:\n')[1].split('\n').length;
        return { data: { results: Array.from({ length: n }, (_, i) => ({ index: i, inside_lessons: true, lesson_id: '', outcome: 'ن', reason: '' })) } as never, usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 } };
      }
      if (req.system.includes('صمّم هيكل')) return { data: { sections: [{ kind: 'short_answer', count: 10 }] } as never, usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 } };
      const n = Number(/المطلوب: (\d+)/.exec(text)?.[1] ?? 1);
      return {
        data: { questions: Array.from({ length: n }, () => ({ lesson_id: lesson(1).id, outcome: 'ن', text: `سؤال ${Math.random()}`, type: 'short_answer', max_score: 1, model_answer: 'ج', criteria: [] })) } as never,
        usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 },
      };
    },
    async chat() {
      throw new Error('unused');
    },
  };
  const config = { mainModel: 'cheap', checkModel: 'cheap', fastModel: 'cheap', strongModel: '' } as ToolModelConfig;
  const lessons = [1, 2, 3, 4].map(lesson);
  await generateQuestions(model, config, {
    lessons, count: 10, difficulty: 'medium', purpose: 'homework', subjectName: 'ر', gradeName: 'ص', numerals: 'arabic', language: 'ar', note: 'فقط من الدرس الثالث',
  });
  const writes = seen.filter((s) => s.system.includes('أنت مساعد مدرّس'));
  const checks = seen.filter((s) => s.system.includes('مراجع مناهج'));
  assert.equal(writes.length, 2);
  for (const w of writes) {
    assert.match(w.text, /هذه الجزئيات وحدها هي نطاق الأسئلة/);
    assert.match(w.text, /«فقط من الدرس الثالث»/);
    // Every batch sees all chosen lessons, so the named one is never missing.
    for (const l of lessons) assert.ok(w.text.includes(l.id));
    assert.doesNotMatch(w.text, /وزّع الأسئلة على كل الدروس/);
  }
  assert.match(writes[0].text, /الدفعة 1 من 2/);
  assert.match(writes[1].text, /الدفعة 2 من 2/);
  for (const c of checks) assert.match(c.text, /نطاق المدرّس \(من ملاحظاته\): «فقط من الدرس الثالث»/);
});
