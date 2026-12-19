// The teacher's AI tools. Plain TypeScript (no Deno APIs), so the same code can
// be tested anywhere. Every tool gets only the data it needs: lesson content
// and outcomes, never student names or phone numbers.
import { z } from 'zod';
import type { ChatTurn, ContentPart, ToolModel, ToolModelConfig, Usage } from './model.ts';
import { applyNumerals, numeralsInstruction, type Numerals } from '../numerals.ts';
import { fitCriteria, fitToTotal } from './scores.ts';
import { fullAnswerCriterion, languageInstruction, type SubjectLanguage } from '../subjectLanguage.ts';
import { KIND_GUIDE, SECTION_KINDS, isSectionKind, kindOrder, sectionText, type SectionKind } from '../examSections.ts';
import { assistantSystemPrompt, type GuideArea } from '../platformGuide.ts';
import { MAX_GAME_QUESTIONS, normalizeGameContent, type GameContent } from '../gameContent.ts';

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

/** Characters of the teacher's sources sent with one generation (all sources together). */
export const SOURCES_BUDGET = 24000;
/** A source this short is always sent whole (a summary, notes, a worksheet). */
const SMALL_SOURCE = 3000;
const PIECE = 1500;

const STOP_WORDS = new Set(
  'في من على إلى الى عن أن ان التي الذي الذين هذه هذا ذلك تلك مع أو او ثم كل بين عند حتى قد لا ما هو هي هم كان كانت يكون بعد قبل لكل خلال the and of to in on for with a an is are be by from as at or this that these those its into'.split(' '),
);

/** Words for matching: no diacritics, one form of alef/yaa/taa marbuta, no «ال», lower case. */
export function matchWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .split(/[^a-z0-9\u0621-\u064A]+/)
    .map((w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w))
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

/** Cuts a long text into pieces of about PIECE characters, at paragraph or line ends. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const para of text.split(/\n(?=\s*\n)|\n(?=\[صفح)/)) {
    if (cur && cur.length + para.length > PIECE) {
      out.push(cur);
      cur = '';
    }
    if (para.length > PIECE * 2) {
      for (let i = 0; i < para.length; i += PIECE) out.push(para.slice(i, i + PIECE));
      continue;
    }
    cur += (cur ? '\n' : '') + para;
  }
  if (cur.trim()) out.push(cur);
  return out.filter((p) => p.trim());
}

/**
 * The teacher's sources for these lessons, trimmed to SOURCES_BUDGET characters
 * in total. Short sources go whole; from long ones (a whole book in parts) we
 * take the pages that talk about these lessons: their titles, terms and outcomes.
 */
export function pickSourceExcerpts(
  sources: TeacherSourceContext[] | undefined,
  lessons: LessonContext[],
  budget = SOURCES_BUDGET,
  note = '',
): TeacherSourceContext[] {
  const fit = sourcesFor(sources, lessons);
  const total = fit.reduce((n, s) => n + s.content.length, 0);
  if (total <= budget) return fit;

  const weights = new Map<string, number>();
  const add = (text: string, w: number) => {
    for (const word of matchWords(text)) weights.set(word, Math.max(weights.get(word) ?? 0, w));
  };
  for (const l of lessons) {
    l.outcomes.forEach((o) => add(o, 1));
    [...l.terms, ...l.symbols].forEach((t) => add(t, 2));
    add(l.title, 3);
  }
  // The parts the teacher named in the notes matter most.
  add(note, 4);

  let left = budget;
  const chosen = new Map<string, Set<number>>();
  const all: { src: number; i: number; text: string; score: number }[] = [];
  const parts = fit.map((s) => pieces(s.content));
  fit.forEach((s, si) => {
    if (s.content.length <= SMALL_SOURCE && left >= s.content.length) {
      chosen.set(s.id, new Set(parts[si].map((_, i) => i)));
      left -= s.content.length;
      return;
    }
    parts[si].forEach((text, i) => {
      const seen = new Set<string>();
      let score = 0;
      for (const w of matchWords(text)) {
        const wt = weights.get(w);
        if (wt && !seen.has(w)) {
          seen.add(w);
          score += wt;
        }
      }
      // Linked to these lessons by the teacher: every page of it is about them.
      if (s.lessonIds.length) score += 1;
      all.push({ src: si, i, text, score });
    });
  });
  // Best pages first; with no match at all, the start of each source (round robin).
  all.sort((a, b) => b.score - a.score || a.i - b.i || a.src - b.src);
  for (const p of all) {
    if (left < 200) break;
    if (p.text.length > left) continue;
    const id = fit[p.src].id;
    if (!chosen.has(id)) chosen.set(id, new Set());
    chosen.get(id)!.add(p.i);
    left -= p.text.length;
  }
  return fit
    .map((s, si) => {
      const picked = chosen.get(s.id);
      if (!picked?.size) return null;
      const keep = [...picked].sort((a, b) => a - b);
      const text = keep.map((i, k) => (k && keep[k - 1] !== i - 1 ? '…\n' : '') + parts[si][i]).join('\n');
      return { ...s, content: text };
    })
    .filter((s): s is TeacherSourceContext => !!s);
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
  /**
   * The main question this item belongs to on the paper: its instruction
   * (and a reading passage on the next lines). Items with the same section
   * print together as «السؤال الأول» with numbered items. '' = stands alone.
   */
  section: string;
  /** The kind of main question (for ordering the paper); not stored. */
  kind?: SectionKind;
}

export interface ToolResult<T> {
  data: T;
  usage: Usage[];
}

const QUESTION_TYPES = ['multiple_choice', 'short_answer', 'problem_solving', 'essay'] as const;

/** Characters of lesson text sent with one generation request (all lessons together). */
export const LESSONS_BUDGET = 60000;

/**
 * Gives every lesson a share of LESSONS_BUDGET (a final exam can cover many
 * lessons). A lesson longer than its share keeps its start, unless the teacher
 * named parts in the notes: then the pages that talk about those parts are kept
 * first, in book order, so the AI sees the part the teacher asked for.
 */
export function fitLessonContent(lessons: LessonContext[], note = '', budget = LESSONS_BUDGET): LessonContext[] {
  const per = Math.max(1500, Math.min(24000, Math.floor(budget / Math.max(1, lessons.length))));
  const wanted = new Set(matchWords(note));
  return lessons.map((l) => {
    if (l.content.length <= per) return l;
    const parts = pieces(l.content);
    const scored = parts.map((text, i) => {
      const seen = new Set<string>();
      for (const w of matchWords(text)) if (wanted.has(w)) seen.add(w);
      return { i, text, score: seen.size };
    });
    if (!scored.some((p) => p.score > 0)) return { ...l, content: l.content.slice(0, per) };
    const keep = new Set<number>();
    let left = per;
    for (const p of [...scored].sort((a, b) => b.score - a.score || a.i - b.i)) {
      if (p.text.length > left) continue;
      keep.add(p.i);
      left -= p.text.length;
    }
    const out: string[] = [];
    parts.forEach((text, i) => {
      if (keep.has(i)) out.push(text);
      else if (out[out.length - 1] !== '…') out.push('…');
    });
    return { ...l, content: out.join('\n') };
  });
}

/**
 * The teacher's notes, as the exam's limits: when they name parts of a lesson
 * or unit (sub-lessons, topics, pages, exercises), every question comes from
 * those parts only. Other wishes (question types, style) are followed too.
 */
export function scopeInstruction(note: string | undefined): string {
  const n = note?.trim();
  if (!n) return '';
  return [
    `ملاحظات المدرّس (التزم بها حرفياً، وهي مقدَّمة على أي قاعدة توزيع أخرى):\n«${n}»`,
    'إذا حدّد المدرّس فيها جزئيات معينة من الدرس أو الوحدة (دروساً داخل الوحدة، أو مواضيع، أو فقرات، أو صفحات، أو تمارين، أو قواعد، أو كلمات): فهذه الجزئيات وحدها هي نطاق الأسئلة. اكتب كل الأسئلة منها فقط ومن محتواها في نص الدرس، ولا تسأل عن أي جزء آخر من الدرس أو الوحدة حتى لو كان ضمن الدروس المعطاة. إن لم تجد الجزئية بالاسم نفسه فابحث عنها في نص الدرس بمعناها.',
  ].join('\n');
}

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
  section: z.enum(SECTION_KINDS),
  passage: z.string(),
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

/** The kinds of main questions, explained for the model. */
const KINDS_HELP = SECTION_KINDS.map((k) => `- ${k}: ${KIND_GUIDE[k]}`).join('\n');

const GENERATE_SYSTEM = `أنت مساعد مدرّس خبير في كتابة أسئلة الامتحانات والواجبات للمدارس، حسب المنهج المعطى.
اكتب الأسئلة باللغة المحددة في الطلب (لغة كتاب المادة)، وبنفس مصطلحات ورموز وقوانين الدروس المعطاة كما وردت فيها.
الورقة تُطبع كامتحان (أو ورقة واجب) مدرسي حقيقي: الأسئلة مقسّمة إلى أسئلة رئيسية (السؤال الأول، الثاني…) لكل منها تعليمات ثابتة (مثل «اختر رمز الإجابة الصحيحة فيما يأتي»، «علّل ما يأتي»)، وتحتها بنود مرقّمة. أنت تكتب البنود فقط، والمنصة تكتب التعليمات والترقيم:
- section نوع السؤال الرئيسي الذي يتبع له البند، من هذه الأنواع:
${KINDS_HELP}
- text نص البند وحده بصياغة أسئلة الكتاب المدرسي وتمارينه ونهايات وحداته: لا تكتب فيه رقماً ولا «السؤال الأول» ولا تعليمات القسم ولا اسم الدرس ولا الدرجة.
- passage فارغ إلا لنوع reading.
القواعد:
- كل سؤال يقيس ناتج تعلّم واحداً على الأقل من الدروس المعطاة فقط. لا تستخدم أي معلومة خارجها.
- lesson_id يجب أن يكون أحد معرّفات الدروس المعطاة حرفياً، وoutcome نص ناتج التعلّم الذي يقيسه السؤال.
- اكتب نموذج إجابة كاملاً وواضحاً، ومعايير تصحيح قابلة للقياس على ورقة الطالب، ومجموع نقاط المعايير يساوي max_score.
- السؤال يُحلّ على الورق: لا رسومات تفاعلية ولا روابط.
- نوّع الأسئلة بين الدروس المختارة قدر الإمكان، إلا إذا حدّد المدرّس جزئيات معينة: فالأسئلة كلها منها فقط.
${ANSWER_LINES_RULE}`;

const CHECK_SYSTEM = `أنت مراجع مناهج دقيق. تتأكد أن كل سؤال امتحان يقيس ناتج تعلّم من الدروس المعطاة فقط.
اعتبر السؤال خارج الدروس إذا احتاج الطالب لمعرفة أو مهارة لم ترد في محتوى الدروس أو نواتجها.
وإذا أُعطيت «نطاق المدرّس» وفيه جزئيات معينة من الدرس أو الوحدة (دروس داخل الوحدة، مواضيع، فقرات، صفحات، تمارين، قواعد)، فالسؤال الذي يقيس جزءاً آخر غيرها خارج الدروس (inside_lessons=false) واذكر ذلك في السبب. أما ما في النطاق من طلبات عن نوع الأسئلة أو أسلوبها فليس من شأنك.
أرجع نتيجة لكل سؤال برقمه (index يبدأ من 0)، مع lesson_id الأقرب ونص الناتج الذي يقيسه وسبب مختصر بالعربية.`;

/** Spreads rounding so criteria always add up to the question's score. */
function normalizeQuestion(
  q: Omit<z.infer<typeof QuestionSchema>, 'section' | 'passage'> & { section?: string; passage?: string },
  lessonIds: Set<string>,
  language: SubjectLanguage = 'ar',
): DraftQuestion | null {
  const lines = Number.isFinite(q.answer_lines) ? Math.round(q.answer_lines) : 0;
  const text = q.text.trim();
  if (!text) return null;
  const kind = isSectionKind(q.section) ? q.section : undefined;
  // A multiple-choice section is graded as multiple choice, whatever the model said.
  const type = kind === 'multiple_choice' ? 'multiple_choice' : kind && q.type === 'multiple_choice' ? 'short_answer' : q.type;
  const maxScore = Math.min(Math.max(Math.round(q.max_score * 2) / 2, 0.5), 100);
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
    type,
    maxScore: scaled.reduce((s, c) => s + c.points, 0),
    modelAnswer: q.model_answer.trim(),
    criteria: scaled,
    answerLines: Math.min(Math.max(lines, type === 'multiple_choice' ? 1 : 2), 30),
    // Extracted papers give the instruction as printed; generated ones give a kind.
    section: kind ? sectionText(kind, language, kind === 'reading' ? q.passage : '') : (q.section ?? '').trim().slice(0, 4000),
    kind,
  };
}

/** Digits in the subject's style, whatever the model wrote. */
function questionInNumerals(q: DraftQuestion, n: Numerals): DraftQuestion {
  return {
    ...q,
    text: applyNumerals(q.text, n),
    section: applyNumerals(q.section, n),
    modelAnswer: applyNumerals(q.modelAnswer, n),
    criteria: q.criteria.map((c) => ({ ...c, description: applyNumerals(c.description, n) })),
  };
}

export type GeneratePurpose = 'exam' | 'homework' | 'remedial';

/** The line that tells the planner what kind of paper this is. */
function planPurposeLine(purpose: GeneratePurpose): string {
  if (purpose === 'remedial') return ' هذه تمارين علاجية لطالب ضعيف.';
  if (purpose === 'homework') return ' هذه ورقة واجب منزلي (تدريب على الدروس، لا امتحان): أسئلة رئيسية أقل (2 إلى 4) وبنود تطبيقية على نمط تمارين الكتاب.';
  return '';
}

export interface GenerateOptions {
  lessons: LessonContext[];
  count: number;
  difficulty: 'easy' | 'medium' | 'hard';
  /** exam: a school exam paper; homework: practice to solve at home; remedial: easy steps for weak students. */
  purpose: GeneratePurpose;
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

/** The exam's main questions: which kinds, and how many items of each. */
export type ExamPlan = { kind: SectionKind; count: number }[];

const ExamPlanSchema = z.object({ sections: z.array(z.object({ kind: z.enum(SECTION_KINDS), count: z.number() })) });

/** Kinds that are marked right/wrong: every item in such a main question gets the same mark. */
const EQUAL_MARK_KINDS = new Set<SectionKind>(['multiple_choice', 'true_false', 'fill_blank', 'matching', 'define']);

/** A safe plan when the planner is not used or fails: choices, then short answers. */
export function defaultPlan(count: number): ExamPlan {
  if (count <= 3) return [{ kind: 'short_answer', count }];
  const mc = Math.round(count * 0.4);
  const tf = count >= 8 ? Math.round(count * 0.2) : 0;
  return normalizePlan(
    [
      { kind: 'multiple_choice', count: mc },
      { kind: 'true_false', count: tf },
      { kind: 'short_answer', count: count - mc - tf },
    ],
    count,
  );
}

/** Makes a plan add up to `count` items, with at most 6 main questions, in the usual paper order. */
export function normalizePlan(raw: { kind: string; count: number }[], count: number): ExamPlan {
  const merged = new Map<SectionKind, number>();
  for (const r of raw) {
    if (!isSectionKind(r.kind)) continue;
    const n = Number.isFinite(r.count) ? Math.max(0, Math.round(r.count)) : 0;
    if (n > 0) merged.set(r.kind, (merged.get(r.kind) ?? 0) + n);
  }
  let list = [...merged.entries()].map(([kind, n]) => ({ kind, count: n }));
  // Keep the biggest main questions when there are too many for the items.
  const most = Math.min(6, count);
  if (list.length > most) list = [...list].sort((a, b) => b.count - a.count).slice(0, most);
  if (!list.length) return count <= 3 ? [{ kind: 'short_answer', count }] : defaultPlan(count);
  // Scale to exactly `count` (each kind keeps at least one item), largest remainder.
  const sum = list.reduce((s, x) => s + x.count, 0);
  const raw2 = list.map((x) => 1 + ((x.count - 1) / Math.max(1, sum - list.length)) * (count - list.length));
  const out = raw2.map((r) => Math.floor(r));
  let left = count - out.reduce((s, n) => s + n, 0);
  const byFrac = raw2.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k = (k + 1) % out.length, left--) out[byFrac[k][1]]++;
  return list
    .map((x, i) => ({ kind: x.kind, count: out[i] }))
    .filter((x) => x.count > 0)
    .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind));
}

/**
 * Hands out the plan's items to the batches: a reading passage stays in one
 * batch (its questions share the text); the other kinds are dealt round-robin
 * so every batch (and so every group of lessons) gets a share of each.
 */
export function dealPlan(plan: ExamPlan, counts: number[]): SectionKind[][] {
  const out: SectionKind[][] = counts.map(() => []);
  const room = (i: number) => counts[i] - out[i].length;
  for (const s of plan.filter((x) => x.kind === 'reading')) {
    let left = s.count;
    for (let i = 0; i < counts.length && left > 0; i++) {
      while (room(i) > 0 && left > 0) {
        out[i].push('reading');
        left--;
      }
    }
  }
  let b = 0;
  for (const s of plan.filter((x) => x.kind !== 'reading')) {
    for (let n = 0; n < s.count; n++) {
      let tries = 0;
      while (room(b) <= 0 && tries++ < counts.length) b = (b + 1) % counts.length;
      if (room(b) <= 0) break;
      out[b].push(s.kind);
      b = (b + 1) % counts.length;
    }
  }
  return out;
}

const PLAN_SYSTEM = `أنت معلم خبير في إعداد امتحانات المدارس حسب المنهج. صمّم هيكل ورقة امتحان: الأسئلة الرئيسية (السؤال الأول، الثاني…) ونوع كل منها وعدد بنوده.
القواعد:
- اجعل الهيكل كما في امتحانات المدارس لهذه المادة وهذا الصف، وعلى نمط أسئلة الكتاب المدرسي وتمارينه وأسئلة نهاية الوحدات.
- مجموع البنود يساوي العدد المطلوب بالضبط.
- عادة من 2 إلى 5 أسئلة رئيسية، ولا يقل السؤال الرئيسي عن بندين إلا إذا كان العدد صغيراً.
- اختر الأنواع التي تناسب طبيعة المادة: المواد الحسابية (رياضيات، فيزياء، كيمياء…) فيها اختيار من متعدد ومسائل تُحل بخطوات. المواد النظرية (علوم، اجتماعيات، تربية إسلامية…) فيها اختيار من متعدد وصح وخطأ ومفاهيم وتعليل وأسئلة قصيرة. اللغات فيها نص قراءة وأسئلة عليه وقواعد وكتابة.
- استخدم reading فقط إذا كان للمادة نص أو بيانات تُقرأ ويُسأل عنها.
- إذا طلب المدرّس في ملاحظاته أنواعاً أو توزيعاً معيناً فالتزم به حرفياً.
الأنواع:
${KINDS_HELP}`;

/** Asks a cheap model for the exam's structure; falls back to a safe default. */
async function planExam(model: ToolModel, config: ToolModelConfig, o: GenerateOptions, count: number): Promise<{ plan: ExamPlan; usage: Usage[] }> {
  if (count <= 3) return { plan: [], usage: [] };
  try {
    const lessons = o.lessons
      .map((l) => `- ${l.title}${l.unit ? ` (${l.unit})` : ''}${l.outcomes.length ? `: ${l.outcomes.slice(0, 3).join('؛ ')}` : ''}${l.content ? `\n  من نص الدرس: ${l.content.slice(0, 300).replace(/\s+/g, ' ')}` : ''}`)
      .join('\n');
    const res = await model.json({
      model: config.checkModel,
      effort: 'low',
      system: PLAN_SYSTEM,
      content: [
        {
          type: 'text',
          text: [
            `المادة: ${o.subjectName} — الصف: ${o.gradeName} — لغة المادة: ${o.language}`,
            `عدد البنود المطلوب: ${count}. الصعوبة: ${o.difficulty}.${planPurposeLine(o.purpose)}`,
            `الدروس:\n${lessons}`,
            o.note?.trim() ? `ملاحظات المدرّس: ${o.note.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      schema: ExamPlanSchema,
    });
    const sections = (res.data as { sections?: { kind: string; count: number }[] }).sections;
    return { plan: Array.isArray(sections) ? normalizePlan(sections, count) : defaultPlan(count), usage: [res.usage] };
  } catch {
    return { plan: defaultPlan(count), usage: [] };
  }
}

/** «2 من نوع multiple_choice، 1 من نوع short_answer» for one batch. */
function describeKinds(kinds: SectionKind[]): string {
  const counts = new Map<SectionKind, number>();
  kinds.forEach((k) => counts.set(k, (counts.get(k) ?? 0) + 1));
  return [...counts.entries()].map(([k, n]) => `- ${n} من نوع ${k}`).join('\n');
}

/**
 * Orders the items like a paper (main questions in the usual order, items of
 * one main question together) and gives every item of a right/wrong main
 * question the same mark, keeping the exam's total.
 */
export function shapeExam(questions: DraftQuestion[], totalScore?: number): DraftQuestion[] {
  const first = new Map<string, number>();
  questions.forEach((q, i) => {
    if (!first.has(q.section)) first.set(q.section, i);
  });
  const sorted = questions
    .map((q, i) => ({ q, i }))
    .sort((a, b) => kindOrder(a.q.kind) - kindOrder(b.q.kind) || first.get(a.q.section)! - first.get(b.q.section)! || a.i - b.i)
    .map((x) => x.q);
  let list = totalScore ? fitToTotal(sorted, totalScore) : sorted;
  const total = list.reduce((s, q) => s + q.maxScore, 0);
  const equal = new Map<string, number>();
  for (const q of list) {
    if (!q.kind || !EQUAL_MARK_KINDS.has(q.kind) || equal.has(q.section)) continue;
    const items = list.filter((x) => x.section === q.section);
    const avg = items.reduce((s, x) => s + x.maxScore, 0) / items.length;
    equal.set(q.section, Math.max(0.5, Math.round(avg * 2) / 2));
  }
  if (!equal.size) return list;
  list = list.map((q) => (equal.has(q.section) && q.kind && EQUAL_MARK_KINDS.has(q.kind) ? { ...q, maxScore: equal.get(q.section)!, criteria: fitCriteria(q.criteria, equal.get(q.section)!) } : q));
  if (!totalScore) return list;
  // The other items absorb the difference, so the paper still adds up to the teacher's total.
  const fixedIdx = list.map((q, i) => (q.kind && EQUAL_MARK_KINDS.has(q.kind) ? i : -1)).filter((i) => i >= 0);
  const free = list.map((_, i) => i).filter((i) => !fixedIdx.includes(i));
  const fixed = fixedIdx.reduce((s, i) => s + list[i].maxScore, 0);
  const rest = total - fixed;
  if (free.length && rest >= free.length * 0.5) {
    const refit = fitToTotal(free.map((i) => list[i]), rest);
    free.forEach((i, k) => (list[i] = refit[k]));
    return list;
  }
  // Only right/wrong items (or no room left): share the total between the main
  // questions, then as evenly as half-marks allow inside each one.
  const groups = [...new Set(list.map((q) => q.section))];
  const shares = fitToTotal(
    groups.map((g) => ({ maxScore: list.filter((q) => q.section === g).reduce((s, q) => s + q.maxScore, 0), criteria: [] })),
    totalScore,
  ).map((x) => x.maxScore);
  return groups.flatMap((g, gi) => {
    const items = list.filter((q) => q.section === g);
    const units = Math.max(items.length, Math.round(shares[gi] * 2));
    const each = Math.floor(units / items.length);
    const extra = units - each * items.length;
    return items.map((q, k) => {
      const m = (each + (k < extra ? 1 : 0)) / 2;
      return { ...q, maxScore: m, criteria: fitCriteria(q.criteria, m) };
    });
  });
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
      ? 'هذه تمارين علاجية لطالب ضعيف في هذه الدروس: ابدأ بالأسهل وتدرّج، واجعل نموذج الإجابة يشرح الخطوات بوضوح ليتعلم منه الطالب. يحلها الطالب على الورق في البيت ويصوّرها ويرسلها، فيصحّحها الذكاء الاصطناعي ثم المدرّس.'
      : o.purpose === 'homework'
        ? 'هذه أسئلة واجب منزلي ورقي يحله الطالب في البيت بعد شرح الدروس، ثم يصوّره ويرسله فيصحّحه الذكاء الاصطناعي ثم المدرّس. اجعلها تدريباً وتطبيقاً على ما شُرح، على نمط «تدرّب» و«أسئلة الدرس» وتمارين الكتاب، متدرجة من الأسهل، وبدون أسئلة تعجيزية.'
        : 'هذه أسئلة امتحان ورقي يصحّحه الذكاء الاصطناعي ثم المدرّس.';
  const note = o.note?.trim() ?? '';
  const sourcesFor = (lessons: LessonContext[]) => pickSourceExcerpts(o.sources, lessons, undefined, note);
  const promptFor = (n: number, lessons: LessonContext[], kinds: SectionKind[], share?: number, part?: { n: number; of: number }) =>
    [
      `المادة: ${o.subjectName} — الصف: ${o.gradeName}`,
      `الدروس المسموح بها:\n${renderLessons(lessons)}`,
      sourcesFor(lessons).length ? `${SOURCES_RULE}\n\n${renderSources(sourcesFor(lessons))}` : '',
      scopeInstruction(o.note),
      `المطلوب: ${n} أسئلة ${level}. ${purpose}`,
      kinds.length
        ? `اكتب البنود بهذا التوزيع بالضبط (section لكل بند):\n${describeKinds(kinds)}`
        : 'اختر section المناسب لكل بند كما في امتحانات المدارس لهذه المادة.',
      'قلّد صياغة أسئلة الكتاب وتمارينه الواردة في محتوى الدروس (أفعال الأمر نفسها: اذكر، وضّح، علّل، قارن، احسب، جد، استنتج…)، ووزّعها على مستويات المعرفة والفهم والتطبيق.',
      languageInstruction(o.language),
      numeralsInstruction(o.numerals, o.language),
      share
        ? `علامة الأسئلة كلها معاً: ${share} درجة بالضبط. وزّعها على الأسئلة حسب صعوبة كل سؤال وطول حله (بنود الاختيار وصح وخطأ والفراغ علامة واحدة أو نصف علامة عادة، والمسائل والأسئلة المقالية درجات أكثر)، واستخدم أعداداً صحيحة أو أنصاف درجات فقط. ثم اكتب معايير تصحيح كل سؤال بحيث يساوي مجموع نقاطها درجة السؤال، وكل معيار جزء واضح من الحل يستحق نقاطه.`
        : '',
      lessons.length > 3 && !note ? 'وزّع الأسئلة على كل الدروس والوحدات المذكورة بشكل متوازن، ولا تركّز على درس واحد.' : '',
      part && part.of > 1
        ? `هذه الدفعة ${part.n} من ${part.of} تُكتب في الوقت نفسه مع غيرها من النطاق نفسه، فلا تكرر أسئلتها: اختر أفكاراً من الجزء رقم ${part.n} من ${part.of} من الجزئيات المطلوبة بترتيبها في الدرس (أو ما يليه إن لم يكفِ)، ونوّع.`
        : '',
      'اجعل نموذج الإجابة ومعايير التصحيح مختصرة وواضحة.',
      note ? `تذكير: التزم بنطاق المدرّس وملاحظاته: «${note}»` : '',
      o.avoid?.length ? `لا تكرر هذه الأسئلة:\n${o.avoid.slice(0, 30).map((t) => `- ${t}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

  // One batch: cheap model first; if fewer than half of its questions pass the
  // curriculum check, the stronger model writes that batch again.
  const runBatch = async (n: number, lessons: LessonContext[], kinds: SectionKind[], part?: { n: number; of: number }) => {
    const share = o.totalScore ? Math.round(((o.totalScore * n) / count) * 2) / 2 : undefined;
    const prompt = promptFor(n, lessons, kinds, share, part);
    const sources = sourcesFor(lessons);
    const first = await writeAndCheck(model, config, config.mainModel, prompt, lessons, lessonIds, o.numerals, o.language, sources, note);
    const strong = config.strongModel;
    if (first.data.questions.length * 2 >= n || !strong || strong === config.mainModel) return first;
    const second = await writeAndCheck(model, config, strong, prompt, lessons, lessonIds, o.numerals, o.language, sources, note);
    const usage = [...first.usage, ...second.usage];
    return second.data.questions.length >= first.data.questions.length ? { ...second, usage } : { ...first, usage };
  };

  // The paper's structure first (a quick, cheap call), then the items are written
  // in parallel batches, so a 25-question exam takes about as long as a 5-question one.
  // The book text of long lessons is cut to fit; the parts named in the notes are kept.
  const lessons = fitLessonContent(o.lessons, note);
  const planned = await planExam(model, config, { ...o, lessons }, count);
  // Notes may name parts of any chosen lesson, so with notes every batch sees
  // all the lessons (and takes its own share of the named parts).
  const batches = note
    ? planBatches(count, lessons).map((b) => ({ ...b, lessons }))
    : planBatches(count, lessons);
  const kinds = planned.plan.length ? dealPlan(planned.plan, batches.map((b) => b.count)) : batches.map(() => []);
  const settled = await Promise.allSettled(
    batches.map((b, i) => runBatch(b.count, b.lessons, kinds[i], note ? { n: i + 1, of: batches.length } : undefined)),
  );
  const ok = settled.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof runBatch>>> => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw (settled[0] as PromiseRejectedResult).reason;
  const seen = new Set<string>();
  const questions = ok.flatMap((r) => r.data.questions).filter((q) => (seen.has(q.text) ? false : (seen.add(q.text), true)));
  // The checker may drop some questions: the ones left still add up to the teacher's total.
  return {
    data: { questions: shapeExam(questions, o.totalScore), rejected: ok.flatMap((r) => r.data.rejected) },
    usage: [...planned.usage, ...ok.flatMap((r) => r.usage)],
  };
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
  note = '',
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
        }${note ? `\n\nنطاق المدرّس (من ملاحظاته): «${note}»` : ''}\n\nالأسئلة:\n${drafts.map((q, i) => `[${i}] ${q.section ? `(${q.section.replace(/\s+/g, ' ').slice(0, 600)}) ` : ''}${q.text.replace(/\n+/g, ' ')}`).join('\n')}`,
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
      section: z.string(),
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
الامتحان عادة مقسّم إلى أسئلة رئيسية (السؤال الأول، الثاني…) لكل منها تعليمات وتحتها بنود (1، 2، أ، ب…): اجعل كل بند يُصحَّح وحده سؤالاً منفصلاً، واكتب في section تعليمات السؤال الرئيسي الذي يتبع له كما هي على الورقة (مثل «اختر رمز الإجابة الصحيحة فيما يأتي:») دون عبارة «السؤال الأول» ودون العلامة، ثم في سطر جديد نص القراءة أو الجدول المشترك إن وُجد. بنود السؤال الرئيسي الواحد لها نفس section حرفياً. اكتب section فارغاً إذا لم تكن هناك تعليمات مشتركة. في text نص البند وحده، وبدائل الاختيار من متعدد كل بديل في سطر.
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

export async function assistantChat(
  model: ToolModel,
  config: ToolModelConfig,
  o: { turns: ChatTurn[]; area?: GuideArea; screen?: string },
): Promise<ToolResult<{ reply: string }>> {
  const turns = o.turns
    .filter((t) => t.text.trim())
    .slice(-12)
    .map((t) => ({ role: t.role, text: t.text.slice(0, 4000) }));
  while (turns.length && turns[0].role !== 'user') turns.shift();
  if (!turns.length) return { data: { reply: '' }, usage: [] };
  const res = await model.chat({ model: config.mainModel, effort: 'low', system: assistantSystemPrompt(o.area ?? 'teacher', o.screen), turns });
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

const StudentListSchema = z.object({ readable: z.boolean(), rows: z.array(z.array(z.string())) });

/**
 * Copies a photographed or scanned list of students (a class register, a
 * printed or handwritten list) into table rows, exactly as written. The
 * browser then reads the rows like any Excel file, and the teacher checks the
 * names before anything is saved.
 */
export async function readStudentList(
  model: ToolModel,
  config: ToolModelConfig,
  o: { pages: Extract<ContentPart, { type: 'image' }>[] },
): Promise<ToolResult<{ rows: string[][]; readable: boolean }>> {
  const ask = (m: string) =>
    model.json({
      model: m,
      effort: 'low',
      system: `أنت تنسخ كشف أسماء طلاب مصوّراً (مطبوعاً أو بخط اليد) إلى جدول، كما هو تماماً.
- كل سطر في الكشف = مصفوفة واحدة في rows، والخلايا بنفس ترتيب أعمدة الكشف من اليمين لليسار.
- انسخ سطر عناوين الأعمدة كما هو (مثل: م، اسم الطالب، رقم الجوال، الصف، الشعبة) إن وُجد.
- إذا كان أعلى الصفحة عنوان يذكر الصف أو الشعبة (مثل: كشف أسماء الصف التاسع أ) فضعه سطراً مستقلاً من خلية واحدة قبل الجدول.
- انسخ الأسماء حرفياً بالإملاء المكتوب، ولا تصحّح ولا تترجم ولا تخترع أسماء. الخلية غير المقروءة اتركها فارغة "".
- اكتب الأرقام بالأرقام اللاتينية 0-9، وانسخ أرقام الجوال كاملة كما هي.
- تجاهل التواقيع والأختام والملاحظات الجانبية.
- إذا لم تكن الصور كشف أسماء أو كانت غير مقروءة اجعل readable = false.`,
      content: [...o.pages, { type: 'text', text: 'انسخ الكشف سطراً سطراً.' }],
      schema: StudentListSchema,
    });
  // Names must be copied exactly (they are printed on papers and matched later), so the stronger model reads.
  const res = await ask(config.strongModel || config.mainModel);
  const rows = res.data.rows
    .slice(0, 400)
    .map((r) => r.slice(0, 15).map((c) => c.replace(/\s+/g, ' ').trim().slice(0, 120)))
    .filter((r) => r.some(Boolean));
  return { data: { rows, readable: res.data.readable && rows.length > 0 }, usage: [res.usage] };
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
  o: { pages: Exclude<ContentPart, { type: 'text' }>[] },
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

const GameSchema = z.object({
  questions: z.array(
    z.object({
      lesson_id: z.string(),
      text: z.string(),
      options: z.array(z.string()),
      correct: z.number().int(),
      difficulty: z.number().int(),
      explain: z.string(),
    }),
  ),
  words: z.array(z.object({ lesson_id: z.string(), word: z.string(), clue: z.string() })),
});

/** Characters of lesson text sent for one game (games are short, so less than an exam). */
export const GAME_LESSONS_BUDGET = 24000;

/**
 * Content for the educational games: short multiple-choice questions and
 * lesson terms with a clue, all from the chosen lessons only. One cheap call.
 */
export async function gameContent(
  model: ToolModel,
  config: ToolModelConfig,
  o: { lessons: LessonContext[]; count: number; note?: string; subjectName: string; gradeName: string; numerals: Numerals; language: SubjectLanguage },
): Promise<ToolResult<GameContent>> {
  const count = Math.min(Math.max(Math.round(o.count) || 15, 6), MAX_GAME_QUESTIONS);
  const lessons = fitLessonContent(o.lessons, o.note ?? '', GAME_LESSONS_BUDGET);
  const res = await model.json({
    model: config.mainModel,
    effort: 'low',
    system: `أنت تكتب محتوى ألعاب تعليمية سريعة لطلاب مدرسة في فلسطين، من الدروس المعطاة فقط.
اللعبة تُلعب على شاشة جوال صغيرة وبسرعة، لذلك:
- السؤال قصير جداً (سطر واحد، أقل من 90 حرفاً)، واضح، وله جواب واحد صحيح لا خلاف عليه.
- 4 خيارات (options) قصيرة جداً (كلمة إلى 4 كلمات، أقل من 30 حرفاً)، والخيارات الخاطئة معقولة ومن جو الدرس وليست سخيفة. correct = رقم الخيار الصحيح من 0.
- الخيار الصحيح ليس دائماً في نفس المكان، ولا تستخدم «كل ما سبق» أو «لا شيء مما سبق».
- difficulty: 1 سهل (تذكّر)، 2 متوسط (فهم)، 3 صعب (تطبيق أو تفكير). نوّع بينها بالتساوي تقريباً.
- explain: جملة قصيرة جداً تشرح الجواب الصحيح ليتعلّم الطالب من خطئه.
- lesson_id: معرّف الدرس الذي يقيسه السؤال، ووزّع الأسئلة على كل الدروس.
- كل سؤال يقيس ناتج تعلّم أو معلومة من نص الدرس، لا معلومات عامة من خارجه.
المصطلحات (words) للعبة الحروف: 6 إلى 10 مصطلحات مهمة من الدروس، كل واحد كلمة واحدة فقط من 3 إلى 7 أحرف، بلا مسافات ولا تشكيل ولا «ال» التعريف إن أمكن، و clue تلميح قصير (تعريف أو جملة ناقصة) يدلّ عليها دون أن يذكرها.
إذا كانت المادة رياضيات أو فيها رموز ولا توجد مصطلحات مناسبة، فاكتب أقل عدد مناسب أو لا شيء.
${languageInstruction(o.language)}
${numeralsInstruction(o.numerals, o.language)}
${scopeInstruction(o.note)}`,
    content: [
      {
        type: 'text',
        text: `المادة: ${o.subjectName} — ${o.gradeName}\n\n${renderLessons(lessons)}\n\nاكتب ${count} سؤالاً والمصطلحات.`,
      },
    ],
    schema: GameSchema,
  });
  const ids = new Set(o.lessons.map((l) => l.id));
  const content = normalizeGameContent(
    {
      questions: res.data.questions.map((q) => ({
        ...q,
        lessonId: q.lesson_id,
        text: applyNumerals(q.text, o.numerals),
        options: q.options.map((x) => applyNumerals(x, o.numerals)),
        explain: applyNumerals(q.explain, o.numerals),
      })),
      words: res.data.words.map((w) => ({ ...w, lessonId: w.lesson_id, clue: applyNumerals(w.clue, o.numerals) })),
      language: o.language,
    },
    ids,
  );
  return { data: content, usage: [res.usage] };
}
