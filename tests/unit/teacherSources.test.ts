// «تدريب الذكاء على مصادري»: the teacher's sources reach the writer and the checker,
// only for the lessons they belong to, and Office files are read as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateQuestions, sourcesFor, type LessonContext, type TeacherSourceContext } from '../../supabase/functions/_shared/aiTools/tools.ts';
import type { ToolModel, ToolModelConfig } from '../../supabase/functions/_shared/aiTools/model.ts';
import { looksReadable, officeXmlText } from '../../src/lib/sourceText.ts';

const lesson = (i: number): LessonContext => ({ id: `00000000-0000-4000-8000-00000000000${i}`, title: `درس ${i}`, unit: 'و', content: '', outcomes: ['ن'], terms: [], symbols: [] });
const source = (id: string, lessonIds: string[], content: string): TeacherSourceContext => ({ id, title: `مصدر ${id}`, kind: 'exam', lessonIds, content });

test('sourcesFor keeps whole-subject sources and those linked to the batch lessons', () => {
  const all = [source('a', [], 'عام'), source('b', [lesson(1).id], 'درس1'), source('c', [lesson(2).id], 'درس2')];
  assert.deepEqual(sourcesFor(all, [lesson(1)]).map((s) => s.id), ['a', 'b']);
  assert.deepEqual(sourcesFor(undefined, [lesson(1)]), []);
});

test('sources are given to the writer and to the curriculum check', async () => {
  const seen: { system: string; text: string }[] = [];
  const model: ToolModel = {
    async json(req) {
      const text = (req.content[0] as { text: string }).text;
      seen.push({ system: req.system, text });
      if (req.system.includes('مراجع مناهج')) {
        return { data: { results: [{ index: 0, inside_lessons: true, lesson_id: '', outcome: 'ن', reason: '' }] } as never, usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 } };
      }
      return {
        data: { questions: [{ lesson_id: lesson(1).id, outcome: 'ن', text: 'What is a noun?', type: 'short_answer', max_score: 2, model_answer: 'A word', criteria: [{ description: 'م', points: 2 }], answer_lines: 2 }] } as never,
        usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 },
      };
    },
    async chat() {
      throw new Error('unused');
    },
  };
  const config = { mainModel: 'cheap', checkModel: 'cheap', fastModel: 'cheap', strongModel: '' } as ToolModelConfig;
  const r = await generateQuestions(model, config, {
    lessons: [lesson(1)], count: 1, difficulty: 'medium', purpose: 'exam', subjectName: 'English', gradeName: 'ص', numerals: 'arabic', language: 'en',
    sources: [source('a', [], 'TEACHER-WORKSHEET-TEXT'), source('x', [lesson(9).id], 'OTHER-LESSON-TEXT')],
  });
  assert.equal(r.data.questions.length, 1);
  const writer = seen.find((s) => !s.system.includes('مراجع مناهج'))!;
  const checker = seen.find((s) => s.system.includes('مراجع مناهج'))!;
  assert.ok(writer.text.includes('TEACHER-WORKSHEET-TEXT'));
  assert.ok(!writer.text.includes('OTHER-LESSON-TEXT'));
  assert.ok(checker.text.includes('TEACHER-WORKSHEET-TEXT'));
});

test('no sources: the prompt has no sources section', async () => {
  let prompt = '';
  const model: ToolModel = {
    async json(req) {
      const text = (req.content[0] as { text: string }).text;
      if (req.system.includes('مراجع مناهج')) return { data: { results: [] } as never, usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 } };
      prompt = text;
      return { data: { questions: [] } as never, usage: { model: 'm', inputTokens: 1, outputTokens: 1, costUsd: 0 } };
    },
    async chat() {
      throw new Error('unused');
    },
  };
  await generateQuestions(model, { mainModel: 'c', checkModel: 'c', fastModel: 'c', strongModel: '' }, {
    lessons: [lesson(1)], count: 1, difficulty: 'easy', purpose: 'exam', subjectName: 'ر', gradeName: 'ص', numerals: 'arabic', language: 'en',
  });
  assert.ok(!prompt.includes('teacher_source'));
});

test('Word and PowerPoint XML become paragraphs of text', () => {
  const docx = '<w:body><w:p><w:r><w:t>Unit 1:</w:t></w:r><w:r><w:t xml:space="preserve"> Grammar &amp; nouns</w:t></w:r></w:p><w:p><w:r><w:t>السؤال الأول</w:t></w:r></w:p><w:p></w:p></w:body>';
  assert.equal(officeXmlText(docx, 'w'), 'Unit 1: Grammar & nouns\nالسؤال الأول');
  const pptx = '<p:sp><a:p><a:r><a:t>Slide title</a:t></a:r></a:p><a:p><a:r><a:t>نقطة</a:t></a:r><a:br/><a:r><a:t>ثانية</a:t></a:r></a:p></p:sp>';
  assert.equal(officeXmlText(pptx, 'a'), 'Slide title\nنقطة\nثانية');
});

test('garbled or empty PDF text is sent to AI reading', () => {
  assert.equal(looksReadable('الدرس الأول: الأعداد الطبيعية وخصائصها، والجمع والطرح في مجموعة الأعداد الطبيعية مع أمثلة محلولة.'), true);
  assert.equal(looksReadable(''), false);
  assert.equal(looksReadable('ﺍﻟﺪﺭﺱ ﺍﻷﻭﻝ ﺍﻷﻋﺪﺍﺩ ﺍﻟﻄﺒﻴﻌﻴﺔ ﻭﺧﺼﺎﺋﺼﻬﺎ ﻭﺍﻟﺠﻤﻊ ﻭﺍﻟﻄﺮﺡ ﻓﻲ ﻣﺠﻤﻮﻋﺔ ﺍﻷﻋﺪﺍﺩ ﺍﻟﻄﺒﻴﻌﻴﺔ ﻣﻊ ﺃﻣﺜﻠﺔ'), false);
  assert.equal(looksReadable('\u0001\u0002\u0003'.repeat(40)), false);
});

test('a long book is split into parts at page markers, nothing lost', async () => {
  const { splitParts } = await import('../../src/lib/sourceText.ts');
  const pages = Array.from({ length: 50 }, (_, i) => `[صفحة ${i + 1}]\n${'نص '.repeat(1000)}`);
  const text = pages.join('\n\n');
  const parts = splitParts(text, 20000);
  assert.ok(parts.length >= 8);
  assert.ok(parts.every((p) => p.length <= 20000));
  assert.ok(parts.every((p) => p.startsWith('[صفحة')));
  assert.equal(parts.join('\n\n').replace(/\s+/g, ''), text.replace(/\s+/g, ''));
  assert.deepEqual(splitParts('قصير', 100), ['قصير']);
  // One huge line with no breaks is still cut.
  assert.ok(splitParts('a'.repeat(250), 100).every((p) => p.length <= 100));
});

test('from a whole book, the pages about the chosen lessons are sent', async () => {
  const { pickSourceExcerpts } = await import('../../supabase/functions/_shared/aiTools/tools.ts');
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `[صفحة ${i + 1}]\n${'كلام عام عن اللغة والقراءة '.repeat(60)}`);
  const pages = filler(80);
  pages[57] = `[صفحة 58]\nThe Present Perfect tense: have + past participle. ${'Present Perfect examples. '.repeat(40)}`;
  const book = source('book', [], pages.join('\n\n'));
  const note = source('note', [], 'ملاحظة قصيرة من المدرّس');
  const l: LessonContext = { ...lesson(1), title: 'Present Perfect', terms: ['participle'] };
  const out = pickSourceExcerpts([book, note], [l], 6000);
  const total = out.reduce((n, s) => n + s.content.length, 0);
  assert.ok(total <= 6000);
  assert.equal(out.find((s) => s.id === 'note')?.content, 'ملاحظة قصيرة من المدرّس');
  assert.match(out.find((s) => s.id === 'book')!.content, /\[صفحة 58\]/);
  // Small enough: sent whole.
  assert.deepEqual(pickSourceExcerpts([note], [l]).map((s) => s.content), ['ملاحظة قصيرة من المدرّس']);
});

test('a book read on the server is put back together in page order', async () => {
  const { assembleChunks } = await import('../../supabase/functions/_shared/sourceParts.ts');
  const chunks = [
    { files: ['a'], from: 1, pages: 6 },
    { files: ['b'], from: 7, pages: 6 },
    { files: ['c'], from: 13, pages: 2 },
  ];
  const r = assembleChunks(chunks, { '2': 'آخر', '0': 'أول', '1': '' });
  assert.equal(r.text, '[صفحة 1–6]\nأول\n\n[صفحة 13–14]\nآخر');
  assert.equal(r.unread, 1);
  assert.equal(assembleChunks([chunks[0]], { '0': 'وحدها' }).text, 'وحدها');
});
