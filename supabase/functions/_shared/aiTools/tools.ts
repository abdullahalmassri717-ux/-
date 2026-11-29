// The teacher's AI tools. Plain TypeScript (no Deno APIs), so the same code can
// be tested anywhere. Every tool gets only the data it needs: lesson content
// and outcomes, never student names or phone numbers.
import { z } from 'zod';
import type { ChatTurn, ContentPart, ToolModel, ToolModelConfig, Usage } from './model.ts';
import { applyNumerals, numeralsInstruction, type Numerals } from '../numerals.ts';
import { fitToTotal } from './scores.ts';
import { fullAnswerCriterion, languageInstruction, type SubjectLanguage } from '../subjectLanguage.ts';

export interface LessonContext {
  id: string;
  title: string;
  unit: string;
  content: string;
  outcomes: string[];
  terms: string[];
  symbols: string[];
}

/** Material a teacher added for the AI (summary, worksheet, notes, past exam), already as plain text. */
export interface TeacherSourceContext {
  id: string;
  title: string;
  kind: string;
  /** Lessons the teacher linked it to; empty = the whole subject. */
  lessonIds: string[];
  content: string;
}

const SOURCE_KIND: Record<string, string> = {
  summary: 'ملخص',
  worksheet: 'ورقة عمل',
  notes: 'ملاحظات تدريس',
  exam: 'امتحان سابق',
  other: 'مرجع',
};

function renderSources(sources: TeacherSourceContext[]): string {
  return sources
    .map((s) => `<teacher_source kind="${SOURCE_KIND[s.kind] ?? 'مرجع'}">\nالعنوان: ${s.title}\n${s.content}\n</teacher_source>`)
    .join('\n\n');
}

/** The teacher's sources that belong with these lessons (linked to one of them, or to the whole subject). */
export function sourcesFor(sources: TeacherSourceContext[] | undefined, lessons: LessonContext[]): TeacherSourceContext[] {
  if (!sources?.length) return [];
  const ids = new Set(lessons.map((l) => l.id));
  return sources.filter((s) => !s.lessonIds.length || s.lessonIds.some((id) => ids.has(id)));
}

export const SOURCES_RULE = `مصادر المدرّس (داخل وسوم teacher_source) هي ما شرحه ويعتمد عليه هذا المدرّس لهذه الدروس:
- استفد منها في المحتوى والأمثلة والمصطلحات ومستوى الصعوبة، وقلّد أسلوب أسئلتها وصياغتها إن كانت أوراق عمل أو امتحانات سابقة.
- لا تنسخ أسئلتها حرفياً: اكتب أسئلة جديدة على نمطها.
- يبقى كل سؤال مرتبطاً بناتج تعلّم من الدروس المعطاة.`;

export type QuestionType = 'multiple_choice' | 'short_answer' | 'problem_solving' | 'essay';

export interface DraftQuestion {
  lessonId: string | null;
  outcome: string;
  text: string;
  type: QuestionType;
  maxScore: number;
  modelAnswer: string;
  criteria: { description: string; points: number }[];
  /** Lines of handwriting (8 mm each) the student needs on the printed sheet. */
  answerLines: number;
}

export interface ToolResult<T> {
  data: T;
  usage: Usage[];
}

const QUESTION_TYPES = ['multiple_choice', 'short_answer', 'problem_solving', 'essay'] as const;

function renderLessons(lessons: LessonContext[]): string {
  return lessons
    .map((l) =>
      [
        `<lesson id="${l.id}">`,
        `العنوان: ${l.title}${l.unit ? ` (الوحدة: ${l.unit})` : ''}`,
        l.outcomes.length ? `نواتج التعلّم:\n${l.outcomes.map((o) => `- ${o}`).join('\n')}` : 'نواتج التعلّم: غير مدخلة',
        l.terms.length ? `المصطلحات: ${l.terms.join('، ')}` : '',
        l.symbols.length ? `الرموز: ${l.symbols.join('، ')}` : '',
        l.content ? `محتوى الدرس:\n${l.content}` : '',
        '</lesson>',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

const QuestionSchema = z.object({
  lesson_id: z.string(),
  outcome: z.string(),
  text: z.string(),
  type: z.enum(QUESTION_TYPES),
  max_score: z.number(),
  model_answer: z.string(),
  criteria: z.array(z.object({ description: z.string(), points: z.number() })),
  answer_lines: z.number(),
});

const GenerateSchema = z.object({ questions: z.array(QuestionSchema) });

const CheckSchema = z.object({
  results: z.array(
    z.object({
      index: z.number().int(),
      inside_lessons: z.boolean(),
      lesson_id: z.string(),
      outcome: z.string(),
      reason: z.string(),
    }),
  ),
});

/** Shared rule: how many handwritten lines the printed answer sheet leaves for each question. */
export const ANSWER_LINES_RULE = `- answer_lines: عدد الأسطر التي يحتاجها طالب يكتب بخط يده على ورقة الإجابة المطبوعة (عرض السطر نحو 18 سم، وارتفاعه 8 ملم، ويتسع لنحو 8 إلى 10 كلمات بخط اليد).
  قدّره من نموذج الإجابة: أسطر الإجابة الكاملة بخط طالب مع هامش بسيط، وللمسائل أضف أسطراً لكتابة الخطوات والتعويض.
  الاختيار من متعدد يكفيه سطر واحد لكتابة رمز الإجابة. لا تقل عن 1 ولا تزد عن 30.`;

const GENERATE_SYSTEM = `أنت مساعد مدرّس خبير في كتابة أسئلة الامتحانات للمدارس، حسب المنهج المعطى.
اكتب الأسئلة باللغة المحددة في الطلب (لغة كتاب المادة)، وبنفس مصطلحات ورموز وقوانين الدروس المعطاة كما وردت فيها.
القواعد:
- كل سؤال يقيس ناتج تعلّم واحداً على الأقل من الدروس المعطاة فقط. لا تستخدم أي معلومة خارجها.
- lesson_id يجب أن يكون أحد معرّفات الدروس المعطاة حرفياً، وoutcome نص ناتج التعلّم الذي يقيسه السؤال.
- اكتب نموذج إجابة كاملاً وواضحاً، ومعايير تصحيح قابلة للقياس على ورقة الطالب، ومجموع نقاط المعايير يساوي max_score.
- السؤال يُحلّ على الورق: لا رسومات تفاعلية ولا روابط.
- نوّع الأسئلة بين الدروس المختارة قدر الإمكان.
${ANSWER_LINES_RULE}`;

const CHECK_SYSTEM = `أنت مراجع مناهج دقيق. تتأكد أن كل سؤال امتحان يقيس ناتج تعلّم من الدروس المعطاة فقط.
اعتبر السؤال خارج الدروس إذا احتاج الطالب لمعرفة أو مهارة لم ترد في محتوى الدروس أو نواتجها.
أرجع نتيجة لكل سؤال برقمه (index يبدأ من 0)، مع lesson_id الأقرب ونص الناتج الذي يقيسه وسبب مختصر بالعربية.`;

/** Spreads rounding so criteria always add up to the question's score. */
function normalizeQuestion(q: z.infer<typeof QuestionSchema>, lessonIds: Set<string>, language: SubjectLanguage = 'ar'): DraftQuestion | null {
  const lines = Number.isFinite(q.answer_lines) ? Math.round(q.answer_lines) : 0;
  const text = q.text.trim();
  if (!text) return null;
  const maxScore = Math.min(Math.max(Math.round(q.max_score * 2) / 2, 1), 100);
  let criteria = q.criteria.filter((c) => c.description.trim() && c.points > 0);
  if (!criteria.length) criteria = [{ description: fullAnswerCriterion(language), points: maxScore }];
  const total = criteria.reduce((s, c) => s + c.points, 0);
  const scaled = criteria.map((c) => ({ description: c.description.trim(), points: Math.round(((c.points / total) * maxScore) * 2) / 2 }));
  const diff = maxScore - scaled.reduce((s, c) => s + c.points, 0);
  scaled[scaled.length - 1].points = Math.max(0.5, scaled[scaled.length - 1].points + diff);
  return {
    lessonId: lessonIds.has(q.lesson_id) ? q.lesson_id : null,
    outcome: q.outcome.trim(),
    text,
    type: q.type,
    maxScore: scaled.reduce((s, c) => s + c.points, 0),
    modelAnswer: q.model_answer.trim(),
    criteria: scaled,
    answerLines: Math.min(Math.max(lines, q.type === 'multiple_choice' ? 1 : 2), 30),
  };
}

/** Digits in the subject's style, whatever the model wrote. */
function questionInNumerals(q: DraftQuestion, n: Numerals): DraftQuestion {
  return {
    ...q,
    text: applyNumerals(q.text, n),
    modelAnswer: applyNumerals(q.modelAnswer, n),
    criteria: q.criteria.map((c) => ({ ...c, description: applyNumerals(c.description, n) })),
  };
}

export interface GenerateOptions {
  lessons: LessonContext[];
  count: number;
  difficulty: 'easy' | 'medium' | 'hard';
  purpose: 'exam' | 'remedial';
  subjectName: string;
  gradeName: string;
  /** How the subject's textbook writes numbers and symbols. */
  numerals: Numerals;
  /** The language the subject is taught in (subjects.language), e.g. 'ar', 'en'. */
  language: SubjectLanguage;
  /** Extra instructions typed by the teacher (style, question types…). */
  note?: string;
  /** Questions to avoid repeating (e.g. already in the exam). */
  avoid?: string[];
  /** The marks these questions must add up to, chosen by the teacher before generating. */
  totalScore?: number;
  /** The teacher's own material for these lessons («تدريب الذكاء على مصادري»). */
  sources?: TeacherSourceContext[];
}

/**
 * Writes questions from the given lessons, then a second model checks that
 * each one measures an outcome of those lessons. Questions that fail the check
 * are returned separately so the teacher can see why they were dropped.
 */
/** At most this many questions per AI call: big sets are split and written in parallel. */
export const GENERATE_BATCH = 5;

/**
 * Splits a request for `count` questions into batches of at most GENERATE_BATCH,
 * spreading the lessons over the batches so they cover different lessons.
 */
export function planBatches(count: number, lessons: LessonContext[]): { count: number; lessons: LessonContext[] }[] {
  const n = Math.ceil(count / GENERATE_BATCH);
  const base = Math.floor(count / n);
  const extra = count % n;
  const counts = Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
  if (n === 1 || lessons.length < 2) return counts.map((c) => ({ count: c, lessons }));
  // Each batch gets a share of the lessons (in order), proportional to its questions.
  // With fewer lessons than batches, lessons are shared round-robin.
  if (lessons.length < n) return counts.map((c, i) => ({ count: c, lessons: [lessons[i % lessons.length]] }));
  const out: { count: number; lessons: LessonContext[] }[] = [];
  let from = 0;
  counts.forEach((c, i) => {
    const to = i === n - 1 ? lessons.length : Math.max(from + 1, Math.round((lessons.length * counts.slice(0, i + 1).reduce((s, x) => s + x, 0)) / count));
    out.push({ count: c, lessons: lessons.slice(from, to) });
    from = to;
  });
  return out;
}

export async function generateQuestions(
  model: ToolModel,
  config: ToolModelConfig,
  o: GenerateOptions,
): Promise<ToolResult<{ questions: DraftQuestion[]; rejected: { text: string; reason: string }[] }>> {
  const count = Math.min(Math.max(Math.round(o.count), 1), 25);
  const lessonIds = new Set(o.lessons.map((l) => l.id));
  const level = { easy: 'سهلة', medium: 'متوسطة', hard: 'صعبة (تحتاج تفكيراً أعلى)' }[o.difficulty];
  const purpose =
    o.purpose === 'remedial'
      ? 'هذه تمارين علاجية لطالب ضعيف في هذه الدروس: ابدأ بالأسهل وتدرّج، واجعل نموذج الإجابة يشرح الخطوات بوضوح ليتعلم منه الطالب.'
      : 'هذه أسئلة امتحان ورقي يصحّحه الذكاء الاصطناعي ثم المدرّس.';
  const promptFor = (n: number, lessons: LessonContext[], share?: number) =>
    [
      `المادة: ${o.subjectName} — الصف: ${o.gradeName}`,
      `الدروس المسموح بها:\n${renderLessons(lessons)}`,
      sourcesFor(o.sources, lessons).length ? `${SOURCES_RULE}\n\n${renderSources(sourcesFor(o.sources, lessons))}` : '',
      `المطلوب: ${n} أسئلة ${level}. ${purpose}`,
      languageInstruction(o.language),
      numeralsInstruction(o.numerals, o.language),
      share
        ? `علامة الأسئلة كلها معاً: ${share} درجة بالضبط. وزّعها على الأسئلة حسب صعوبة كل سؤال وطول حله (الأسئلة القصيرة درجات أقل، والمسائل والأسئلة المقالية درجات أكثر)، واستخدم أعداداً صحيحة أو أنصاف درجات فقط. ثم اكتب معايير تصحيح كل سؤال بحيث يساوي مجموع نقاطها درجة السؤال، وكل معيار جزء واضح من الحل يستحق نقاطه.`
        : '',
      lessons.length > 3 ? 'وزّع الأسئلة على كل الدروس والوحدات المذكورة بشكل متوازن، ولا تركّز على درس واحد.' : '',
      'اجعل نموذج الإجابة ومعايير التصحيح مختصرة وواضحة.',
      o.note?.trim() ? `ملاحظات المدرّس: ${o.note.trim()}` : '',
      o.avoid?.length ? `لا تكرر هذه الأسئلة:\n${o.avoid.slice(0, 30).map((t) => `- ${t}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

  // One batch: cheap model first; if fewer than half of its questions pass the
  // curriculum check, the stronger model writes that batch again.
  const runBatch = async (n: number, lessons: LessonContext[]) => {
    const share = o.totalScore ? Math.round(((o.totalScore * n) / count) * 2) / 2 : undefined;
    const prompt = promptFor(n, lessons, share);
    const sources = sourcesFor(o.sources, lessons);
    const first = await writeAndCheck(model, config, config.mainModel, prompt, lessons, lessonIds, o.numerals, o.language, sources);
    const strong = config.strongModel;
    if (first.data.questions.length * 2 >= n || !strong || strong === config.mainModel) return first;
    const second = await writeAndCheck(model, config, strong, prompt, lessons, lessonIds, o.numerals, o.language, sources);
    const usage = [...first.usage, ...second.usage];
    return second.data.questions.length >= first.data.questions.length ? { ...second, usage } : { ...first, usage };
  };

  // Big sets run as parallel batches, so a 25-question exam takes about as long as a 5-question one.
  const settled = await Promise.allSettled(planBatches(count, o.lessons).map((b) => runBatch(b.count, b.lessons)));
  const ok = settled.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof runBatch>>> => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw (settled[0] as PromiseRejectedResult).reason;
  const seen = new Set<string>();
  const questions = ok.flatMap((r) => r.data.questions).filter((q) => (seen.has(q.text) ? false : (seen.add(q.text), true)));
  const merged = {
    data: { questions, rejected: ok.flatMap((r) => r.data.rejected) },
    usage: ok.flatMap((r) => r.usage),
  };
  // The checker may drop some questions: the ones left still add up to the teacher's total.
  return o.totalScore ? { ...merged, data: { ...merged.data, questions: fitToTotal(merged.data.questions, o.totalScore) } } : merged;
}

async function writeAndCheck(
  model: ToolModel,
  config: ToolModelConfig,
  writer: string,
  prompt: string,
  lessons: LessonContext[],
  lessonIds: Set<string>,
  numerals: Numerals,
  language: SubjectLanguage,
  sources: TeacherSourceContext[] = [],
): Promise<ToolResult<{ questions: DraftQuestion[]; rejected: { text: string; reason: string }[] }>> {
  const o = { lessons };
  const gen = await model.json({
    model: writer,
    effort: 'medium',
    system: `${GENERATE_SYSTEM}\n${languageInstruction(language)}`,
    content: [{ type: 'text', text: prompt }],
    schema: GenerateSchema,
  });
  const drafts = gen.data.questions
    .map((q) => normalizeQuestion(q, lessonIds, language))
    .filter((q): q is DraftQuestion => !!q)
    .map((q) => questionInNumerals(q, numerals));
  if (!drafts.length) return { data: { questions: [], rejected: [] }, usage: [gen.usage] };

  const check = await model.json({
    model: config.checkModel,
    effort: 'low',
    system: CHECK_SYSTEM,
    content: [
      {
        type: 'text',
        text: `الدروس:\n${renderLessons(o.lessons)}${
          sources.length
            ? `\n\nمواد شرحها المدرّس لهذه الدروس (تُعدّ من محتوى الدروس، فالسؤال المبني عليها داخل الدروس ما دام يقيس ناتج تعلّم منها):\n${renderSources(sources)}`
            : ''
        }\n\nالأسئلة:\n${drafts.map((q, i) => `[${i}] ${q.text}`).join('\n')}`,
      },
    ],
    schema: CheckSchema,
  });

  const questions: DraftQuestion[] = [];
  const rejected: { text: string; reason: string }[] = [];
  drafts.forEach((q, i) => {
    const r = check.data.results.find((x) => x.index === i);
    // A question the checker skipped is not trusted.
    if (!r || !r.inside_lessons) {
      rejected.push({ text: q.text, reason: r?.reason || 'لم يُتحقق منه' });
      return;
    }
    questions.push({
      ...q,
      lessonId: q.lessonId ?? (lessonIds.has(r.lesson_id) ? r.lesson_id : null),
      outcome: q.outcome || r.outcome,
    });
  });
  return { data: { questions, rejected }, usage: [gen.usage, check.usage] };
}

const ExtractSchema = z.object({
  readable: z.boolean(),
  questions: z.array(
    z.object({
      number: z.number().int(),
      text: z.string(),
      type: z.enum(QUESTION_TYPES),
      max_score: z.number(),
      model_answer: z.string(),
      criteria: z.array(z.object({ description: z.string(), points: z.number() })),
      lesson_id: z.string(),
      outcome: z.string(),
      answer_lines: z.number(),
    }),
  ),
});

/** Reads a photographed old exam and turns it into editable questions. */
export async function extractExam(
  model: ToolModel,
  config: ToolModelConfig,
  o: { pages: Extract<ContentPart, { type: 'image' }>[]; lessons: LessonContext[]; numerals: Numerals; language: SubjectLanguage },
): Promise<ToolResult<{ questions: DraftQuestion[]; readable: boolean }>> {
  const lessonIds = new Set(o.lessons.map((l) => l.id));
  const list = o.lessons.map((l) => `- ${l.id}: ${l.title}${l.outcomes.length ? ` (${l.outcomes.slice(0, 4).join('؛ ')})` : ''}`).join('\n');
  const ask = (m: string) => model.json({
    model: m,
    effort: 'medium',
    system: `أنت تقرأ صور ورقة امتحان مطبوعة أو مكتوبة بخط اليد وتحوّلها لأسئلة منفصلة.
انسخ نص كل سؤال كما هو وبلغته الأصلية دون ترجمة (صحّح الأخطاء الإملائية الواضحة فقط)، واقترح درجة ونموذج إجابة ومعايير تصحيح مجموعها يساوي الدرجة، بلغة المادة.
إذا ذُكرت الدرجة على الورقة فاستخدمها.
اختر lesson_id من قائمة الدروس إن كان السؤال يناسب أحدها، وإلا اكتب "none".
إذا كانت الصور غير مقروءة اجعل readable = false.
${ANSWER_LINES_RULE}
${languageInstruction(o.language)}
${numeralsInstruction(o.numerals, o.language)}`,
    content: [
      ...o.pages,
      { type: 'text', text: `دروس المادة:\n${list || 'لا توجد دروس مدخلة.'}\n\nاستخرج كل أسئلة هذه الورقة بالترتيب.` },
    ],
    schema: ExtractSchema,
  });
  let res = await ask(config.mainModel);
  const usage = [res.usage];
  // A photo the cheap model could not read gets one more look from the stronger model.
  if ((!res.data.readable || !res.data.questions.length) && config.strongModel && config.strongModel !== config.mainModel) {
    res = await ask(config.strongModel);
    usage.push(res.usage);
  }
  const questions = res.data.questions
    .sort((a, b) => a.number - b.number)
    .map((q) => normalizeQuestion({ ...q }, lessonIds, o.language))
    .filter((q): q is DraftQuestion => !!q)
    .map((q) => questionInNumerals(q, o.numerals));
  return { data: { questions, readable: res.data.readable }, usage };
}

const PlanSchema = z.object({
  days: z.array(z.object({ day: z.number().int(), lesson_id: z.string(), task: z.string(), minutes: z.number().int() })),
  flashcards: z.array(z.object({ lesson_id: z.string(), front: z.string(), back: z.string() })),
  tip: z.string(),
});

export interface StudyPlan {
  days: { day: number; lessonId: string | null; task: string; minutes: number }[];
  flashcards: { lessonId: string | null; front: string; back: string }[];
  tip: string;
}

/** A day-by-day revision plan focused on the student's weakest lessons. */
export async function studyPlan(
  model: ToolModel,
  config: ToolModelConfig,
  o: { lessons: (LessonContext & { mastery: number | null })[]; days: number; subjectName: string; gradeName: string; numerals: Numerals; language: SubjectLanguage },
): Promise<ToolResult<StudyPlan>> {
  const days = Math.min(Math.max(Math.round(o.days), 1), 30);
  const ids = new Set(o.lessons.map((l) => l.id));
  const res = await model.json({
    model: config.mainModel,
    effort: 'low',
    system: `أنت مرشد دراسي. اكتب خطة مذاكرة قصيرة وواقعية لطالب مدرسة، بالعربية البسيطة وموجّهة للطالب مباشرة.
ركّز على الدروس الأضعف أولاً (نسبة الإتقان الأقل)، ولا تتجاوز ساعة في اليوم، واجعل آخر يوم مراجعة شاملة.
بطاقات المراجعة: سؤال قصير في الوجه وجوابه في الخلف، من نواتج ومصطلحات الدروس فقط${o.language === 'ar' ? '' : '، وتُكتب البطاقات بلغة كتاب المادة لا بالعربية (المهام والنصيحة تبقى بالعربية البسيطة)'}.
${numeralsInstruction(o.numerals, o.language)}`,
    content: [
      {
        type: 'text',
        text: `المادة: ${o.subjectName} — ${o.gradeName}\nعدد الأيام حتى الامتحان: ${days}\n\n${o.lessons
          .map((l) => `الإتقان: ${l.mastery === null ? 'غير معروف' : `${Math.round(l.mastery)}%`}\n${renderLessons([l])}`)
          .join('\n\n')}\n\nاكتب خطة من ${days} أيام (day من 1) و6 إلى 10 بطاقات ونصيحة واحدة.`,
      },
    ],
    schema: PlanSchema,
  });
  return {
    data: {
      days: res.data.days
        .filter((d) => d.day >= 1 && d.day <= days)
        .map((d) => ({ day: d.day, lessonId: ids.has(d.lesson_id) ? d.lesson_id : null, task: applyNumerals(d.task, o.numerals), minutes: Math.min(Math.max(d.minutes, 5), 120) })),
      flashcards: res.data.flashcards.map((f) => ({
        lessonId: ids.has(f.lesson_id) ? f.lesson_id : null,
        front: applyNumerals(f.front, o.numerals),
        back: applyNumerals(f.back, o.numerals),
      })),
      tip: applyNumerals(res.data.tip, o.numerals),
    },
    usage: [res.usage],
  };
}

const ReplySchema = z.object({ reply: z.string(), needs_teacher: z.boolean() });

/**
 * Drafts a reply to a parent's WhatsApp message. Only the facts the teacher
 * allowed are given to the model. The teacher always reviews before sending.
 */
export async function parentReply(
  model: ToolModel,
  config: ToolModelConfig,
  o: { message: string; teacherName: string; studentFirstName: string; facts: string[] },
): Promise<ToolResult<{ reply: string; needsTeacher: boolean }>> {
  const res = await model.json({
    model: config.mainModel,
    effort: 'low',
    system: `أنت تكتب مسودة رد مهذبة وقصيرة من المدرّس إلى ولي أمر طالب، بالعربية البسيطة، بأسلوب واتساب.
استخدم فقط المعلومات المعطاة. لا تخترع درجات أو مواعيد. لا تذكر أي طالب آخر.
إذا سأل ولي الأمر عن شيء غير موجود في المعلومات أو يحتاج قراراً من المدرّس (شكوى، رسوم، استثناء)، اكتب رداً لطيفاً يعد بالمتابعة واجعل needs_teacher = true.`,
    content: [
      {
        type: 'text',
        text: `المدرّس: ${o.teacherName}\nالطالب: ${o.studentFirstName}\nالمعلومات المسموح بمشاركتها:\n${
          o.facts.length ? o.facts.map((f) => `- ${f}`).join('\n') : '- لا شيء'
        }\n\nرسالة ولي الأمر:\n${o.message}`,
      },
    ],
    schema: ReplySchema,
  });
  return { data: { reply: res.data.reply.trim(), needsTeacher: res.data.needs_teacher }, usage: [res.usage] };
}

const ASSISTANT_SYSTEM = `أنت «مساعد دقة»، مساعد ذكي داخل منصة دقة لتصحيح الامتحانات الورقية بالذكاء الاصطناعي.
تساعد المدرّس في: صياغة أسئلة ومعايير تصحيح، أفكار لشرح الدروس، رسائل لأولياء الأمور، وطريقة استخدام المنصة.
عن المنصة: المدرّس ينشئ مجموعات وطلاباً، يحدد الدروس المشروحة في «وين وصلنا»، ينشئ امتحاناً بأسئلة ومعايير، يصوّر الأوراق أو يرسل للطلاب رابط تسليم، الذكاء الاصطناعي يقترح الدرجات والمدرّس يراجع ويعتمد، ثم تُرسل التقارير على واتساب.
أجب بالعربية البسيطة وباختصار. لا تطلب ولا تخزّن بيانات شخصية عن الطلاب.`;

export async function assistantChat(
  model: ToolModel,
  config: ToolModelConfig,
  o: { turns: ChatTurn[] },
): Promise<ToolResult<{ reply: string }>> {
  const turns = o.turns
    .filter((t) => t.text.trim())
    .slice(-12)
    .map((t) => ({ role: t.role, text: t.text.slice(0, 4000) }));
  while (turns.length && turns[0].role !== 'user') turns.shift();
  if (!turns.length) return { data: { reply: '' }, usage: [] };
  const res = await model.chat({ model: config.mainModel, effort: 'low', system: ASSISTANT_SYSTEM, turns });
  return { data: { reply: res.text }, usage: [res.usage] };
}

const RubricSchema = z.object({
  model_answer: z.string(),
  criteria: z.array(z.object({ description: z.string(), points: z.number() })),
  answer_lines: z.number(),
});

/** Suggests a model answer and marking criteria for a question the teacher wrote. */
export async function suggestRubric(
  model: ToolModel,
  config: ToolModelConfig,
  o: { text: string; maxScore: number; lesson: LessonContext | null; subjectName: string; gradeName: string; numerals: Numerals; language: SubjectLanguage },
): Promise<ToolResult<{ modelAnswer: string; criteria: { description: string; points: number }[]; answerLines: number }>> {
  const res = await model.json({
    model: config.mainModel,
    effort: 'low',
    system: `أنت مدرّس خبير. اكتب نموذج إجابة كاملاً ومعايير تصحيح واضحة لسؤال امتحان ورقي.
كل معيار شيء يمكن رؤيته على ورقة الطالب (خطوة، قانون، ناتج). من 2 إلى 5 معايير، ومجموع نقاطها يساوي درجة السؤال بالضبط.
استخدم مصطلحات الدرس إن وُجد.
${ANSWER_LINES_RULE}
${languageInstruction(o.language)}
${numeralsInstruction(o.numerals, o.language)}`,
    content: [
      {
        type: 'text',
        text: `المادة: ${o.subjectName} — ${o.gradeName}\n${o.lesson ? renderLessons([o.lesson]) : ''}\n\nالسؤال (${o.maxScore} درجات):\n${o.text}`,
      },
    ],
    schema: RubricSchema,
  });
  const q = normalizeQuestion(
    { lesson_id: '', outcome: '', text: o.text, type: 'problem_solving', max_score: o.maxScore, model_answer: res.data.model_answer, criteria: res.data.criteria, answer_lines: res.data.answer_lines },
    new Set(),
    o.language,
  );
  const styled = q ? questionInNumerals(q, o.numerals) : null;
  return { data: { modelAnswer: styled?.modelAnswer ?? '', criteria: styled?.criteria ?? [], answerLines: styled?.answerLines ?? 0 }, usage: [res.usage] };
}

const ROLES = ['name', 'parentPhone', 'studentPhone', 'grade', 'section', 'class', 'ignore'] as const;
const ColumnMapSchema = z.object({
  header_row: z.number().int(),
  roles: z.array(z.enum(ROLES)),
});

/**
 * Says what each column of a teacher's student list holds. The browser hides
 * names ("•" per word) and phone numbers ("059#######") before sending, so the
 * model sees only headers, grades, sections and the shape of each cell.
 * Uses the cheap fast model: a few hundred tokens, a fraction of a cent.
 */
export async function mapStudentColumns(
  model: ToolModel,
  config: ToolModelConfig,
  o: { rows: string[][] },
): Promise<ToolResult<{ headerRow: number; roles: (typeof ROLES)[number][] }>> {
  const width = Math.max(0, ...o.rows.map((r) => r.length));
  const table = o.rows.map((r, i) => `صف ${i}: ${Array.from({ length: width }, (_, c) => `[${c}] ${r[c] ?? ''}`).join(' | ')}`).join('\n');
  const res = await model.json({
    model: config.fastModel,
    effort: 'low',
    system: `أنت تقرأ أول صفوف ملف Excel فيه قائمة طلاب مدرسة، وتحدد ماذا يحتوي كل عمود.
الأسماء مخفية: كل كلمة من الاسم مكتوبة «•». أرقام الجوال والهوية مخفية: تظهر أول 3 أرقام ثم # بعدد الأرقام الباقية.
الأدوار الممكنة لكل عمود:
- name: اسم الطالب (قد يكون الاسم موزعاً على أكثر من عمود: الاسم الأول، اسم الأب، العائلة؛ أعطها كلها name)
- parentPhone: جوال ولي الأمر (إذا كان هناك رقم جوال واحد فقط فهو لولي الأمر)
- studentPhone: جوال الطالب نفسه
- grade: الصف (رقم مثل 9 أو كلمة مثل التاسع)
- section: الشعبة (مثل 1 2 3 4 أو أ ب ج)
- class: معلومة صف أخرى، مثل المرحلة، أو عمود فيه الصف والشعبة معاً مثل 9/أ
- ignore: رقم تسلسلي (م، 1 2 3 ...)، رقم هوية، تاريخ ميلاد، ملاحظات، أو عمود فارغ
header_row: رقم الصف الذي فيه عناوين الأعمدة (0 أو 1 أو 2)، أو -1 إذا لا يوجد صف عناوين.
roles: مصفوفة بطول عدد الأعمدة (${width})، دور لكل عمود بالترتيب.`,
    content: [{ type: 'text', text: table }],
    schema: ColumnMapSchema,
  });
  const roles = Array.from({ length: width }, (_, i) => res.data.roles[i] ?? 'ignore');
  const headerRow = res.data.header_row >= 0 && res.data.header_row <= 2 ? res.data.header_row : -1;
  return { data: { headerRow, roles }, usage: [res.usage] };
}

const ReadSourceSchema = z.object({ readable: z.boolean(), text: z.string() });

/**
 * Copies the text of photographed or scanned pages (a summary, worksheet or
 * old exam) so the teacher can keep it as a source for the AI. Only text: no
 * questions are made here.
 */
export async function readSource(
  model: ToolModel,
  config: ToolModelConfig,
  o: { pages: Extract<ContentPart, { type: 'image' }>[] },
): Promise<ToolResult<{ text: string; readable: boolean }>> {
  const ask = (m: string) =>
    model.json({
      model: m,
      effort: 'low',
      system: `أنت تنسخ نص صفحات تعليمية مصوّرة (ملخص، ورقة عمل، امتحان، ملاحظات مدرّس) كما هو بلغته الأصلية، دون ترجمة ولا تلخيص.
- حافظ على ترتيب الصفحات والعناوين والترقيم والأسئلة والخيارات.
- اكتب المعادلات والرموز نصاً مفهوماً (مثل x^2 أو √).
- صِف الرسم أو الجدول المهم بسطر قصير بين قوسين [ ].
- إذا كانت الصور غير مقروءة اجعل readable = false.`,
      content: [...o.pages, { type: 'text', text: 'انسخ نص هذه الصفحات بالترتيب.' }],
      schema: ReadSourceSchema,
    });
  let res = await ask(config.mainModel);
  const usage = [res.usage];
  if ((!res.data.readable || !res.data.text.trim()) && config.strongModel && config.strongModel !== config.mainModel) {
    res = await ask(config.strongModel);
    usage.push(res.usage);
  }
  return { data: { text: res.data.text.trim(), readable: res.data.readable && !!res.data.text.trim() }, usage };
}
